$ErrorActionPreference = 'Stop'

$artifactDirectory = Join-Path (Split-Path -Parent $PSScriptRoot) '.local/remote-media-node'
if (-not (Test-Path -LiteralPath $artifactDirectory)) {
    New-Item -ItemType Directory -Path $artifactDirectory | Out-Null
}
$fixturePath = Join-Path $artifactDirectory 'input.mp4'
$reportPath = Join-Path $artifactDirectory 'fixture.json'
if (Test-Path -LiteralPath $fixturePath) {
    throw "Refusing to overwrite existing fixture: $fixturePath"
}
if (Test-Path -LiteralPath $reportPath) {
    throw "Refusing to overwrite existing fixture report: $reportPath"
}

$ffmpegCommand = Get-Command -Name 'ffmpeg' -ErrorAction Stop
$ffprobeCommand = Get-Command -Name 'ffprobe' -ErrorAction Stop
$ffmpegArgs = @(
    '-hide_banner', '-loglevel', 'error', '-xerror', '-nostdin', '-n',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000',
    '-t', '2', '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-shortest', '-movflags', '+faststart',
    $fixturePath
)
& $ffmpegCommand.Source @ffmpegArgs
if ($LASTEXITCODE -ne 0) {
    throw "FFmpeg fixture generation failed with exit code $LASTEXITCODE."
}

$probeArgs = @(
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration',
    '-of', 'json',
    $fixturePath
)
$probeText = & $ffprobeCommand.Source @probeArgs
if ($LASTEXITCODE -ne 0) {
    throw "FFprobe fixture inspection failed with exit code $LASTEXITCODE."
}
$probe = ($probeText -join [Environment]::NewLine) | ConvertFrom-Json
$video = $probe.streams | Where-Object { $_.codec_type -eq 'video' } | Select-Object -First 1
$audio = $probe.streams | Where-Object { $_.codec_type -eq 'audio' } | Select-Object -First 1
$duration = [double]$probe.format.duration
if ($video.codec_name -ne 'mpeg4' -or $video.width -ne 320 -or $video.height -ne 180 -or $video.avg_frame_rate -ne '24/1') {
    throw 'The generated source video stream does not match the requested codec, dimensions, or frame rate.'
}
if ($audio.codec_name -ne 'aac' -or [Math]::Abs($duration - 2.0) -gt 0.25) {
    throw 'The generated source audio stream or duration does not match the requested fixture.'
}

$report = [ordered]@{
    fixture = $fixturePath
    bytes = (Get-Item -LiteralPath $fixturePath).Length
    duration_seconds = $duration
    video = $video
    audio = $audio
}
$report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $reportPath -Encoding utf8
