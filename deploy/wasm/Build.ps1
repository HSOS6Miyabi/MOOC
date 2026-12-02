param(
    [string]$Distribution = 'Ubuntu2',
    [int]$Jobs = 4,
    [string]$Revision = '4519c1d31cebb89b683073306e6deb317e466595',
    [string]$OutputPath = 'frontend/vendor/ffmpeg-core-mt'
)
$ErrorActionPreference = 'Stop'
if ($Jobs -lt 1 -or $Jobs -gt 16) { throw 'Jobs must be between 1 and 16.' }
if ($Revision -notmatch '^[0-9a-f]{40}$') { throw 'Revision must be a full Git commit SHA.' }

$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
function WorkspacePath([string]$Value) {
    $Resolved = [IO.Path]::GetFullPath($Value, $ProjectRoot)
    if (-not $Resolved.StartsWith($ProjectRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Build paths must stay inside the project workspace.'
    }
    return $Resolved
}
function Invoke-Docker([string[]]$Arguments) {
    if ($IsWindows) {
        & wsl.exe --distribution $Distribution --exec docker @Arguments
    }
    else {
        & docker @Arguments
    }
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed with exit code $LASTEXITCODE." }
}
function ContainerPath([string]$Value) {
    if (-not $IsWindows) { return $Value }
    $Converted = & wsl.exe --distribution $Distribution --exec wslpath -a $Value
    if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve the WSL path.' }
    return ($Converted -join '').Trim()
}

$Source = WorkspacePath ".local/wasm-source-$Revision"
$Artifacts = WorkspacePath ".local/wasm-output-$Revision"
$Output = WorkspacePath $OutputPath

if (-not (Test-Path -LiteralPath (Join-Path $Source '.git') -PathType Container)) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $Source) -Force | Out-Null
    & git -c core.autocrlf=false clone --filter=blob:none --no-checkout https://github.com/ffmpegwasm/ffmpeg.wasm.git $Source
    if ($LASTEXITCODE -ne 0) { throw 'Unable to obtain the FFmpeg WebAssembly source.' }
}
& git -C $Source fetch --depth 1 origin $Revision
if ($LASTEXITCODE -ne 0) { throw 'Unable to fetch the selected FFmpeg WebAssembly revision.' }
& git -C $Source checkout --force --detach $Revision
if ($LASTEXITCODE -ne 0) { throw 'Unable to select the FFmpeg WebAssembly revision.' }

if (Test-Path -LiteralPath $Artifacts) { Remove-Item -LiteralPath $Artifacts -Recurse -Force }
New-Item -ItemType Directory -Path $Artifacts -Force | Out-Null
New-Item -ItemType Directory -Path $Output -Force | Out-Null

$SourceForDocker = ContainerPath $Source
$ArtifactsForDocker = ContainerPath $Artifacts
$BuildArgs = @(
    'buildx','build',
    '--target','exportor',
    '--progress','plain',
    '--output',"type=local,dest=$ArtifactsForDocker",
    '--build-arg','FFMPEG_MT=yes',
    '--build-arg',"MAKE_JOBS=$Jobs",
    '--build-arg','EXTRA_CFLAGS=-O3 -msimd128',
    $SourceForDocker
)
Invoke-Docker $BuildArgs

$Candidates = @((Join-Path $Artifacts 'dist/esm'), (Join-Path $Artifacts 'esm'))
$Runtime = $Candidates | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'ffmpeg-core.wasm') -PathType Leaf } | Select-Object -First 1
if (-not $Runtime) { throw 'The build did not export an ESM runtime.' }
foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm')) {
    $File = Join-Path $Runtime $Name
    if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { throw "Missing build artifact: $Name" }
    Copy-Item -LiteralPath $File -Destination (Join-Path $Output $Name) -Force
}
$LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
if (Test-Path -LiteralPath (Join-Path $Source 'LICENSE')) {
    Copy-Item -LiteralPath (Join-Path $Source 'LICENSE') -Destination (Join-Path $Output 'LICENSE.ffmpeg-wasm') -Force
}
$Manifest = [ordered]@{
    upstream = 'https://github.com/ffmpegwasm/ffmpeg.wasm'
    revision = $Revision
    runtime = 'core-mt'
    emscripten = '6.0.10'
    ffmpeg = '9.0.2'
    libvpx = '1.17.0'
    pthread_pool = 64
    pthread_stack = '2MB'
    initial_memory = '1GB'
    maximum_memory = '2GB'
    worker_file = $false
    extra_cflags = '-O3 -msimd128'
}
[IO.File]::WriteAllText((Join-Path $Output 'build.json'), ($Manifest | ConvertTo-Json) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
Write-Output $Output
