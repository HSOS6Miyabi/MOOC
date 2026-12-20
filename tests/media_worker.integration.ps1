param(
    [string]$ApiPort = '18310',
    [string]$Image = 'smartcourse:test',
    [switch]$WorkerLifecycleOnly
)

$ErrorActionPreference = 'Stop'
$script:ApiRoot = "http://127.0.0.1:$ApiPort/api/v1"
$script:Origin = "http://localhost:$ApiPort"
$script:HttpClient = [System.Net.Http.HttpClient]::new()
$script:HttpClient.Timeout = [TimeSpan]::FromSeconds(30)

function Invoke-Docker {
    param(
        [Parameter(Mandatory)][string[]]$DockerArgs,
        [switch]$IgnoreFailure
    )

    if ($IsWindows) {
        $output = @(& wsl.exe --distribution Ubuntu2 --exec docker @DockerArgs 2>&1)
    }
    else {
        $output = @(& docker @DockerArgs 2>&1)
    }
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0 -and -not $IgnoreFailure) {
        throw "Docker command failed ($exitCode): $($output -join [Environment]::NewLine)"
    }
    return $output
}

function ConvertTo-DockerPath {
    param([Parameter(Mandatory)][string]$HostPath)

    if (-not $IsWindows) {
        return [IO.Path]::GetFullPath($HostPath)
    }
    $output = @(& wsl.exe --distribution Ubuntu2 --exec wslpath -a -u $HostPath)
    if ($LASTEXITCODE -ne 0) {
        throw "Could not convert a test path for Ubuntu2: $HostPath"
    }
    return ($output -join '').Trim()
}

function Test-DockerImage {
    param([Parameter(Mandatory)][string]$Name)

    if ($IsWindows) {
        & wsl.exe --distribution Ubuntu2 --exec docker image inspect $Name *> $null
    }
    else {
        & docker image inspect $Name *> $null
    }
    return $LASTEXITCODE -eq 0
}

function Invoke-Api {
    param(
        [Parameter(Mandatory)][string]$Method,
        [Parameter(Mandatory)][string]$Path,
        [string]$Session,
        [hashtable]$Body,
        [System.Net.Http.HttpContent]$Content
    )

    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::new($Method),
        "$($script:ApiRoot)$Path"
    )
    $null = $request.Headers.TryAddWithoutValidation('Origin', $script:Origin)
    if ($Session) {
        $null = $request.Headers.TryAddWithoutValidation(
            'Cookie',
            "smartcourse_session=$Session"
        )
    }
    if ($null -ne $Body) {
        $json = ConvertTo-Json -InputObject $Body -Depth 20 -Compress
        $Content = [System.Net.Http.StringContent]::new(
            $json,
            [System.Text.Encoding]::UTF8,
            'application/json'
        )
    }
    if ($null -ne $Content) {
        $request.Content = $Content
    }

    try {
        $response = $script:HttpClient.SendAsync($request).GetAwaiter().GetResult()
        try {
            $bytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
            $text = [System.Text.UTF8Encoding]::new($false).GetString($bytes)
            $jsonBody = $null
            $setCookie = $null
            if ($response.Headers.Contains('Set-Cookie')) {
                $setCookie = $response.Headers.GetValues('Set-Cookie') | Select-Object -First 1
            }
            if (-not [string]::IsNullOrWhiteSpace($text)) {
                try {
                    $jsonBody = ConvertFrom-Json -InputObject $text -AsHashtable
                }
                catch {
                    $jsonBody = $null
                }
            }
            return [pscustomobject]@{
                Status = [int]$response.StatusCode
                Json = $jsonBody
                Body = $text
                Bytes = $bytes
                ContentType = $response.Content.Headers.ContentType.MediaType
                SetCookie = $setCookie
            }
        }
        finally {
            $response.Dispose()
        }
    }
    finally {
        $request.Dispose()
        if ($null -ne $Content) {
            $Content.Dispose()
        }
    }
}

function Assert-Status {
    param(
        [pscustomobject]$Response,
        [int]$Expected,
        [string]$Label
    )

    if ($Response.Status -ne $Expected) {
        throw "$Label expected HTTP $Expected, received $($Response.Status): $($Response.Body)"
    }
    Write-Host "PASS $Label (HTTP $Expected)"
}

function Assert-True {
    param([bool]$Condition, [string]$Label)

    if (-not $Condition) {
        throw "FAILED $Label"
    }
    Write-Host "PASS $Label"
}

function Test-RemoteCapabilitiesStartupStop {
    param(
        [Parameter(Mandatory)][ValidateSet('SIGTERM', 'SIGINT')][string]$Signal,
        [Parameter(Mandatory)][string]$ImageName,
        [Parameter(Mandatory)][string]$NetworkName,
        [Parameter(Mandatory)][string]$DatabaseUrl,
        [Parameter(Mandatory)][string]$FixtureDockerPath,
        [Parameter(Mandatory)][string]$StorageDockerPath,
        [Parameter(Mandatory)][string]$FixtureDirectory,
        [Parameter(Mandatory)][string]$StorageDirectory,
        [Parameter(Mandatory)][string]$RunId
    )

    $signalName = $Signal.ToLowerInvariant()
    $serverName = "sc-media-encoder-hang-$RunId-$signalName"
    $workerName = "sc-media-worker-startup-$RunId-$signalName"
    $script:StartupSignalContainers.Add($serverName)
    $script:StartupSignalContainers.Add($workerName)
    $readyMarkerName = "encoder-$signalName-listening"
    $requestMarkerName = "encoder-$signalName-capabilities-requested"
    $responseMarkerName = "encoder-$signalName-response-sent"
    $readyMarkerPath = Join-Path $StorageDirectory $readyMarkerName
    $requestMarkerPath = Join-Path $StorageDirectory $requestMarkerName
    $responseMarkerPath = Join-Path $StorageDirectory $responseMarkerName
    $serverSourcePath = Join-Path $FixtureDirectory 'hang_encoder_capabilities.py'
    $token = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
    $pythonImage = 'python:3.13-alpine'
    $result = [ordered]@{
        signal = $Signal
        request_seen = $false
        request_path = $null
        response_sent_before_signal = $null
        worker_ready_log_seen = $null
        remote_request_pending_at_signal = $false
        stop_timeout_seconds = 15
        elapsed_seconds = $null
        container_state = $null
        exit_code = $null
        passed = $false
        error = $null
    }

    $serverSource = @'
import hmac
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        expected = "Bearer " + os.environ["ENCODER_TOKEN"]
        if self.path != "/v1/capabilities" or not hmac.compare_digest(self.headers.get("Authorization", ""), expected):
            self.send_error(403)
            return
        Path(os.environ["REQUEST_MARKER"]).write_text(self.path, encoding="utf-8")
        Event().wait(60)
        try:
            Path(os.environ["RESPONSE_MARKER"]).write_text("response", encoding="ascii")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b"{}")
        except OSError:
            pass

    def log_message(self, format, *args):
        return

server = ThreadingHTTPServer(("0.0.0.0", 18330), Handler)
Path(os.environ["READY_MARKER"]).write_text("ready", encoding="ascii")
server.serve_forever()
'@

    [System.IO.File]::WriteAllText($serverSourcePath, $serverSource, [System.Text.UTF8Encoding]::new($false))
    if (-not (Test-DockerImage -Name $pythonImage)) {
        $null = Invoke-Docker -DockerArgs @('pull', $pythonImage)
    }

    try {
        $serverCommand = @(
            'run', '-d', '--name', $serverName, '--network', $NetworkName, '--network-alias', 'encoder',
            '--volume', "${FixtureDockerPath}:/fixtures:ro",
            '--volume', "${StorageDockerPath}:/data",
            '--env', "ENCODER_TOKEN=$token",
            '--env', "READY_MARKER=/data/$readyMarkerName",
            '--env', "REQUEST_MARKER=/data/$requestMarkerName",
            '--env', "RESPONSE_MARKER=/data/$responseMarkerName",
            '--entrypoint', 'python3', $pythonImage, '/fixtures/hang_encoder_capabilities.py'
        )
        $null = Invoke-Docker -DockerArgs $serverCommand

        $serverReady = $false
        $serverDeadline = [DateTimeOffset]::UtcNow.AddSeconds(10)
        do {
            $serverState = (Invoke-Docker -DockerArgs @('inspect', '--format', '{{.State.Status}}', $serverName) -IgnoreFailure) -join ''
            if ($serverState.Trim() -ne 'running') {
                throw 'The hanging encoder test server exited before it became ready.'
            }
            if (Test-Path -LiteralPath $readyMarkerPath) {
                $serverReady = $true
                break
            }
            Start-Sleep -Milliseconds 100
        } while ([DateTimeOffset]::UtcNow -lt $serverDeadline)
        Assert-True $serverReady "hanging encoder server is ready for $Signal startup check"

        $workerCommand = @(
            'run', '-d', '--name', $workerName, '--network', $NetworkName,
            '--volume', "${StorageDockerPath}:/data",
            '--env', "DATABASE_URL=$DatabaseUrl",
            '--env', 'STORAGE_PATH=/data',
            '--env', 'WORKER_ROLE=media',
            '--env', 'WORKER_CONCURRENCY=1',
            '--env', 'RUST_LOG=smartcourse=info',
            '--env', 'REMOTE_ENCODER_URL=http://encoder:18330',
            '--env', "REMOTE_ENCODER_TOKEN=$token",
            $ImageName, 'worker'
        )
        $null = Invoke-Docker -DockerArgs $workerCommand

        $requestSeen = $false
        $requestDeadline = [DateTimeOffset]::UtcNow.AddSeconds(8)
        do {
            $workerState = (Invoke-Docker -DockerArgs @('inspect', '--format', '{{.State.Status}}', $workerName) -IgnoreFailure) -join ''
            if ($workerState.Trim() -ne 'running') {
                throw 'The worker exited before issuing its remote capabilities request.'
            }
            if (Test-Path -LiteralPath $requestMarkerPath) {
                $requestSeen = $true
                break
            }
            Start-Sleep -Milliseconds 50
        } while ([DateTimeOffset]::UtcNow -lt $requestDeadline)
        Assert-True $requestSeen "worker issued authenticated /v1/capabilities request before $Signal"
        $result.request_seen = $true
        $result.request_path = (Get-Content -LiteralPath $requestMarkerPath -Raw).Trim()
        if ($result.request_path -ne '/v1/capabilities') {
            throw 'The hanging encoder received an unexpected request path.'
        }

        $workerLogs = Invoke-Docker -DockerArgs @('logs', $workerName) -IgnoreFailure
        $result.worker_ready_log_seen = ($workerLogs -join [Environment]::NewLine) -match 'worker started'
        Assert-True (-not $result.worker_ready_log_seen) "worker has not reached its ready log before $Signal"
        $result.response_sent_before_signal = Test-Path -LiteralPath $responseMarkerPath
        $result.remote_request_pending_at_signal = (Test-Path -LiteralPath $requestMarkerPath) -and
            (-not $result.response_sent_before_signal) -and
            ((Invoke-Docker -DockerArgs @('inspect', '--format', '{{.State.Status}}', $serverName) -IgnoreFailure) -join '').Trim() -eq 'running'
        Assert-True $result.remote_request_pending_at_signal "remote capabilities response is still pending before $Signal"

        $stopWatch = [System.Diagnostics.Stopwatch]::StartNew()
        if ($Signal -eq 'SIGTERM') {
            $null = Invoke-Docker -DockerArgs @('stop', '--time', '15', $workerName)
        }
        else {
            $null = Invoke-Docker -DockerArgs @('stop', '--signal', $Signal, '--time', '15', $workerName)
        }
        $stopWatch.Stop()
        $result.elapsed_seconds = [Math]::Round($stopWatch.Elapsed.TotalSeconds, 3)
        $finalState = ((Invoke-Docker -DockerArgs @('inspect', '--format', '{{.State.Status}}|{{.State.ExitCode}}', $workerName)) -join '').Trim().Split('|')
        $result.container_state = $finalState[0]
        $result.exit_code = [int]$finalState[1]
        $result.passed = $result.request_seen -and $result.remote_request_pending_at_signal -and
            (-not $result.worker_ready_log_seen) -and $result.container_state -eq 'exited' -and
            $result.exit_code -eq 0 -and $result.elapsed_seconds -lt 15
        if (-not $result.passed) {
            throw "Worker did not exit successfully during its pending remote capabilities request after $Signal."
        }
        Write-Host "PASS worker startup exits with code 0 after $Signal during pending /v1/capabilities ($($result.elapsed_seconds)s)"
    }
    catch {
        $result.error = $_.Exception.Message
        throw
    }
    finally {
        $script:StartupSignalResults.Add([pscustomobject]$result)
        $serverState = (Invoke-Docker -DockerArgs @('inspect', '--format', '{{.State.Status}}', $serverName) -IgnoreFailure) -join ''
        if ($serverState.Trim() -eq 'running') {
            $null = Invoke-Docker -DockerArgs @('stop', '--time', '3', $serverName) -IgnoreFailure
        }
        $null = Invoke-Docker -DockerArgs @('rm', '--force', $serverName, $workerName) -IgnoreFailure
    }
}

function Upload-Asset {
    param(
        [Parameter(Mandatory)][string]$Path,
        [string]$Session,
        [switch]$Lossless
    )

    $content = [System.Net.Http.MultipartFormDataContent]::new()
    $fileContent = [System.Net.Http.ByteArrayContent]::new(
        [System.IO.File]::ReadAllBytes($Path)
    )
    $content.Add($fileContent, 'file', [System.IO.Path]::GetFileName($Path))
    if ($Lossless) {
        $content.Add([System.Net.Http.StringContent]::new('true'), 'lossless')
    }
    return Invoke-Api -Method POST -Path '/assets' -Session $Session -Content $content
}

function Upload-AssetResumable {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Session
    )

    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $start = Invoke-Api -Method POST -Path '/uploads' -Session $Session -Body @{
        name = [System.IO.Path]::GetFileName($Path)
        size = $bytes.Length
    }
    Assert-Status $start 200 'create resumable upload session'
    $uploadId = [string]$start.Json.id
    $chunkSize = [int]$start.Json.chunk_size
    $chunks = [int]$start.Json.chunks
    for ($position = 0; $position -lt $chunks; $position++) {
        $offset = $position * $chunkSize
        $length = [Math]::Min($chunkSize, $bytes.Length - $offset)
        $slice = [byte[]]::new($length)
        [Array]::Copy($bytes, $offset, $slice, 0, $length)
        $content = [System.Net.Http.ByteArrayContent]::new($slice)
        $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::new('application/octet-stream')
        $chunk = Invoke-Api -Method PUT -Path "/uploads/$uploadId/chunks/$position" -Session $Session -Content $content
        Assert-Status $chunk 200 "upload resumable chunk $position"
    }
    $completed = Invoke-Api -Method POST -Path "/uploads/$uploadId/complete" -Session $Session -Body @{}
    Assert-Status $completed 200 'complete resumable upload'
    Assert-True ($completed.Json.name -ceq [System.IO.Path]::GetFileName($Path)) 'completion returns the original filename'
    $status = Invoke-Api -Method GET -Path "/uploads/$uploadId" -Session $Session
    Assert-Status $status 200 'read completed resumable upload status'
    Assert-True ($status.Json.state -eq 'completed' -and $status.Json.asset_id -eq $completed.Json.id) 'completed upload references the original asset'
    Assert-True ((@($status.Json.received) -join ',') -eq ((0..($chunks - 1)) -join ',')) 'completed upload reports all parts after temporary chunks are removed'
    $retried = Invoke-Api -Method POST -Path "/uploads/$uploadId/complete" -Session $Session -Body @{}
    Assert-Status $retried 200 'retry completion after a lost response'
    Assert-True ($retried.Json.id -eq $completed.Json.id -and $retried.Json.name -ceq $completed.Json.name) 'retry completion returns the same asset and filename'
    return $completed
}

function Get-JobIdForAsset {
    param([Parameter(Mandatory)][string]$AssetId)

    $sql = "SELECT id FROM jobs WHERE payload->>'asset_id' = '$AssetId' ORDER BY created_at DESC LIMIT 1;"
    $output = Invoke-Docker -DockerArgs @(
        'exec', $script:DbContainer, 'psql', '-U', $script:DbUser,
        '-d', $script:DbName, '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-q', '-c', $sql
    )
    $jobId = ($output -join '').Trim()
    if ([string]::IsNullOrWhiteSpace($jobId)) {
        throw "No synthetic media job was created for asset $AssetId."
    }
    return $jobId
}

function Get-Job {
    param([Parameter(Mandatory)][string]$JobId)

    $response = Invoke-Api -Method GET -Path "/jobs/$JobId" -Session $script:Session
    if ($response.Status -ne 200) {
        throw "Could not read job $($JobId): HTTP $($response.Status): $($response.Body)"
    }
    return $response.Json
}

function Get-SseJobEvent {
    param([Parameter(Mandatory)][string]$JobId)

    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::Get,
        "$($script:ApiRoot)/jobs/$JobId/events"
    )
    $null = $request.Headers.TryAddWithoutValidation('Cookie', "smartcourse_session=$($script:Session)")
    try {
        $response = $script:HttpClient.SendAsync(
            $request,
            [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead
        ).GetAwaiter().GetResult()
        try {
            if ([int]$response.StatusCode -ne 200) {
                throw "SSE job endpoint returned HTTP $([int]$response.StatusCode)."
            }
            Assert-True ($response.Content.Headers.ContentType.MediaType -eq 'text/event-stream') 'job progress endpoint uses text/event-stream'
            $stream = $response.Content.ReadAsStream()
            $reader = [System.IO.StreamReader]::new($stream)
            try {
                for ($lineNumber = 0; $lineNumber -lt 20; $lineNumber++) {
                    $line = $reader.ReadLine()
                    if ($null -eq $line) { break }
                    if ($line.StartsWith('data:')) {
                        return ConvertFrom-Json -InputObject $line.Substring(5).Trim() -AsHashtable
                    }
                }
            }
            finally {
                $reader.Dispose()
            }
        }
        finally {
            $response.Dispose()
        }
    }
    finally {
        $request.Dispose()
    }
    throw "SSE job endpoint did not emit a data event for $JobId."
}

function Wait-JobStatus {
    param(
        [Parameter(Mandatory)][string]$JobId,
        [Parameter(Mandatory)][string[]]$ExpectedStatus,
        [int]$TimeoutSeconds = 90
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $latest = $null
    while ((Get-Date) -lt $deadline) {
        $latest = Get-Job -JobId $JobId
        if ($latest.status -in $ExpectedStatus) {
            Write-Host "PASS job $JobId reached $($latest.status) after $($latest.tries) attempt(s)"
            return $latest
        }
        Start-Sleep -Milliseconds 300
    }
    throw "Job $JobId did not reach $($ExpectedStatus -join ', ') within $TimeoutSeconds seconds; last status was $($latest.status)."
}

function Get-AssetMetadata {
    param([Parameter(Mandatory)][string]$AssetId)

    $response = Invoke-Api -Method GET -Path "/assets/$AssetId/metadata" -Session $script:Session
    Assert-Status $response 200 "read asset metadata $AssetId"
    return $response.Json
}

function Test-OfficeConversion {
    param(
        [Parameter(Mandatory)][string]$Kind,
        [Parameter(Mandatory)][string]$FixturePath,
        [Parameter(Mandatory)][string]$PythonPath,
        [Parameter(Mandatory)][string]$FixtureToolPath,
        [Parameter(Mandatory)][string]$DownloadDirectory,
        [Parameter(Mandatory)][string]$ManifestPath
    )

    $upload = Upload-Asset -Path $FixturePath -Session $script:Session
    Assert-Status $upload 200 "upload $Kind office fixture"
    $assetId = [string]$upload.Json.id
    $jobId = Get-JobIdForAsset -AssetId $assetId
    $job = Wait-JobStatus -JobId $jobId -ExpectedStatus @('completed') -TimeoutSeconds 90
    Assert-True ($job.progress -ge 1) "$Kind task reached complete progress"
    Assert-True ([double]$job.queue_ms -ge 0 -and [double]$job.execution_ms -ge 0) "$Kind task reports queue and execution timing"
    Write-Host ("MEASURE {0} queue_ms={1} execution_ms={2}" -f $Kind,$job.queue_ms,$job.execution_ms)

    $metadata = Get-AssetMetadata -AssetId $assetId
    Assert-True ($metadata.state -eq 'ready') "$Kind asset is ready"
    Assert-True ($metadata.preview_ready -eq $true) "$Kind PDF preview is ready"
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json -AsHashtable
    Assert-True ([string]$metadata.metadata.text -match [regex]::Escape([string]$manifest[$Kind].expected_text)) "$Kind upload metadata exposes searchable document text"
    if ($Kind -eq 'xlsx') {
        Assert-True (@($metadata.metadata.worksheets) -contains '中文课程' -and @($metadata.metadata.worksheets) -contains '实验数据') 'XLSX upload metadata exposes both worksheet preview entries'
        $coursePreview = @($metadata.metadata.worksheet_previews | Where-Object { $_.name -eq '中文课程' })[0]
        $experimentPreview = @($metadata.metadata.worksheet_previews | Where-Object { $_.name -eq '实验数据' })[0]
        Assert-True ($null -ne $coursePreview -and $null -ne $experimentPreview) 'XLSX metadata contains read-only previews for both worksheets'
        Assert-True ([string]$coursePreview.rows[0][0] -match '课程表格转换测试' -and [string]$coursePreview.rows[0][1] -eq '42' -and [string]$coursePreview.rows[1][0] -eq 'TRUE') 'XLSX course worksheet preview preserves string, numeric, and boolean values'
        Assert-True ([string]$experimentPreview.rows[0][0] -eq '实验数据工作表' -and [string]$experimentPreview.rows[0][1] -eq '3.5' -and [string]$experimentPreview.rows[1][0] -eq '第二行') 'XLSX second worksheet preview exposes its own rows'
        Assert-True ([string]$experimentPreview.rows[0][2] -eq ('界' * 200)) 'XLSX worksheet preview truncates oversized cells to the configured safe length'

        $resumable = Upload-AssetResumable -Path $FixturePath -Session $script:Session
        Assert-Status $resumable 200 'complete XLSX through resumable upload path'
        Assert-True ($resumable.Json.state -eq 'processing' -and @($resumable.Json.metadata.worksheets) -contains '中文课程' -and @($resumable.Json.metadata.worksheets) -contains '实验数据') 'resumable XLSX completion preserves searchable worksheet metadata'
        $resumableAssetId = [string]$resumable.Json.id
        $resumableJobId = Get-JobIdForAsset -AssetId $resumableAssetId
        $null = Wait-JobStatus -JobId $resumableJobId -ExpectedStatus @('completed') -TimeoutSeconds 90
        $resumableMetadata = Get-AssetMetadata -AssetId $resumableAssetId
        $resumableExperiment = @($resumableMetadata.metadata.worksheet_previews | Where-Object { $_.name -eq '实验数据' })[0]
        Assert-True ($resumableMetadata.state -eq 'ready' -and $resumableMetadata.preview_ready -eq $true) 'resumable XLSX reaches ready state with PDF preview'
        Assert-True ([string]$resumableExperiment.rows[0][2] -eq ('界' * 200)) 'resumable XLSX retains bounded worksheet preview metadata after document conversion'
    }

    $preview = Invoke-Api -Method GET -Path "/assets/$assetId/preview" -Session $script:Session
    Assert-Status $preview 200 "download $Kind PDF preview"
    Assert-True ($preview.ContentType -eq 'application/pdf') "$Kind preview has PDF content type"
    $pdfPath = Join-Path $DownloadDirectory "$Kind-preview.pdf"
    [System.IO.File]::WriteAllBytes($pdfPath, $preview.Bytes)
    & $PythonPath $FixtureToolPath 'check-pdf' $pdfPath '--manifest' $ManifestPath '--kind' $Kind
    if ($LASTEXITCODE -ne 0) {
        throw "$Kind preview did not contain its synthetic Chinese text."
    }
}

$runId = [guid]::NewGuid().ToString('N').Substring(0, 12)
$runRoot = Join-Path $PSScriptRoot ".local/media-$runId"
$fixtureDirectory = Join-Path $runRoot 'fixtures'
$storageDirectory = Join-Path $runRoot 'storage'
$downloadDirectory = Join-Path $runRoot 'downloads'
$venvDirectory = Join-Path $runRoot 'python-env'
$script:StartupSignalResults = [System.Collections.Generic.List[object]]::new()
$script:StartupSignalContainers = [System.Collections.Generic.List[string]]::new()
$null = New-Item -ItemType Directory -Force -Path $fixtureDirectory, $storageDirectory, $downloadDirectory
if (-not $IsWindows) {
    $chmod = Get-Command chmod -ErrorAction Stop
    & $chmod.Source 'a+rwx' $fixtureDirectory $storageDirectory
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not make Linux media fixture directories writable by the container runtime user.'
    }
}

$script:NetworkName = "sc-media-$runId"
$script:DbContainer = "sc-media-db-$runId"
$script:ApiContainer = "sc-media-api-$runId"
$script:WorkerContainer = "sc-media-worker-$runId"
$script:DbUser = 'media_test'
$script:DbName = 'media_test'
$script:DbPassword = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$script:AdminToken = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$script:DbUrl = "postgres://$($script:DbUser):$($script:DbPassword)@$($script:DbContainer):5432/$($script:DbName)"
$script:Session = $null
$script:HttpClient.Timeout = [TimeSpan]::FromSeconds(30)

try {
    $pythonCommand = Get-Command python.exe -ErrorAction SilentlyContinue
    if (-not $pythonCommand) { $pythonCommand = Get-Command python3 -ErrorAction SilentlyContinue }
    if (-not $pythonCommand) { $pythonCommand = Get-Command python -ErrorAction SilentlyContinue }
    if ($null -eq $pythonCommand) {
        throw 'Python 3 is required to generate office fixtures and inspect converted PDFs.'
    }
    & $pythonCommand.Source -m venv $venvDirectory
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not create an isolated Python environment for media test dependencies.'
    }
    $pythonPath = if ($IsWindows) {
        Join-Path $venvDirectory 'Scripts/python.exe'
    }
    else {
        Join-Path $venvDirectory 'bin/python'
    }
    & $pythonPath -m pip install --disable-pip-version-check -r (Join-Path $PSScriptRoot 'requirements-media.txt')
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not install the media test dependencies.'
    }

    $fixtureToolPath = Join-Path $PSScriptRoot 'generate_media_fixtures.py'
    & $pythonPath $fixtureToolPath 'build' $fixtureDirectory
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not create synthetic media fixtures.'
    }
    $manifest = Get-Content -LiteralPath (Join-Path $fixtureDirectory 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable

    $fixtureDockerPath = ConvertTo-DockerPath -HostPath $fixtureDirectory
    $storageDockerPath = ConvertTo-DockerPath -HostPath $storageDirectory
    $testsDockerPath = ConvertTo-DockerPath -HostPath $PSScriptRoot

    function Copy-FixtureToStorage {
        param(
            [Parameter(Mandatory)][string]$FixtureFile,
            [Parameter(Mandatory)][string]$DestinationFile
        )

        $null = Invoke-Docker -DockerArgs @(
            'run', '--rm', '--user', '0:0',
            '--volume', "${fixtureDockerPath}:/fixtures:ro",
            '--volume', "${storageDockerPath}:/data",
            '--entrypoint', 'cp',
            $Image,
            "/fixtures/$FixtureFile",
            "/data/$DestinationFile"
        )
    }

    function Remove-StorageFile {
        param([Parameter(Mandatory)][string]$DestinationFile)

        $null = Invoke-Docker -DockerArgs @(
            'run', '--rm', '--user', '0:0',
            '--volume', "${storageDockerPath}:/data",
            '--entrypoint', 'rm',
            $Image,
            '-f',
            "/data/$DestinationFile"
        )
        $null = Invoke-Docker -DockerArgs @(
            'run', '--rm', '--user', '0:0',
            '--volume', "${storageDockerPath}:/data",
            '--entrypoint', 'test',
            $Image,
            '!', '-e',
            "/data/$DestinationFile"
        )
    }

    if ($WorkerLifecycleOnly) {
        $wrapperPath = Join-Path $storageDirectory 'libreoffice-wrapper'
        $rustc = Get-Command rustc -ErrorAction SilentlyContinue
        if ($rustc) {
            & $rustc.Source (Join-Path $PSScriptRoot 'libreoffice_test_wrapper.rs') -o $wrapperPath
            if ($LASTEXITCODE -ne 0) { throw 'Could not compile the LibreOffice lifecycle wrapper.' }
        }
        else {
            $compileWrapper = @(
                'run', '--rm',
                '--volume', "${storageDockerPath}:/test-tools",
                '--volume', "${testsDockerPath}:/tests",
                'rust:1.92-bookworm', 'rustc',
                '/tests/libreoffice_test_wrapper.rs',
                '-o', '/test-tools/libreoffice-wrapper'
            )
            $null = Invoke-Docker -DockerArgs $compileWrapper
        }
        $setWrapperExecutable = @(
            'run', '--rm', '--user', 'root',
            '--volume', "${storageDockerPath}:/test-tools",
            '--entrypoint', 'chmod', $Image,
            '+x', '/test-tools/libreoffice-wrapper'
        )
        $null = Invoke-Docker -DockerArgs $setWrapperExecutable
        $modePath = Join-Path $storageDirectory 'lo-mode'
        Set-Content -LiteralPath $modePath -Value 'timeout' -NoNewline -Encoding ascii
        Write-Host 'INFO lifecycle-only run uses the test LibreOffice timeout wrapper.'
    }

    if (-not (Test-DockerImage -Name $Image)) {
        throw "Required test image is unavailable: $Image"
    }

    $null = Invoke-Docker -DockerArgs @('network', 'create', $script:NetworkName)
    $null = Invoke-Docker -DockerArgs @(
        'run', '-d', '--name', $script:DbContainer, '--network', $script:NetworkName,
        '--network-alias', 'media-db',
        '--env', "POSTGRES_USER=$($script:DbUser)",
        '--env', "POSTGRES_PASSWORD=$($script:DbPassword)",
        '--env', "POSTGRES_DB=$($script:DbName)",
        'timescale/timescaledb:2.29.1-pg18@sha256:373eb0fee9c0f8e0b4b0d4e74c7d0dd463dce05de6b49982701c4b540e94cba0'
    )

    $dbReady = $false
    for ($attempt = 0; $attempt -lt 120; $attempt++) {
        $pidOne = Invoke-Docker -DockerArgs @(
            'exec', $script:DbContainer, 'cat', '/proc/1/comm'
        ) -IgnoreFailure
        if (($pidOne -join '').Trim() -eq 'postgres') {
            $readyOutput = Invoke-Docker -DockerArgs @(
                'exec', $script:DbContainer, 'psql', '-U', $script:DbUser, '-d', $script:DbName,
                '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT 1'
            ) -IgnoreFailure
            if (($readyOutput -join '').Trim() -eq '1') {
                $dbReady = $true
                break
            }
        }
        Start-Sleep -Milliseconds 500
    }
    Assert-True $dbReady 'isolated PostgreSQL test database reaches its final ready state'

    $null = Invoke-Docker -DockerArgs @(
        'run', '-d', '--name', $script:ApiContainer, '--network', $script:NetworkName,
        '--publish', "127.0.0.1:${ApiPort}:18300",
        '--volume', "${storageDockerPath}:/data",
        '--env', "DATABASE_URL=$($script:DbUrl)",
        '--env', 'STORAGE_PATH=/data',
        '--env', 'BIND_ADDRESS=0.0.0.0:18300',
        '--env', "PUBLIC_URL=$($script:Origin)",
        '--env', "ADMIN_TOKEN=$($script:AdminToken)",
        '--env', 'RUST_LOG=smartcourse=info',
        $Image
    )

    $healthy = $false
    for ($attempt = 0; $attempt -lt 90; $attempt++) {
        try {
            $health = Invoke-Api -Method GET -Path '/health'
            if ($health.Status -eq 200) {
                $healthy = $true
                break
            }
        }
        catch {
            Start-Sleep -Seconds 1
        }
        Start-Sleep -Milliseconds 500
    }
    Assert-True $healthy 'isolated media API is ready'

    $login = Invoke-Api -Method POST -Path '/auth/admin' -Body @{ token = $script:AdminToken }
    Assert-Status $login 200 'administrator login on isolated media API'
    $sessionCookie = $null
    if ($login.SetCookie -match 'smartcourse_session=([^;]+)') {
        $sessionCookie = $Matches[1]
    }
    if ([string]::IsNullOrWhiteSpace($sessionCookie)) {
        throw 'Administrator login did not return a session cookie.'
    }
    $script:Session = $sessionCookie

    $workerCommand = @(
        'run', '-d', '--name', $script:WorkerContainer, '--network', $script:NetworkName,
        '--volume', "${storageDockerPath}:/data",
        '--env', "DATABASE_URL=$($script:DbUrl)",
        '--env', 'STORAGE_PATH=/data',
        '--env', 'WORKER_CONCURRENCY=1',
        '--env', 'RUST_LOG=smartcourse=info'
    )
    if ($WorkerLifecycleOnly) {
        $workerCommand += @(
            '--volume', "${storageDockerPath}:/test-tools",
            '--env', 'DOCUMENT_TIMEOUT_SECONDS=5',
            '--env', 'LIBREOFFICE_PATH=/test-tools/libreoffice-wrapper'
        )
    }
    $workerCommand += @($Image, 'worker')

    if ($WorkerLifecycleOnly) {
        foreach ($signal in @('SIGTERM', 'SIGINT')) {
            Test-RemoteCapabilitiesStartupStop `
                -Signal $signal `
                -ImageName $Image `
                -NetworkName $script:NetworkName `
                -DatabaseUrl $script:DbUrl `
                -FixtureDockerPath $fixtureDockerPath `
                -StorageDockerPath $storageDockerPath `
                -FixtureDirectory $fixtureDirectory `
                -StorageDirectory $storageDirectory `
                -RunId $runId
        }
    }

    $null = Invoke-Docker -DockerArgs $workerCommand

    if (-not $WorkerLifecycleOnly) {
        $fontOutput = Invoke-Docker -DockerArgs @(
            'exec', $script:ApiContainer, 'fc-match', '-f', '%{family}', 'Noto Sans CJK SC'
        )
        Assert-True (($fontOutput -join '') -match 'Noto Sans CJK') 'runtime image resolves the Noto CJK font'

    $docxConversion = @{
        Kind = 'docx'
        FixturePath = (Join-Path $fixtureDirectory $manifest.docx.file)
        PythonPath = $pythonPath
        FixtureToolPath = $fixtureToolPath
        DownloadDirectory = $downloadDirectory
        ManifestPath = Join-Path $fixtureDirectory 'manifest.json'
    }
    Test-OfficeConversion @docxConversion
    $pptxConversion = @{
        Kind = 'pptx'
        FixturePath = (Join-Path $fixtureDirectory $manifest.pptx.file)
        PythonPath = $pythonPath
        FixtureToolPath = $fixtureToolPath
        DownloadDirectory = $downloadDirectory
        ManifestPath = Join-Path $fixtureDirectory 'manifest.json'
    }
    Test-OfficeConversion @pptxConversion
    $xlsxConversion = @{
        Kind = 'xlsx'
        FixturePath = (Join-Path $fixtureDirectory $manifest.xlsx.file)
        PythonPath = $pythonPath
        FixtureToolPath = $fixtureToolPath
        DownloadDirectory = $downloadDirectory
        ManifestPath = Join-Path $fixtureDirectory 'manifest.json'
    }
    Test-OfficeConversion @xlsxConversion

    $validVttPath = Join-Path $fixtureDirectory 'captions.vtt'
    $validVttText = @'
WEBVTT

00:00:00.000 --> 00:00:02.000
字幕测试内容
'@
    [System.IO.File]::WriteAllText($validVttPath, $validVttText, [System.Text.UTF8Encoding]::new($false))
    $validVtt = Upload-Asset -Path $validVttPath -Session $script:Session
    Assert-Status $validVtt 200 'upload valid WebVTT subtitle'
    Assert-True ($validVtt.Json.media_type -eq 'text/vtt' -and $validVtt.Json.state -eq 'ready') 'valid WebVTT subtitle is immediately available'
    $captionId = [string]$validVtt.Json.id
    $captionQuery = "SELECT strpos(content,'字幕测试内容')>0 FROM asset_subtitle_text WHERE asset_id='$captionId';"
    $captionText = Invoke-Docker -DockerArgs @(
        'exec', $script:DbContainer, 'psql', '-U', $script:DbUser, '-d', $script:DbName,
        '-v', 'ON_ERROR_STOP=1', '-Atq', '-c', $captionQuery
    )
    Assert-True (($captionText -join '').Trim() -eq 't') 'local subtitle upload records searchable text'
    Assert-True ($null -eq $validVtt.Json.metadata.content) 'subtitle content is separate from asset metadata'
    $invalidVttPath = Join-Path $fixtureDirectory 'invalid.vtt'
    [System.IO.File]::WriteAllText($invalidVttPath, 'not a webvtt file', [System.Text.UTF8Encoding]::new($false))
    $invalidVtt = Upload-Asset -Path $invalidVttPath -Session $script:Session
    Assert-Status $invalidVtt 400 'reject a .vtt file whose content is not WebVTT'

    $imageUploadArgs = @{
        Path = (Join-Path $fixtureDirectory $manifest.image.file)
        Session = $script:Session
        Lossless = $true
    }
    $imageUpload = Upload-Asset @imageUploadArgs
    Assert-Status $imageUpload 200 'upload transparent AVIF fixture'
    $imageId = [string]$imageUpload.Json.id
    $imageMetadata = Get-AssetMetadata -AssetId $imageId
    Assert-True ($imageMetadata.media_type -eq 'image/avif') 'uploaded AVIF is stored unchanged'
    Assert-True ($imageMetadata.metadata.width -eq 48 -and $imageMetadata.metadata.height -eq 48) 'AVIF metadata keeps image dimensions'
    $imageDownload = Invoke-Api -Method GET -Path "/assets/$imageId" -Session $script:Session
    Assert-Status $imageDownload 200 'download stored AVIF image'
    Assert-True ($imageDownload.ContentType -eq 'image/avif') 'converted image has AVIF content type'
    $avifPath = Join-Path $downloadDirectory 'transparent.avif'
    [System.IO.File]::WriteAllBytes($avifPath, $imageDownload.Bytes)
    & $pythonPath $fixtureToolPath 'check-avif' $avifPath
    if ($LASTEXITCODE -ne 0) {
        throw 'Converted AVIF did not preserve transparent pixels.'
    }

    $videoCommand = @(
        'run', '--rm', '--entrypoint', 'ffmpeg', '--volume', "${fixtureDockerPath}:/media",
        $Image, '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=8',
        '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=8',
        '-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-shortest', '-movflags', '+faststart', '-y', '/media/source.mp4'
    )
    $null = Invoke-Docker -DockerArgs $videoCommand

    $videoUpload = Upload-Asset -Path (Join-Path $fixtureDirectory 'source.mp4') -Session $script:Session
    Assert-Status $videoUpload 200 'upload synthetic MP4 fixture'
    $videoId = [string]$videoUpload.Json.id
    $probeJobId = Get-JobIdForAsset -AssetId $videoId
    $probeJob = Wait-JobStatus -JobId $probeJobId -ExpectedStatus @('completed') -TimeoutSeconds 90
    Assert-True ($probeJob.result.metadata.codec -eq 'mpeg4') 'ffprobe records the source video codec'
    Assert-True ($probeJob.result.metadata.width -eq 640 -and $probeJob.result.metadata.height -eq 360) 'ffprobe records source video dimensions'
    Assert-True ($probeJob.result.metadata.frame_rate -eq '24/1') 'ffprobe records the source frame rate'

    $trial = Invoke-Api -Method POST -Path "/assets/$videoId/encode" -Session $script:Session -Body @{
        encoder = 'libvpx-vp9'
        crf = 30
        cpu_used = 5
        sample_seconds = 2
    }
    Assert-Status $trial 200 'queue a two-second VP9 trial encode'
    $trialJobId = [string]$trial.Json.job_id
    $trialEvent = Get-SseJobEvent -JobId $trialJobId
    Assert-True ([string]$trialEvent.id -eq $trialJobId -and $trialEvent.status -in @('queued','running','completed')) 'SSE emits the current background job status'
    $trialJob = Wait-JobStatus -JobId $trialJobId -ExpectedStatus @('completed') -TimeoutSeconds 120
    Assert-True ([int]$trialJob.result.sample_seconds -eq 2) 'trial encode result records the requested sample duration'
    Assert-True ([string]$trialJob.log -match 'video start encoder=libvpx-vp9' -and [string]$trialJob.log -match 'sample_seconds=2' -and [string]$trialJob.log -match 'video completed size=') 'video task status persists bounded encoding logs'
    $trialMetadata = Get-AssetMetadata -AssetId ([string]$trial.Json.asset_id)
    Assert-True ([double]$trialMetadata.metadata.duration -gt 1.0 -and [double]$trialMetadata.metadata.duration -lt 3.5) 'trial encode output contains only the requested short segment'

    $h264 = Invoke-Api -Method POST -Path "/assets/$videoId/encode" -Session $script:Session -Body @{
        encoder = 'libx264'
        crf = 23
        preset = 'ultrafast'
    }
    Assert-Status $h264 200 'queue CPU H.264 compatibility encoding task'
    $null = Wait-JobStatus -JobId ([string]$h264.Json.job_id) -ExpectedStatus @('completed') -TimeoutSeconds 120
    $h264Metadata = Get-AssetMetadata -AssetId ([string]$h264.Json.asset_id)
    Assert-True ($h264Metadata.media_type -eq 'video/mp4' -and $h264Metadata.metadata.codec -eq 'h264') 'CPU compatibility encoding produces H.264 MP4'
    Assert-True ($h264Metadata.metadata.width -eq 640 -and $h264Metadata.metadata.height -eq 360 -and $h264Metadata.metadata.frame_rate -eq '24/1') 'H.264 compatibility output keeps the source dimensions and frame rate'
    $h264Download = Invoke-Api -Method GET -Path "/assets/$($h264.Json.asset_id)" -Session $script:Session
    Assert-Status $h264Download 200 'download CPU H.264 compatibility output'
    $h264Path = Join-Path $fixtureDirectory 'h264-compatible.mp4'
    [System.IO.File]::WriteAllBytes($h264Path, $h264Download.Bytes)
    $h264Streams = Invoke-Docker -DockerArgs @(
        'run','--rm','--entrypoint','ffprobe','--volume',"${fixtureDockerPath}:/media:ro",
        $Image,'-v','error','-show_entries','stream=codec_name','-of','default=noprint_wrappers=1:nokey=1','/media/h264-compatible.mp4'
    )
    Assert-True (($h264Streams -join ' ') -match 'h264' -and ($h264Streams -join ' ') -match 'aac') 'H.264 compatibility output uses H.264 video and AAC audio'

    $compatibility = Invoke-Api -Method POST -Path "/assets/$videoId/compatibility" -Session $script:Session -Body @{}
    Assert-Status $compatibility 200 'request an on-demand H.264/AAC compatibility file'
    if ($compatibility.Json.job_id) {
        $null = Wait-JobStatus -JobId ([string]$compatibility.Json.job_id) -ExpectedStatus @('completed') -TimeoutSeconds 120
    }
    $compatibilityStatus = Invoke-Api -Method GET -Path "/assets/$videoId/compatibility" -Session $script:Session
    Assert-Status $compatibilityStatus 200 'read on-demand compatibility file status'
    Assert-True ($compatibilityStatus.Json.status -eq 'ready' -and -not [string]::IsNullOrWhiteSpace([string]$compatibilityStatus.Json.asset_id)) 'on-demand compatibility file becomes ready'
    $compatibilityAgain = Invoke-Api -Method POST -Path "/assets/$videoId/compatibility" -Session $script:Session -Body @{}
    Assert-Status $compatibilityAgain 200 'repeat the compatibility file request'
    Assert-True ([string]$compatibilityAgain.Json.asset_id -eq [string]$compatibilityStatus.Json.asset_id) 'repeat compatibility request reuses the generated asset'

    $encodeArgs = @{
        Method = 'POST'
        Path = "/assets/$videoId/encode"
        Session = $script:Session
        Body = @{ encoder = 'libvpx-vp9'; crf = 30; cpu_used = 5 }
    }
    $encode = Invoke-Api @encodeArgs
    Assert-Status $encode 200 'queue VP9 encoding task'
    $encodeJobId = [string]$encode.Json.job_id
    $encodedAssetId = [string]$encode.Json.asset_id
    $encodeJob = Wait-JobStatus -JobId $encodeJobId -ExpectedStatus @('completed') -TimeoutSeconds 120
    Assert-True ($encodeJob.result.size -gt 0) 'VP9 output contains data'
    $encodedMetadata = Get-AssetMetadata -AssetId $encodedAssetId
    Assert-True ($encodedMetadata.media_type -eq 'video/webm') 'VP9 output uses the WebM media type'
    Assert-True ($encodedMetadata.metadata.codec -eq 'vp9') 'ffprobe confirms the output codec is VP9'
    Assert-True ($encodedMetadata.metadata.width -eq 640 -and $encodedMetadata.metadata.height -eq 360) 'VP9 output keeps the source dimensions'
    Assert-True ($encodedMetadata.metadata.frame_rate -eq '24/1') 'VP9 output keeps the source frame rate'

    $orphanPath = Join-Path $fixtureDirectory 'orphan.txt'
    [System.IO.File]::WriteAllText($orphanPath, 'temporary orphan upload', [System.Text.UTF8Encoding]::new($false))
    $orphanUpload = Upload-Asset -Path $orphanPath -Session $script:Session
    Assert-Status $orphanUpload 200 'upload an unlinked file for retention testing'
    $orphanId = [string]$orphanUpload.Json.id
    $null = Invoke-Docker -DockerArgs @(
        'exec',$script:DbContainer,'psql','-U',$script:DbUser,'-d',$script:DbName,
        '-v','ON_ERROR_STOP=1','-q','-c',"UPDATE assets SET created_at=now()-interval '48 hours' WHERE id='$orphanId';"
    )
    $null = Invoke-Docker -DockerArgs @('stop', $script:WorkerContainer)
    $retentionLockName = "retention-contention-$runId"
    $retentionSql = @('exec',$script:DbContainer,'psql','-U',$script:DbUser,'-d',$script:DbName,'-v','ON_ERROR_STOP=1','-Atq','-c')
    try {
        $null = Invoke-Docker -DockerArgs @(
            'exec','-d',$script:DbContainer,'psql','-U',$script:DbUser,'-d',$script:DbName,
            '-v','ON_ERROR_STOP=1','-c',
            "SET application_name='$retentionLockName'; BEGIN; LOCK TABLE items IN ROW EXCLUSIVE MODE; SELECT pg_sleep(60); COMMIT;"
        )
        $lockDeadline = [DateTimeOffset]::UtcNow.AddSeconds(15)
        $lockHeld = $false
        do {
            $held = (Invoke-Docker -DockerArgs ($retentionSql + @("SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name='$retentionLockName' AND l.relation='items'::regclass AND l.mode='RowExclusiveLock' AND l.granted;"))) -join ''
            if ($held.Trim() -eq '1') { $lockHeld = $true; break }
            Start-Sleep -Milliseconds 200
        } while ([DateTimeOffset]::UtcNow -lt $lockDeadline)
        Assert-True $lockHeld 'hold a business write lock during media worker startup'
        $null = Invoke-Docker -DockerArgs ($retentionSql + @("UPDATE scheduled_tasks SET run_requested=true WHERE task_key='asset_retention';"))
        $since = [DateTimeOffset]::UtcNow.ToString('O')
        $null = Invoke-Docker -DockerArgs @('start', $script:WorkerContainer)
        $deferred = $false
        $deferDeadline = [DateTimeOffset]::UtcNow.AddSeconds(20)
        do {
            $logs = Invoke-Docker -DockerArgs @('logs','--since',$since,$script:WorkerContainer)
            if (($logs -join ' ') -match 'recycle bin cleanup postponed due to database contention') { $deferred = $true; break }
            Start-Sleep -Milliseconds 300
        } while ([DateTimeOffset]::UtcNow -lt $deferDeadline)
        Assert-True $deferred 'retention scan detects the held database write lock'
        $failedRun = (Invoke-Docker -DockerArgs ($retentionSql + @("SELECT count(*) FROM scheduled_task_runs WHERE task_key='asset_retention' AND NOT succeeded;"))) -join ''
        # The scheduler records the failed execution after logging the contention.
        $historyDeadline = [DateTimeOffset]::UtcNow.AddSeconds(5)
        while ([int]$failedRun -lt 1 -and [DateTimeOffset]::UtcNow -lt $historyDeadline) {
            Start-Sleep -Milliseconds 200
            $failedRun = (Invoke-Docker -DockerArgs ($retentionSql + @("SELECT count(*) FROM scheduled_task_runs WHERE task_key='asset_retention' AND NOT succeeded;"))) -join ''
        }
        Assert-True ([int]$failedRun -ge 1) 'persistent schedule records the contended execution'
        $stillLive = (Invoke-Docker -DockerArgs ($retentionSql + @("SELECT count(*) FROM assets WHERE id='$orphanId' AND recycle_at IS NULL;"))) -join ''
        Assert-True ($stillLive.Trim() -eq '1') 'contended retention transaction does not partially modify resources'
    }
    finally {
        $null = Invoke-Docker -DockerArgs ($retentionSql + @("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='$retentionLockName';")) -IgnoreFailure
    }
    $recycled = $null
    $recycleDeadline = [DateTimeOffset]::UtcNow.AddSeconds(15)
    do {
        Start-Sleep -Milliseconds 300
        $recycled = Invoke-Api -Method GET -Path '/assets/recycle' -Session $script:Session
        if ($recycled.Status -eq 200 -and @($recycled.Json.items | Where-Object { $_.id -eq $orphanId }).Count -eq 1) { break }
    } while ([DateTimeOffset]::UtcNow -lt $recycleDeadline)
    Assert-Status $recycled 200 'read the unlinked upload recycle area'
    Assert-True (@($recycled.Json.items | Where-Object { $_.id -eq $orphanId }).Count -eq 1) 'old unlinked upload enters the recycle area promptly after lock release'
    $restoreOrphan = Invoke-Api -Method POST -Path "/assets/$orphanId/restore" -Session $script:Session -Body @{}
    Assert-Status $restoreOrphan 200 'restore an unlinked upload from the recycle area'
    $restoredOrphan = Get-AssetMetadata -AssetId $orphanId
    Assert-True ($restoredOrphan.state -eq 'ready') 'restored unlinked upload remains usable'
    }

    if (-not $WorkerLifecycleOnly) {
        $null = Invoke-Docker -DockerArgs @('stop', $script:WorkerContainer)
        $cancelUpload = Upload-Asset -Path (Join-Path $fixtureDirectory $manifest.docx.file) -Session $script:Session
        Assert-Status $cancelUpload 200 'upload document for cancellation recovery'
        $cancelAssetId = [string]$cancelUpload.Json.id
        $cancelJobId = Get-JobIdForAsset -AssetId $cancelAssetId
        $queued = Get-Job -JobId $cancelJobId
        Assert-True ($queued.status -eq 'queued') 'stopped worker leaves the cancellation fixture queued'

        $cancel = Invoke-Api -Method POST -Path "/jobs/$cancelJobId/cancel" -Session $script:Session
        Assert-Status $cancel 200 'cancel queued media task'
        $cancelled = Wait-JobStatus -JobId $cancelJobId -ExpectedStatus @('cancelled') -TimeoutSeconds 10
        $retryCancelled = Invoke-Api -Method POST -Path "/jobs/$cancelJobId/retry" -Session $script:Session
        Assert-Status $retryCancelled 200 'retry cancelled media task'
        $requeued = Get-Job -JobId $cancelJobId
        Assert-True ($requeued.status -eq 'queued' -and $requeued.tries -eq 0) 'retry resets cancellation state and attempt count'
        $null = Invoke-Docker -DockerArgs @('start', $script:WorkerContainer)
        $recovered = Wait-JobStatus -JobId $cancelJobId -ExpectedStatus @('completed') -TimeoutSeconds 90
        Assert-True ($recovered.tries -eq 1) 'retried cancelled task completes on its new attempt'
        $recoveredMetadata = Get-AssetMetadata -AssetId $cancelAssetId
        Assert-True ($recoveredMetadata.state -eq 'ready' -and $recoveredMetadata.preview_ready) 'recovered document task produces a preview'
    }

    if ($WorkerLifecycleOnly) {
        $secondWorkerName = "$($script:WorkerContainer)-second"
        $secondWorkerCommand = @($workerCommand | ForEach-Object {
            if ($_ -eq $script:WorkerContainer) { $secondWorkerName } else { $_ }
        })
        $claimLockName = "media-concurrency-$runId"
        $psqlArgs = @('exec', $script:DbContainer, 'psql', '-U', $script:DbUser, '-d', $script:DbName, '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-q', '-c')
        try {
            $null = Invoke-Docker -DockerArgs $secondWorkerCommand
            $null = Invoke-Docker -DockerArgs @(
                'exec', '-d', $script:DbContainer, 'psql', '-U', $script:DbUser, '-d', $script:DbName,
                '-v', 'ON_ERROR_STOP=1', '-c',
                "SET application_name='$claimLockName'; SELECT pg_advisory_lock(1935897187,1); SELECT pg_sleep(60);"
            )
            $heldClaimLockSql = "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE a.application_name='$claimLockName' AND a.datname=current_database() AND l.locktype='advisory' AND l.classid=1935897187 AND l.objid=1 AND l.objsubid=2 AND l.granted;"
            $holderDeadline = [DateTimeOffset]::UtcNow.AddSeconds(10)
            do {
                $heldClaimLock = [int]((Invoke-Docker -DockerArgs ($psqlArgs + @($heldClaimLockSql))) -join '')
                if ($heldClaimLock -eq 1) { break }
                Start-Sleep -Milliseconds 200
            } while ([DateTimeOffset]::UtcNow -lt $holderDeadline)
            Assert-True ($heldClaimLock -eq 1) 'fixture holds the transaction claim lock before queuing jobs'

            # Idle workers wait for committed queue notifications rather than
            # acquiring the claim lock on an empty queue. Give both real work.
            $concurrentJobIds = @()
            foreach ($index in 1..2) {
                $upload = Upload-Asset -Path (Join-Path $fixtureDirectory $manifest.docx.file) -Session $script:Session
                Assert-Status $upload 200 "upload document for distributed concurrency check $index"
                $concurrentJobIds += Get-JobIdForAsset -AssetId ([string]$upload.Json.id)
            }

            $waiterSql = "SELECT count(DISTINCT l.pid) FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE a.datname=current_database() AND l.locktype='advisory' AND l.classid=1935897187 AND l.objid=1 AND l.objsubid=2 AND NOT l.granted;"
            $lockDeadline = [DateTimeOffset]::UtcNow.AddSeconds(30)
            do {
                $waiters = [int]((Invoke-Docker -DockerArgs ($psqlArgs + @($waiterSql))) -join '')
                if ($waiters -ge 2) { break }
                Start-Sleep -Milliseconds 300
            } while ([DateTimeOffset]::UtcNow -lt $lockDeadline)
            Assert-True ($waiters -ge 2) 'both worker instances coordinate job claims through the same transaction lock'
            foreach ($jobId in $concurrentJobIds) {
                Assert-True ((Get-Job -JobId $jobId).status -eq 'queued') 'claim lock holds queued document until the transaction is available'
            }
            $null = Invoke-Docker -DockerArgs ($psqlArgs + @("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='$claimLockName';"))
            $observedLimit = $false
            $concurrencyDeadline = [DateTimeOffset]::UtcNow.AddSeconds(15)
            do {
                $counts = ((Invoke-Docker -DockerArgs ($psqlArgs + @("SELECT count(*) FILTER(WHERE status='running'),count(*) FILTER(WHERE status='queued') FROM jobs WHERE id IN ('$($concurrentJobIds[0])','$($concurrentJobIds[1])');"))) -join '').Trim().Split('|')
                Assert-True ([int]$counts[0] -le 1) 'two worker instances respect the shared document concurrency limit'
                if ([int]$counts[0] -eq 1 -and [int]$counts[1] -eq 1) {
                    $observedLimit = $true
                    break
                }
                Start-Sleep -Milliseconds 200
            } while ([DateTimeOffset]::UtcNow -lt $concurrencyDeadline)
            Assert-True $observedLimit 'one document runs while the second remains queued'
            foreach ($jobId in $concurrentJobIds) {
                $cancel = Invoke-Api -Method POST -Path "/jobs/$jobId/cancel" -Session $script:Session
                Assert-Status $cancel 200 'cancel distributed concurrency test document'
            }
        }
        finally {
            $null = Invoke-Docker -DockerArgs ($psqlArgs + @("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='$claimLockName';")) -IgnoreFailure
            $null = Invoke-Docker -DockerArgs @('rm', '--force', $secondWorkerName) -IgnoreFailure
        }

        $null = Invoke-Docker -DockerArgs @('stop', $script:WorkerContainer)
        $expiredUpload = Upload-Asset -Path (Join-Path $fixtureDirectory $manifest.docx.file) -Session $script:Session
        Assert-Status $expiredUpload 200 'upload document for expired final lease recovery'
        $expiredAsset = [string]$expiredUpload.Json.id
        $expiredJob = Get-JobIdForAsset -AssetId $expiredAsset
        $null = Invoke-Docker -DockerArgs ($psqlArgs + @("UPDATE jobs SET status='running',tries=3,lease_id=gen_random_uuid(),locked_at=now()-interval '5 minutes',heartbeat_at=now()-interval '5 minutes' WHERE id='$expiredJob';"))
        $null = Invoke-Docker -DockerArgs @('start', $script:WorkerContainer)
        $expiredState = Wait-JobStatus -JobId $expiredJob -ExpectedStatus @('failed') -TimeoutSeconds 30
        Assert-True ($expiredState.tries -eq 3 -and $expiredState.error -match '任务执行失败') 'expired final lease produces a terminal failure'
        $expiredMetadata = Get-AssetMetadata -AssetId $expiredAsset
        Assert-True ($expiredMetadata.state -eq 'failed') 'expired final lease also marks the media asset failed'

        $runningCancelUpload = Upload-Asset -Path (Join-Path $fixtureDirectory $manifest.docx.file) -Session $script:Session
        Assert-Status $runningCancelUpload 200 'upload valid document for running cancellation'
        $runningCancelAssetId = [string]$runningCancelUpload.Json.id
        $runningCancelJobId = Get-JobIdForAsset -AssetId $runningCancelAssetId
        $runningCancelJob = Wait-JobStatus -JobId $runningCancelJobId -ExpectedStatus @('running') -TimeoutSeconds 30
        Assert-True ($runningCancelJob.tries -eq 1) 'worker leased the task before cancellation'

        $sofficeObserved = $false
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
            $processRows = Invoke-Docker -DockerArgs @('top', $script:WorkerContainer)
            if (($processRows -join ' ') -match '(?i)(libreoffice|soffice|sleep(?:\s|$))') {
                $sofficeObserved = $true
                break
            }
            Start-Sleep -Milliseconds 200
        }
        Assert-True $sofficeObserved 'synthetic LibreOffice wrapper process is active before cancellation'

        $runningCancel = Invoke-Api -Method POST -Path "/jobs/$runningCancelJobId/cancel" -Session $script:Session
        Assert-Status $runningCancel 200 'cancel running document task'
        $cancelledRunningJob = Wait-JobStatus -JobId $runningCancelJobId -ExpectedStatus @('cancelled') -TimeoutSeconds 10
        Assert-True ($cancelledRunningJob.tries -eq 1) 'running cancellation retains its consumed attempt'

        $sofficeStillRunning = $true
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            $processRows = Invoke-Docker -DockerArgs @('top', $script:WorkerContainer)
            if (($processRows -join ' ') -notmatch '(?i)(libreoffice|soffice|sleep(?:\s|$))') {
                $sofficeStillRunning = $false
                break
            }
            Start-Sleep -Milliseconds 500
        }
        Assert-True (-not $sofficeStillRunning) 'cancelled wrapper and sleep process group has no remaining process'
        $cancelWork = @(Get-ChildItem -LiteralPath $storageDirectory -Directory -Filter "document-$runningCancelJobId-*")
        Assert-True ($cancelWork.Count -eq 0) 'cancelled document conversion removes its temporary directory'

        Set-Content -LiteralPath $modePath -Value 'normal' -NoNewline -Encoding ascii
        Write-Host 'INFO cancellation retry uses the real LibreOffice binary.'
        Copy-FixtureToStorage -FixtureFile $manifest.docx.file -DestinationFile "$runningCancelAssetId.docx"
        $retryRunningCancel = Invoke-Api -Method POST -Path "/jobs/$runningCancelJobId/retry" -Session $script:Session
        Assert-Status $retryRunningCancel 200 'retry running task after cancellation'
        $activeCancelRecovered = Wait-JobStatus -JobId $runningCancelJobId -ExpectedStatus @('completed') -TimeoutSeconds 90
        Assert-True ($activeCancelRecovered.tries -eq 1) 'cancelled task completes after retry with a valid source'
    }

    $rejectedInvalidUpload = Upload-Asset -Path (Join-Path $fixtureDirectory $manifest.invalid_document.file) -Session $script:Session
    Assert-Status $rejectedInvalidUpload 400 'reject invalid synthetic DOCX during upload validation'

    $invalidDocumentBytes = [System.IO.File]::ReadAllBytes((Join-Path $fixtureDirectory $manifest.invalid_document.file))
    $invalidResumable = Invoke-Api -Method POST -Path '/uploads' -Session $script:Session -Body @{
        name = 'invalid-resumable.docx'
        size = $invalidDocumentBytes.Length
    }
    Assert-Status $invalidResumable 200 'create invalid document resumable session'
    $invalidResumableId = [string]$invalidResumable.Json.id
    $invalidChunkSize = [int]$invalidResumable.Json.chunk_size
    for ($position = 0; $position -lt [int]$invalidResumable.Json.chunks; $position++) {
        $offset = $position * $invalidChunkSize
        $length = [Math]::Min($invalidChunkSize, $invalidDocumentBytes.Length - $offset)
        $slice = [byte[]]::new($length)
        [Array]::Copy($invalidDocumentBytes, $offset, $slice, 0, $length)
        $content = [System.Net.Http.ByteArrayContent]::new($slice)
        $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::new('application/octet-stream')
        $chunk = Invoke-Api -Method PUT -Path "/uploads/$invalidResumableId/chunks/$position" -Session $script:Session -Content $content
        Assert-Status $chunk 200 "upload invalid document chunk $position"
    }
    $invalidCompletion = Invoke-Api -Method POST -Path "/uploads/$invalidResumableId/complete" -Session $script:Session -Body @{}
    Assert-Status $invalidCompletion 422 'reject invalid resumable Office document with permanent content error'
    $invalidStatus = Invoke-Api -Method GET -Path "/uploads/$invalidResumableId" -Session $script:Session
    Assert-Status $invalidStatus 200 'read invalid upload session'
    Assert-True ($invalidStatus.Json.state -eq 'uploading' -and -not $invalidStatus.Json.asset_id) 'invalid upload does not publish an asset'

    if ($WorkerLifecycleOnly) {
        Set-Content -LiteralPath $modePath -Value 'timeout' -NoNewline -Encoding ascii
        Write-Host 'INFO automatic retry check uses the synthetic timeout mode.'
    }
    else {
        $null = Invoke-Docker -DockerArgs @('stop', $script:WorkerContainer)
    }

    $invalidUploadArgs = @{
        Path = (Join-Path $fixtureDirectory $manifest.docx.file)
        Session = $script:Session
    }
    $invalidUpload = Upload-Asset @invalidUploadArgs
    Assert-Status $invalidUpload 200 'upload valid DOCX before Worker failure injection'
    $invalidAssetId = [string]$invalidUpload.Json.id
    $failedJobId = Get-JobIdForAsset -AssetId $invalidAssetId
    if (-not $WorkerLifecycleOnly) {
        Remove-StorageFile -DestinationFile "$invalidAssetId.docx"
        $null = Invoke-Docker -DockerArgs @('start', $script:WorkerContainer)
        Write-Host 'INFO Worker failure check removes the validated source DOCX before processing.'
    }

    $failedJob = Wait-JobStatus -JobId $failedJobId -ExpectedStatus @('failed') -TimeoutSeconds 120
    Assert-True ($failedJob.tries -eq 3) 'document Worker failure reaches the configured retry limit'
    Assert-True (-not [string]::IsNullOrWhiteSpace($failedJob.error)) 'failed document task reports an error'
    $timeoutProcessRows = Invoke-Docker -DockerArgs @('top', $script:WorkerContainer)
    Assert-True (($timeoutProcessRows -join ' ') -notmatch '(?i)(libreoffice|soffice|sleep(?:\s|$))') 'failed conversion attempts leave no LibreOffice wrapper or sleep child process'
    $failedWork = @(Get-ChildItem -LiteralPath $storageDirectory -Directory -Filter "document-$failedJobId-*")
    Assert-True ($failedWork.Count -eq 0) 'failed conversions leave no temporary work directories'
    $failedMetadata = Get-AssetMetadata -AssetId $invalidAssetId
    Assert-True ($failedMetadata.state -eq 'failed') 'failed job and asset have consistent terminal states'

    if ($WorkerLifecycleOnly) {
        Set-Content -LiteralPath $modePath -Value 'normal' -NoNewline -Encoding ascii
        Write-Host 'INFO failure retry uses the real LibreOffice binary.'
    }
    Copy-FixtureToStorage -FixtureFile $manifest.docx.file -DestinationFile "$invalidAssetId.docx"
    $retryFailed = Invoke-Api -Method POST -Path "/jobs/$failedJobId/retry" -Session $script:Session
    Assert-Status $retryFailed 200 'retry failed media task'
    $retriedFailure = Wait-JobStatus -JobId $failedJobId -ExpectedStatus @('completed') -TimeoutSeconds 90
    Assert-True ($retriedFailure.tries -eq 1) 'manual retry resets the failure attempt count'
    $repairedMetadata = Get-AssetMetadata -AssetId $invalidAssetId
    Assert-True ($repairedMetadata.state -eq 'ready' -and $repairedMetadata.preview_ready) 'repaired document completes after retry'
    $repairedPreview = Invoke-Api -Method GET -Path "/assets/$invalidAssetId/preview" -Session $script:Session
    Assert-Status $repairedPreview 200 'download preview from repaired document retry'
    $repairedPdfPath = Join-Path $downloadDirectory 'repaired-preview.pdf'
    [System.IO.File]::WriteAllBytes($repairedPdfPath, $repairedPreview.Bytes)
    $repairedPdfCheckArgs = @(
        $fixtureToolPath, 'check-pdf', $repairedPdfPath,
        '--manifest', (Join-Path $fixtureDirectory 'manifest.json'),
        '--kind', 'docx'
    )
    & $pythonPath @repairedPdfCheckArgs
    if ($LASTEXITCODE -ne 0) {
        throw 'Retried document preview did not contain its synthetic Chinese text.'
    }

    Write-Host "PASS media Worker integration suite finished. Test data: $runRoot"
}
finally {
    if ($WorkerLifecycleOnly) {
        $startupReportPath = Join-Path $runRoot 'worker-startup-signal-validation.json'
        $startupPassed = $script:StartupSignalResults.Count -eq 2 -and
            @($script:StartupSignalResults | Where-Object { -not $_.passed }).Count -eq 0
        [ordered]@{
            passed = [bool]$startupPassed
            checks = @($script:StartupSignalResults)
        } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $startupReportPath -Encoding utf8
        Write-Host "INFO worker startup signal report: $startupReportPath"
    }

    foreach ($entry in @(
        @{ Name = $script:WorkerContainer; Path = (Join-Path $runRoot 'worker.log') },
        @{ Name = $script:ApiContainer; Path = (Join-Path $runRoot 'api.log') },
        @{ Name = $script:DbContainer; Path = (Join-Path $runRoot 'database.log') }
    )) {
        if (-not [string]::IsNullOrWhiteSpace([string]$entry.Name)) {
            $logOutput = Invoke-Docker -DockerArgs @('logs',[string]$entry.Name) -IgnoreFailure
            if ($logOutput.Count -gt 0) {
                $logOutput | Set-Content -LiteralPath ([string]$entry.Path) -Encoding utf8
            }
        }
    }
    foreach ($containerName in $script:StartupSignalContainers) {
        if (-not [string]::IsNullOrWhiteSpace($containerName)) {
            $logOutput = Invoke-Docker -DockerArgs @('logs', $containerName) -IgnoreFailure
            if ($logOutput.Count -gt 0) {
                $logOutput | Set-Content -LiteralPath (Join-Path $runRoot "$containerName.log") -Encoding utf8
            }
        }
    }
    foreach ($containerName in @($script:StartupSignalContainers) + @($script:WorkerContainer, $script:ApiContainer, $script:DbContainer)) {
        if (-not [string]::IsNullOrWhiteSpace($containerName)) {
            $null = Invoke-Docker -DockerArgs @('rm','--force', $containerName) -IgnoreFailure
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($script:NetworkName)) {
        $null = Invoke-Docker -DockerArgs @('network','rm',$script:NetworkName) -IgnoreFailure
    }
    $script:HttpClient.Dispose()
}
