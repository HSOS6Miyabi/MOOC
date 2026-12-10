param(
    [Parameter(Mandatory)][ValidatePattern('^kenvix/mooc:[A-Za-z0-9._-]+$')][string]$ImageTag,
    [ValidatePattern('^[a-z0-9][a-z0-9-]{0,31}$')][string]$RunId = 'ci1041',
    [string]$RemoteHost = 'kenvix@172.29.32.17',
    [int]$SshPort = 30600,
    [string]$RemoteDirectory = '/home/kenvix/smartcourse-http-ci1040',
    [string]$BaseComposePath = 'tests/.local/remote-media-20261210/compose.worker.validation.v3.yaml',
    [string]$ReportPath = '',
    [int]$GraceSeconds = 30
)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')
Set-Location -LiteralPath $root
if ([string]::IsNullOrWhiteSpace($ReportPath)) {
    $ReportPath = "tests/.local/remote-media-20261210/stop-signal-$RunId.json"
}
$ssh = (Get-Command -Name 'ssh.exe' -ErrorAction Stop).Source
$scp = (Get-Command -Name 'scp.exe' -ErrorAction Stop).Source

if ($GraceSeconds -ne 30) {
    throw 'This validation requires a 30 second stop grace period.'
}
if (Test-Path -LiteralPath $ReportPath) {
    throw "Refusing to overwrite existing stop-signal report: $ReportPath"
}
if (-not (Test-Path -LiteralPath $BaseComposePath)) {
    throw "Validation Compose file is missing: $BaseComposePath"
}
if ($RemoteDirectory -notmatch '^/[A-Za-z0-9/_-]+$') {
    throw 'RemoteDirectory must be an absolute path containing only letters, digits, slash, underscore, and hyphen.'
}

$composeProject = "smartcourse-stop-$RunId"
$postgresContainer = "$composeProject-postgres"
$storageInitContainer = "$composeProject-storage-init"
$apiContainer = "$composeProject-api"
$workerContainer = "$composeProject-media-worker"
$overrideLeaf = "compose.stop-signal.$RunId.yaml"
$localOverridePath = Join-Path (Split-Path -Parent $BaseComposePath) $overrideLeaf
$remoteOverridePath = "$RemoteDirectory/$overrideLeaf"

foreach ($path in @($localOverridePath, $ReportPath)) {
    if (Test-Path -LiteralPath $path) {
        throw "Refusing to overwrite existing test artifact: $path"
    }
}

$override = @"
services:
  postgres:
    container_name: $postgresContainer
  storage-init:
    image: $ImageTag
    container_name: $storageInitContainer
  api:
    image: $ImageTag
    container_name: $apiContainer
    stop_grace_period: 30s
  media-worker:
    image: $ImageTag
    container_name: $workerContainer
    stop_grace_period: 30s

volumes:
  worker-v3-postgres-data:
    name: ${composeProject}-postgres-data
  worker-v3-media-data:
    name: ${composeProject}-storage
  worker-v3-encoder-data:
    name: ${composeProject}-encoder-storage

networks:
  worker-validation:
    name: ${composeProject}-network
"@
$override | Set-Content -LiteralPath $localOverridePath -Encoding utf8

function Invoke-RemoteCommand {
    param([Parameter(Mandatory)][string]$Command)
    $lines = @(& $ssh -p $SshPort -o BatchMode=yes $RemoteHost $Command)
    $nativeExitCode = $LASTEXITCODE
    [pscustomobject]@{
        ExitCode = $nativeExitCode
        Output = ($lines -join [Environment]::NewLine).Trim()
    }
}

$remoteCopy = @(& $scp -P $SshPort -o BatchMode=yes $localOverridePath "${RemoteHost}:$remoteOverridePath")
$scpExitCode = $LASTEXITCODE
if ($scpExitCode -ne 0) {
    throw "Could not transfer the test-only Compose override; scp exit code $scpExitCode."
}

$composePrefix = "cd $RemoteDirectory && docker compose --env-file .env.http.validation -f compose.worker.validation.v3.yaml -f $overrideLeaf --project-name $composeProject"
$containerFilter = $composeProject
$results = [System.Collections.Generic.List[object]]::new()
$startup = [ordered]@{}
$cleanup = [ordered]@{}
$testError = $null
$sglangStatus = $null

function Get-ContainerState {
    param([Parameter(Mandatory)][string]$ContainerName)
    $format = '{{.State.Status}}|{{.State.ExitCode}}|{{.State.FinishedAt}}|{{.Config.StopSignal}}'
    $result = Invoke-RemoteCommand -Command "docker inspect --format `"$format`" $ContainerName"
    if ($result.ExitCode -ne 0) {
        return [pscustomobject]@{ Result = $result; Parts = @() }
    }
    [pscustomobject]@{ Result = $result; Parts = @($result.Output -split '\|', 4) }
}

function Wait-ForHealthyApi {
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        $health = Invoke-RemoteCommand -Command "docker inspect --format `"{{.State.Health.Status}}`" $apiContainer"
        if ($health.ExitCode -eq 0 -and $health.Output -eq 'healthy') {
            return $true
        }
        Start-Sleep -Seconds 1
    }
    return $false
}

function Wait-ForRunning {
    param([Parameter(Mandatory)][string]$ContainerName)
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        $state = Get-ContainerState -ContainerName $ContainerName
        if ($state.Result.ExitCode -eq 0 -and $state.Parts.Count -ge 1 -and $state.Parts[0] -eq 'running') {
            return $true
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

function Start-TestContainer {
    param([Parameter(Mandatory)][string]$ContainerName)
    $start = Invoke-RemoteCommand -Command "docker start $ContainerName"
    if ($start.ExitCode -ne 0 -or -not (Wait-ForRunning -ContainerName $ContainerName)) {
        throw "Could not restart isolated test container $ContainerName."
    }
    if ($ContainerName -eq $apiContainer -and -not (Wait-ForHealthyApi)) {
        throw 'Isolated API did not become healthy after restart.'
    }
}

function Stop-TestContainer {
    param(
        [Parameter(Mandatory)][string]$ContainerName,
        [Parameter(Mandatory)][ValidateSet('SIGTERM', 'SIGINT')][string]$Signal
    )
    $watch = [System.Diagnostics.Stopwatch]::StartNew()
    if ($Signal -eq 'SIGTERM') {
        $stop = Invoke-RemoteCommand -Command "docker stop --time $GraceSeconds $ContainerName"
        $mode = 'docker-default'
    }
    else {
        $stop = Invoke-RemoteCommand -Command "docker stop --signal $Signal --time $GraceSeconds $ContainerName"
        $mode = 'explicit'
    }
    $watch.Stop()
    $state = Get-ContainerState -ContainerName $ContainerName
    $parts = $state.Parts
    $stateName = if ($parts.Count -ge 1) { $parts[0] } else { $null }
    $exitCode = if ($parts.Count -ge 2 -and $parts[1] -match '^\d+$') { [int]$parts[1] } else { $null }
    $configuredStopSignal = if ($parts.Count -ge 4) { $parts[3] } else { '' }
    if ($mode -eq 'explicit') {
        $effectiveStopSignal = $Signal
    }
    else {
        $effectiveStopSignal = if ([string]::IsNullOrWhiteSpace($configuredStopSignal)) { 'SIGTERM' } else { $configuredStopSignal }
    }
    $passed = $stop.ExitCode -eq 0 -and $state.Result.ExitCode -eq 0 -and
        $stateName -eq 'exited' -and $exitCode -eq 0 -and
        $watch.Elapsed.TotalSeconds -le $GraceSeconds -and $effectiveStopSignal -eq $Signal
    $record = [pscustomobject]@{
        Container = $ContainerName
        RequestedSignal = $Signal
        StopMode = $mode
        ConfiguredStopSignal = $configuredStopSignal
        EffectiveStopSignal = $effectiveStopSignal
        StopCommandExitCode = $stop.ExitCode
        StateInspectionExitCode = $state.Result.ExitCode
        ElapsedSeconds = [Math]::Round($watch.Elapsed.TotalSeconds, 3)
        State = $stateName
        ContainerExitCode = $exitCode
        FinishedAt = if ($parts.Count -ge 3) { $parts[2] } else { $null }
        Passed = [bool]$passed
    }
    $results.Add($record)
    if (-not $passed) {
        throw "Isolated $ContainerName did not exit with code 0 after $Signal within $GraceSeconds seconds."
    }
}

try {
    $existing = Invoke-RemoteCommand -Command "docker ps -a --filter name=$containerFilter --format `"{{.Names}}`""
    if ($existing.ExitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($existing.Output)) {
        throw "Refusing to reuse existing test containers for run $RunId."
    }
    $sglangStatus = Invoke-RemoteCommand -Command 'docker ps --filter name=sglang-qwen38 --format "{{.Status}}"'
    if ($sglangStatus.ExitCode -ne 0 -or $sglangStatus.Output -notmatch '^Up') {
        throw 'SGLang status check failed or SGLang is not running.'
    }
    $portCheck = Invoke-RemoteCommand -Command "ss -Hltn 'sport = :18312'"
    if ($portCheck.ExitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($portCheck.Output)) {
        throw 'Port 18312 is occupied; no test containers were started.'
    }

    $pull = Invoke-RemoteCommand -Command "docker pull $ImageTag"
    if ($pull.ExitCode -ne 0) {
        throw "The requested CI image could not be pulled; remote exit code $($pull.ExitCode)."
    }
    $startup.Up = Invoke-RemoteCommand -Command "$composePrefix up -d postgres storage-init api"
    if ($startup.Up.ExitCode -ne 0) {
        throw "Isolated PostgreSQL and API startup failed; remote exit code $($startup.Up.ExitCode)."
    }
    if (-not (Wait-ForHealthyApi)) {
        throw 'Isolated API did not become healthy within 60 seconds.'
    }
    $startup.ApiHealthy = $true

    $workerStart = Invoke-RemoteCommand -Command "$composePrefix run --detach --no-deps --name $workerContainer media-worker"
    if ($workerStart.ExitCode -ne 0 -or -not (Wait-ForRunning -ContainerName $workerContainer)) {
        throw 'Isolated media-worker startup failed or it did not remain running.'
    }
    $startup.WorkerRunning = $true

    foreach ($item in @(
        [pscustomobject]@{ Container = $workerContainer; Signal = 'SIGTERM' },
        [pscustomobject]@{ Container = $workerContainer; Signal = 'SIGINT' },
        [pscustomobject]@{ Container = $apiContainer; Signal = 'SIGTERM' },
        [pscustomobject]@{ Container = $apiContainer; Signal = 'SIGINT' }
    )) {
        Stop-TestContainer -ContainerName $item.Container -Signal $item.Signal
        if ($item.Signal -eq 'SIGTERM') {
            Start-TestContainer -ContainerName $item.Container
        }
    }
}
catch {
    $testError = $_.Exception.Message
}
finally {
    foreach ($containerName in @($workerContainer, $apiContainer, $postgresContainer, $storageInitContainer)) {
        $state = Get-ContainerState -ContainerName $containerName
        if ($state.Result.ExitCode -eq 0 -and $state.Parts.Count -ge 1 -and $state.Parts[0] -eq 'running') {
            $stop = Invoke-RemoteCommand -Command "docker stop --time $GraceSeconds $containerName"
            $cleanup[$containerName] = [ordered]@{ ExitCode = $stop.ExitCode; Output = $stop.Output }
        }
    }
    $allContainers = Invoke-RemoteCommand -Command "docker ps --filter name=$containerFilter --format `"{{.Names}}`""
    $sglangAfter = Invoke-RemoteCommand -Command 'docker ps --filter name=sglang-qwen38 --format "{{.Status}}"'
    $allStopped = $allContainers.ExitCode -eq 0 -and [string]::IsNullOrWhiteSpace($allContainers.Output)
    $sglangStatusAfter = $sglangAfter.Output
    $report = [ordered]@{
        passed = [bool]($null -eq $testError -and $results.Count -eq 4 -and @($results | Where-Object { -not $_.Passed }).Count -eq 0 -and $allStopped -and $sglangStatusAfter -match '^Up')
        image = $ImageTag
        expected_signals = @('SIGTERM', 'SIGINT')
        stop_grace_seconds = $GraceSeconds
        sse_requests_sent = 0
        encoding_jobs_queued = 0
        runs = @($results)
        startup = $startup
        cleanup = $cleanup
        all_test_containers_stopped = [bool]$allStopped
        sglang_status_before = $sglangStatus.Output
        sglang_status_after = $sglangStatusAfter
        remote_directory = $RemoteDirectory
        compose_project = $composeProject
        test_error = $testError
        compose_override_path = $remoteOverridePath
    }
    $reportDirectory = Split-Path -Parent $ReportPath
    if ($reportDirectory -and -not (Test-Path -LiteralPath $reportDirectory)) {
        New-Item -ItemType Directory -Path $reportDirectory | Out-Null
    }
    $report | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $ReportPath -Encoding utf8
}

$summary = Get-Content -LiteralPath $ReportPath -Raw | ConvertFrom-Json
$summary | Select-Object passed, image, all_test_containers_stopped, sglang_status_after, test_error,
    @{Name='SignalRuns';Expression={$_.runs.Count}}, @{Name='ReportPath';Expression={$ReportPath}} |
    ConvertTo-Json -Depth 4
if (-not $summary.passed) {
    exit 1
}
