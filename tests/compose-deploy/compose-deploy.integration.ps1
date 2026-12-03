param(
    [switch]$BuildOnly,
    [switch]$SkipBuild,
    [switch]$KeepRunning
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$localRoot = Join-Path $repoRoot 'tests/.local/compose-deploy-validation'
$null = New-Item -ItemType Directory -Force -Path $localRoot
$runName = 'run-' + (Get-Date -Format 'yyyyMMddTHHmmssfffZ')
$runRoot = Join-Path $localRoot $runName
$storagePath = Join-Path $runRoot 'storage'
$resultPath = Join-Path $runRoot 'validation.json'
New-Item -ItemType Directory -Force -Path $storagePath | Out-Null

$project = ('smartcourse-compose-validation-' + ($runName -replace '[^A-Za-z0-9_-]', '-')).ToLowerInvariant()
$envFile = Join-Path $runRoot '.env.runtime'
$adminToken = 'compose-validation-admin-' + ([Guid]::NewGuid().ToString('N'))
$dbPassword = 'compose-validation-db-' + ([Guid]::NewGuid().ToString('N'))
$composeEnvironment = [ordered]@{
    POSTGRES_PASSWORD = $dbPassword
    ADMIN_TOKEN = $adminToken
    PUBLIC_URL = 'http://127.0.0.1:18309'
    AI_BASE_URL = 'http://compose-validation-ai.invalid/v1'
    AI_MODEL = 'compose-validation-model'
    AI_API_KEY = 'compose-validation-runtime-key'
    AI_TIMEOUT_SECONDS = '37'
    AI_MODEL_CONCURRENCY = '3'
    ASSISTANT_MODEL_PRIORITY = '23'
    ASSISTANT_CONCURRENCY = '3'
    ASSISTANT_RATE_LIMIT_PER_MINUTE = '7'
    ASSISTANT_PROMPT_PREFIX = 'compose validation tutoring prompt'
    QUALITY_MAX_CALLS_PER_JOB = '12'
    LDAP_URL = 'ldap://compose-validation-ldap.invalid:389'
    LDAP_BASE_DN = 'dc=compose-validation,dc=invalid'
    LDAP_BIND_DN = 'uid=compose-validation,dc=compose-validation,dc=invalid'
    LDAP_BIND_PASSWORD = 'compose-validation-runtime-password'
    LDAP_USER_ATTRIBUTE = 'uid'
    LDAP_IDENTITY_ATTRIBUTE = 'uid'
    LDAP_CAS_ATTRIBUTE = 'uid'
    LDAP_DISPLAY_NAME_ATTRIBUTE = 'displayName'
    LDAP_EMAIL_ATTRIBUTE = 'mail'
    LDAP_STUDENT_NO_ATTRIBUTE = 'employeeNumber'
    LDAP_DEPARTMENT_ATTRIBUTE = 'departmentNumber'
    IDENTITY_SYNC_MODE = 'refresh'
    IMAGE_CONCURRENCY = '2'
    VIDEO_CONCURRENCY = '1'
    DOCUMENT_CONCURRENCY = '1'
    MEDIA_METADATA_CONCURRENCY = '2'
    NGINX_PORT = '18319'
}
$envLines = @($composeEnvironment.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
Set-Content -LiteralPath $envFile -Value $envLines -Encoding utf8
$overrideTemplate = Join-Path $PSScriptRoot 'compose.override.yaml'
$override = Join-Path $runRoot 'compose.generated.yaml'
$relativeStorage = "tests/.local/compose-deploy-validation/$runName/storage"
$overrideText = [System.IO.File]::ReadAllText($overrideTemplate)
$overrideText = $overrideText.Replace('PLACEHOLDER', $runName)
$overrideText = $overrideText.Replace('smartcourse-compose-validation-v2', $project)
[System.IO.File]::WriteAllText($override, $overrideText, [System.Text.UTF8Encoding]::new($false))
$overrideRelative = "tests/.local/compose-deploy-validation/$runName/compose.generated.yaml"
$envRelative = "tests/.local/compose-deploy-validation/$runName/.env.runtime"
$report = [ordered]@{ project = $project; api_port = 18309; nginx_port = 18319; postgres_port = 15436; checks = [ordered]@{} }
$curlCommand = Get-Command curl.exe -ErrorAction SilentlyContinue
if (-not $curlCommand) { $curlCommand = Get-Command curl -ErrorAction Stop }
$script:Curl = $curlCommand.Source

function Invoke-Docker([string[]]$DockerArgs) {
    if ($IsWindows) {
        $linuxRoot = (& wsl.exe --distribution Ubuntu2 --exec wslpath -a $repoRoot).Trim()
        $linuxRoot = $linuxRoot -replace '\r|\n',''
        $inner = 'cd ' + ("'{0}'" -f ($linuxRoot -replace "'", "'\\''")) + '; docker ' + (($DockerArgs | ForEach-Object { "'{0}'" -f ($_ -replace "'", "'\\''") }) -join ' ')
        $output = & wsl.exe --distribution Ubuntu2 --exec bash -lc $inner 2>&1
    }
    else {
        Push-Location $repoRoot
        try { $output = & docker @DockerArgs 2>&1 }
        finally { Pop-Location }
    }
    if ($LASTEXITCODE -ne 0) { throw ($output -join [Environment]::NewLine) }
    return $output
}

function Invoke-Compose([string[]]$ComposeArgs) {
    $base = @('compose','--project-name',$project,'--env-file',$envRelative,'-f','compose.yaml','-f','compose.app.yaml','-f','compose.nginx.yaml','-f',$overrideRelative)
    $prior = @{}
    try {
        foreach ($entry in $composeEnvironment.GetEnumerator()) {
            $prior[$entry.Key] = [Environment]::GetEnvironmentVariable($entry.Key, 'Process')
            [Environment]::SetEnvironmentVariable($entry.Key, [string]$entry.Value, 'Process')
        }
        return Invoke-Docker ($base + $ComposeArgs)
    }
    finally {
        foreach ($entry in $composeEnvironment.GetEnumerator()) {
            [Environment]::SetEnvironmentVariable($entry.Key, $prior[$entry.Key], 'Process')
        }
    }
}

function Test-TcpPortInUse([int]$Port) {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $task = $client.ConnectAsync('127.0.0.1',$Port)
        return $task.Wait(250) -and $client.Connected
    }
    catch { return $false }
    finally { $client.Dispose() }
}

$report.checks.port_preflight = @(
    (Test-TcpPortInUse -Port 18309),
    (Test-TcpPortInUse -Port 18319),
    (Test-TcpPortInUse -Port 15436)
)
if ($report.checks.port_preflight -contains $true) { throw 'Validation ports 18309, 18319 or 15436 are already in use.' }

Invoke-Compose @('config','--quiet') | Out-Null
if ($SkipBuild) {
    $imageId = (Invoke-Docker @('image','inspect','--format','{{.Id}}','smartcourse:local') | Select-Object -Last 1).Trim()
    if ([string]::IsNullOrWhiteSpace($imageId)) { throw 'The prebuilt smartcourse:local image is unavailable.' }
    $report.checks.image_built = $true
    $report.checks.image_source = 'prebuilt'
}
else {
    Invoke-Compose @('build','api','worker') | Out-File -LiteralPath (Join-Path $runRoot 'build.log') -Encoding utf8
    $report.checks.image_built = $true
    $report.checks.image_source = 'compose-build'
}
if ($BuildOnly) {
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $resultPath -Encoding utf8
    Write-Output $resultPath
    exit 0
}

Invoke-Compose @('up','-d','postgres','storage-init','api','worker','nginx') | Out-File -LiteralPath (Join-Path $runRoot 'up.log') -Encoding utf8
try {
    $ready = $false
    for ($i = 0; $i -lt 36; $i++) {
        try {
            $response = Invoke-WebRequest -Uri 'http://127.0.0.1:18309/api/v1/health' -TimeoutSec 3
            if ($response.StatusCode -eq 200) { $ready = $true; break }
        } catch { }
        Start-Sleep -Seconds 5
    }
    if (-not $ready) { throw 'API health did not become ready.' }
    $report.checks.health = $true
    $nginxReady = $false
    for ($i = 0; $i -lt 24; $i++) {
        try {
            $nginxHealth = Invoke-WebRequest -Uri 'http://127.0.0.1:18319/api/v1/health' -TimeoutSec 3
            if ($nginxHealth.StatusCode -eq 200) { $nginxReady = $true; break }
        } catch { }
        Start-Sleep -Seconds 2
    }
    if (-not $nginxReady) { throw 'Nginx reverse proxy did not become ready.' }
    $report.checks.nginx_health = $true
    $nginxHeaders = Invoke-WebRequest -Uri 'http://127.0.0.1:18319/' -Method Get
    $report.checks.nginx_coop = ([string]$nginxHeaders.Headers['Cross-Origin-Opener-Policy'] -eq 'same-origin')
    $report.checks.nginx_coep = ([string]$nginxHeaders.Headers['Cross-Origin-Embedder-Policy'] -eq 'require-corp')

    $apiInspect = Invoke-Compose @('ps','-q','api') | Select-Object -Last 1
    $workerInspect = Invoke-Compose @('ps','-q','worker') | Select-Object -Last 1
    $apiUidConfig = (Invoke-Docker @('inspect','-f','{{.Config.User}}',$apiInspect)).Trim()
    $uidCheck = (Invoke-Compose @('run','--name',"${project}-api-uid-check",'--no-deps','api-uid-check') | Select-Object -Last 1).Trim()
    $report.checks.api_user_non_root = ($uidCheck -eq '10001')
    $report.checks.api_user_value = $uidCheck
    $report.checks.api_user_config = $apiUidConfig

    $headers = Invoke-WebRequest -Uri 'http://127.0.0.1:18309/' -Method Head
    $report.checks.coop = [bool]($headers.Headers['Cross-Origin-Opener-Policy'] -contains 'same-origin')
    $report.checks.coep = [bool]($headers.Headers['Cross-Origin-Embedder-Policy'] -contains 'require-corp')

    $admin = Invoke-WebRequest -Uri 'http://127.0.0.1:18309/api/v1/auth/admin' -Method Post -Headers @{ Origin = 'http://127.0.0.1:18309' } -ContentType 'application/json' -Body ('{"token":"' + $adminToken + '"}')
    $report.checks.admin_login = ($admin.StatusCode -eq 200 -and $admin.Headers['Set-Cookie'] -match 'smartcourse_session=')
    $cookie = ($admin.Headers['Set-Cookie'] -split ';')[0]

    $unknown = Invoke-WebRequest -Uri 'http://127.0.0.1:18309/api/v1/unknown-validation-route' -Headers @{ Cookie = $cookie } -SkipHttpErrorCheck
    $unknownType = [string]$unknown.Headers['Content-Type']
    $report.checks.unknown_json_404 = ($unknown.StatusCode -eq 404 -and $unknownType -like 'application/json*' -and $unknown.Content.Trim().StartsWith('{'))

    $txtPath = Join-Path $runRoot 'validation.txt'
    Set-Content -LiteralPath $txtPath -Value 'Compose deployment validation' -Encoding utf8
    $upload = & $script:Curl -sS -D (Join-Path $runRoot 'upload.headers') -H 'Origin: http://127.0.0.1:18309' -b $cookie -F ('file=@' + $txtPath + ';filename=validation.txt') 'http://127.0.0.1:18309/api/v1/assets'
    $asset = $upload | ConvertFrom-Json
    $report.checks.upload_ready = ($null -ne $asset.id -and $asset.state -eq 'ready')

    $docxPath = Join-Path $runRoot 'validation.docx'
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $docxStream = [System.IO.File]::Open($docxPath, [System.IO.FileMode]::Create)
    $archive = [System.IO.Compression.ZipArchive]::new($docxStream, [System.IO.Compression.ZipArchiveMode]::Create)
    $docEntries = [ordered]@{
        '[Content_Types].xml' = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
        '_rels/.rels' = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
        'word/document.xml' = '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Compose validation</w:t></w:r></w:p></w:body></w:document>'
    }
    foreach ($entry in $docEntries.GetEnumerator()) {
        $zipEntry = $archive.CreateEntry($entry.Key)
        $writer = [System.IO.StreamWriter]::new($zipEntry.Open(), [System.Text.UTF8Encoding]::new($false))
        $writer.Write($entry.Value)
        $writer.Dispose()
    }
    $archive.Dispose()
    $docxStream.Dispose()
    $docUpload = (& $script:Curl -sS -H 'Origin: http://127.0.0.1:18309' -b $cookie -F ('file=@' + $docxPath + ';filename=validation.docx') 'http://127.0.0.1:18309/api/v1/assets') | ConvertFrom-Json
    $docReady = $false
    for ($i = 0; $i -lt 36; $i++) {
        Start-Sleep -Seconds 5
        try {
            $metaResponse = Invoke-WebRequest -Uri ("http://127.0.0.1:18309/api/v1/assets/{0}/metadata" -f $docUpload.id) -Headers @{ Cookie = $cookie }
            $meta = $metaResponse.Content | ConvertFrom-Json
            if ($meta.preview_ready -eq $true) { $docReady = $true; break }
        } catch { }
    }
    $report.checks.document_conversion = $docReady

    $envNames = @('AI_BASE_URL','AI_MODEL','AI_API_KEY','AI_TIMEOUT_SECONDS','AI_MODEL_CONCURRENCY','ASSISTANT_MODEL_PRIORITY','ASSISTANT_CONCURRENCY','ASSISTANT_RATE_LIMIT_PER_MINUTE','ASSISTANT_PROMPT_PREFIX','QUALITY_MAX_CALLS_PER_JOB','LDAP_URL','LDAP_BASE_DN','LDAP_BIND_DN','LDAP_BIND_PASSWORD','IDENTITY_SYNC_MODE','IMAGE_CONCURRENCY')
    $envCheck = Invoke-Docker @('inspect','-f','{{range .Config.Env}}{{println .}}{{end}}',$apiInspect)
    $report.checks.compose_env_present = @{}
    foreach ($name in $envNames) { $report.checks.compose_env_present[$name] = [bool]($envCheck | Where-Object { $_ -like "$name=*" }) }

    Invoke-Compose @('run','--name',"${project}-storage-check-volume",'--no-deps','storage-check-volume') | Out-File -LiteralPath (Join-Path $runRoot 'storage-check.log') -Encoding utf8
    $report.checks.named_volume_nonroot_write = $true
    $report.checks.completed = ($report.checks.Values -notcontains $false)
}
finally {
    Invoke-Compose @('logs','--no-color','api','worker','nginx') | Out-File -LiteralPath (Join-Path $runRoot 'service.log') -Encoding utf8
    $report | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $resultPath -Encoding utf8
    if (-not $KeepRunning) { Invoke-Compose @('down','--volumes','--remove-orphans') | Out-File -LiteralPath (Join-Path $runRoot 'down.log') -Encoding utf8 }
}
Write-Output $resultPath
