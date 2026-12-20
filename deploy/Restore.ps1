param(
    [Parameter(Mandatory)][string]$BackupPath,
    [string]$Distribution = 'Ubuntu2',
    [string]$Container = 'smartcourse-postgres',
    [string]$Database = 'smartcourse',
    [string]$DatabaseUser = 'smartcourse',
    [string]$StoragePath = 'storage'
)
$ErrorActionPreference = 'Stop'

$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))

function WorkspacePath([string]$Value) {
    $Resolved = [IO.Path]::GetFullPath($Value, $ProjectRoot)
    if (-not $Resolved.StartsWith($ProjectRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The path must be inside the project workspace.'
    }
    return $Resolved
}

function Invoke-Docker {
    param([Parameter(Mandatory)][string[]]$Arguments)
    if ($IsWindows) {
        & wsl.exe --distribution $Distribution --exec docker @Arguments
    }
    else {
        & docker @Arguments
    }
    if ($LASTEXITCODE -ne 0) {
        throw "Docker command failed: docker $($Arguments -join ' ')"
    }
}

function ContainerHostPath([string]$Value) {
    if (-not $IsWindows) { return $Value }
    $Converted = & wsl.exe --distribution $Distribution --exec wslpath -a $Value
    if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve a workspace path for Docker.' }
    return (($Converted -join '').Trim())
}

$Backup = WorkspacePath $BackupPath
$Target = WorkspacePath $StoragePath
$ManifestPath = Join-Path $Backup 'manifest.json'
if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
    throw 'Backup manifest is missing.'
}
$Manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
if ($Manifest.format_version -ne 1) {
    throw 'Unsupported backup format.'
}

$Dump = Join-Path $Backup 'database.dump'
$Files = Join-Path $Backup 'storage'
if (-not (Test-Path -LiteralPath $Dump -PathType Leaf) -or -not (Test-Path -LiteralPath $Files -PathType Container)) {
    throw 'Backup files are incomplete.'
}
if ((Test-Path -LiteralPath $Target) -and (Get-ChildItem -LiteralPath $Target -Force | Select-Object -First 1)) {
    throw 'Restore requires an empty storage directory.'
}

if ($IsWindows) {
    $Tables = & wsl.exe --distribution $Distribution --exec docker exec $Container psql -U $DatabaseUser -d $Database -Atc "SELECT count(*) FROM pg_tables WHERE schemaname='public'"
}
else {
    $Tables = & docker exec $Container psql -U $DatabaseUser -d $Database -Atc "SELECT count(*) FROM pg_tables WHERE schemaname='public'"
}
if ($LASTEXITCODE -ne 0) {
    throw 'Unable to inspect the restore database.'
}
if ([int]($Tables | Select-Object -Last 1) -ne 0) {
    throw 'Restore requires an empty database. Stop the application and use a new database.'
}

$DockerDump = ContainerHostPath $Dump
$RemoteDump = '/tmp/smartcourse-restore-' + [Guid]::NewGuid().ToString('N') + '.dump'
try {
    Invoke-Docker @('cp',$DockerDump,"${Container}:$RemoteDump")
    if (-not (Test-Path -LiteralPath $Target)) {
        New-Item -ItemType Directory -Path $Target -Force | Out-Null
    }
    Get-ChildItem -LiteralPath $Files -Force | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination $Target -Recurse
    }
    $Sql = @('exec',$Container,'psql','-U',$DatabaseUser,'-d',$Database,'-X','-v','ON_ERROR_STOP=1','-c')
    Invoke-Docker ($Sql + 'CREATE EXTENSION IF NOT EXISTS timescaledb')
    Invoke-Docker ($Sql + 'SELECT public.timescaledb_pre_restore()')
    try {
        Invoke-Docker @('exec',$Container,'pg_restore','-U',$DatabaseUser,'-d',$Database,'--no-owner','--single-transaction','--exit-on-error',$RemoteDump)
    }
    catch {
        try {
            Invoke-Docker ($Sql + 'SELECT public.timescaledb_post_restore()')
        }
        catch {
            Write-Warning 'Unable to reset TimescaleDB restore mode; run timescaledb_post_restore() before using this database.'
        }
        throw
    }
    Invoke-Docker ($Sql + 'SELECT public.timescaledb_post_restore()')
}
catch {
    if (Test-Path -LiteralPath $Target) {
        Get-ChildItem -LiteralPath $Target -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    }
    throw
}
finally {
    try { Invoke-Docker @('exec',$Container,'rm','-f',$RemoteDump) } catch {}
}

Write-Output 'Database and storage restored.'
