param(
    [string]$DatabaseUrl = $env:DATABASE_URL,
    [string]$BinaryPath = 'target/debug/smartcourse',
    [string]$LdapUrl = $env:LDAP_URL,
    [string]$Username = $env:SMARTCOURSE_TEST_LDAP_USER,
    [string]$AllowedOrigin = 'http://localhost:5173'
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$binary = if ([IO.Path]::IsPathRooted($BinaryPath)) { $BinaryPath } else { Join-Path $root $BinaryPath }
$binary = (Resolve-Path -LiteralPath $binary).Path
if ([string]::IsNullOrWhiteSpace($DatabaseUrl)) { throw 'DATABASE_URL is required.' }
if ([string]::IsNullOrWhiteSpace($LdapUrl)) { throw 'LDAP_URL is required.' }
if ([string]::IsNullOrWhiteSpace($Username)) { throw 'SMARTCOURSE_TEST_LDAP_USER is required.' }
$psql = Get-Command psql -ErrorAction Stop
$temp = Join-Path ([IO.Path]::GetTempPath()) ('smartcourse-identity-sync-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
$process = $null
$userId = [Guid]::NewGuid().ToString()

function Invoke-Sql([string]$Sql) {
    $output = $Sql | & $psql.Source $DatabaseUrl -v ON_ERROR_STOP=1 -A -t -q
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL identity-sync fixture operation failed.' }
    return (($output -join [Environment]::NewLine).Trim())
}

function Invoke-Json([string]$Method,[string]$Url,[object]$Body=$null) {
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($Method),$Url)
    $null = $request.Headers.TryAddWithoutValidation('Origin',$AllowedOrigin)
    if ($null -ne $Body) {
        $json = ConvertTo-Json $Body -Depth 10 -Compress
        $request.Content = [Net.Http.StringContent]::new($json,[Text.Encoding]::UTF8,'application/json')
    }
    $client = [Net.Http.HttpClient]::new()
    try {
        $response = $client.SendAsync($request).GetAwaiter().GetResult()
        $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        return [pscustomobject]@{ Status=[int]$response.StatusCode; Text=$text }
    }
    finally {
        $client.Dispose()
        $request.Dispose()
    }
}

function Wait-Health([int]$Port,[Diagnostics.Process]$Process) {
    for ($attempt=0; $attempt -lt 60; $attempt++) {
        $Process.Refresh()
        if ($Process.HasExited) { throw "Identity-sync API exited with code $($Process.ExitCode)." }
        try {
            $response = Invoke-Json GET "http://127.0.0.1:$Port/api/v1/health"
            if ($response.Status -eq 200) { return }
        } catch {}
        Start-Sleep -Milliseconds 250
    }
    throw "Identity-sync API on port $Port did not become ready."
}

function Stop-TestProcess {
    if ($null -ne $script:process) {
        $script:process.Refresh()
        if (-not $script:process.HasExited) {
            Stop-Process -Id $script:process.Id -Force
            $script:process.WaitForExit(5000) | Out-Null
        }
        $script:process = $null
    }
}

function Run-Mode(
    [string]$Mode,
    [int]$Port,
    [string]$InitialName,
    [string]$InitialEmail,
    [string]$InitialStudentNo,
    [string]$InitialDepartment,
    [string]$ExpectedName,
    [string]$ExpectedEmail,
    [string]$ExpectedStudentNo,
    [string]$ExpectedDepartment
) {
    Invoke-Sql "DELETE FROM sessions WHERE user_id='$userId'::uuid; UPDATE users SET display_name='$InitialName',email='$InitialEmail',student_no='$InitialStudentNo',department='$InitialDepartment' WHERE id='$userId'::uuid;" | Out-Null

    $names = @('DATABASE_URL','ADMIN_TOKEN','BIND_ADDRESS','PUBLIC_URL','STORAGE_PATH','LDAP_URL','LDAP_BASE_DN','LDAP_ALLOW_INSECURE','IDENTITY_SYNC_MODE','RUST_LOG')
    $prior = @{}
    foreach ($name in $names) { $prior[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
    try {
        $env:DATABASE_URL = $DatabaseUrl
        $env:ADMIN_TOKEN = 'identity-sync-test-admin-token-2026'
        $env:BIND_ADDRESS = "127.0.0.1:$Port"
        $env:PUBLIC_URL = $AllowedOrigin
        $env:STORAGE_PATH = $temp
        $env:LDAP_URL = $LdapUrl
        $env:LDAP_BASE_DN = 'dc=example,dc=test'
        $env:LDAP_ALLOW_INSECURE = 'true'
        $env:IDENTITY_SYNC_MODE = $Mode
        $env:RUST_LOG = 'warn'
        $start = @{
            FilePath=$binary
            WorkingDirectory=$root
            PassThru=$true
            RedirectStandardOutput=(Join-Path $temp "$Mode.stdout.log")
            RedirectStandardError=(Join-Path $temp "$Mode.stderr.log")
        }
        if ($IsWindows) { $start.WindowStyle='Hidden' }
        $script:process = Start-Process @start
    }
    finally {
        foreach ($name in $names) {
            [Environment]::SetEnvironmentVariable($name,$prior[$name],'Process')
        }
    }

    try {
        Wait-Health -Port $Port -Process $script:process
        $login = Invoke-Json POST "http://127.0.0.1:$Port/api/v1/auth/ldap" @{ username=$Username; password='test-password' }
        if ($login.Status -ne 200) { throw "$Mode LDAP login returned HTTP $($login.Status): $($login.Text)" }
        $profile = Invoke-Sql "SELECT concat_ws('|',display_name,email,student_no,department) FROM users WHERE id='$userId'::uuid;"
        $expected = "$ExpectedName|$ExpectedEmail|$ExpectedStudentNo|$ExpectedDepartment"
        if ($profile -ne $expected) { throw "$Mode profile mismatch. Expected '$expected', received '$profile'." }
        Write-Output "PASS identity sync mode $Mode => $profile"
    }
    finally {
        Stop-TestProcess
    }
}

try {
    $escapedUser = $Username.Replace("'","''")
    Invoke-Sql "DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username='$escapedUser'); DELETE FROM users WHERE username='$escapedUser'; INSERT INTO users(id,username,display_name,email,student_no,department,platform_role,external_id) VALUES('$userId','$escapedUser','Local Name','local@example.test','','','student','$escapedUser');" | Out-Null

    Run-Mode -Mode 'refresh' -Port 18318 -InitialName 'Local Name' -InitialEmail 'local@example.test' -InitialStudentNo '' -InitialDepartment '' -ExpectedName 'LDAP Test User' -ExpectedEmail 'ldap-test@example.test' -ExpectedStudentNo 'TEST-001' -ExpectedDepartment 'QA'
    Run-Mode -Mode 'fill_missing' -Port 18319 -InitialName 'Local Name' -InitialEmail 'local@example.test' -InitialStudentNo '' -InitialDepartment '' -ExpectedName 'Local Name' -ExpectedEmail 'local@example.test' -ExpectedStudentNo 'TEST-001' -ExpectedDepartment 'QA'
    Run-Mode -Mode 'preserve' -Port 18320 -InitialName 'Local Name' -InitialEmail 'local@example.test' -InitialStudentNo 'LOCAL-001' -InitialDepartment 'LOCAL' -ExpectedName 'Local Name' -ExpectedEmail 'local@example.test' -ExpectedStudentNo 'LOCAL-001' -ExpectedDepartment 'LOCAL'
}
finally {
    Stop-TestProcess
    try { Invoke-Sql "DELETE FROM sessions WHERE user_id='$userId'::uuid; DELETE FROM users WHERE id='$userId'::uuid;" | Out-Null } catch {}
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Recurse -Force }
}
