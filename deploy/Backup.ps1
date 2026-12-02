param(
    [string]$Distribution = 'Ubuntu2',
    [string]$Container = 'smartcourse-postgres',
    [string]$Database = 'smartcourse',
    [string]$DatabaseUser = 'smartcourse',
    [string]$StoragePath = 'storage',
    [string]$BackupRoot = '.local/backups'
)
$ErrorActionPreference = 'Stop'
$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
function WorkspacePath([string]$Value) {
    $Resolved = [IO.Path]::GetFullPath($Value, $ProjectRoot)
    if (-not $Resolved.StartsWith($ProjectRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'The path must be inside the project workspace.' }
    return $Resolved
}
$Source = WorkspacePath $StoragePath
$Root = WorkspacePath $BackupRoot
if (-not (Test-Path -LiteralPath $Source -PathType Container)) { throw 'Storage directory does not exist.' }
$Stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffffffZ')
$Destination = Join-Path $Root $Stamp
if (Test-Path -LiteralPath $Destination) { throw 'Backup destination already exists.' }
New-Item -ItemType Directory -Path $Destination -Force | Out-Null
$RemoteDump = "/tmp/smartcourse-$Stamp.dump"
& wsl.exe --distribution $Distribution --exec docker exec $Container pg_dump -U $DatabaseUser -d $Database -Fc -f $RemoteDump
if ($LASTEXITCODE -ne 0) { throw 'Database backup failed.' }
$LinuxDestination = (& wsl.exe --distribution $Distribution --exec wslpath -a $Destination).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve the backup path.' }
& wsl.exe --distribution $Distribution --exec docker cp "${Container}:$RemoteDump" "$LinuxDestination/database.dump"
if ($LASTEXITCODE -ne 0) { throw 'Unable to copy the database backup.' }
Copy-Item -LiteralPath $Source -Destination (Join-Path $Destination 'storage') -Recurse
@{format_version = 1; created_at = [DateTime]::UtcNow.ToString('o'); database = $Database; storage_directory = 'storage'} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Destination 'manifest.json') -Encoding utf8
Write-Output $Destination
