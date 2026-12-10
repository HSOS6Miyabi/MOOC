param(
    [string]$RemoteHost = 'kenvix@172.29.32.17',
    [int]$SshPort = 30600,
    [string]$RemoteDirectory = '/home/kenvix/smartcourse-http-ci1040',
    [string]$ComposeProject = 'smartcourse-http-ci1040-worker-v3',
    [string]$ComposeFile = 'compose.worker.validation.v3.yaml',
    [string]$ApiContainer = 'smartcourse-http-ci1040-worker-v3-api',
    [string]$WorkerContainer = 'smartcourse-http-ci1040-worker-v3-media-worker',
    [string]$PostgresContainer = 'smartcourse-http-ci1040-worker-v3-postgres',
    [string]$ReportPath = 'tests/.local/remote-media-20261210/stop-signal-ci1040.json',
    [int]$GraceSeconds = 30
)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')
Set-Location -LiteralPath $root
$ssh = (Get-Command -Name 'ssh.exe' -ErrorAction Stop).Source
if (Test-Path -LiteralPath $ReportPath) {
    throw "Refusing to overwrite existing stop-signal report: $ReportPath"
}
if ($GraceSeconds -ne 30) {
    throw 'This validation requires a 30 second stop grace period.'
}

function Invoke-RemoteCommand {
    param([Parameter(Mandatory)][string]$Command)
    $lines = @(& $ssh -p $SshPort -o BatchMode=yes $RemoteHost $Command)
    $nativeExitCode = $LASTEXITCODE
    [pscustomobject]@{
        ExitCode = $nativeExitCode
        Output = ($lines -join [Environment]::NewLine).Trim()
    }
}

$composePrefix = "cd $RemoteDirectory && docker compose --env-file .env.http.validation -f $ComposeFile -f compose.remote-encoder.gpu.yaml -f compose.remote-encoder.host-libs.yaml --project-name $ComposeProject"
$start = Invoke-RemoteCommand -Command "$composePrefix up -d postgres storage-init api"
if ($start.ExitCode -ne 0) {
    throw "Isolated PostgreSQL and API startup failed: $($start.Output)"
}

$apiHealthy = $false
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    $health = Invoke-RemoteCommand -Command "docker inspect --format `"{{.State.Health.Status}}`" $ApiContainer"
    if ($health.ExitCode -eq 0 -and $health.Output -eq 'healthy') {
        $apiHealthy = $true
        break
    }
    Start-Sleep -Seconds 1
}
if (-not $apiHealthy) {
    throw 'Isolated API did not become healthy within 60 seconds.'
}

$startWorker = Invoke-RemoteCommand -Command "docker start $WorkerContainer"
if ($startWorker.ExitCode -ne 0) {
    throw "Isolated media-worker startup failed: $($startWorker.Output)"
}
Start-Sleep -Seconds 3
$workerStatus = Invoke-RemoteCommand -Command "docker inspect --format `"{{.State.Status}}`" $WorkerContainer"
if ($workerStatus.ExitCode -ne 0 -or $workerStatus.Output -ne 'running') {
    throw "Isolated media-worker did not remain running: $($workerStatus.Output)"
}

function Stop-WithInterrupt {
    param([Parameter(Mandatory)][string]$ContainerName)
    $watch = [System.Diagnostics.Stopwatch]::StartNew()
    $stopResult = Invoke-RemoteCommand -Command "docker stop --signal SIGINT --time $GraceSeconds $ContainerName"
    $watch.Stop()
    $inspectResult = Invoke-RemoteCommand -Command "docker inspect --format `"{{.State.Status}}|{{.State.ExitCode}}|{{.State.FinishedAt}}`" $ContainerName"
    $parts = $inspectResult.Output -split '\|', 3
    [pscustomobject]@{
        Container = $ContainerName
        StopCommandExitCode = $stopResult.ExitCode
        StopCommandOutput = $stopResult.Output
        ElapsedSeconds = [Math]::Round($watch.Elapsed.TotalSeconds, 3)
        State = if ($parts.Count -ge 1) { $parts[0] } else { $null }
        ContainerExitCode = if ($parts.Count -ge 2) { [int]$parts[1] } else { $null }
        FinishedAt = if ($parts.Count -ge 3) { $parts[2] } else { $null }
    }
}

$workerStop = Stop-WithInterrupt -ContainerName $WorkerContainer
$apiStop = Stop-WithInterrupt -ContainerName $ApiContainer
$postgresStop = Invoke-RemoteCommand -Command "$composePrefix stop postgres"
$remaining = Invoke-RemoteCommand -Command 'docker ps --filter name=smartcourse-http-ci1040-worker-v3 --format "{{.Names}}"'
$sglang = Invoke-RemoteCommand -Command 'docker ps --filter name=sglang-qwen38 --format "{{.Status}}"'
$allStopped = $remaining.ExitCode -eq 0 -and [string]::IsNullOrWhiteSpace($remaining.Output)
$passed = $workerStop.StopCommandExitCode -eq 0 -and $workerStop.State -eq 'exited' -and
    $workerStop.ContainerExitCode -eq 0 -and $workerStop.ElapsedSeconds -le $GraceSeconds -and
    $apiStop.StopCommandExitCode -eq 0 -and $apiStop.State -eq 'exited' -and
    $apiStop.ContainerExitCode -eq 0 -and $apiStop.ElapsedSeconds -le $GraceSeconds -and
    $postgresStop.ExitCode -eq 0 -and $allStopped

$report = [ordered]@{
    passed = [bool]$passed
    image = 'kenvix/mooc:sha-76a0a4b04c8e107c100b2e93c55fbf0c13be7f1a'
    signal = 'SIGINT'
    grace_seconds = $GraceSeconds
    api = $apiStop
    media_worker = $workerStop
    postgres = [ordered]@{
        stop_command_exit_code = $postgresStop.ExitCode
        output = $postgresStop.Output
    }
    all_test_containers_stopped = [bool]$allStopped
    sglang_status = $sglang.Output
    remote_directory = $RemoteDirectory
    compose_project = $ComposeProject
}

$reportDirectory = Split-Path -Parent $ReportPath
if ($reportDirectory -and -not (Test-Path -LiteralPath $reportDirectory)) {
    New-Item -ItemType Directory -Path $reportDirectory | Out-Null
}
$report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ReportPath -Encoding utf8
[pscustomobject]@{
    Passed = $passed
    ApiExitCode = $apiStop.ContainerExitCode
    ApiElapsedSeconds = $apiStop.ElapsedSeconds
    WorkerExitCode = $workerStop.ContainerExitCode
    WorkerElapsedSeconds = $workerStop.ElapsedSeconds
    AllTestContainersStopped = $allStopped
    SglangStatus = $sglang.Output
    ReportPath = $ReportPath
} | ConvertTo-Json -Depth 4

if (-not $passed) {
    exit 1
}
