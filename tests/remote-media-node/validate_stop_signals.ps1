param(
    [Parameter(Mandatory)][ValidatePattern('^kenvix/mooc:[A-Za-z0-9._-]+$')][string]$ImageTag,
    [ValidatePattern('^[a-z0-9][a-z0-9-]{0,31}$')][string]$RunId = 'ci1041',
    [string]$RemoteHost = 'kenvix@172.29.32.17',
    [int]$SshPort = 30600,
    [string]$RemoteDirectory = '/home/kenvix/smartcourse-http-ci1040',
    [string]$BaseComposePath = 'tests/.local/remote-media-20261210/compose.worker.validation.v3.yaml',
    [string]$ReportPath = '',
    [int]$GraceSeconds = 30,
    [ValidateRange(1024, 65535)][int]$LocalSsePort = 28312,
    [ValidatePattern('^[A-Za-z0-9_.-]+$')][string]$PreserveServiceName = 'sglang-qwen38',
    [switch]$ApiOnly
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
$apiElapsedLimitSeconds = 25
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
$sseStopChecks = [System.Collections.Generic.List[object]]::new()
$script:ActiveSseProbe = $null
$script:SseTunnel = $null
$script:SseRequestCount = 0
$startup = [ordered]@{}
$cleanup = [ordered]@{}
$testError = $null
$sglangStatus = $null
$sglangStatusAfter = $null
$preservedServiceBefore = $null
$preservedServiceAfter = $null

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

function Start-SseProbe {
    param([Parameter(Mandatory)][string]$Signal)
    if ($null -ne $script:ActiveSseProbe) {
        throw 'An SSE client is already active.'
    }
    $clientScript = Join-Path $root 'tests\remote-media-node\api_sse_client.mjs'
    if (-not (Test-Path -LiteralPath $clientScript)) {
        throw 'The active SSE test client is missing.'
    }
    $token = Invoke-RemoteCommand -Command "docker exec $apiContainer printenv ADMIN_TOKEN"
    if ($token.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($token.Output)) {
        throw 'Could not read the isolated API admin token for the SSE test.'
    }

    $artifactDirectory = Split-Path -Parent ([System.IO.Path]::GetFullPath($ReportPath))
    if (-not (Test-Path -LiteralPath $artifactDirectory)) {
        New-Item -ItemType Directory -Path $artifactDirectory | Out-Null
    }
    $stem = "api-sse-$RunId-$Signal"
    $readyPath = Join-Path $artifactDirectory "$stem.ready.json"
    $clientReportPath = Join-Path $artifactDirectory "$stem.json"
    $stopSignalPath = Join-Path $artifactDirectory "$stem.stop-signal.txt"
    $stdoutPath = Join-Path $artifactDirectory "$stem.stdout.txt"
    $stderrPath = Join-Path $artifactDirectory "$stem.stderr.txt"
    foreach ($path in @($readyPath, $clientReportPath, $stopSignalPath, $stdoutPath, $stderrPath)) {
        if (Test-Path -LiteralPath $path) {
            throw "Refusing to overwrite existing SSE test artifact: $path"
        }
    }

    if ($null -eq $script:SseTunnel) {
        $localListener = Get-NetTCPConnection -LocalPort $LocalSsePort -State Listen -ErrorAction SilentlyContinue
        if ($localListener) {
            throw "Local SSE forwarding port $LocalSsePort is already in use."
        }
        $script:SseTunnel = Start-Process -FilePath $ssh -ArgumentList @(
            '-N',
            '-L', "127.0.0.1:${LocalSsePort}:127.0.0.1:18312",
            '-o', 'BatchMode=yes',
            '-o', 'ExitOnForwardFailure=yes',
            '-p', [string]$SshPort,
            $RemoteHost
        ) -WindowStyle Hidden -PassThru
        $tunnelReady = $false
        for ($attempt = 0; $attempt -lt 40; $attempt++) {
            if (Test-NetConnection -ComputerName 127.0.0.1 -Port $LocalSsePort -InformationLevel Quiet -WarningAction SilentlyContinue) {
                $tunnelReady = $true
                break
            }
            if ($script:SseTunnel.HasExited) {
                throw 'The SSH tunnel for the isolated SSE test exited before opening its local port.'
            }
            Start-Sleep -Milliseconds 250
        }
        if (-not $tunnelReady) {
            throw 'The SSH tunnel for the isolated SSE test did not become ready.'
        }
    }

    $node = (Get-Command -Name 'node.exe' -ErrorAction Stop).Source
    $oldApiUrl = [Environment]::GetEnvironmentVariable('SMARTCOURSE_SSE_API_URL', 'Process')
    $oldToken = [Environment]::GetEnvironmentVariable('SMARTCOURSE_SSE_ADMIN_TOKEN', 'Process')
    $oldReady = [Environment]::GetEnvironmentVariable('SMARTCOURSE_SSE_READY_FILE', 'Process')
    $oldReport = [Environment]::GetEnvironmentVariable('SMARTCOURSE_SSE_REPORT_FILE', 'Process')
    $oldStopSignal = [Environment]::GetEnvironmentVariable('SMARTCOURSE_SSE_STOP_SIGNAL_FILE', 'Process')
    $oldExpectedSignal = [Environment]::GetEnvironmentVariable('SMARTCOURSE_SSE_EXPECTED_SIGNAL', 'Process')
    try {
        $env:SMARTCOURSE_SSE_API_URL = "http://127.0.0.1:$LocalSsePort"
        $env:SMARTCOURSE_SSE_ADMIN_TOKEN = $token.Output
        $env:SMARTCOURSE_SSE_READY_FILE = $readyPath
        $env:SMARTCOURSE_SSE_REPORT_FILE = $clientReportPath
        $env:SMARTCOURSE_SSE_STOP_SIGNAL_FILE = $stopSignalPath
        $env:SMARTCOURSE_SSE_EXPECTED_SIGNAL = $Signal
        $process = Start-Process -FilePath $node -ArgumentList @($clientScript) -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
    }
    finally {
        [Environment]::SetEnvironmentVariable('SMARTCOURSE_SSE_API_URL', $oldApiUrl, 'Process')
        [Environment]::SetEnvironmentVariable('SMARTCOURSE_SSE_ADMIN_TOKEN', $oldToken, 'Process')
        [Environment]::SetEnvironmentVariable('SMARTCOURSE_SSE_READY_FILE', $oldReady, 'Process')
        [Environment]::SetEnvironmentVariable('SMARTCOURSE_SSE_REPORT_FILE', $oldReport, 'Process')
        [Environment]::SetEnvironmentVariable('SMARTCOURSE_SSE_STOP_SIGNAL_FILE', $oldStopSignal, 'Process')
        [Environment]::SetEnvironmentVariable('SMARTCOURSE_SSE_EXPECTED_SIGNAL', $oldExpectedSignal, 'Process')
    }

    $script:ActiveSseProbe = [pscustomobject]@{
        Signal = $Signal
        Process = $process
        ReadyPath = $readyPath
        ReportPath = $clientReportPath
        StopSignalPath = $stopSignalPath
        StdoutPath = $stdoutPath
        StderrPath = $stderrPath
    }
    $ready = $false
    for ($attempt = 0; $attempt -lt 100; $attempt++) {
        if (Test-Path -LiteralPath $readyPath) {
            $probeReady = Get-Content -LiteralPath $readyPath -Raw | ConvertFrom-Json
            if ($probeReady.stream_status -eq 200 -and $probeReady.first_event_received -and
                $probeReady.first_keepalive_received -and $probeReady.active) {
                $ready = $true
                break
            }
            throw 'The SSE client reported an incomplete stream before the stop signal.'
        }
        if ($process.HasExited) {
            throw 'The SSE client exited before receiving an event and keep-alive.'
        }
        Start-Sleep -Milliseconds 250
    }
    if (-not $ready) {
        throw 'The SSE client did not receive its initial event and keep-alive within 25 seconds.'
    }
    $script:SseRequestCount = $script:SseRequestCount + 1
}

function Wait-SseProbe {
    if ($null -eq $script:ActiveSseProbe) {
        throw 'The API stop check has no active SSE client.'
    }
    $probe = $script:ActiveSseProbe
    $script:ActiveSseProbe = $null
    if (-not $probe.Process.WaitForExit(15000)) {
        Stop-Process -Id $probe.Process.Id -Force -ErrorAction SilentlyContinue
        throw 'The active SSE client did not observe API stream closure within 15 seconds.'
    }
    $clientExitCode = $probe.Process.ExitCode
    if (-not (Test-Path -LiteralPath $probe.ReportPath)) {
        throw 'The active SSE client did not save its closure report.'
    }
    $clientReport = Get-Content -LiteralPath $probe.ReportPath -Raw | ConvertFrom-Json
    $check = [pscustomobject]@{
        Signal = $probe.Signal
        ClientExitCode = $clientExitCode
        StreamStatus = $clientReport.stream_status
        FirstEventReceived = [bool]$clientReport.first_event_received
        FirstKeepaliveReceived = [bool]$clientReport.first_keepalive_received
        StreamClosed = [bool]$clientReport.stream_closed
        ExpectedStopMarkerSeen = [bool]$clientReport.expected_stop_marker_seen
        TransportError = $clientReport.transport_error
        TimedOut = [bool]$clientReport.timeout
        CloseReason = $clientReport.close_reason
        ReceivedBytes = $clientReport.received_bytes
        ReportPath = $probe.ReportPath
    }
    $sseStopChecks.Add($check)
    if ($clientExitCode -ne 0 -or $check.StreamStatus -ne 200 -or -not $check.FirstEventReceived -or
        -not $check.FirstKeepaliveReceived -or -not $check.StreamClosed -or -not $check.ExpectedStopMarkerSeen -or $check.TimedOut) {
        throw 'The active SSE client did not close successfully after the API stop signal.'
    }
    return $check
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
    if ($ContainerName -eq $apiContainer) {
        $probe = $script:ActiveSseProbe
        if ($null -eq $probe -or $probe.Signal -ne $Signal -or $probe.Process.HasExited) {
            throw 'The API SSE client is no longer active before the stop signal.'
        }
        $apiBeforeStop = Get-ContainerState -ContainerName $apiContainer
        if ($apiBeforeStop.Result.ExitCode -ne 0 -or $apiBeforeStop.Parts.Count -lt 1 -or $apiBeforeStop.Parts[0] -ne 'running') {
            throw 'The API container is not running immediately before the stop signal.'
        }
        if (-not (Test-Path -LiteralPath $probe.ReadyPath) -or (Test-Path -LiteralPath $probe.StopSignalPath)) {
            throw 'The active SSE ready state is missing or a stop marker already exists.'
        }
        $probeReady = Get-Content -LiteralPath $probe.ReadyPath -Raw | ConvertFrom-Json
        if ($probeReady.stream_status -ne 200 -or -not $probeReady.first_event_received -or
            -not $probeReady.first_keepalive_received -or -not $probeReady.active) {
            throw 'The active SSE request was not receiving keep-alive immediately before the stop signal.'
        }
        Set-Content -LiteralPath $probe.StopSignalPath -Value $Signal -NoNewline -Encoding ascii
    }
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
    $sseCheck = $null
    if ($ContainerName -eq $apiContainer) {
        $sseCheck = Wait-SseProbe
    }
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
    $timeLimit = if ($ContainerName -eq $apiContainer) { $apiElapsedLimitSeconds } else { $GraceSeconds }
    $ssePassed = $ContainerName -ne $apiContainer -or ($null -ne $sseCheck -and $sseCheck.StreamClosed)
    $passed = $stop.ExitCode -eq 0 -and $state.Result.ExitCode -eq 0 -and
        $stateName -eq 'exited' -and $exitCode -eq 0 -and
        $watch.Elapsed.TotalSeconds -le $timeLimit -and $effectiveStopSignal -eq $Signal -and $ssePassed
    $record = [pscustomobject]@{
        Container = $ContainerName
        RequestedSignal = $Signal
        StopMode = $mode
        ConfiguredStopSignal = $configuredStopSignal
        EffectiveStopSignal = $effectiveStopSignal
        StopCommandExitCode = $stop.ExitCode
        StateInspectionExitCode = $state.Result.ExitCode
        ElapsedSeconds = [Math]::Round($watch.Elapsed.TotalSeconds, 3)
        TimeLimitSeconds = $timeLimit
        ActiveSseRequest = $ContainerName -eq $apiContainer
        SseClientExitCode = if ($null -ne $sseCheck) { $sseCheck.ClientExitCode } else { $null }
        SseKeepaliveReceived = if ($null -ne $sseCheck) { $sseCheck.FirstKeepaliveReceived } else { $null }
        SseStreamClosed = if ($null -ne $sseCheck) { $sseCheck.StreamClosed } else { $null }
        State = $stateName
        ContainerExitCode = $exitCode
        FinishedAt = if ($parts.Count -ge 3) { $parts[2] } else { $null }
        Passed = [bool]$passed
    }
    $results.Add($record)
    if (-not $passed) {
        throw "Isolated $ContainerName did not exit with code 0 after $Signal within $timeLimit seconds or its SSE request did not close."
    }
}

try {
    $existing = Invoke-RemoteCommand -Command "docker ps -a --filter name=$containerFilter --format `"{{.Names}}`""
    if ($existing.ExitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($existing.Output)) {
        throw "Refusing to reuse existing test containers for run $RunId."
    }
    $preservedServiceBefore = Invoke-RemoteCommand -Command "docker inspect --format `"{{.Id}}|{{.State.Pid}}|{{.State.Status}}`" $PreserveServiceName"
    if ($preservedServiceBefore.ExitCode -ne 0 -or $preservedServiceBefore.Output -notmatch '^[^|]+\|\d+\|running$') {
        throw "Preserved service $PreserveServiceName is not running or could not be inspected."
    }
    $sglangStatus = Invoke-RemoteCommand -Command 'docker ps --filter name=sglang-qwen38 --format "{{.Status}}"'
    if ($sglangStatus.ExitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($sglangStatus.Output)) {
        throw 'SGLang is expected to remain stopped during this test.'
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

    if ((Get-NetTCPConnection -LocalPort $LocalSsePort -State Listen -ErrorAction SilentlyContinue)) {
        throw "Local SSE forwarding port $LocalSsePort is already in use."
    }

    if (-not $ApiOnly) {
        $workerStart = Invoke-RemoteCommand -Command "$composePrefix run --detach --no-deps --name $workerContainer media-worker"
        if ($workerStart.ExitCode -ne 0 -or -not (Wait-ForRunning -ContainerName $workerContainer)) {
            throw 'Isolated media-worker startup failed or it did not remain running.'
        }
        $startup.WorkerRunning = $true
    }

    $stopItems = if ($ApiOnly) {
        @(
            [pscustomobject]@{ Container = $apiContainer; Signal = 'SIGTERM' },
            [pscustomobject]@{ Container = $apiContainer; Signal = 'SIGINT' }
        )
    }
    else {
        @(
            [pscustomobject]@{ Container = $workerContainer; Signal = 'SIGTERM' },
            [pscustomobject]@{ Container = $workerContainer; Signal = 'SIGINT' },
            [pscustomobject]@{ Container = $apiContainer; Signal = 'SIGTERM' },
            [pscustomobject]@{ Container = $apiContainer; Signal = 'SIGINT' }
        )
    }
    foreach ($item in $stopItems) {
        if ($item.Container -eq $apiContainer) {
            Start-SseProbe -Signal $item.Signal
        }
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
    if ($null -ne $script:ActiveSseProbe) {
        Stop-Process -Id $script:ActiveSseProbe.Process.Id -Force -ErrorAction SilentlyContinue
        $script:ActiveSseProbe = $null
    }
    if ($null -ne $script:SseTunnel -and -not $script:SseTunnel.HasExited) {
        Stop-Process -Id $script:SseTunnel.Id -Force -ErrorAction SilentlyContinue
    }
    foreach ($containerName in @($workerContainer, $apiContainer, $postgresContainer, $storageInitContainer)) {
        $state = Get-ContainerState -ContainerName $containerName
        if ($state.Result.ExitCode -eq 0 -and $state.Parts.Count -ge 1 -and $state.Parts[0] -eq 'running') {
            $stop = Invoke-RemoteCommand -Command "docker stop --time $GraceSeconds $containerName"
            $cleanup[$containerName] = [ordered]@{ ExitCode = $stop.ExitCode; Output = $stop.Output }
        }
    }
    $allContainers = Invoke-RemoteCommand -Command "docker ps --filter name=$containerFilter --format `"{{.Names}}`""
    $preservedServiceAfter = Invoke-RemoteCommand -Command "docker inspect --format `"{{.Id}}|{{.State.Pid}}|{{.State.Status}}`" $PreserveServiceName"
    $sglangStatusAfter = Invoke-RemoteCommand -Command 'docker ps --filter name=sglang-qwen38 --format "{{.Status}}"'
    $allStopped = $allContainers.ExitCode -eq 0 -and [string]::IsNullOrWhiteSpace($allContainers.Output)
    $preservedServiceUnchanged = $preservedServiceAfter.ExitCode -eq 0 -and
        $preservedServiceAfter.Output -eq $preservedServiceBefore.Output
    $sglangRemainsStopped = $sglangStatusAfter.ExitCode -eq 0 -and
        [string]::IsNullOrWhiteSpace($sglangStatusAfter.Output) -and
        $sglangStatusAfter.Output -eq $sglangStatus.Output
    $report = [ordered]@{
        passed = [bool]($null -eq $testError -and $results.Count -eq $(if ($ApiOnly) { 2 } else { 4 }) -and @($results | Where-Object { -not $_.Passed }).Count -eq 0 -and $sseStopChecks.Count -eq 2 -and $allStopped -and $preservedServiceUnchanged -and $sglangRemainsStopped)
        image = $ImageTag
        api_only = [bool]$ApiOnly
        expected_signals = @('SIGTERM', 'SIGINT')
        stop_grace_seconds = $GraceSeconds
        api_elapsed_limit_seconds = $apiElapsedLimitSeconds
        sse_requests_sent = $script:SseRequestCount
        active_sse_stop_checks = @($sseStopChecks)
        encoding_jobs_queued = 0
        runs = @($results)
        startup = $startup
        cleanup = $cleanup
        all_test_containers_stopped = [bool]$allStopped
        preserved_service_name = $PreserveServiceName
        preserved_service_before = $preservedServiceBefore.Output
        preserved_service_after = $preservedServiceAfter.Output
        preserved_service_unchanged = [bool]$preservedServiceUnchanged
        sglang_status_before = $sglangStatus.Output
        sglang_status_after = $sglangStatusAfter.Output
        sglang_remains_stopped = [bool]$sglangRemainsStopped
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
$summary | Select-Object passed, image, all_test_containers_stopped, preserved_service_name,
    preserved_service_before, preserved_service_after, preserved_service_unchanged,
    sglang_status_before, sglang_status_after, sglang_remains_stopped, test_error,
    @{Name='SignalRuns';Expression={$_.runs.Count}}, @{Name='ReportPath';Expression={$ReportPath}} |
    ConvertTo-Json -Depth 4
if (-not $summary.passed) {
    exit 1
}
