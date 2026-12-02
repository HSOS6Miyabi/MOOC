param(
    [string]$Repository = 'HSOS6Miyabi/MOOC',
    [string]$ReleaseTag = 'cache-ffmpeg-wasm-4519c1d3',
    [string]$AssetName = 'smartcourse-ffmpeg-core-mt-4519c1d3.zip',
    [string]$OutputPath = 'frontend/vendor/ffmpeg-core-mt',
    [switch]$AllowBuildFallback,
    [int]$Jobs = 4
)
$ErrorActionPreference = 'Stop'

$ExpectedRevision = '4519c1d31cebb89b683073306e6deb317e466595'
$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$Output = [IO.Path]::GetFullPath($OutputPath, $ProjectRoot)
$CacheRoot = [IO.Path]::GetFullPath((Join-Path $ProjectRoot ".local/build-cache/ffmpeg/$ReleaseTag"))

function Test-Runtime([string]$Root) {
    $ManifestPath = Join-Path $Root 'build.json'
    $JsPath = Join-Path $Root 'ffmpeg-core.js'
    $WasmPath = Join-Path $Root 'ffmpeg-core.wasm'
    if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf) -or
        -not (Test-Path -LiteralPath $JsPath -PathType Leaf) -or
        -not (Test-Path -LiteralPath $WasmPath -PathType Leaf)) {
        return $false
    }
    try {
        $Manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
        if (
            [string]$Manifest.revision -ne $ExpectedRevision -or
            [string]$Manifest.runtime -ne 'core-mt' -or
            [string]$Manifest.emscripten -ne '6.0.10' -or
            [string]$Manifest.ffmpeg -ne '9.0.2' -or
            [string]$Manifest.libvpx -ne '1.17.0' -or
            [bool]$Manifest.worker_file
        ) {
            return $false
        }
        if ((Get-Item -LiteralPath $WasmPath).Length -lt 1000000) {
            return $false
        }
        $Js = Get-Content -LiteralPath $JsPath -Raw
        return $Js.Contains('mainScriptUrlOrBlob') -and
            $Js.Contains('var pthreadPoolSize=64') -and
            -not $Js.Contains('ffmpeg-core.worker.js')
    }
    catch {
        return $false
    }
}

function Restore-Archive([string]$ArchivePath) {
    $ChecksumPath = "$ArchivePath.sha256"
    if (-not (Test-Path -LiteralPath $ChecksumPath -PathType Leaf)) {
        throw "Missing runtime checksum: $ChecksumPath"
    }
    $Expected = ((Get-Content -LiteralPath $ChecksumPath -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
    $Actual = (Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Actual -ne $Expected) {
        throw "Browser runtime checksum mismatch. Expected $Expected, got $Actual."
    }
    $Stage = Join-Path $CacheRoot 'expanded'
    if (Test-Path -LiteralPath $Stage) {
        Remove-Item -LiteralPath $Stage -Recurse -Force
    }
    Expand-Archive -LiteralPath $ArchivePath -DestinationPath $Stage -Force
    $Runtime = Join-Path $Stage 'ffmpeg-core-mt'
    if (-not (Test-Runtime $Runtime)) {
        throw 'Downloaded browser runtime failed validation.'
    }
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
        Copy-Item -LiteralPath (Join-Path $Runtime $Name) -Destination (Join-Path $Output $Name) -Force
    }
    $LegacyWorker = Join-Path $Output 'ffmpeg-core.worker.js'
    if (Test-Path -LiteralPath $LegacyWorker) {
        Remove-Item -LiteralPath $LegacyWorker -Force
    }
}

if (Test-Runtime $Output) {
    Write-Output $Output
    exit 0
}

New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null
$Archive = Join-Path $CacheRoot $AssetName
$Checksum = "$Archive.sha256"

if (-not (Test-Path -LiteralPath $Archive -PathType Leaf) -or -not (Test-Path -LiteralPath $Checksum -PathType Leaf)) {
    $Gh = Get-Command gh -ErrorAction SilentlyContinue
    if ($Gh) {
        & $Gh.Source release download $ReleaseTag --repo $Repository --pattern "$AssetName*" --dir $CacheRoot --clobber
        if ($LASTEXITCODE -ne 0) {
            Remove-Item -LiteralPath $Archive,$Checksum -Force -ErrorAction SilentlyContinue
        }
    }
}

if ((Test-Path -LiteralPath $Archive -PathType Leaf) -and (Test-Path -LiteralPath $Checksum -PathType Leaf)) {
    Restore-Archive $Archive
    if (Test-Runtime $Output) {
        Write-Output $Output
        exit 0
    }
}

if ($AllowBuildFallback) {
    & (Join-Path $PSScriptRoot 'Build.ps1') -Jobs $Jobs -Revision $ExpectedRevision -OutputPath $OutputPath
    if ($LASTEXITCODE -ne 0 -or -not (Test-Runtime $Output)) {
        throw 'Browser runtime source build did not produce a valid runtime.'
    }
    Write-Output $Output
    exit 0
}

throw "Browser FFmpeg runtime is unavailable. Restore Release $ReleaseTag or run deploy/wasm/Build.ps1."
