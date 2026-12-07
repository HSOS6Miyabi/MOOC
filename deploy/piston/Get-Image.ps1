param(
    [string]$Repository = 'HSOS6Miyabi/MOOC',
    [string]$ReleaseTag = 'build-cache-piston-java21-v1',
    [string]$ImageAsset = 'smartcourse-piston-java21-linux-amd64-v1.tar.zst',
    [string]$ImageSha256 = 'a1a40906d22fbb6b336a95df6f461b39c1e1b56013c2c34160465552a0cfb156',
    [string]$SourceAsset = 'smartcourse-piston-java21-source-v1.zip',
    [string]$SourceSha256 = 'c2f5da8a1aef061aec9dc4bd7d83997594363cb60b20a492bd076bc2375bc788',
    [string]$ImageName = 'smartcourse-piston:local',
    [string]$Distribution = 'Ubuntu2',
    [switch]$Rebuild
)
$ErrorActionPreference = 'Stop'

foreach ($Digest in @($ImageSha256,$SourceSha256)) {
    if ($Digest -notmatch '^[0-9a-f]{64}$') {
        throw 'Release asset SHA-256 values must be lowercase hexadecimal digests.'
    }
}

$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$CacheRoot = [IO.Path]::GetFullPath((Join-Path $ProjectRoot ".local/build-cache/piston/$ReleaseTag"))
$ReleaseMarker = Join-Path $CacheRoot 'verified-release-image.json'
$ReleaseImageName = "smartcourse-piston:release-base-$($ImageSha256.Substring(0,16))"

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

function Get-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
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
        & $Gh.Source release download $ReleaseTag --repo $Repository --pattern $Name --dir (Split-Path -Parent $Destination) --clobber 2>$null | Out-Null
        $Downloaded = $LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Destination -PathType Leaf)
    }

    if (-not $Downloaded) {
        $Token = Resolve-GitHubToken
        if (-not [string]::IsNullOrWhiteSpace($Token)) {
            try {
                $Headers = @{
                    Authorization = "Bearer $Token"
                    Accept = 'application/vnd.github+json'
                    'X-GitHub-Api-Version' = '2022-11-28'
                }
                $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repository/releases/tags/$ReleaseTag" -Headers $Headers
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
                Write-Host "Release asset API download failed: $($_.Exception.Message)"
            }
        }
    }

    if (-not $Downloaded) {
        try {
            $BrowserUrl = "https://github.com/$Repository/releases/download/$ReleaseTag/$Name"
            Invoke-WebRequest -Uri $BrowserUrl -OutFile $Destination | Out-Null
            $Downloaded = Test-Path -LiteralPath $Destination -PathType Leaf
        }
        catch {
            Write-Host 'Release asset is unavailable without repository authentication.'
        }
    }

    if (-not $Downloaded) {
        throw "Unable to download Release asset $ReleaseTag/$Name."
    }

    $Actual = Get-Sha256 $Destination
    if ($Actual -ne $ExpectedSha256) {
        Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
        throw "Checksum mismatch for $Name. Expected $ExpectedSha256, received $Actual."
    }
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

function Get-ImageId([string]$Name = $ImageName) {
    if ($IsWindows) {
        $Value = & wsl.exe --distribution $Distribution --exec docker image inspect --format '{{.Id}}' $Name 2>$null
    }
    else {
        $Value = & docker image inspect --format '{{.Id}}' $Name 2>$null
    }
    if ($LASTEXITCODE -ne 0) { return '' }
    return (($Value -join [Environment]::NewLine).Trim())
}

function Test-Image {
    return -not [string]::IsNullOrWhiteSpace((Get-ImageId))
}

function Test-VerifiedReleaseImage {
    $ImageId = Get-ImageId $ReleaseImageName
    if ([string]::IsNullOrWhiteSpace($ImageId) -or -not (Test-Path -LiteralPath $ReleaseMarker -PathType Leaf)) {
        return $false
    }
    try {
        $Marker = Get-Content -LiteralPath $ReleaseMarker -Raw | ConvertFrom-Json
        return [string]$Marker.release_tag -eq $ReleaseTag -and
            [string]$Marker.asset -eq $ImageAsset -and
            [string]$Marker.sha256 -eq $ImageSha256 -and
            [string]$Marker.image_name -eq $ReleaseImageName -and
            [string]$Marker.image_id -eq $ImageId
    }
    catch {
        return $false
    }
}

function Write-ReleaseImageMarker {
    $ImageId = Get-ImageId $ReleaseImageName
    if ([string]::IsNullOrWhiteSpace($ImageId)) {
        throw 'Unable to read the restored Piston image ID.'
    }
    New-Item -ItemType Directory -Path $CacheRoot -Force | Out-Null
    [ordered]@{
        release_tag = $ReleaseTag
        asset = $ImageAsset
        sha256 = $ImageSha256
        image_name = $ReleaseImageName
        image_id = $ImageId
    } | ConvertTo-Json | Set-Content -LiteralPath $ReleaseMarker -Encoding utf8
}

function Restore-Image {
    if (Test-VerifiedReleaseImage) {
        return
    }

    $Archive = Join-Path $CacheRoot $ImageAsset
    Download-ReleaseAsset -Name $ImageAsset -ExpectedSha256 $ImageSha256 -Destination $Archive

    if ($IsWindows) {
        $LinuxArchive = & wsl.exe --distribution $Distribution --exec wslpath -a $Archive
        if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve the Piston cache path in WSL.' }
        & wsl.exe --distribution $Distribution --exec bash -lc 'zstd -d -c "$1" | docker load' _ (($LinuxArchive -join '').Trim())
    }
    else {
        $Zstd = Get-Command zstd -ErrorAction SilentlyContinue
        if (-not $Zstd) { throw 'zstd is required to restore the Piston image cache.' }
        & bash -lc 'zstd -d -c "$1" | docker load' _ $Archive
    }

    $LoadExitCode = $LASTEXITCODE
    $ImagePresent = -not [string]::IsNullOrWhiteSpace((Get-ImageId 'smartcourse-piston:local'))
    if ($LoadExitCode -ne 0 -or -not $ImagePresent) {
        throw "Unable to restore the Piston Java 21 image from the Release cache. docker load exit code: $LoadExitCode; image present: $ImagePresent."
    }

    Invoke-Docker @('tag','smartcourse-piston:local',$ReleaseImageName)
    Write-ReleaseImageMarker
    if (-not (Test-VerifiedReleaseImage)) {
        throw 'The restored Piston image identity does not match the pinned Release asset.'
    }

}

function Build-ImageFromCachedSource {
    $Archive = Join-Path $CacheRoot $SourceAsset
    Download-ReleaseAsset -Name $SourceAsset -ExpectedSha256 $SourceSha256 -Destination $Archive

    $SourceRoot = Join-Path $CacheRoot 'source'
    if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot 'deploy/piston/Dockerfile') -PathType Leaf)) {
        if (Test-Path -LiteralPath $SourceRoot) { Remove-Item -LiteralPath $SourceRoot -Recurse -Force }
        New-Item -ItemType Directory -Path $SourceRoot -Force | Out-Null
        Expand-Archive -LiteralPath $Archive -DestinationPath $SourceRoot -Force
    }

    if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot 'deploy/piston/Dockerfile') -PathType Leaf)) {
        throw 'The cached Piston source archive is incomplete.'
    }

    $BuildCache = Join-Path $ProjectRoot '.local/build-cache/piston-buildx-v1'
    $BuildCacheNext = Join-Path $ProjectRoot '.local/build-cache/piston-buildx-v1-next'
    if (Test-Path -LiteralPath $BuildCacheNext) { Remove-Item -LiteralPath $BuildCacheNext -Recurse -Force }
    New-Item -ItemType Directory -Path (Split-Path -Parent $BuildCache) -Force | Out-Null

    if ($IsWindows) {
        $SourceForDocker = (& wsl.exe --distribution $Distribution --exec wslpath -a $SourceRoot) -join ''
        $CacheForDocker = (& wsl.exe --distribution $Distribution --exec wslpath -a $BuildCache) -join ''
        $CacheNextForDocker = (& wsl.exe --distribution $Distribution --exec wslpath -a $BuildCacheNext) -join ''
    }
    else {
        $SourceForDocker = $SourceRoot
        $CacheForDocker = $BuildCache
        $CacheNextForDocker = $BuildCacheNext
    }

    $Args = @(
        'buildx','build',
        '--file',"$SourceForDocker/deploy/piston/Dockerfile",
        '--tag',$ImageName,
        '--load',
        '--cache-to',"type=local,dest=$CacheNextForDocker,mode=max"
    )
    if (Test-Path -LiteralPath $BuildCache) {
        $Args += @('--cache-from',"type=local,src=$CacheForDocker")
    }
    $Args += $SourceForDocker

    Invoke-Docker $Args

    if (Test-Path -LiteralPath $BuildCache) { Remove-Item -LiteralPath $BuildCache -Recurse -Force }
    if (Test-Path -LiteralPath $BuildCacheNext) { Move-Item -LiteralPath $BuildCacheNext -Destination $BuildCache }

    if (-not (Test-Image)) {
        throw 'The rebuilt Piston Java 21 image is unavailable after Docker build.'
    }
    Remove-Item -LiteralPath $ReleaseMarker -Force -ErrorAction SilentlyContinue

    Write-Output $ImageName
}

function Build-RuntimeOverlay([string]$BaseImage) {
    $RootForDocker = $ProjectRoot
    if ($IsWindows) {
        $RootForDocker = (& wsl.exe --distribution $Distribution --exec wslpath -a $ProjectRoot) -join ''
        if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve the project path in WSL.' }
    }
    Invoke-Docker @('build','--pull=false','--file',"$RootForDocker/deploy/piston/Dockerfile.cached",
        '--build-arg',"BASE_IMAGE=$BaseImage",'--tag',$ImageName,$RootForDocker)
    if (-not (Test-Image)) {
        throw 'The Java runtime image with the current package is unavailable.'
    }
}

if ($Rebuild) {
    Build-ImageFromCachedSource | Out-Null
    Build-RuntimeOverlay $ImageName
}
else {
    Restore-Image
    Build-RuntimeOverlay $ReleaseImageName
}
Write-Output $ImageName
