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
    if (-not $Resolved.StartsWith($ProjectRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'The path must be inside the project workspace.' }
    return $Resolved
}
$Backup = WorkspacePath $BackupPath
$Target = WorkspacePath $StoragePath
$Manifest = Get-Content -LiteralPath (Join-Path $Backup 'manifest.json') -Raw | ConvertFrom-Json
if ($Manifest.format_version -ne 1) { throw 'Unsupported backup format.' }
$Dump = Join-Path $Backup 'database.dump'
$Files = Join-Path $Backup 'storage'
if (-not (Test-Path -LiteralPath $Dump -PathType Leaf) -or -not (Test-Path -LiteralPath $Files -PathType Container)) { throw 'Backup files are incomplete.' }
if ((Test-Path -LiteralPath $Target) -and (Get-ChildItem -LiteralPath $Target -Force | Select-Object -First 1)) { throw 'Restore requires an empty storage directory.' }
$Tables = & wsl.exe --distribution $Distribution --exec docker exec $Container psql -U $DatabaseUser -d $Database -Atc "SELECT count(*) FROM pg_tables WHERE schemaname='public'"
if ($LASTEXITCODE -ne 0) { throw 'Unable to inspect the restore database.' }
if ([int]($Tables | Select-Object -Last 1) -ne 0) { throw 'Restore requires an empty database. Stop the application and use a new database.' }
$LinuxDump = (& wsl.exe --distribution $Distribution --exec wslpath -a $Dump).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve the database backup path.' }
$RemoteDump = '/tmp/smartcourse-restore-' + [Guid]::NewGuid().ToString('N') + '.dump'
& wsl.exe --distribution $Distribution --exec docker cp $LinuxDump "${Container}:$RemoteDump"
if ($LASTEXITCODE -ne 0) { throw 'Unable to copy the database backup.' }
if (-not (Test-Path -LiteralPath $Target)) { New-Item -ItemType Directory -Path $Target -Force | Out-Null }
Get-ChildItem -LiteralPath $Files -Force | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $Target -Recurse }
& wsl.exe --distribution $Distribution --exec docker exec $Container pg_restore -U $DatabaseUser -d $Database --no-owner --single-transaction --exit-on-error $RemoteDump
if ($LASTEXITCODE -ne 0) { throw 'Database restore failed.' }
Write-Output 'Database and storage restored.'
