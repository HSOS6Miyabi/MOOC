param(
    [string]$Distribution = 'Ubuntu2',
    [int]$Jobs = 4,
    [string]$Revision = '4519c1d31cebb89b683073306e6deb317e466595',
    [string]$OutputPath = 'frontend/vendor/ffmpeg-core-mt',
    [string]$CacheRepository = 'HSOS6Miyabi/MOOC',
    [string]$CacheTag = 'build-cache-ffmpeg-wasm-4519c1d',
    [string]$CacheAsset = 'ffmpeg-core-mt-4519c1d.zip',
    [string]$CacheSha256 = 'c0c6409048bfd910593801b8fd7ba975aa07663c0840bdba89135fc24289b8b4',
    [string]$SourceAsset = 'ffmpeg-wasm-source-4519c1d.zip',
    [string]$SourceSha256 = 'a6801a2b1b32c4e99d1ca354df513d5c117c9440d01620854172d65b2218a025',
    [switch]$Rebuild
)
$ErrorActionPreference = 'Stop'
if ($Jobs -lt 1 -or $Jobs -gt 16) { throw 'Jobs must be between 1 and 16.' }
if ($Revision -notmatch '^[0-9a-f]{40}$') { throw 'Revision must be a full Git commit SHA.' }
if ($CacheSha256 -notmatch '^[0-9a-f]{64} = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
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
function Test-ArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $CacheSha256
}
function Test-SourceArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $SourceSha256
}
function Download-SourceArchive([string]$Archive) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $Archive) -Force | Out-Null
    if ((Test-Path -LiteralPath $Archive -PathType Leaf) -and -not (Test-SourceArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }
    if (Test-SourceArchiveDigest $Archive) { return }

    $Downloaded = $false
    $Gh = Get-Command gh -ErrorAction SilentlyContinue
    if ($Gh) {
        & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $SourceAsset --dir (Split-Path -Parent $Archive) --clobber 2>$null | Out-Null
        $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
    }

    if (-not $Downloaded) {
        $Token = $env:GH_TOKEN
        if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
        if (-not [string]::IsNullOrWhiteSpace($Token)) {
            try {
                $Headers = @{
                    Authorization = "Bearer $Token"
                    Accept = 'application/vnd.github+json'
                    'X-GitHub-Api-Version' = '2022-11-28'
                }
                $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                $Asset = @($Release.assets) | Where-Object { $_.name -eq $SourceAsset } | Select-Object -First 1
                if ($Asset) {
                    $DownloadHeaders = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/octet-stream'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                    $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                }
            }
            catch {
                Write-Host "Release source cache API download failed: $($_.Exception.Message)"
            }
        }
    }

    if (-not $Downloaded) {
        try {
            $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$SourceAsset"
            Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
            $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
        }
        catch {
            Write-Host 'Release source cache is unavailable without repository authentication.'
        }
    }

    if (-not $Downloaded) {
        throw "Unable to download the pinned FFmpeg source cache $CacheTag/$SourceAsset."
    }
    if (-not (Test-SourceArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg source cache failed SHA-256 verification.'
    }
}
function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/wasm-release-cache-$Revision"
    $Archive = Join-Path $CacheRoot $CacheAsset
    $Extracted = Join-Path $CacheRoot 'runtime'
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null

    if ((Test-Path -LiteralPath $Archive) -and -not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }

    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
        $Downloaded = $false
        $Gh = Get-Command gh -ErrorAction SilentlyContinue
        if ($Gh) {
            & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $CacheAsset --dir $CacheRoot --clobber 2>$null | Out-Null
            $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
        }

        if (-not $Downloaded) {
            $Token = $env:GH_TOKEN
            if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $Headers = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/vnd.github+json'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                    $Asset = @($Release.assets) | Where-Object { $_.name -eq $CacheAsset } | Select-Object -First 1
                    if ($Asset) {
                        $DownloadHeaders = @{
                            Authorization = "Bearer $Token"
                            Accept = 'application/octet-stream'
                            'X-GitHub-Api-Version' = '2022-11-28'
                        }
                        Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                        $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                    }
                }
                catch {
                    Write-Host "Release cache API download failed: $($_.Exception.Message)"
                }
            }
        }

        if (-not $Downloaded) {
            try {
                $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$CacheAsset"
                Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
                $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
            }
            catch {
                Write-Host "Release cache is unavailable without repository authentication."
            }
        }

        if (-not $Downloaded) { return $false }
    }

    if (-not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg browser runtime cache failed SHA-256 verification.'
    }

    if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
    New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extracted $Name) -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
    }
    $Manifest = Get-Content -LiteralPath (Join-Path $Extracted 'build.json') -Raw | ConvertFrom-Json
    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        throw 'Cached runtime metadata does not match the requested FFmpeg build.'
    }
    if ((Get-Item -LiteralPath (Join-Path $Extracted 'ffmpeg-core.wasm')).Length -lt 1000000) {
        throw 'Cached FFmpeg WebAssembly file is unexpectedly small.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Extracted $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
    Write-Host "Restored FFmpeg browser runtime from Release cache $CacheTag/$CacheAsset."
    return $true
}

if (-not $Rebuild -and (Restore-CachedRuntime)) {
    Write-Output (WorkspacePath $OutputPath)
    return
}

$SourceCacheRoot = WorkspacePath ".local/build-cache/ffmpeg/$CacheTag"
$SourceArchive = Join-Path $SourceCacheRoot $SourceAsset
Download-SourceArchive $SourceArchive

$Source = WorkspacePath ".local/wasm-source-$Revision"
$Artifacts = WorkspacePath ".local/wasm-output-$Revision"
$Output = WorkspacePath $OutputPath

if (-not (Test-Path -LiteralPath (Join-Path $Source 'Dockerfile') -PathType Leaf)) {
    if (Test-Path -LiteralPath $Source) { Remove-Item -LiteralPath $Source -Recurse -Force }
    $Stage = WorkspacePath ".local/wasm-source-stage-$Revision"
    if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
    New-Item -ItemType Directory -Path $Stage -Force | Out-Null
    Expand-Archive -LiteralPath $SourceArchive -DestinationPath $Stage -Force
    $Candidate = Get-ChildItem -LiteralPath $Stage -Directory |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'Dockerfile') -PathType Leaf } |
        Select-Object -First 1
    if (-not $Candidate) { throw 'Unable to locate the pinned FFmpeg source tree in the Release archive.' }
    Move-Item -LiteralPath $Candidate.FullName -Destination $Source
    Remove-Item -LiteralPath $Stage -Recurse -Force
}

if (Test-Path -LiteralPath $Artifacts) { Remove-Item -LiteralPath $Artifacts -Recurse -Force }
New-Item -ItemType Directory -Path $Artifacts -Force | Out-Null
New-Item -ItemType Directory -Path $Output -Force | Out-Null

$SourceForDocker = ContainerPath $Source
$ArtifactsForDocker = ContainerPath $Artifacts
$BuildCache = WorkspacePath ".local/build-cache/ffmpeg-buildx-$Revision"
$BuildCacheNext = WorkspacePath ".local/build-cache/ffmpeg-buildx-$Revision-next"
if (Test-Path -LiteralPath $BuildCacheNext) { Remove-Item -LiteralPath $BuildCacheNext -Recurse -Force }
New-Item -ItemType Directory -Path (Split-Path -Parent $BuildCache) -Force | Out-Null
$BuildArgs = @(
    'buildx','build',
    '--target','exportor',
    '--progress','plain',
    '--output',"type=local,dest=$ArtifactsForDocker",
    '--cache-to',"type=local,dest=$(ContainerPath $BuildCacheNext),mode=max",
    '--build-arg','FFMPEG_MT=yes',
    '--build-arg',"MAKE_JOBS=$Jobs",
    '--build-arg','EXTRA_CFLAGS=-O3 -msimd128'
)
if (Test-Path -LiteralPath $BuildCache) {
    $BuildArgs += @('--cache-from',"type=local,src=$(ContainerPath $BuildCache)")
}
$BuildArgs += $SourceForDocker
Invoke-Docker $BuildArgs
if (Test-Path -LiteralPath $BuildCache) { Remove-Item -LiteralPath $BuildCache -Recurse -Force }
if (Test-Path -LiteralPath $BuildCacheNext) { Move-Item -LiteralPath $BuildCacheNext -Destination $BuildCache }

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
) { throw 'Cache SHA-256 must be a lowercase hexadecimal digest.' }
if ($SourceSha256 -notmatch '^[0-9a-f]{64}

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
function Test-ArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $CacheSha256
}
function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/wasm-release-cache-$Revision"
    $Archive = Join-Path $CacheRoot $CacheAsset
    $Extracted = Join-Path $CacheRoot 'runtime'
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null

    if ((Test-Path -LiteralPath $Archive) -and -not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }

    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
        $Downloaded = $false
        $Gh = Get-Command gh -ErrorAction SilentlyContinue
        if ($Gh) {
            & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $CacheAsset --dir $CacheRoot --clobber 2>$null | Out-Null
            $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
        }

        if (-not $Downloaded) {
            $Token = $env:GH_TOKEN
            if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $Headers = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/vnd.github+json'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                    $Asset = @($Release.assets) | Where-Object { $_.name -eq $CacheAsset } | Select-Object -First 1
                    if ($Asset) {
                        $DownloadHeaders = @{
                            Authorization = "Bearer $Token"
                            Accept = 'application/octet-stream'
                            'X-GitHub-Api-Version' = '2022-11-28'
                        }
                        Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                        $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                    }
                }
                catch {
                    Write-Host "Release cache API download failed: $($_.Exception.Message)"
                }
            }
        }

        if (-not $Downloaded) {
            try {
                $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$CacheAsset"
                Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
                $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
            }
            catch {
                Write-Host "Release cache is unavailable without repository authentication."
            }
        }

        if (-not $Downloaded) { return $false }
    }

    if (-not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg browser runtime cache failed SHA-256 verification.'
    }

    if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
    New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extracted $Name) -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
    }
    $Manifest = Get-Content -LiteralPath (Join-Path $Extracted 'build.json') -Raw | ConvertFrom-Json
    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        throw 'Cached runtime metadata does not match the requested FFmpeg build.'
    }
    if ((Get-Item -LiteralPath (Join-Path $Extracted 'ffmpeg-core.wasm')).Length -lt 1000000) {
        throw 'Cached FFmpeg WebAssembly file is unexpectedly small.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Extracted $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
    Write-Host "Restored FFmpeg browser runtime from Release cache $CacheTag/$CacheAsset."
    return $true
}

if (-not $Rebuild -and (Restore-CachedRuntime)) {
    Write-Output (WorkspacePath $OutputPath)
    return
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
) { throw 'Source SHA-256 must be a lowercase hexadecimal digest.' }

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
function Test-ArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $CacheSha256
}
function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/wasm-release-cache-$Revision"
    $Archive = Join-Path $CacheRoot $CacheAsset
    $Extracted = Join-Path $CacheRoot 'runtime'
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null

    if ((Test-Path -LiteralPath $Archive) -and -not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }

    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
        $Downloaded = $false
        $Gh = Get-Command gh -ErrorAction SilentlyContinue
        if ($Gh) {
            & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $CacheAsset --dir $CacheRoot --clobber 2>$null | Out-Null
            $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
        }

        if (-not $Downloaded) {
            $Token = $env:GH_TOKEN
            if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $Headers = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/vnd.github+json'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                    $Asset = @($Release.assets) | Where-Object { $_.name -eq $CacheAsset } | Select-Object -First 1
                    if ($Asset) {
                        $DownloadHeaders = @{
                            Authorization = "Bearer $Token"
                            Accept = 'application/octet-stream'
                            'X-GitHub-Api-Version' = '2022-11-28'
                        }
                        Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                        $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                    }
                }
                catch {
                    Write-Host "Release cache API download failed: $($_.Exception.Message)"
                }
            }
        }

        if (-not $Downloaded) {
            try {
                $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$CacheAsset"
                Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
                $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
            }
            catch {
                Write-Host "Release cache is unavailable without repository authentication."
            }
        }

        if (-not $Downloaded) { return $false }
    }

    if (-not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg browser runtime cache failed SHA-256 verification.'
    }

    if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
    New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extracted $Name) -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
    }
    $Manifest = Get-Content -LiteralPath (Join-Path $Extracted 'build.json') -Raw | ConvertFrom-Json
    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        throw 'Cached runtime metadata does not match the requested FFmpeg build.'
    }
    if ((Get-Item -LiteralPath (Join-Path $Extracted 'ffmpeg-core.wasm')).Length -lt 1000000) {
        throw 'Cached FFmpeg WebAssembly file is unexpectedly small.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Extracted $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
    Write-Host "Restored FFmpeg browser runtime from Release cache $CacheTag/$CacheAsset."
    return $true
}

if (-not $Rebuild -and (Restore-CachedRuntime)) {
    Write-Output (WorkspacePath $OutputPath)
    return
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
) { throw 'Cache SHA-256 must be a lowercase hexadecimal digest.' }
if ($SourceSha256 -notmatch '^[0-9a-f]{64} = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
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
function Test-ArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $CacheSha256
}
function Test-SourceArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $SourceSha256
}
function Download-SourceArchive([string]$Archive) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $Archive) -Force | Out-Null
    if ((Test-Path -LiteralPath $Archive -PathType Leaf) -and -not (Test-SourceArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }
    if (Test-SourceArchiveDigest $Archive) { return }

    $Downloaded = $false
    $Gh = Get-Command gh -ErrorAction SilentlyContinue
    if ($Gh) {
        & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $SourceAsset --dir (Split-Path -Parent $Archive) --clobber 2>$null | Out-Null
        $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
    }

    if (-not $Downloaded) {
        $Token = $env:GH_TOKEN
        if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
        if (-not [string]::IsNullOrWhiteSpace($Token)) {
            try {
                $Headers = @{
                    Authorization = "Bearer $Token"
                    Accept = 'application/vnd.github+json'
                    'X-GitHub-Api-Version' = '2022-11-28'
                }
                $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                $Asset = @($Release.assets) | Where-Object { $_.name -eq $SourceAsset } | Select-Object -First 1
                if ($Asset) {
                    $DownloadHeaders = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/octet-stream'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                    $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                }
            }
            catch {
                Write-Host "Release source cache API download failed: $($_.Exception.Message)"
            }
        }
    }

    if (-not $Downloaded) {
        try {
            $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$SourceAsset"
            Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
            $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
        }
        catch {
            Write-Host 'Release source cache is unavailable without repository authentication.'
        }
    }

    if (-not $Downloaded) {
        throw "Unable to download the pinned FFmpeg source cache $CacheTag/$SourceAsset."
    }
    if (-not (Test-SourceArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg source cache failed SHA-256 verification.'
    }
}
function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/wasm-release-cache-$Revision"
    $Archive = Join-Path $CacheRoot $CacheAsset
    $Extracted = Join-Path $CacheRoot 'runtime'
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null

    if ((Test-Path -LiteralPath $Archive) -and -not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }

    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
        $Downloaded = $false
        $Gh = Get-Command gh -ErrorAction SilentlyContinue
        if ($Gh) {
            & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $CacheAsset --dir $CacheRoot --clobber 2>$null | Out-Null
            $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
        }

        if (-not $Downloaded) {
            $Token = $env:GH_TOKEN
            if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $Headers = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/vnd.github+json'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                    $Asset = @($Release.assets) | Where-Object { $_.name -eq $CacheAsset } | Select-Object -First 1
                    if ($Asset) {
                        $DownloadHeaders = @{
                            Authorization = "Bearer $Token"
                            Accept = 'application/octet-stream'
                            'X-GitHub-Api-Version' = '2022-11-28'
                        }
                        Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                        $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                    }
                }
                catch {
                    Write-Host "Release cache API download failed: $($_.Exception.Message)"
                }
            }
        }

        if (-not $Downloaded) {
            try {
                $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$CacheAsset"
                Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
                $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
            }
            catch {
                Write-Host "Release cache is unavailable without repository authentication."
            }
        }

        if (-not $Downloaded) { return $false }
    }

    if (-not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg browser runtime cache failed SHA-256 verification.'
    }

    if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
    New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extracted $Name) -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
    }
    $Manifest = Get-Content -LiteralPath (Join-Path $Extracted 'build.json') -Raw | ConvertFrom-Json
    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        throw 'Cached runtime metadata does not match the requested FFmpeg build.'
    }
    if ((Get-Item -LiteralPath (Join-Path $Extracted 'ffmpeg-core.wasm')).Length -lt 1000000) {
        throw 'Cached FFmpeg WebAssembly file is unexpectedly small.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Extracted $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
    Write-Host "Restored FFmpeg browser runtime from Release cache $CacheTag/$CacheAsset."
    return $true
}

if (-not $Rebuild -and (Restore-CachedRuntime)) {
    Write-Output (WorkspacePath $OutputPath)
    return
}

$SourceCacheRoot = WorkspacePath ".local/build-cache/ffmpeg/$CacheTag"
$SourceArchive = Join-Path $SourceCacheRoot $SourceAsset
Download-SourceArchive $SourceArchive

$Source = WorkspacePath ".local/wasm-source-$Revision"
$Artifacts = WorkspacePath ".local/wasm-output-$Revision"
$Output = WorkspacePath $OutputPath

if (-not (Test-Path -LiteralPath (Join-Path $Source 'Dockerfile') -PathType Leaf)) {
    if (Test-Path -LiteralPath $Source) { Remove-Item -LiteralPath $Source -Recurse -Force }
    $Stage = WorkspacePath ".local/wasm-source-stage-$Revision"
    if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
    New-Item -ItemType Directory -Path $Stage -Force | Out-Null
    Expand-Archive -LiteralPath $SourceArchive -DestinationPath $Stage -Force
    $Candidate = Get-ChildItem -LiteralPath $Stage -Directory |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'Dockerfile') -PathType Leaf } |
        Select-Object -First 1
    if (-not $Candidate) { throw 'Unable to locate the pinned FFmpeg source tree in the Release archive.' }
    Move-Item -LiteralPath $Candidate.FullName -Destination $Source
    Remove-Item -LiteralPath $Stage -Recurse -Force
}

if (Test-Path -LiteralPath $Artifacts) { Remove-Item -LiteralPath $Artifacts -Recurse -Force }
New-Item -ItemType Directory -Path $Artifacts -Force | Out-Null
New-Item -ItemType Directory -Path $Output -Force | Out-Null

$SourceForDocker = ContainerPath $Source
$ArtifactsForDocker = ContainerPath $Artifacts
$BuildCache = WorkspacePath ".local/build-cache/ffmpeg-buildx-$Revision"
$BuildCacheNext = WorkspacePath ".local/build-cache/ffmpeg-buildx-$Revision-next"
if (Test-Path -LiteralPath $BuildCacheNext) { Remove-Item -LiteralPath $BuildCacheNext -Recurse -Force }
New-Item -ItemType Directory -Path (Split-Path -Parent $BuildCache) -Force | Out-Null
$BuildArgs = @(
    'buildx','build',
    '--target','exportor',
    '--progress','plain',
    '--output',"type=local,dest=$ArtifactsForDocker",
    '--cache-to',"type=local,dest=$(ContainerPath $BuildCacheNext),mode=max",
    '--build-arg','FFMPEG_MT=yes',
    '--build-arg',"MAKE_JOBS=$Jobs",
    '--build-arg','EXTRA_CFLAGS=-O3 -msimd128'
)
if (Test-Path -LiteralPath $BuildCache) {
    $BuildArgs += @('--cache-from',"type=local,src=$(ContainerPath $BuildCache)")
}
$BuildArgs += $SourceForDocker
Invoke-Docker $BuildArgs
if (Test-Path -LiteralPath $BuildCache) { Remove-Item -LiteralPath $BuildCache -Recurse -Force }
if (Test-Path -LiteralPath $BuildCacheNext) { Move-Item -LiteralPath $BuildCacheNext -Destination $BuildCache }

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
) { throw 'Cache SHA-256 must be a lowercase hexadecimal digest.' }
if ($SourceSha256 -notmatch '^[0-9a-f]{64}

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
function Test-ArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $CacheSha256
}
function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/wasm-release-cache-$Revision"
    $Archive = Join-Path $CacheRoot $CacheAsset
    $Extracted = Join-Path $CacheRoot 'runtime'
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null

    if ((Test-Path -LiteralPath $Archive) -and -not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }

    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
        $Downloaded = $false
        $Gh = Get-Command gh -ErrorAction SilentlyContinue
        if ($Gh) {
            & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $CacheAsset --dir $CacheRoot --clobber 2>$null | Out-Null
            $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
        }

        if (-not $Downloaded) {
            $Token = $env:GH_TOKEN
            if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $Headers = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/vnd.github+json'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                    $Asset = @($Release.assets) | Where-Object { $_.name -eq $CacheAsset } | Select-Object -First 1
                    if ($Asset) {
                        $DownloadHeaders = @{
                            Authorization = "Bearer $Token"
                            Accept = 'application/octet-stream'
                            'X-GitHub-Api-Version' = '2022-11-28'
                        }
                        Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                        $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                    }
                }
                catch {
                    Write-Host "Release cache API download failed: $($_.Exception.Message)"
                }
            }
        }

        if (-not $Downloaded) {
            try {
                $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$CacheAsset"
                Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
                $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
            }
            catch {
                Write-Host "Release cache is unavailable without repository authentication."
            }
        }

        if (-not $Downloaded) { return $false }
    }

    if (-not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg browser runtime cache failed SHA-256 verification.'
    }

    if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
    New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extracted $Name) -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
    }
    $Manifest = Get-Content -LiteralPath (Join-Path $Extracted 'build.json') -Raw | ConvertFrom-Json
    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        throw 'Cached runtime metadata does not match the requested FFmpeg build.'
    }
    if ((Get-Item -LiteralPath (Join-Path $Extracted 'ffmpeg-core.wasm')).Length -lt 1000000) {
        throw 'Cached FFmpeg WebAssembly file is unexpectedly small.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Extracted $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
    Write-Host "Restored FFmpeg browser runtime from Release cache $CacheTag/$CacheAsset."
    return $true
}

if (-not $Rebuild -and (Restore-CachedRuntime)) {
    Write-Output (WorkspacePath $OutputPath)
    return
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
) { throw 'Source SHA-256 must be a lowercase hexadecimal digest.' }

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
function Test-ArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $CacheSha256
}
function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/wasm-release-cache-$Revision"
    $Archive = Join-Path $CacheRoot $CacheAsset
    $Extracted = Join-Path $CacheRoot 'runtime'
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null

    if ((Test-Path -LiteralPath $Archive) -and -not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }

    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
        $Downloaded = $false
        $Gh = Get-Command gh -ErrorAction SilentlyContinue
        if ($Gh) {
            & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $CacheAsset --dir $CacheRoot --clobber 2>$null | Out-Null
            $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
        }

        if (-not $Downloaded) {
            $Token = $env:GH_TOKEN
            if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $Headers = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/vnd.github+json'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                    $Asset = @($Release.assets) | Where-Object { $_.name -eq $CacheAsset } | Select-Object -First 1
                    if ($Asset) {
                        $DownloadHeaders = @{
                            Authorization = "Bearer $Token"
                            Accept = 'application/octet-stream'
                            'X-GitHub-Api-Version' = '2022-11-28'
                        }
                        Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                        $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                    }
                }
                catch {
                    Write-Host "Release cache API download failed: $($_.Exception.Message)"
                }
            }
        }

        if (-not $Downloaded) {
            try {
                $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$CacheAsset"
                Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
                $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
            }
            catch {
                Write-Host "Release cache is unavailable without repository authentication."
            }
        }

        if (-not $Downloaded) { return $false }
    }

    if (-not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg browser runtime cache failed SHA-256 verification.'
    }

    if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
    New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extracted $Name) -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
    }
    $Manifest = Get-Content -LiteralPath (Join-Path $Extracted 'build.json') -Raw | ConvertFrom-Json
    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        throw 'Cached runtime metadata does not match the requested FFmpeg build.'
    }
    if ((Get-Item -LiteralPath (Join-Path $Extracted 'ffmpeg-core.wasm')).Length -lt 1000000) {
        throw 'Cached FFmpeg WebAssembly file is unexpectedly small.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Extracted $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
    Write-Host "Restored FFmpeg browser runtime from Release cache $CacheTag/$CacheAsset."
    return $true
}

if (-not $Rebuild -and (Restore-CachedRuntime)) {
    Write-Output (WorkspacePath $OutputPath)
    return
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
) { throw 'Source SHA-256 must be a lowercase hexadecimal digest.' }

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
function Test-ArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $CacheSha256
}
function Test-SourceArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $SourceSha256
}
function Download-SourceArchive([string]$Archive) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $Archive) -Force | Out-Null
    if ((Test-Path -LiteralPath $Archive -PathType Leaf) -and -not (Test-SourceArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }
    if (Test-SourceArchiveDigest $Archive) { return }

    $Downloaded = $false
    $Gh = Get-Command gh -ErrorAction SilentlyContinue
    if ($Gh) {
        & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $SourceAsset --dir (Split-Path -Parent $Archive) --clobber 2>$null | Out-Null
        $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
    }

    if (-not $Downloaded) {
        $Token = $env:GH_TOKEN
        if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
        if (-not [string]::IsNullOrWhiteSpace($Token)) {
            try {
                $Headers = @{
                    Authorization = "Bearer $Token"
                    Accept = 'application/vnd.github+json'
                    'X-GitHub-Api-Version' = '2022-11-28'
                }
                $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                $Asset = @($Release.assets) | Where-Object { $_.name -eq $SourceAsset } | Select-Object -First 1
                if ($Asset) {
                    $DownloadHeaders = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/octet-stream'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                    $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                }
            }
            catch {
                Write-Host "Release source cache API download failed: $($_.Exception.Message)"
            }
        }
    }

    if (-not $Downloaded) {
        try {
            $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$SourceAsset"
            Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
            $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
        }
        catch {
            Write-Host 'Release source cache is unavailable without repository authentication.'
        }
    }

    if (-not $Downloaded) {
        throw "Unable to download the pinned FFmpeg source cache $CacheTag/$SourceAsset."
    }
    if (-not (Test-SourceArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg source cache failed SHA-256 verification.'
    }
}
function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/wasm-release-cache-$Revision"
    $Archive = Join-Path $CacheRoot $CacheAsset
    $Extracted = Join-Path $CacheRoot 'runtime'
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null

    if ((Test-Path -LiteralPath $Archive) -and -not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }

    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
        $Downloaded = $false
        $Gh = Get-Command gh -ErrorAction SilentlyContinue
        if ($Gh) {
            & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $CacheAsset --dir $CacheRoot --clobber 2>$null | Out-Null
            $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
        }

        if (-not $Downloaded) {
            $Token = $env:GH_TOKEN
            if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $Headers = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/vnd.github+json'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                    $Asset = @($Release.assets) | Where-Object { $_.name -eq $CacheAsset } | Select-Object -First 1
                    if ($Asset) {
                        $DownloadHeaders = @{
                            Authorization = "Bearer $Token"
                            Accept = 'application/octet-stream'
                            'X-GitHub-Api-Version' = '2022-11-28'
                        }
                        Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                        $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                    }
                }
                catch {
                    Write-Host "Release cache API download failed: $($_.Exception.Message)"
                }
            }
        }

        if (-not $Downloaded) {
            try {
                $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$CacheAsset"
                Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
                $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
            }
            catch {
                Write-Host "Release cache is unavailable without repository authentication."
            }
        }

        if (-not $Downloaded) { return $false }
    }

    if (-not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg browser runtime cache failed SHA-256 verification.'
    }

    if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
    New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extracted $Name) -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
    }
    $Manifest = Get-Content -LiteralPath (Join-Path $Extracted 'build.json') -Raw | ConvertFrom-Json
    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        throw 'Cached runtime metadata does not match the requested FFmpeg build.'
    }
    if ((Get-Item -LiteralPath (Join-Path $Extracted 'ffmpeg-core.wasm')).Length -lt 1000000) {
        throw 'Cached FFmpeg WebAssembly file is unexpectedly small.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Extracted $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
    Write-Host "Restored FFmpeg browser runtime from Release cache $CacheTag/$CacheAsset."
    return $true
}

if (-not $Rebuild -and (Restore-CachedRuntime)) {
    Write-Output (WorkspacePath $OutputPath)
    return
}

$SourceCacheRoot = WorkspacePath ".local/build-cache/ffmpeg/$CacheTag"
$SourceArchive = Join-Path $SourceCacheRoot $SourceAsset
Download-SourceArchive $SourceArchive

$Source = WorkspacePath ".local/wasm-source-$Revision"
$Artifacts = WorkspacePath ".local/wasm-output-$Revision"
$Output = WorkspacePath $OutputPath

if (-not (Test-Path -LiteralPath (Join-Path $Source 'Dockerfile') -PathType Leaf)) {
    if (Test-Path -LiteralPath $Source) { Remove-Item -LiteralPath $Source -Recurse -Force }
    $Stage = WorkspacePath ".local/wasm-source-stage-$Revision"
    if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
    New-Item -ItemType Directory -Path $Stage -Force | Out-Null
    Expand-Archive -LiteralPath $SourceArchive -DestinationPath $Stage -Force
    $Candidate = Get-ChildItem -LiteralPath $Stage -Directory |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'Dockerfile') -PathType Leaf } |
        Select-Object -First 1
    if (-not $Candidate) { throw 'Unable to locate the pinned FFmpeg source tree in the Release archive.' }
    Move-Item -LiteralPath $Candidate.FullName -Destination $Source
    Remove-Item -LiteralPath $Stage -Recurse -Force
}

if (Test-Path -LiteralPath $Artifacts) { Remove-Item -LiteralPath $Artifacts -Recurse -Force }
New-Item -ItemType Directory -Path $Artifacts -Force | Out-Null
New-Item -ItemType Directory -Path $Output -Force | Out-Null

$SourceForDocker = ContainerPath $Source
$ArtifactsForDocker = ContainerPath $Artifacts
$BuildCache = WorkspacePath ".local/build-cache/ffmpeg-buildx-$Revision"
$BuildCacheNext = WorkspacePath ".local/build-cache/ffmpeg-buildx-$Revision-next"
if (Test-Path -LiteralPath $BuildCacheNext) { Remove-Item -LiteralPath $BuildCacheNext -Recurse -Force }
New-Item -ItemType Directory -Path (Split-Path -Parent $BuildCache) -Force | Out-Null
$BuildArgs = @(
    'buildx','build',
    '--target','exportor',
    '--progress','plain',
    '--output',"type=local,dest=$ArtifactsForDocker",
    '--cache-to',"type=local,dest=$(ContainerPath $BuildCacheNext),mode=max",
    '--build-arg','FFMPEG_MT=yes',
    '--build-arg',"MAKE_JOBS=$Jobs",
    '--build-arg','EXTRA_CFLAGS=-O3 -msimd128'
)
if (Test-Path -LiteralPath $BuildCache) {
    $BuildArgs += @('--cache-from',"type=local,src=$(ContainerPath $BuildCache)")
}
$BuildArgs += $SourceForDocker
Invoke-Docker $BuildArgs
if (Test-Path -LiteralPath $BuildCache) { Remove-Item -LiteralPath $BuildCache -Recurse -Force }
if (Test-Path -LiteralPath $BuildCacheNext) { Move-Item -LiteralPath $BuildCacheNext -Destination $BuildCache }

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
) { throw 'Cache SHA-256 must be a lowercase hexadecimal digest.' }
if ($SourceSha256 -notmatch '^[0-9a-f]{64}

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
function Test-ArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $CacheSha256
}
function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/wasm-release-cache-$Revision"
    $Archive = Join-Path $CacheRoot $CacheAsset
    $Extracted = Join-Path $CacheRoot 'runtime'
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null

    if ((Test-Path -LiteralPath $Archive) -and -not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }

    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
        $Downloaded = $false
        $Gh = Get-Command gh -ErrorAction SilentlyContinue
        if ($Gh) {
            & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $CacheAsset --dir $CacheRoot --clobber 2>$null | Out-Null
            $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
        }

        if (-not $Downloaded) {
            $Token = $env:GH_TOKEN
            if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $Headers = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/vnd.github+json'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                    $Asset = @($Release.assets) | Where-Object { $_.name -eq $CacheAsset } | Select-Object -First 1
                    if ($Asset) {
                        $DownloadHeaders = @{
                            Authorization = "Bearer $Token"
                            Accept = 'application/octet-stream'
                            'X-GitHub-Api-Version' = '2022-11-28'
                        }
                        Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                        $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                    }
                }
                catch {
                    Write-Host "Release cache API download failed: $($_.Exception.Message)"
                }
            }
        }

        if (-not $Downloaded) {
            try {
                $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$CacheAsset"
                Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
                $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
            }
            catch {
                Write-Host "Release cache is unavailable without repository authentication."
            }
        }

        if (-not $Downloaded) { return $false }
    }

    if (-not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg browser runtime cache failed SHA-256 verification.'
    }

    if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
    New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extracted $Name) -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
    }
    $Manifest = Get-Content -LiteralPath (Join-Path $Extracted 'build.json') -Raw | ConvertFrom-Json
    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        throw 'Cached runtime metadata does not match the requested FFmpeg build.'
    }
    if ((Get-Item -LiteralPath (Join-Path $Extracted 'ffmpeg-core.wasm')).Length -lt 1000000) {
        throw 'Cached FFmpeg WebAssembly file is unexpectedly small.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Extracted $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
    Write-Host "Restored FFmpeg browser runtime from Release cache $CacheTag/$CacheAsset."
    return $true
}

if (-not $Rebuild -and (Restore-CachedRuntime)) {
    Write-Output (WorkspacePath $OutputPath)
    return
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
) { throw 'Source SHA-256 must be a lowercase hexadecimal digest.' }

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
function Test-ArchiveDigest([string]$Archive) {
    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -eq $CacheSha256
}
function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/wasm-release-cache-$Revision"
    $Archive = Join-Path $CacheRoot $CacheAsset
    $Extracted = Join-Path $CacheRoot 'runtime'
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null

    if ((Test-Path -LiteralPath $Archive) -and -not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force
    }

    if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
        $Downloaded = $false
        $Gh = Get-Command gh -ErrorAction SilentlyContinue
        if ($Gh) {
            & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $CacheAsset --dir $CacheRoot --clobber 2>$null | Out-Null
            $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Archive -PathType Leaf)
        }

        if (-not $Downloaded) {
            $Token = $env:GH_TOKEN
            if ([string]::IsNullOrWhiteSpace($Token)) { $Token = $env:GITHUB_TOKEN }
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $Headers = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/vnd.github+json'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                    $Asset = @($Release.assets) | Where-Object { $_.name -eq $CacheAsset } | Select-Object -First 1
                    if ($Asset) {
                        $DownloadHeaders = @{
                            Authorization = "Bearer $Token"
                            Accept = 'application/octet-stream'
                            'X-GitHub-Api-Version' = '2022-11-28'
                        }
                        Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Archive | Out-Null
                        $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
                    }
                }
                catch {
                    Write-Host "Release cache API download failed: $($_.Exception.Message)"
                }
            }
        }

        if (-not $Downloaded) {
            try {
                $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$CacheAsset"
                Invoke-WebRequest -Uri $BrowserUrl -OutFile $Archive | Out-Null
                $Downloaded = Test-Path -LiteralPath $Archive -PathType Leaf
            }
            catch {
                Write-Host "Release cache is unavailable without repository authentication."
            }
        }

        if (-not $Downloaded) { return $false }
    }

    if (-not (Test-ArchiveDigest $Archive)) {
        Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
        throw 'Downloaded FFmpeg browser runtime cache failed SHA-256 verification.'
    }

    if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
    New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extracted $Name) -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
    }
    $Manifest = Get-Content -LiteralPath (Join-Path $Extracted 'build.json') -Raw | ConvertFrom-Json
    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        throw 'Cached runtime metadata does not match the requested FFmpeg build.'
    }
    if ((Get-Item -LiteralPath (Join-Path $Extracted 'ffmpeg-core.wasm')).Length -lt 1000000) {
        throw 'Cached FFmpeg WebAssembly file is unexpectedly small.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Extracted $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }
    Write-Host "Restored FFmpeg browser runtime from Release cache $CacheTag/$CacheAsset."
    return $true
}

if (-not $Rebuild -and (Restore-CachedRuntime)) {
    Write-Output (WorkspacePath $OutputPath)
    return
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
