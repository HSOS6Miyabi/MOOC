param(
    [string]$Distribution = 'Ubuntu2',
    [int]$Jobs = 4,
    [ValidateRange(1, 16)][int]$RuntimeThreads = 4,
    [string]$Revision = '580c7621d0f460bbc1e53487ad5abadb15ac4e58',
    [string]$OutputPath = 'frontend/vendor/ffmpeg-core-mt'
)
$ErrorActionPreference = 'Stop'
if ($Jobs -lt 1 -or $Jobs -gt 16) { throw 'Jobs must be between 1 and 16.' }
if ($Revision -notmatch '^[A-Za-z0-9._-]+$') { throw 'Invalid upstream revision.' }
$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
function WorkspacePath([string]$Value) {
    $Resolved = [IO.Path]::GetFullPath($Value, $ProjectRoot)
    if (-not $Resolved.StartsWith($ProjectRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Build paths must stay inside the project workspace.' }
    return $Resolved
}
function LinuxPath([string]$Value) {
    $Converted = & wsl.exe --distribution $Distribution --exec wslpath -a $Value
    if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve the WSL path.' }
    return ($Converted -join '').Trim()
}
$Source = WorkspacePath ".local/wasm-source-$Revision"
$Artifacts = WorkspacePath ".local/wasm-output-$Revision"
$Output = WorkspacePath $OutputPath
if (-not (Test-Path -LiteralPath $Source)) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $Source) -Force | Out-Null
    & git -c core.autocrlf=false clone --filter=blob:none --no-checkout https://github.com/ffmpegwasm/ffmpeg.wasm.git $Source
    if ($LASTEXITCODE -ne 0) { throw 'Unable to obtain the FFmpeg WebAssembly source.' }
    & git -c core.autocrlf=false -C $Source checkout --detach $Revision
    if ($LASTEXITCODE -ne 0) { throw 'Unable to select the FFmpeg WebAssembly revision.' }
    $BuildFiles = @((Join-Path $Source 'Dockerfile')) + @(Get-ChildItem -LiteralPath (Join-Path $Source 'build') -Filter '*.sh' -File | ForEach-Object FullName)
    foreach ($File in $BuildFiles) {
        $Text = [IO.File]::ReadAllText($File)
        $Text = [regex]::Replace($Text, '(emmake\s+make(?:\s+install)?)\s+-j(?=\s|$)', "`$1 -j$Jobs")
        [IO.File]::WriteAllText($File, ($Text -replace "`r`n", "`n"), [Text.UTF8Encoding]::new($false))
    }
}
if (-not (Test-Path -LiteralPath (Join-Path $Source 'Dockerfile') -PathType Leaf)) { throw 'FFmpeg source directory is incomplete.' }
$WasmBuildScript = Join-Path $Source 'build/ffmpeg-wasm.sh'
if (-not (Test-Path -LiteralPath $WasmBuildScript -PathType Leaf)) { throw 'FFmpeg WebAssembly build script is missing.' }
$WasmBuildText = [IO.File]::ReadAllText($WasmBuildScript)
$WasmBuildText = [regex]::Replace($WasmBuildText, '-sPTHREAD_POOL_SIZE=\d+', "-sPTHREAD_POOL_SIZE=$RuntimeThreads")
[IO.File]::WriteAllText($WasmBuildScript, ($WasmBuildText -replace "`r`n", "`n"), [Text.UTF8Encoding]::new($false))
$Dockerfile = Join-Path $Source 'Dockerfile'
$DockerText = [IO.File]::ReadAllText($Dockerfile)
$DockerText = [regex]::Replace($DockerText, '(?m)^#\s*syntax=docker/dockerfile-upstream:master-labs\s*\r?\n', '')
[IO.File]::WriteAllText($Dockerfile, ($DockerText -replace "`r`n", "`n"), [Text.UTF8Encoding]::new($false))
New-Item -ItemType Directory -Path $Artifacts -Force | Out-Null
New-Item -ItemType Directory -Path $Output -Force | Out-Null
$LinuxSource = LinuxPath $Source
$LinuxArtifacts = LinuxPath $Artifacts
$Builder = 'default'
& wsl.exe --distribution $Distribution --exec docker buildx inspect $Builder
if ($LASTEXITCODE -ne 0) {
    $Configuration = WorkspacePath '.local/wasm-buildkitd.toml'
    [IO.File]::WriteAllText($Configuration, "[worker.oci]`n  max-parallelism = 2`n", [Text.UTF8Encoding]::new($false))
    $LinuxConfiguration = LinuxPath $Configuration
    & wsl.exe --distribution $Distribution --exec docker buildx create --name $Builder --driver docker-container --config $LinuxConfiguration
    if ($LASTEXITCODE -ne 0) { throw 'Unable to create the WebAssembly build environment.' }
}
$Flags = '-O3 -msimd128 -sUSE_PTHREADS -pthread'
$LinkFlags = "$Flags -sSTACK_SIZE=5MB -sDEFAULT_PTHREAD_STACK_SIZE=5MB -sPTHREAD_POOL_SIZE_STRICT=2"
& wsl.exe --distribution $Distribution --exec docker buildx build --builder $Builder --target exportor --progress plain --output "type=local,dest=$LinuxArtifacts" --build-arg FFMPEG_MT=yes --build-arg "EXTRA_CFLAGS=$Flags" --build-arg "EXTRA_LDFLAGS=$LinkFlags" $LinuxSource
if ($LASTEXITCODE -ne 0) { throw 'FFmpeg WebAssembly build failed.' }
$Candidates = @((Join-Path $Artifacts 'esm'), (Join-Path $Artifacts 'dist/esm'))
$Runtime = $Candidates | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'ffmpeg-core.wasm') -PathType Leaf } | Select-Object -First 1
if (-not $Runtime) { throw 'The build did not export an ESM runtime.' }
foreach ($Name in @('ffmpeg-core.js', 'ffmpeg-core.wasm', 'ffmpeg-core.worker.js')) {
    $File = Join-Path $Runtime $Name
    if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { throw "Missing build artifact: $Name" }
    Copy-Item -LiteralPath $File -Destination (Join-Path $Output $Name) -Force
}
if (Test-Path -LiteralPath (Join-Path $Source 'LICENSE')) { Copy-Item -LiteralPath (Join-Path $Source 'LICENSE') -Destination (Join-Path $Output 'LICENSE.ffmpeg-wasm') -Force }
@{upstream = 'https://github.com/ffmpegwasm/ffmpeg.wasm'; revision = $Revision; runtime = 'core-mt'; stack = '5MB'; pthread_stack = '5MB'; pool = $RuntimeThreads; logical_cores = $RuntimeThreads; cflags = $Flags; ldflags = $LinkFlags} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Output 'build.json') -Encoding utf8
Write-Output $Output
