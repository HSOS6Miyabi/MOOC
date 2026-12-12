param(
    [Parameter(Mandatory)][ValidatePattern('^kenvix/mooc:[A-Za-z0-9._-]+$')][string]$ImageTag,
    [ValidatePattern('^[a-z0-9][a-z0-9-]{0,31}$')][string]$RunId = 'ci1050',
    [string]$RemoteHost = 'kenvix@172.29.32.17',
    [int]$SshPort = 30600,
    [string]$RemoteDirectory = '/home/kenvix/smartcourse-http-ci1040',
    [string]$BaseComposePath = 'tests/.local/remote-media-20261210/compose.worker.validation.v3.yaml',
    [string]$PrimaryOrigin = 'http://172.25.23.198:18300',
    [ValidateRange(1024, 65535)][int]$LocalApiPort = 18312
)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')
Set-Location -LiteralPath $root
$artifactDirectory = 'tests/.local/remote-media-20261210'
$originReportPath = Join-Path $artifactDirectory "origins-http-$RunId.json"
$summaryPath = Join-Path $artifactDirectory "release-validation-$RunId.json"
$uiReportDirectory = "tests/.local/ui-startup-release-$RunId"
$allowedOriginList = @(
    $PrimaryOrigin,
    'http://192.168.234.198:18300',
    'https://sc.nwafu.edu.cn',
    'https://sc.moenet.top'
)
$allowedOrigins = $allowedOriginList -join ','
$project = "smartcourse-origins-$RunId"
$postgresContainer = "$project-postgres"
$storageInitContainer = "$project-storage-init"
$apiContainer = "$project-api"
$overrideLeaf = "compose.origins.$RunId.yaml"
$localOverridePath = Join-Path (Split-Path -Parent $BaseComposePath) $overrideLeaf
$remoteOverridePath = "$RemoteDirectory/$overrideLeaf"
$forward = $null
$adminToken = $null
$originExit = $null
$uiExit = $null
$testError = $null
$cleanup = [ordered]@{}

if (-not (Test-Path -LiteralPath $BaseComposePath)) {
    throw "Validation Compose file is missing: $BaseComposePath"
}
if ($RemoteDirectory -notmatch '^/[A-Za-z0-9/_-]+$') {
    throw 'RemoteDirectory must be an absolute path containing only letters, digits, slash, underscore, and hyphen.'
}
foreach ($path in @($localOverridePath, $originReportPath, $summaryPath, $uiReportDirectory)) {
    if (Test-Path -LiteralPath $path) {
        throw "Refusing to overwrite existing test artifact: $path"
    }
}

$ssh = (Get-Command -Name 'ssh.exe' -ErrorAction Stop).Source
$scp = (Get-Command -Name 'scp.exe' -ErrorAction Stop).Source
$node = (Get-Command -Name 'node.exe' -ErrorAction Stop).Source
$composePrefix = "cd $RemoteDirectory && docker compose --env-file .env.http.validation -f compose.worker.validation.v3.yaml -f $overrideLeaf --project-name $project"

function Invoke-RemoteCommand {
    param([Parameter(Mandatory)][string]$Command)
    $lines = @(& $ssh -p $SshPort -o BatchMode=yes $RemoteHost $Command)
    $nativeExitCode = $LASTEXITCODE
    [pscustomobject]@{
        ExitCode = $nativeExitCode
        Output = ($lines -join [Environment]::NewLine).Trim()
    }
}

function Get-ContainerState {
    param([Parameter(Mandatory)][string]$ContainerName)
    $format = '{{.State.Status}}|{{.State.ExitCode}}'
    $result = Invoke-RemoteCommand -Command "docker inspect --format `"$format`" $ContainerName"
    if ($result.ExitCode -ne 0) {
        return [pscustomobject]@{ ExitCode = $result.ExitCode; Status = $null; ContainerExitCode = $null }
    }
    $parts = @($result.Output -split '\|', 2)
    [pscustomobject]@{
        ExitCode = $result.ExitCode
        Status = if ($parts.Count -gt 0) { $parts[0] } else { $null }
        ContainerExitCode = if ($parts.Count -gt 1 -and $parts[1] -match '^\d+$') { [int]$parts[1] } else { $null }
    }
}

function Wait-ForApi {
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        $health = Invoke-RemoteCommand -Command "docker inspect --format `"{{.State.Health.Status}}`" $apiContainer"
        if ($health.ExitCode -eq 0 -and $health.Output -eq 'healthy') {
            return $true
        }
        Start-Sleep -Seconds 1
    }
    return $false
}

function Start-Forward {
    $listener = Get-NetTCPConnection -LocalPort $LocalApiPort -State Listen -ErrorAction SilentlyContinue
    if ($listener) {
        throw "Local API forwarding port $LocalApiPort is already in use."
    }
    $script:forward = Start-Process -FilePath $ssh -ArgumentList @(
        '-N',
        '-L', "127.0.0.1:${LocalApiPort}:127.0.0.1:18312",
        '-o', 'BatchMode=yes',
        '-o', 'ExitOnForwardFailure=yes',
        '-p', [string]$SshPort,
        $RemoteHost
    ) -WindowStyle Hidden -PassThru
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        if (Test-NetConnection -ComputerName 127.0.0.1 -Port $LocalApiPort -InformationLevel Quiet -WarningAction SilentlyContinue) {
            return
        }
        if ($script:forward.HasExited) {
            throw 'SSH API forwarding exited before opening its local port.'
        }
        Start-Sleep -Milliseconds 250
    }
    throw 'SSH API forwarding did not become ready.'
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
    environment:
      PUBLIC_URL: "$PrimaryOrigin"
      ALLOWED_ORIGINS: "$allowedOrigins"
      ADMIN_MFA_REQUIRED: "false"
volumes:
  worker-v3-postgres-data:
    name: ${project}-postgres-data
  worker-v3-media-data:
    name: ${project}-storage
  worker-v3-encoder-data:
    name: ${project}-encoder-storage
networks:
  worker-validation:
    name: ${project}-network
"@
$override | Set-Content -LiteralPath $localOverridePath -Encoding utf8

try {
    $remoteFixture = Invoke-RemoteCommand -Command "test -f $RemoteDirectory/compose.worker.validation.v3.yaml && test -f $RemoteDirectory/.env.http.validation && echo fixture-ready"
    if ($remoteFixture.ExitCode -ne 0 -or $remoteFixture.Output -ne 'fixture-ready') {
        throw 'The isolated remote validation fixture is unavailable.'
    }
    $existing = Invoke-RemoteCommand -Command "docker ps -a --filter name=$project --format `"{{.Names}}`""
    if ($existing.ExitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($existing.Output)) {
        throw "Refusing to reuse existing test containers for run $RunId."
    }
    $portCheck = Invoke-RemoteCommand -Command "ss -Hltn 'sport = :18312'"
    if ($portCheck.ExitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($portCheck.Output)) {
        throw 'Remote port 18312 is occupied; no origins test containers were started.'
    }
    $overrideCheck = Invoke-RemoteCommand -Command "if test -e $remoteOverridePath; then echo present; else echo absent; fi"
    if ($overrideCheck.ExitCode -ne 0 -or $overrideCheck.Output -ne 'absent') {
        throw 'The remote test-only Compose override path already exists or could not be checked.'
    }

    $pull = Invoke-RemoteCommand -Command "docker pull $ImageTag"
    if ($pull.ExitCode -ne 0) {
        throw 'The requested CI image could not be pulled on the isolated test node.'
    }
    $copy = @(& $scp -P $SshPort -o BatchMode=yes $localOverridePath "${RemoteHost}:$remoteOverridePath")
    $copyExitCode = $LASTEXITCODE
    if ($copyExitCode -ne 0) {
        throw 'Could not transfer the test-only Compose override.'
    }

    $startup = Invoke-RemoteCommand -Command "$composePrefix up -d postgres storage-init api"
    if ($startup.ExitCode -ne 0 -or -not (Wait-ForApi)) {
        throw 'The isolated origins API did not become healthy within 60 seconds.'
    }

    $tokenResult = Invoke-RemoteCommand -Command "docker exec $apiContainer printenv ADMIN_TOKEN"
    if ($tokenResult.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($tokenResult.Output)) {
        throw 'Could not read the isolated API admin token.'
    }
    $adminToken = $tokenResult.Output
    Start-Forward

    $env:SMARTCOURSE_API_BASE_URL = "http://127.0.0.1:$LocalApiPort"
    $env:SMARTCOURSE_PRIMARY_ORIGIN = $PrimaryOrigin
    $env:SMARTCOURSE_ALLOWED_ORIGINS = $allowedOrigins
    $env:SMARTCOURSE_UNKNOWN_INTERNAL_HOST = 'mooc-api-1:18300'
    $env:SMARTCOURSE_ADMIN_TOKEN = $adminToken
    $env:SMARTCOURSE_ORIGIN_REPORT = [System.IO.Path]::GetFullPath($originReportPath)
    try {
        node 'tests\origins_http.mjs'
        $originExit = $LASTEXITCODE
    }
    finally {
        Remove-Item Env:SMARTCOURSE_API_BASE_URL -ErrorAction SilentlyContinue
        Remove-Item Env:SMARTCOURSE_PRIMARY_ORIGIN -ErrorAction SilentlyContinue
        Remove-Item Env:SMARTCOURSE_ALLOWED_ORIGINS -ErrorAction SilentlyContinue
        Remove-Item Env:SMARTCOURSE_UNKNOWN_INTERNAL_HOST -ErrorAction SilentlyContinue
        Remove-Item Env:SMARTCOURSE_ADMIN_TOKEN -ErrorAction SilentlyContinue
        Remove-Item Env:SMARTCOURSE_ORIGIN_REPORT -ErrorAction SilentlyContinue
    }

    $env:SMARTCOURSE_UI_ORIGIN = "http://127.0.0.1:$LocalApiPort"
    $env:SMARTCOURSE_VISUAL_DIR = [System.IO.Path]::GetFullPath($uiReportDirectory)
    $env:SMARTCOURSE_PLAYWRIGHT_PACKAGE = 'C:\Users\Kenvix\AppData\Local\npm-cache\_npx\9833c18b2d85bc59\node_modules\playwright'
    $env:SMARTCOURSE_CHROMIUM_EXECUTABLE = 'C:\Users\Kenvix\AppData\Local\ms-playwright\chromium-1234\chrome-win64\chrome.exe'
    try {
        node 'frontend\tests\startup_surface_qa.js'
        $uiExit = $LASTEXITCODE
    }
    finally {
        Remove-Item Env:SMARTCOURSE_UI_ORIGIN -ErrorAction SilentlyContinue
        Remove-Item Env:SMARTCOURSE_VISUAL_DIR -ErrorAction SilentlyContinue
        Remove-Item Env:SMARTCOURSE_PLAYWRIGHT_PACKAGE -ErrorAction SilentlyContinue
        Remove-Item Env:SMARTCOURSE_CHROMIUM_EXECUTABLE -ErrorAction SilentlyContinue
    }
}
catch {
    $testError = $_.Exception.Message
}
finally {
    Remove-Item Env:SMARTCOURSE_API_BASE_URL -ErrorAction SilentlyContinue
    Remove-Item Env:SMARTCOURSE_PRIMARY_ORIGIN -ErrorAction SilentlyContinue
    Remove-Item Env:SMARTCOURSE_ALLOWED_ORIGINS -ErrorAction SilentlyContinue
    Remove-Item Env:SMARTCOURSE_UNKNOWN_INTERNAL_HOST -ErrorAction SilentlyContinue
    Remove-Item Env:SMARTCOURSE_ADMIN_TOKEN -ErrorAction SilentlyContinue
    Remove-Item Env:SMARTCOURSE_ORIGIN_REPORT -ErrorAction SilentlyContinue
    Remove-Item Env:SMARTCOURSE_UI_ORIGIN -ErrorAction SilentlyContinue
    Remove-Item Env:SMARTCOURSE_VISUAL_DIR -ErrorAction SilentlyContinue
    Remove-Item Env:SMARTCOURSE_PLAYWRIGHT_PACKAGE -ErrorAction SilentlyContinue
    Remove-Item Env:SMARTCOURSE_CHROMIUM_EXECUTABLE -ErrorAction SilentlyContinue
    $adminToken = $null
    if ($null -ne $forward -and -not $forward.HasExited) {
        Stop-Process -Id $forward.Id -Force -ErrorAction SilentlyContinue
    }
    foreach ($containerName in @($apiContainer, $postgresContainer, $storageInitContainer)) {
        $state = Get-ContainerState -ContainerName $containerName
        if ($state.ExitCode -eq 0 -and $state.Status -eq 'running') {
            $stop = Invoke-RemoteCommand -Command "docker stop --time 30 $containerName"
            $cleanup[$containerName] = [ordered]@{ StopCommandExitCode = $stop.ExitCode; State = $stop.Output }
        }
        elseif ($state.ExitCode -eq 0) {
            $cleanup[$containerName] = [ordered]@{ StopCommandExitCode = 0; State = $state.Status; ContainerExitCode = $state.ContainerExitCode }
        }
        else {
            $cleanup[$containerName] = [ordered]@{ StopCommandExitCode = $state.ExitCode; State = $state.Status }
        }
    }
    $running = Invoke-RemoteCommand -Command "docker ps --filter name=$project --format `"{{.Names}}`""
    $allStopped = $running.ExitCode -eq 0 -and [string]::IsNullOrWhiteSpace($running.Output)
    $report = [ordered]@{
        passed = [bool]($null -eq $testError -and $originExit -eq 0 -and $uiExit -eq 0 -and $allStopped)
        image = $ImageTag
        project = $project
        primary_origin = $PrimaryOrigin
        allowed_origins = $allowedOriginList
        origins_http_exit_code = $originExit
        origins_http_report = $originReportPath
        release_ui_exit_code = $uiExit
        release_ui_report = Join-Path $uiReportDirectory 'report.json'
        cleanup = $cleanup
        all_test_containers_stopped = [bool]$allStopped
        test_error = $testError
        compose_override_path = $remoteOverridePath
    }
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $summaryPath -Encoding utf8
}

$summary = Get-Content -LiteralPath $summaryPath -Raw | ConvertFrom-Json
$summary | Select-Object passed, image, origins_http_exit_code, release_ui_exit_code, all_test_containers_stopped,
    origins_http_report, release_ui_report, test_error, @{Name='SummaryPath';Expression={$summaryPath}} |
    ConvertTo-Json -Depth 4
if (-not $summary.passed) {
    exit 1
}
