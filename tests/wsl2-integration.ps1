param(
    [ValidateSet('Ubuntu2')]
    [string]$Distribution = 'Ubuntu2'
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$resultRoot = Join-Path $repoRoot 'tests/.local/wsl2-validation'
$resultPath = Join-Path $resultRoot 'validation.json'
New-Item -ItemType Directory -Force -Path $resultRoot | Out-Null

$report = [ordered]@{
    distribution = $Distribution
    status = 'running'
    checks = [ordered]@{}
    details = [ordered]@{}
}

function Invoke-Wsl {
    param(
        [Parameter(Mandatory)][string[]]$Arguments,
        [switch]$IgnoreFailure
    )
    $output = @(& wsl.exe --distribution $Distribution --exec @Arguments 2>&1)
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0 -and -not $IgnoreFailure) {
        throw "WSL command failed ($exitCode): $($Arguments -join ' ')$([Environment]::NewLine)$($output -join [Environment]::NewLine)"
    }
    [pscustomobject]@{ ExitCode = $exitCode; Output = $output }
}

function Save-Report {
    $report | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $resultPath -Encoding utf8
}

if (-not $IsWindows) {
    throw 'The WSL2 Ubuntu2 validation must run on Windows.'
}
if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
    throw 'wsl.exe is unavailable.'
}

try {
    $wslList = @(& wsl.exe --list --verbose 2>&1) | ForEach-Object { ([string]$_) -replace "`0", '' }
    if ($LASTEXITCODE -ne 0) {
        throw "Unable to list WSL distributions: $($wslList -join [Environment]::NewLine)"
    }
    $ubuntu = $wslList | Where-Object { $_ -match '(?i)Ubuntu2' } | Select-Object -First 1
    if ([string]::IsNullOrWhiteSpace($ubuntu)) {
        throw 'The required WSL distribution Ubuntu2 is not installed.'
    }
    if ($ubuntu -notmatch '\s2\s*$') {
        throw "Ubuntu2 must run as WSL 2. Current entry: $ubuntu"
    }
    $report.checks.ubuntu2_wsl2 = $true
    $report.details.wsl_entry = $ubuntu.Trim()

    $cgroupFs = ((Invoke-Wsl -Arguments @('stat','-fc','%T','/sys/fs/cgroup')).Output -join '').Trim()
    if ($cgroupFs -ne 'cgroup2fs') {
        throw "Ubuntu2 does not expose cgroup v2. Filesystem type: $cgroupFs"
    }
    $report.checks.cgroup_v2 = $true
    $report.details.cgroup_filesystem = $cgroupFs

    $dockerVersion = ((Invoke-Wsl -Arguments @('docker','version','--format','{{.Server.Version}}')).Output -join '').Trim()
    if ([string]::IsNullOrWhiteSpace($dockerVersion)) {
        throw 'Docker Engine is unavailable inside Ubuntu2.'
    }
    $report.checks.docker_engine = $true
    $report.details.docker_version = $dockerVersion

    $dockerCgroup = ((Invoke-Wsl -Arguments @('docker','info','--format','{{.CgroupVersion}}')).Output -join '').Trim()
    if ($dockerCgroup -ne '2') {
        throw "Docker inside Ubuntu2 must use cgroup v2. Current version: $dockerCgroup"
    }
    $report.checks.docker_cgroup_v2 = $true

    $composeVersion = ((Invoke-Wsl -Arguments @('docker','compose','version','--short')).Output -join '').Trim()
    if ([string]::IsNullOrWhiteSpace($composeVersion)) {
        throw 'Docker Compose v2 is unavailable inside Ubuntu2.'
    }
    $report.checks.docker_compose = $true
    $report.details.compose_version = $composeVersion

    $linuxRoot = ((Invoke-Wsl -Arguments @('wslpath','-a','-u',$repoRoot)).Output -join '').Trim()
    if ([string]::IsNullOrWhiteSpace($linuxRoot)) {
        throw 'The repository path cannot be translated into Ubuntu2.'
    }
    $repoCheck = Invoke-Wsl -Arguments @('bash','-lc',"cd '$($linuxRoot.Replace("'","'\''"))' && test -f compose.yaml && test -f compose.app.yaml && test -f compose.nginx.yaml")
    if ($repoCheck.ExitCode -ne 0) {
        throw 'Ubuntu2 cannot read the repository deployment files.'
    }
    $report.checks.repository_visible = $true
    $report.details.linux_repository = $linuxRoot
    Save-Report

    & (Join-Path $repoRoot 'tests/compose-deploy/compose-deploy.integration.ps1')
    $report.checks.production_compose = $true
    Save-Report

    & (Join-Path $repoRoot 'tests/media_worker.integration.ps1') -ApiPort '18312' -Image 'smartcourse:local'
    $report.checks.media_worker = $true
    Save-Report

    & (Join-Path $repoRoot 'tests/media_worker.integration.ps1') -ApiPort '18313' -Image 'smartcourse:local' -WorkerLifecycleOnly
    $report.checks.media_worker_lifecycle = $true
    Save-Report

    & (Join-Path $repoRoot 'tests/backup-restore.integration.ps1') -Distribution $Distribution -Image 'timescale/timescaledb:2.29.1-pg18@sha256:373eb0fee9c0f8e0b4b0d4e74c7d0dd463dce05de6b49982701c4b540e94cba0'
    $report.checks.backup_restore = $true

    $report.status = 'success'
    Save-Report
    Write-Output $resultPath
}
catch {
    $report.status = 'failed'
    $report.details.error = $_.Exception.Message
    Save-Report
    throw
}
