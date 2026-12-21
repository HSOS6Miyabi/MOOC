[CmdletBinding()]
param(
    [string]$Distribution = 'Ubuntu2',
    [string]$Image = 'timescale/timescaledb:2.29.1-pg18@sha256:373eb0fee9c0f8e0b4b0d4e74c7d0dd463dce05de6b49982701c4b540e94cba0',
    [string]$BaseContainer = 'smartcourse-backup-restore-test-pg',
    [string]$BaseVolume = 'smartcourse-backup-restore-test-data',
    [string]$DatabaseUser = 'backup_admin'
)

$ErrorActionPreference = 'Stop'

$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$LocalRoot = Join-Path $ProjectRoot 'tests/.local/backup-restore-validation'
New-Item -ItemType Directory -Path $LocalRoot -Force | Out-Null

$RunName = 'run-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
$RunPath = Join-Path $LocalRoot $RunName
New-Item -ItemType Directory -Path $RunPath -Force | Out-Null

$SourceStorage = Join-Path $RunPath 'source-storage'
$BackupRoot = Join-Path $RunPath 'backups'
$TargetStorage = Join-Path $RunPath 'target-storage-empty'
$DbRejectionStorage = Join-Path $RunPath 'target-storage-db-rejection'
$StorageRejectionStorage = Join-Path $RunPath 'target-storage-storage-rejection'
New-Item -ItemType Directory -Path $SourceStorage, $BackupRoot, $TargetStorage, $DbRejectionStorage, $StorageRejectionStorage -Force | Out-Null

$BackupLog = Join-Path $RunPath 'backup.log'
$RestoreLog = Join-Path $RunPath 'restore-empty.log'
$DbRejectionLog = Join-Path $RunPath 'restore-nonempty-db.log'
$StorageRejectionLog = Join-Path $RunPath 'restore-nonempty-storage.log'
$ReportPath = Join-Path $RunPath 'validation-report.json'

$Report = [ordered]@{
    status = 'running'
    run_directory = $RunPath
    distribution = $Distribution
    image = $Image
    container = $null
    volume = $null
    host_port_mapping = $null
    backup_directory = $null
    logs = [ordered]@{
        backup = $BackupLog
        restore_empty = $RestoreLog
        restore_nonempty_database = $DbRejectionLog
        restore_nonempty_storage = $StorageRejectionLog
    }
}

function Invoke-Docker {
    param([Parameter(Mandatory)][string[]]$Arguments)

    if ($IsWindows) {
        $Output = @(& wsl.exe -d $Distribution --exec docker @Arguments 2>&1)
    }
    else {
        $Output = @(& docker @Arguments 2>&1)
    }
    if ($LASTEXITCODE -ne 0) {
        $Details = (($Output | ForEach-Object { [string]$_ }) -join [Environment]::NewLine).Trim()
        $Message = "Docker command failed: docker $($Arguments -join ' ')"
        if (-not [string]::IsNullOrWhiteSpace($Details)) {
            $Message += [Environment]::NewLine + $Details
        }
        throw $Message
    }
    return $Output
}

function Test-DockerObjectExists {
    param(
        [Parameter(Mandatory)][ValidateSet('container', 'volume')][string]$Type,
        [Parameter(Mandatory)][string]$Name
    )

    $Arguments = if ($Type -eq 'container') { @('inspect',$Name) } else { @('volume','inspect',$Name) }
    if ($IsWindows) {
        & wsl.exe -d $Distribution --exec docker @Arguments *> $null
    }
    else {
        & docker @Arguments *> $null
    }
    return ($LASTEXITCODE -eq 0)
}

function Invoke-Psql {
    param(
        [Parameter(Mandatory)][string]$Database,
        [Parameter(Mandatory)][string]$Sql
    )

    $Output = @(Invoke-Docker -Arguments @(
            'exec', $ContainerName, 'psql', '-U', $DatabaseUser, '-d', $Database,
            '-v', 'ON_ERROR_STOP=1', '-Atc', $Sql
        ))
    return (($Output | ForEach-Object { [string]$_ }) -join "`n").Trim()
}

function Assert-Equal {
    param(
        [Parameter(Mandatory)][string]$Expected,
        [Parameter(Mandatory)][string]$Actual,
        [Parameter(Mandatory)][string]$Message
    )

    if ($Expected -cne $Actual) {
        throw "$Message Expected [$Expected], received [$Actual]."
    }
}

function Invoke-BackupScript {
    $Arguments = @{
        Distribution = $Distribution
        Container = $ContainerName
        Database = 'backup_source'
        DatabaseUser = $DatabaseUser
        StoragePath = $SourceStorage
        BackupRoot = $BackupRoot
    }

    try {
        $Output = @(& $BackupScript @Arguments 2>&1)
        $Output | Set-Content -LiteralPath $BackupLog -Encoding utf8
        return $Output
    } catch {
        $_.Exception.ToString() | Set-Content -LiteralPath $BackupLog -Encoding utf8
        throw
    }
}

function Invoke-RestoreScript {
    param(
        [Parameter(Mandatory)][string]$Database,
        [Parameter(Mandatory)][string]$StoragePath,
        [Parameter(Mandatory)][string]$LogPath,
        [switch]$ExpectFailure
    )

    $Arguments = @{
        BackupPath = $BackupPath
        Distribution = $Distribution
        Container = $ContainerName
        Database = $Database
        DatabaseUser = $DatabaseUser
        StoragePath = $StoragePath
    }
    $Output = @()
    $Failed = $false
    $ErrorMessage = $null

    try {
        $Output = @(& $RestoreScript @Arguments 2>&1)
    } catch {
        $Failed = $true
        $ErrorMessage = $_.Exception.Message
        $Output += $ErrorMessage
    }

    $Output | Set-Content -LiteralPath $LogPath -Encoding utf8

    if ($ExpectFailure) {
        if (-not $Failed) {
            throw "Restore unexpectedly succeeded for database '$Database'."
        }
        return $ErrorMessage
    }

    if ($Failed) {
        throw $ErrorMessage
    }
    return (($Output | ForEach-Object { [string]$_ }) -join "`n").Trim()
}

$BackupScript = Join-Path $ProjectRoot 'deploy\Backup.ps1'
$RestoreScript = Join-Path $ProjectRoot 'deploy\Restore.ps1'
$ContainerName = $BaseContainer
$VolumeName = $BaseVolume
$ForbiddenContainers = @('smartcourse-postgres', 'smartcourse-piston-test', 'smartcourse-piston-test-limits')
$ForbiddenVolumes = @('smartcourse-postgres-data')

$CleanupErrors = [System.Collections.Generic.List[string]]::new()

try {
    if ($BaseContainer -in $ForbiddenContainers -or $BaseVolume -in $ForbiddenVolumes) {
        throw 'The requested test name is reserved for an existing service.'
    }
    if (-not (Test-Path -LiteralPath $BackupScript -PathType Leaf) -or -not (Test-Path -LiteralPath $RestoreScript -PathType Leaf)) {
        throw 'The production backup and restore scripts are required.'
    }
    if ($IsWindows) {
        if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { throw 'wsl.exe is required on Windows.' }
        & wsl.exe -d $Distribution --exec docker version *> $null
    }
    else {
        if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'docker is required.' }
        & docker version *> $null
    }
    if ($LASTEXITCODE -ne 0) { throw 'Docker is unavailable.' }

    $NameSuffix = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
    if ((Test-DockerObjectExists -Type container -Name $ContainerName) -or (Test-DockerObjectExists -Type volume -Name $VolumeName)) {
        do {
            $ContainerName = "$BaseContainer-$NameSuffix"
            $VolumeName = "$BaseVolume-$NameSuffix"
            $NameSuffix = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
        } while ((Test-DockerObjectExists -Type container -Name $ContainerName) -or (Test-DockerObjectExists -Type volume -Name $VolumeName))
    }

    $Report.container = $ContainerName
    $Report.volume = $VolumeName

    $DatabasePassword = [Guid]::NewGuid().ToString('N')
    Invoke-Docker -Arguments @(
        'run', '--detach', '--name', $ContainerName,
        '--env', "POSTGRES_USER=$DatabaseUser",
        '--env', "POSTGRES_PASSWORD=$DatabasePassword",
        '--env', 'POSTGRES_DB=postgres',
        '--env', 'TIMESCALEDB_TELEMETRY=off',
        '--volume', "${VolumeName}:/var/lib/postgresql",
        $Image
    ) | Out-Null

    # The PostgreSQL 18+ image expects a volume at its parent directory,
    # and initial setup uses a temporary Unix-only server. A real TCP
    # query inside the network namespace proves the final listener is ready.
    $Ready = $false
    for ($Attempt = 0; $Attempt -lt 60; $Attempt++) {
        $State = ''
        try {
            $State = ((Invoke-Docker -Arguments @('inspect', '--format', '{{.State.Status}}', $ContainerName)) -join '').Trim()
            if ($State -in @('exited', 'dead')) { break }
            if ($State -eq 'running') {
                $Probe = @(Invoke-Docker -Arguments @(
                    'exec', $ContainerName, 'sh', '-c',
                    'PGPASSWORD="$POSTGRES_PASSWORD" PGCONNECT_TIMEOUT=2 exec psql -X -w -h 127.0.0.1 -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -Atc "SELECT 1"'
                ))
                if ((($Probe -join "")).Trim() -eq '1') {
                    $Ready = $true
                    break
                }
            }
        }
        catch {
            # A failed query is not a ready container; retry for a bounded time.
        }
        Start-Sleep -Milliseconds 500
    }
    if (-not $Ready) {
        try {
            $Output = @(Invoke-Docker -Arguments @('logs', '--tail', '120', $ContainerName))
            (($Output -join [Environment]::NewLine).Replace($DatabasePassword, '[REDACTED]')) |
                Set-Content -LiteralPath (Join-Path $RunPath 'postgres-startup.log') -Encoding utf8
        }
        catch {
            # Keep the original startup failure if diagnostic collection fails.
        }
        throw "The isolated PostgreSQL container did not reach its final ready state (state: $State)."
    }

    $PortBindings = ((Invoke-Docker -Arguments @('inspect', '--format', '{{json .HostConfig.PortBindings}}', $ContainerName)) -join '').Trim()
    Assert-Equal -Expected '{}' -Actual $PortBindings -Message 'The test container must not expose a host port.'
    $Report.host_port_mapping = $PortBindings

    foreach ($Database in @('backup_source', 'backup_target_empty', 'backup_target_nonempty_db', 'backup_target_nonempty_storage')) {
        Invoke-Psql -Database 'postgres' -Sql "CREATE DATABASE $Database" | Out-Null
    }

    Invoke-Psql -Database 'backup_source' -Sql "CREATE TABLE synthetic_records (id integer PRIMARY KEY, label text NOT NULL, quantity integer NOT NULL); INSERT INTO synthetic_records (id,label,quantity) VALUES (1,'alpha',7),(2,'beta',11),(3,'gamma',13);" | Out-Null
    Invoke-Psql -Database 'backup_target_nonempty_db' -Sql "CREATE TABLE preexisting_records (id integer PRIMARY KEY, note text NOT NULL); INSERT INTO preexisting_records VALUES (1,'keep-this-row');" | Out-Null
    Set-Content -LiteralPath (Join-Path $SourceStorage 'source-marker.txt') -Value 'synthetic-storage-marker-v1' -Encoding utf8

    $SourceRows = Invoke-Psql -Database 'backup_source' -Sql "SELECT id || '|' || label || '|' || quantity FROM synthetic_records ORDER BY id"
    Assert-Equal -Expected "1|alpha|7`n2|beta|11`n3|gamma|13" -Actual $SourceRows -Message 'The source database fixture is incorrect.'

    # Keep two time partitions and shared dates across providers, matching the
    # production hypertable key shape. The normal script must preserve both.
    $HistoryFixture = @'
CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE TABLE public.storage_usage_history (
    day date NOT NULL, provider_key text NOT NULL,
    asset_count bigint NOT NULL, logical_bytes bigint NOT NULL,
    stored_bytes bigint NOT NULL, recycled_bytes bigint NOT NULL,
    PRIMARY KEY (day, provider_key)
);
SELECT public.create_hypertable('public.storage_usage_history'::regclass,
    public.by_range('day', INTERVAL '30 days'), create_default_indexes => false);
INSERT INTO public.storage_usage_history VALUES
    ('2025-01-01', 'local', 3, 4096, 1024, 128),
    ('2025-01-01', 'remote', 5, 8192, 2048, 256),
    ('2025-04-01', 'local', 7, 16384, 4096, 512);
'@
    Invoke-Psql -Database 'backup_source' -Sql $HistoryFixture | Out-Null
    $HistoryQuery = "SELECT day || '|' || provider_key || '|' || asset_count || '|' || logical_bytes || '|' || stored_bytes || '|' || recycled_bytes FROM public.storage_usage_history ORDER BY day, provider_key"
    $ChunksQuery = "SELECT count(*) FROM timescaledb_information.chunks WHERE hypertable_schema = 'public' AND hypertable_name = 'storage_usage_history'"
    $SourceHistory = Invoke-Psql -Database 'backup_source' -Sql $HistoryQuery
    Assert-Equal -Expected "2025-01-01|local|3|4096|1024|128`n2025-01-01|remote|5|8192|2048|256`n2025-04-01|local|7|16384|4096|512" -Actual $SourceHistory -Message 'The TimescaleDB source data fixture is incorrect.'
    Assert-Equal -Expected '2' -Actual (Invoke-Psql -Database 'backup_source' -Sql $ChunksQuery) -Message 'The fixture must contain exactly two TimescaleDB chunks.'

    Invoke-BackupScript | Out-Null
    $BackupPath = Get-ChildItem -LiteralPath $BackupRoot -Directory | Sort-Object Name | Select-Object -Last 1 -ExpandProperty FullName
    if ([string]::IsNullOrWhiteSpace($BackupPath)) {
        throw 'The backup script did not produce a backup directory.'
    }
    $Report.backup_directory = $BackupPath
    if (-not (Test-Path -LiteralPath (Join-Path $BackupPath 'database.dump') -PathType Leaf) -or -not (Test-Path -LiteralPath (Join-Path $BackupPath 'storage') -PathType Container)) {
        throw 'The backup output is incomplete.'
    }

    Invoke-RestoreScript -Database 'backup_target_empty' -StoragePath $TargetStorage -LogPath $RestoreLog | Out-Null
    $TargetRows = Invoke-Psql -Database 'backup_target_empty' -Sql "SELECT id || '|' || label || '|' || quantity FROM synthetic_records ORDER BY id"
    Assert-Equal -Expected $SourceRows -Actual $TargetRows -Message 'The restored database rows do not match the source rows.'
    $TargetHistory = Invoke-Psql -Database 'backup_target_empty' -Sql $HistoryQuery
    $TargetChunks = Invoke-Psql -Database 'backup_target_empty' -Sql $ChunksQuery
    Assert-Equal -Expected $SourceHistory -Actual $TargetHistory -Message 'Restored TimescaleDB history differs from the source.'
    Assert-Equal -Expected '2' -Actual $TargetChunks -Message 'The restored history is missing its two TimescaleDB chunks.'
    Assert-Equal -Expected 'off' -Actual (Invoke-Psql -Database 'backup_target_empty' -Sql 'SHOW timescaledb.restoring') -Message 'The target was left in TimescaleDB restore mode.'
    $RestoredMarker = Get-Content -LiteralPath (Join-Path $TargetStorage 'source-marker.txt') -Raw
    Assert-Equal -Expected 'synthetic-storage-marker-v1' -Actual $RestoredMarker.TrimEnd("`r", "`n") -Message 'The restored storage marker does not match the source marker.'

    $DbRejectionMessage = Invoke-RestoreScript -Database 'backup_target_nonempty_db' -StoragePath $DbRejectionStorage -LogPath $DbRejectionLog -ExpectFailure
    Assert-Equal -Expected 'Restore requires an empty database. Stop the application and use a new database.' -Actual $DbRejectionMessage -Message 'The non-empty database precondition message changed.'
    Assert-Equal -Expected '1' -Actual (Invoke-Psql -Database 'backup_target_nonempty_db' -Sql "SELECT count(*) FROM pg_tables WHERE schemaname='public'") -Message 'The non-empty database changed after rejection.'
    Assert-Equal -Expected '1|keep-this-row' -Actual (Invoke-Psql -Database 'backup_target_nonempty_db' -Sql 'SELECT id || ''|'' || note FROM preexisting_records ORDER BY id') -Message 'The pre-existing database row changed after rejection.'
    $DbRejectionItemCount = @((Get-ChildItem -LiteralPath $DbRejectionStorage -Force)).Count
    Assert-Equal -Expected '0' -Actual ([string]$DbRejectionItemCount) -Message 'The database rejection storage directory was modified.'

    Set-Content -LiteralPath (Join-Path $StorageRejectionStorage 'preexisting-storage.txt') -Value 'must-remain-untouched' -Encoding utf8
    $StorageRejectionMessage = Invoke-RestoreScript -Database 'backup_target_nonempty_storage' -StoragePath $StorageRejectionStorage -LogPath $StorageRejectionLog -ExpectFailure
    Assert-Equal -Expected 'Restore requires an empty storage directory.' -Actual $StorageRejectionMessage -Message 'The non-empty storage precondition message changed.'
    Assert-Equal -Expected '0' -Actual (Invoke-Psql -Database 'backup_target_nonempty_storage' -Sql "SELECT count(*) FROM pg_tables WHERE schemaname='public'") -Message 'The empty database changed after storage rejection.'
    Assert-Equal -Expected 'must-remain-untouched' -Actual (Get-Content -LiteralPath (Join-Path $StorageRejectionStorage 'preexisting-storage.txt') -Raw).TrimEnd("`r", "`n") -Message 'The pre-existing storage file changed after rejection.'

    $Report.status = 'passed'
    $Report.results = [ordered]@{
        source_rows = $SourceRows -split "`n"
        target_rows = $TargetRows -split "`n"
        restored_timescale_history = $TargetHistory -split "`n"
        restored_timescale_chunks = [int]$TargetChunks
        restored_storage_marker = $RestoredMarker.TrimEnd("`r", "`n")
        rejected_nonempty_database = $DbRejectionMessage
        rejected_nonempty_storage = $StorageRejectionMessage
    }
} catch {
    $Report.status = 'failed'
    $Report.error = $_.Exception.Message
    throw
} finally {
    try {
        if (Test-DockerObjectExists -Type container -Name $ContainerName) {
            $null = Invoke-Docker -Arguments @('rm','--force',$ContainerName)
        }
    }
    catch {
        $CleanupErrors.Add("container cleanup: $($_.Exception.Message)")
    }
    try {
        if (Test-DockerObjectExists -Type volume -Name $VolumeName) {
            $null = Invoke-Docker -Arguments @('volume','rm','--force',$VolumeName)
        }
    }
    catch {
        $CleanupErrors.Add("volume cleanup: $($_.Exception.Message)")
    }
    if ($CleanupErrors.Count -gt 0) {
        $Report.status = 'failed'
        $Report.cleanup_errors = @($CleanupErrors)
    }
    $Report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ReportPath -Encoding utf8
    if ($CleanupErrors.Count -gt 0) {
        throw ($CleanupErrors -join '; ')
    }
}

Write-Output $ReportPath
