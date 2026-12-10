$ErrorActionPreference = 'Stop'

$artifactDirectory = Join-Path (Split-Path -Parent $PSScriptRoot) '.local/remote-media-node'
if (-not (Test-Path -LiteralPath $artifactDirectory)) {
    New-Item -ItemType Directory -Path $artifactDirectory | Out-Null
}
$fixturePath = Join-Path $artifactDirectory 'cancel-input-360p.mp4'
$reportPath = Join-Path $artifactDirectory 'cancel-fixture-360p.json'
if (Test-Path -LiteralPath $fixturePath) {
    throw "Refusing to overwrite existing cancellation fixture: $fixturePath"
}
if (Test-Path -LiteralPath $reportPath) {
    throw "Refusing to overwrite existing cancellation fixture report: $reportPath"
}

$ffmpegCommand = Get-Command -Name 'ffmpeg' -ErrorAction Stop
$ffprobeCommand = Get-Command -Name 'ffprobe' -ErrorAction Stop
$ffmpegArgs = @(
    '-hide_banner', '-loglevel', 'fatal', '-xerror', '-nostdin', '-n',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000',
    '-t', '10', '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'mpeg4', '-b:v', '512k', '-maxrate', '512k', '-bufsize', '1M', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '24k', '-shortest', '-movflags', '+faststart',
    $fixturePath
)
& $ffmpegCommand.Source @ffmpegArgs
if ($LASTEXITCODE -ne 0) {
    throw "FFmpeg cancellation fixture generation failed with exit code $LASTEXITCODE."
}

$probeArgs = @(
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration',
    '-of', 'json',
    $fixturePath
)
$probeText = & $ffprobeCommand.Source @probeArgs
if ($LASTEXITCODE -ne 0) {
    throw "FFprobe cancellation fixture inspection failed with exit code $LASTEXITCODE."
}
$probe = ($probeText -join [Environment]::NewLine) | ConvertFrom-Json
$video = $probe.streams | Where-Object { $_.codec_type -eq 'video' } | Select-Object -First 1
$audio = $probe.streams | Where-Object { $_.codec_type -eq 'audio' } | Select-Object -First 1
$duration = [double]$probe.format.duration
$size = (Get-Item -LiteralPath $fixturePath).Length
if ($video.width -ne 640 -or $video.height -ne 360 -or $video.avg_frame_rate -ne '30/1') {
    throw 'The cancellation fixture does not match the requested video dimensions or frame rate.'
}
if ($audio.codec_name -ne 'aac' -or [Math]::Abs($duration - 10.0) -gt 0.5) {
    throw 'The cancellation fixture does not contain the expected AAC audio or duration.'
}
if ($size -gt 1MB) {
    throw 'The cancellation fixture exceeds the isolated encoder upload limit.'
}

$report = [ordered]@{
    fixture = $fixturePath
    bytes = $size
    duration_seconds = $duration
    video = $video
    audio = $audio
}
$report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $reportPath -Encoding utf8
