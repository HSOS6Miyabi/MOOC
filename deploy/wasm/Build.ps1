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
if ($CacheSha256 -notmatch '^[0-9a-f]{64}$') { throw 'Cache SHA-256 must be a lowercase hexadecimal digest.' }
if ($SourceSha256 -notmatch '^[0-9a-f]{64}$') { throw 'Source SHA-256 must be a lowercase hexadecimal digest.' }

$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))

function WorkspacePath([string]$Value) {
    $Resolved = [IO.Path]::GetFullPath($Value, $ProjectRoot)
    if (-not $Resolved.StartsWith($ProjectRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Build paths must stay inside the project workspace.'
    }
    return $Resolved
}

function ContainerPath([string]$Value) {
    if (-not $IsWindows) { return $Value }
    $Converted = & wsl.exe --distribution $Distribution --exec wslpath -a $Value
    if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve the WSL path.' }
    return ($Converted -join '').Trim()
}

function Invoke-Docker([string[]]$Arguments) {
    if ($IsWindows) {
        & wsl.exe --distribution $Distribution --exec docker @Arguments
    }
    else {
        & docker @Arguments
    }
    if ($LASTEXITCODE -ne 0) {
        throw "Docker command failed with exit code $LASTEXITCODE."
    }
}

function Get-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Resolve-GitHubToken {
    foreach ($Name in @('SMARTCOURSE_GITHUB_TOKEN','GH_TOKEN','GITHUB_TOKEN')) {
        $Value = [Environment]::GetEnvironmentVariable($Name)
        if (-not [string]::IsNullOrWhiteSpace($Value)) { return $Value.Trim() }
    }
    $Gh = Get-Command gh -ErrorAction SilentlyContinue
    if ($Gh) {
        $Token = & $Gh.Source auth token 2>$null
        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace(($Token -join ''))) {
            return (($Token -join '').Trim())
        }
    }
    return ''
}

function Download-ReleaseAsset(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$ExpectedSha256,
    [Parameter(Mandatory)][string]$Destination
) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $Destination) -Force | Out-Null

    if (Test-Path -LiteralPath $Destination -PathType Leaf) {
        if ((Get-Sha256 $Destination) -eq $ExpectedSha256) { return }
        Remove-Item -LiteralPath $Destination -Force
    }

    $Downloaded = $false
    $Gh = Get-Command gh -ErrorAction SilentlyContinue
    if ($Gh) {
        & $Gh.Source release download $CacheTag --repo $CacheRepository --pattern $Name --dir (Split-Path -Parent $Destination) --clobber 2>$null | Out-Null
        $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Destination -PathType Leaf)
    }

    if (-not $Downloaded) {
        $Token = Resolve-GitHubToken
        if (-not [string]::IsNullOrWhiteSpace($Token)) {
            $Headers = @{
                Authorization = "Bearer $Token"
                Accept = 'application/vnd.github+json'
                'X-GitHub-Api-Version' = '2022-11-28'
            }
            try {
                $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$CacheRepository/releases/tags/$CacheTag" -Headers $Headers
                $Asset = @($Release.assets | Where-Object { $_.name -eq $Name }) | Select-Object -First 1
                if ($Asset) {
                    $DownloadHeaders = @{
                        Authorization = "Bearer $Token"
                        Accept = 'application/octet-stream'
                        'X-GitHub-Api-Version' = '2022-11-28'
                    }
                    Invoke-WebRequest -Uri $Asset.url -Headers $DownloadHeaders -OutFile $Destination | Out-Null
                    $Downloaded = Test-Path -LiteralPath $Destination -PathType Leaf
                }
            }
            catch {
                Write-Host "Release cache API download failed: $($_.Exception.Message)"
            }
        }
    }

    if (-not $Downloaded) {
        try {
            $BrowserUrl = "https://github.com/$CacheRepository/releases/download/$CacheTag/$Name"
            Invoke-WebRequest -Uri $BrowserUrl -OutFile $Destination | Out-Null
            $Downloaded = Test-Path -LiteralPath $Destination -PathType Leaf
        }
        catch {
            Write-Host "Release cache is unavailable without repository authentication."
        }
    }

    if (-not $Downloaded) {
        throw "Unable to download Release asset $CacheTag/$Name."
    }

    $Actual = Get-Sha256 $Destination
    if ($Actual -ne $ExpectedSha256) {
        Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
        throw "Checksum mismatch for $Name. Expected $ExpectedSha256, received $Actual."
    }
}

function Test-Runtime([string]$Root) {
    $ManifestPath = Join-Path $Root 'build.json'
    $JsPath = Join-Path $Root 'ffmpeg-core.js'
    $WasmPath = Join-Path $Root 'ffmpeg-core.wasm'
    $WorkerPath = Join-Path $Root 'ffmpeg-core.worker.js'

    foreach ($Path in @($ManifestPath,$JsPath,$WasmPath)) {
        if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    }
    if (Test-Path -LiteralPath $WorkerPath) { return $false }

    try {
        $Manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
    }
    catch {
        return $false
    }

    if (
        [string]$Manifest.revision -ne $Revision -or
        [string]$Manifest.runtime -ne 'core-mt' -or
        [string]$Manifest.emscripten -ne '6.0.10' -or
        [string]$Manifest.ffmpeg -ne '9.0.2' -or
        [string]$Manifest.libvpx -ne '1.17.0' -or
        [bool]$Manifest.worker_file
    ) {
        return $false
    }

    if ((Get-Item -LiteralPath $WasmPath).Length -lt 1000000) { return $false }

    $Js = Get-Content -LiteralPath $JsPath -Raw
    return $Js.Contains('mainScriptUrlOrBlob') -and
        $Js.Contains('var pthreadPoolSize=64') -and
        -not $Js.Contains('ffmpeg-core.worker.js')
}

function Restore-CachedRuntime {
    $CacheRoot = WorkspacePath ".local/build-cache/ffmpeg/$CacheTag"
    $Archive = Join-Path $CacheRoot $CacheAsset
    Download-ReleaseAsset -Name $CacheAsset -ExpectedSha256 $CacheSha256 -Destination $Archive

    $Extracted = Join-Path $CacheRoot 'runtime'
    if (-not (Test-Runtime $Extracted)) {
        if (Test-Path -LiteralPath $Extracted) { Remove-Item -LiteralPath $Extracted -Recurse -Force }
        New-Item -ItemType Directory -Path $Extracted -Force | Out-Null
        Expand-Archive -LiteralPath $Archive -DestinationPath $Extracted -Force

        $Nested = Join-Path $Extracted 'ffmpeg-core-mt'
        if ((Test-Path -LiteralPath $Nested -PathType Container) -and (Test-Runtime $Nested)) {
            $NestedRoot = $Nested
            $FlatRoot = Join-Path $CacheRoot 'runtime-flat'
            if (Test-Path -LiteralPath $FlatRoot) { Remove-Item -LiteralPath $FlatRoot -Recurse -Force }
            New-Item -ItemType Directory -Path $FlatRoot -Force | Out-Null
            foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
                Copy-Item -LiteralPath (Join-Path $NestedRoot $Name) -Destination (Join-Path $FlatRoot $Name) -Force
            }
            Remove-Item -LiteralPath $Extracted -Recurse -Force
            Move-Item -LiteralPath $FlatRoot -Destination $Extracted
        }
    }

    if (-not (Test-Runtime $Extracted)) {
        throw 'The cached browser runtime failed validation.'
    }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        $SourceFile = Join-Path $Extracted $Name
        if (-not (Test-Path -LiteralPath $SourceFile -PathType Leaf)) {
            throw "Cached runtime is missing $Name."
        }
        Copy-Item -LiteralPath $SourceFile -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }

    if (-not (Test-Runtime $Output)) {
        throw 'The restored browser runtime failed validation.'
    }

    Write-Output $Output
}

function Build-FromCachedSource {
    $CacheRoot = WorkspacePath ".local/build-cache/ffmpeg/$CacheTag"
    $SourceArchive = Join-Path $CacheRoot $SourceAsset
    Download-ReleaseAsset -Name $SourceAsset -ExpectedSha256 $SourceSha256 -Destination $SourceArchive

    $Source = WorkspacePath ".local/wasm-source-$Revision"
    if (-not (Test-Path -LiteralPath (Join-Path $Source 'Dockerfile') -PathType Leaf)) {
        if (Test-Path -LiteralPath $Source) { Remove-Item -LiteralPath $Source -Recurse -Force }
        $Stage = WorkspacePath ".local/wasm-source-stage-$Revision"
        if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
        New-Item -ItemType Directory -Path $Stage -Force | Out-Null
        Expand-Archive -LiteralPath $SourceArchive -DestinationPath $Stage -Force

        $Candidate = Get-ChildItem -LiteralPath $Stage -Directory |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'Dockerfile') -PathType Leaf } |
            Select-Object -First 1
        if (-not $Candidate) {
            throw 'Unable to locate the pinned FFmpeg source tree in the Release archive.'
        }
        Move-Item -LiteralPath $Candidate.FullName -Destination $Source
        Remove-Item -LiteralPath $Stage -Recurse -Force
    }

    $Artifacts = WorkspacePath ".local/wasm-output-$Revision"
    if (Test-Path -LiteralPath $Artifacts) { Remove-Item -LiteralPath $Artifacts -Recurse -Force }
    New-Item -ItemType Directory -Path $Artifacts -Force | Out-Null

    $BuildCache = WorkspacePath ".local/build-cache/ffmpeg-buildx-$Revision"
    $BuildCacheNext = WorkspacePath ".local/build-cache/ffmpeg-buildx-$Revision-next"
    if (Test-Path -LiteralPath $BuildCacheNext) { Remove-Item -LiteralPath $BuildCacheNext -Recurse -Force }
    New-Item -ItemType Directory -Path (Split-Path -Parent $BuildCache) -Force | Out-Null

    $BuildArgs = @(
        'buildx','build',
        '--target','exportor',
        '--progress','plain',
        '--output',"type=local,dest=$(ContainerPath $Artifacts)",
        '--cache-to',"type=local,dest=$(ContainerPath $BuildCacheNext),mode=max",
        '--build-arg','FFMPEG_MT=yes',
        '--build-arg',"MAKE_JOBS=$Jobs",
        '--build-arg','EXTRA_CFLAGS=-O3 -msimd128'
    )
    if (Test-Path -LiteralPath $BuildCache) {
        $BuildArgs += @('--cache-from',"type=local,src=$(ContainerPath $BuildCache)")
    }
    $BuildArgs += (ContainerPath $Source)

    Invoke-Docker $BuildArgs

    if (Test-Path -LiteralPath $BuildCache) { Remove-Item -LiteralPath $BuildCache -Recurse -Force }
    if (Test-Path -LiteralPath $BuildCacheNext) { Move-Item -LiteralPath $BuildCacheNext -Destination $BuildCache }

    $Runtime = @(
        (Join-Path $Artifacts 'dist/esm'),
        (Join-Path $Artifacts 'esm')
    ) | Where-Object {
        Test-Path -LiteralPath (Join-Path $_ 'ffmpeg-core.wasm') -PathType Leaf
    } | Select-Object -First 1

    if (-not $Runtime) {
        $Wasm = Get-ChildItem -LiteralPath $Artifacts -Recurse -Filter 'ffmpeg-core.wasm' -File |
            Where-Object { $_.DirectoryName -match '[\\/]esm$' } |
            Select-Object -First 1
        if ($Wasm) { $Runtime = $Wasm.DirectoryName }
    }
    if (-not $Runtime) { throw 'The source build did not export an ESM runtime.' }

    $Output = WorkspacePath $OutputPath
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm')) {
        $File = Join-Path $Runtime $Name
        if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { throw "Missing build artifact: $Name" }
        Copy-Item -LiteralPath $File -Destination (Join-Path $Output $Name) -Force
    }

    $License = Join-Path $Source 'LICENSE'
    if (Test-Path -LiteralPath $License -PathType Leaf) {
        Copy-Item -LiteralPath $License -Destination (Join-Path $Output 'LICENSE.ffmpeg-wasm') -Force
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
        source_asset = $SourceAsset
        source_sha256 = $SourceSha256
        extra_cflags = '-O3 -msimd128'
    }
    [IO.File]::WriteAllText(
        (Join-Path $Output 'build.json'),
        ($Manifest | ConvertTo-Json) + [Environment]::NewLine,
        [Text.UTF8Encoding]::new($false)
    )

    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) { Remove-Item -LiteralPath $LegacyWorker -Force }

    if (-not (Test-Runtime $Output)) {
        throw 'The source-built browser runtime failed validation.'
    }

    Write-Output $Output
}

if ($Rebuild) {
    Build-FromCachedSource
}
else {
    Restore-CachedRuntime
}
