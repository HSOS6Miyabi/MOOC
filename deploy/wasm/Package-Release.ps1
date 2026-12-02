param(
    [string]$ReleaseTag = 'build-cache-ffmpeg-wasm-4519c1d',
    [string]$AssetName = 'ffmpeg-core-mt-4519c1d.zip',
    [string]$RuntimePath = 'frontend/vendor/ffmpeg-core-mt',
    [string]$OutputPath = '.local/runtime-release'
)
$ErrorActionPreference = 'Stop'

$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
& (Join-Path $PSScriptRoot 'Get-Runtime.ps1') -OutputPath $RuntimePath -ValidateOnly | Out-Null
$Runtime = [IO.Path]::GetFullPath($RuntimePath, $ProjectRoot)
$Output = [IO.Path]::GetFullPath($OutputPath, $ProjectRoot)
$Manifest = Get-Content -LiteralPath (Join-Path $Runtime 'build.json') -Raw | ConvertFrom-Json
if (
    [string]$Manifest.revision -ne '4519c1d31cebb89b683073306e6deb317e466595' -or
    [string]$Manifest.runtime -ne 'core-mt' -or
    [string]$Manifest.emscripten -ne '6.0.10' -or
    [string]$Manifest.ffmpeg -ne '9.0.2' -or
    [string]$Manifest.libvpx -ne '1.17.0' -or
    [bool]$Manifest.worker_file
) {
    throw 'Browser runtime metadata is not the verified FFmpeg 9 build.'
}

foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
    if (-not (Test-Path -LiteralPath (Join-Path $Runtime $Name) -PathType Leaf)) {
        throw "Missing browser runtime file: $Name"
    }
}

if (Test-Path -LiteralPath $Output) {
    Remove-Item -LiteralPath $Output -Recurse -Force
}
$BundleRoot = Join-Path $Output 'ffmpeg-core-mt'
New-Item -ItemType Directory -Path $BundleRoot -Force | Out-Null
foreach ($Name in @('ffmpeg-core.js','ffmpeg-core.wasm','build.json','LICENSE.ffmpeg-wasm')) {
    Copy-Item -LiteralPath (Join-Path $Runtime $Name) -Destination (Join-Path $BundleRoot $Name)
}

$Archive = Join-Path $Output $AssetName
Compress-Archive -Path $BundleRoot -DestinationPath $Archive -CompressionLevel Optimal
$Hash = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
"$Hash  $AssetName" | Set-Content -LiteralPath (Join-Path $Output 'SHA256SUMS.txt') -Encoding ascii
[ordered]@{
    release_tag = $ReleaseTag
    asset = $AssetName
    sha256 = $Hash
    revision = [string]$Manifest.revision
    ffmpeg = [string]$Manifest.ffmpeg
    emscripten = [string]$Manifest.emscripten
    libvpx = [string]$Manifest.libvpx
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Output 'release-manifest.json') -Encoding utf8
Write-Output $Archive
