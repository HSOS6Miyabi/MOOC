param(
    [string]$DatabaseUrl = $env:DATABASE_URL,
    [string]$AdminToken = $env:SMARTCOURSE_JAVA_ASYNC_ADMIN_TOKEN,
    [string]$PistonRoot = 'http://127.0.0.1:18321',
    [int]$ApiPort = 18308,
    [string]$BinaryPath = ''
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$testRoot = Join-Path $root 'tests/.local/java-async-e2e'
$null = New-Item -ItemType Directory -Force -Path $testRoot

if ([string]::IsNullOrWhiteSpace($DatabaseUrl)) { throw 'Set DATABASE_URL or pass -DatabaseUrl.' }
if ([string]::IsNullOrWhiteSpace($AdminToken)) { throw 'Set SMARTCOURSE_JAVA_ASYNC_ADMIN_TOKEN or pass -AdminToken.' }
if ($AdminToken.Length -lt 32) { throw 'AdminToken must contain at least 32 characters.' }

New-Item -ItemType Directory -Force -Path (Join-Path $testRoot 'storage') | Out-Null
$exe = if ([string]::IsNullOrWhiteSpace($BinaryPath)) {
    if ($IsWindows) { Join-Path $root 'target/debug/smartcourse.exe' }
    else { Join-Path $root 'target/debug/smartcourse' }
}
else {
    [IO.Path]::GetFullPath($BinaryPath, $root)
}
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "SmartCourse executable not found: $exe" }

$apiOut = Join-Path $testRoot 'api.stdout.log'
$apiErr = Join-Path $testRoot 'api.stderr.log'
$workerOut = Join-Path $testRoot 'worker.stdout.log'
$workerErr = Join-Path $testRoot 'worker.stderr.log'
$environment = @{
    DATABASE_URL = $DatabaseUrl
    STORAGE_PATH = (Join-Path $testRoot 'storage')
    PUBLIC_URL = "http://127.0.0.1:$ApiPort"
    BIND_ADDRESS = "127.0.0.1:$ApiPort"
    ADMIN_TOKEN = $AdminToken
    PISTON_URL = $PistonRoot.TrimEnd('/')
    JAVA_RUNTIME_VERSION = '21.0.0'
    WORKER_ROLE = 'judge'
    WORKER_CONCURRENCY = '1'
    RUST_LOG = 'smartcourse=info'
    AI_BASE_URL = ''
    AI_MODEL = ''
    AI_API_KEY = ''
}

function Start-SmartCourseProcess {
    param(
        [string[]]$Arguments = @(),
        [Parameter(Mandatory)][string]$Stdout,
        [Parameter(Mandatory)][string]$Stderr
    )
    $parameters = @{
        FilePath = $exe
        ArgumentList = $Arguments
        WorkingDirectory = $root
        PassThru = $true
        RedirectStandardOutput = $Stdout
        RedirectStandardError = $Stderr
    }
    if ($IsWindows) { $parameters.WindowStyle = 'Hidden' }
    return Start-Process @parameters
}

$prior = @{}
foreach ($key in $environment.Keys) {
    $prior[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
    [Environment]::SetEnvironmentVariable($key, [string]$environment[$key], 'Process')
}
try {
    $api = Start-SmartCourseProcess -Stdout $apiOut -Stderr $apiErr
    $worker = Start-SmartCourseProcess -Arguments @('worker') -Stdout $workerOut -Stderr $workerErr
    "$($api.Id) $($worker.Id)" | Set-Content -LiteralPath (Join-Path $testRoot 'processes.txt')
    Write-Output ([ordered]@{
        api_pid = $api.Id
        worker_pid = $worker.Id
        api_root = "http://127.0.0.1:$ApiPort/api/v1"
        piston_root = $PistonRoot.TrimEnd('/')
        database_url = $DatabaseUrl
    } | ConvertTo-Json)
}
finally {
    foreach ($key in $environment.Keys) {
        [Environment]::SetEnvironmentVariable($key, $prior[$key], 'Process')
    }
}
