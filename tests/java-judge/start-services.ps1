$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$testRoot = Join-Path $root 'tests/.local/java-async-e2e'
$null = New-Item -ItemType Directory -Force -Path $testRoot
$dbPassword = $env:SMARTCOURSE_JAVA_ASYNC_DB_PASSWORD
$adminToken = $env:SMARTCOURSE_JAVA_ASYNC_ADMIN_TOKEN
if ([string]::IsNullOrWhiteSpace($dbPassword) -or [string]::IsNullOrWhiteSpace($adminToken)) { throw 'Set SMARTCOURSE_JAVA_ASYNC_DB_PASSWORD and SMARTCOURSE_JAVA_ASYNC_ADMIN_TOKEN.' }
New-Item -ItemType Directory -Force -Path (Join-Path $testRoot 'storage') | Out-Null
$exe = Join-Path $root 'target/debug/smartcourse.exe'
$apiOut = Join-Path $testRoot 'api.stdout.log'
$apiErr = Join-Path $testRoot 'api.stderr.log'
$workerOut = Join-Path $testRoot 'worker.stdout.log'
$workerErr = Join-Path $testRoot 'worker.stderr.log'
$environment = @{
    DATABASE_URL = "postgres://smartcourse:$dbPassword@127.0.0.1:18335/smartcourse"
    STORAGE_PATH = (Join-Path $testRoot 'storage')
    PUBLIC_URL = 'http://127.0.0.1:18308'
    BIND_ADDRESS = '127.0.0.1:18308'
    ADMIN_TOKEN = $adminToken
    PISTON_URL = 'http://127.0.0.1:18321'
    JAVA_RUNTIME_VERSION = '21.0.0'
    WORKER_ROLE = 'judge'
    WORKER_CONCURRENCY = '1'
    RUST_LOG = 'smartcourse=info'
    AI_BASE_URL = ''
    AI_MODEL = ''
    AI_API_KEY = ''
}
$prior = @{}
foreach ($key in $environment.Keys) {
    $prior[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
    [Environment]::SetEnvironmentVariable($key, [string]$environment[$key], 'Process')
}
try {
    $api = Start-Process -FilePath $exe -WorkingDirectory (Join-Path $root 'backend') -WindowStyle Hidden -PassThru -RedirectStandardOutput $apiOut -RedirectStandardError $apiErr
    $worker = Start-Process -FilePath $exe -ArgumentList @('worker') -WorkingDirectory (Join-Path $root 'backend') -WindowStyle Hidden -PassThru -RedirectStandardOutput $workerOut -RedirectStandardError $workerErr
    "$($api.Id) $($worker.Id)" | Set-Content -LiteralPath (Join-Path $testRoot 'processes.txt')
}
finally {
    foreach ($key in $environment.Keys) {
        [Environment]::SetEnvironmentVariable($key, $prior[$key], 'Process')
    }
}
