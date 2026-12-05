[CmdletBinding()]
param(
    [string]$ServerRoot = 'http://127.0.0.1:18304',
    [string]$AllowedOrigin = 'http://127.0.0.1:18304',
    [string]$DatabaseUrl = $env:DATABASE_URL,
    [ValidateRange(1, 10000)][int]$StudentCount = 200,
    [int]$ThrottleLimit = 200,
    [switch]$StartServices,
    [switch]$PreflightOnly,
    [switch]$SkipReadiness,
    [int]$ReadinessTimeoutSeconds = 120,
    [string]$RunId = ''
)

$ErrorActionPreference = 'Stop'

$script:StudentCount = $StudentCount
$script:ServerRoot = $ServerRoot.TrimEnd('/')
$script:AllowedOrigin = $AllowedOrigin
$script:DatabaseUrl = $DatabaseUrl
$script:DbContainerName = 'smartcourse-exam-capacity-validation-v2-postgres'
$script:ApiContainerName = 'smartcourse-exam-capacity-validation-v2-api'
$script:DbVolumeName = 'smartcourse-exam-capacity-validation-v2-pgdata'
$script:NetworkName = 'smartcourse-exam-capacity-validation-v2-network'
$script:DbUser = 'exam_capacity_validation'
$script:DbName = 'exam_capacity_validation'
$script:WslDistribution = 'Ubuntu2'
$script:OutputDirectoryPath = Join-Path $PSScriptRoot '..\.local\exam-capacity-validation'
if (-not (Test-Path -LiteralPath $script:OutputDirectoryPath -PathType Container)) {
    New-Item -ItemType Directory -Force -Path $script:OutputDirectoryPath | Out-Null
}
$script:OutputDirectory = (Resolve-Path $script:OutputDirectoryPath).Path
$script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$script:ComposeProject = 'smartcourse-exam-capacity-validation-v2'
$script:ComposeFiles = @(
    (Join-Path $PSScriptRoot 'compose.exam-capacity-validation.override.yaml')
)
$script:ComposeEnvFile = Join-Path $script:OutputDirectory 'compose.exam-capacity-validation.env'

if ([string]::IsNullOrWhiteSpace($RunId)) {
    $script:RunId = '{0}-{1}' -f (Get-Date -AsUTC -Format 'yyyyMMddTHHmmssfffZ'), ((New-Guid).ToString('N').Substring(0, 8))
}
else {
    if ($RunId -notmatch '^[A-Za-z0-9-]+$') {
        throw 'RunId may contain only letters, digits, and hyphens.'
    }
    $script:RunId = $RunId
}

if ($ThrottleLimit -lt 1 -or $ThrottleLimit -gt $script:StudentCount) {
    throw "ThrottleLimit must be between 1 and $($script:StudentCount)."
}

function Assert-CommandAvailable {
    param([Parameter(Mandatory)][string]$Name)

    if ($null -eq (Get-Command -Name $Name -ErrorAction SilentlyContinue)) {
        throw "Required command is unavailable: $Name"
    }
}

function Assert-TestResourceName {
    param([Parameter(Mandatory)][string]$Name)

    if ($Name -in @('smartcourse-postgres', 'smartcourse-piston')) {
        throw "Refusing to use a reserved production or judge resource name: $Name"
    }
}

function Assert-DockerAvailable {
    if ($IsWindows) {
        Assert-CommandAvailable -Name 'wsl.exe'
        $output = & wsl.exe --distribution $script:WslDistribution --exec docker version --format '{{.Server.Version}}' 2>&1
    }
    else {
        Assert-CommandAvailable -Name 'docker'
        $output = & docker version --format '{{.Server.Version}}' 2>&1
    }
    if ($LASTEXITCODE -ne 0) {
        $details = ($output -join [Environment]::NewLine).Trim()
        throw "Docker is unavailable. $details"
    }
}

function ConvertTo-DockerPath {
    param([Parameter(Mandatory)][string]$HostPath)

    $resolved = (Resolve-Path -LiteralPath $HostPath).Path
    if (-not $IsWindows) { return $resolved }
    $output = & wsl.exe --distribution $script:WslDistribution --exec wslpath -a -u $resolved
    if ($LASTEXITCODE -ne 0) { throw "Unable to translate Docker path: $resolved" }
    return (($output -join '').Trim())
}

function Assert-DockerResourceAbsent {
    param(
        [Parameter(Mandatory)][ValidateSet('container', 'volume', 'network')][string]$Kind,
        [Parameter(Mandatory)][string]$Name
    )

    Assert-TestResourceName -Name $Name
    if ($IsWindows) {
        $output = & wsl.exe --distribution $script:WslDistribution --exec docker $Kind inspect $Name 2>&1
    }
    else {
        $output = & docker $Kind inspect $Name 2>&1
    }
    $exitCode = $LASTEXITCODE
    if ($exitCode -eq 0) {
        throw "Refusing to overwrite existing Docker $Kind '$Name'. Use a new isolated resource name."
    }
}

function Assert-ComposeProjectAbsent {
    if ($IsWindows) {
        $output = & wsl.exe --distribution $script:WslDistribution --exec docker ps -a --filter "label=com.docker.compose.project=$($script:ComposeProject)" --format '{{.Names}}' 2>&1
    }
    else {
        $output = & docker ps -a --filter "label=com.docker.compose.project=$($script:ComposeProject)" --format '{{.Names}}' 2>&1
    }
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "Unable to inspect Docker Compose project '$($script:ComposeProject)'. $($output -join [Environment]::NewLine)"
    }
    $resources = @($output | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($resources.Count -gt 0) {
        throw "Refusing to reuse existing Docker Compose project '$($script:ComposeProject)': $($resources -join ', ')"
    }
}

function Invoke-Docker {
    param([Parameter(Mandatory)][string[]]$Arguments)

    if ($IsWindows) {
        & wsl.exe --distribution $script:WslDistribution --exec docker @Arguments
    }
    else {
        & docker @Arguments
    }
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "Docker command failed with exit code ${exitCode}: docker $($Arguments -join ' ')"
    }
}

function Assert-PortFree {
    param([Parameter(Mandatory)][int]$Port)

    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $task = $client.ConnectAsync('127.0.0.1',$Port)
        if ($task.Wait(250) -and $client.Connected) {
            throw "TCP port $Port is already listening."
        }
    }
    catch [System.Management.Automation.RuntimeException] { throw }
    catch { }
    finally { $client.Dispose() }
}

function Ensure-LocalComposeEnv {
    if (Test-Path -LiteralPath $script:ComposeEnvFile -PathType Leaf) {
        return
    }

    @'
EXAM_CAPACITY_POSTGRES_PASSWORD=exam-capacity-validation-db-password
EXAM_CAPACITY_ADMIN_TOKEN=exam-capacity-validation-admin-token-20261202
'@ | Set-Content -LiteralPath $script:ComposeEnvFile -Encoding UTF8
}

function Invoke-ComposeUp {
    Ensure-LocalComposeEnv
    Assert-TestResourcesAvailable

    foreach ($file in $script:ComposeFiles) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "Compose file is missing: $file"
        }
    }
    $args = @('compose')
    if (Test-Path -LiteralPath $script:ComposeEnvFile -PathType Leaf) {
        $args += @('--env-file', (ConvertTo-DockerPath -HostPath $script:ComposeEnvFile))
    }
    $args += @('-p', $script:ComposeProject)
    foreach ($file in $script:ComposeFiles) {
        $args += @('-f', (ConvertTo-DockerPath -HostPath $file))
    }
    $args += @('up', '-d', '--build', 'postgres', 'api')
    Invoke-Docker -Arguments $args
}

function Assert-TestResourcesAvailable {
    Assert-DockerAvailable
    Assert-ComposeProjectAbsent
    Assert-DockerResourceAbsent -Kind container -Name $script:DbContainerName
    Assert-DockerResourceAbsent -Kind container -Name $script:ApiContainerName
    Assert-DockerResourceAbsent -Kind volume -Name $script:DbVolumeName
    Assert-DockerResourceAbsent -Kind network -Name $script:NetworkName
    Assert-PortFree -Port 15433
    Assert-PortFree -Port 18304
}

function Wait-ApiReady {
    if ($SkipReadiness) {
        return
    }

    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $client = [System.Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(5)
    $deadline = [DateTime]::UtcNow.AddSeconds($ReadinessTimeoutSeconds)
    try {
        while ([DateTime]::UtcNow -lt $deadline) {
            $response = $null
            try {
                $response = $client.GetAsync("$($script:ServerRoot)/api/v1/health").GetAwaiter().GetResult()
                if ([int]$response.StatusCode -eq 200) {
                    return
                }
            }
            catch {
                # The next iteration retries until the bounded readiness deadline.
            }
            finally {
                if ($null -ne $response) {
                    $response.Dispose()
                }
            }
            Start-Sleep -Seconds 1
        }
    }
    finally {
        $client.Dispose()
        $handler.Dispose()
    }
    throw "API did not become ready within $ReadinessTimeoutSeconds seconds: $($script:ServerRoot)"
}

function ConvertTo-SqlLiteral {
    param([AllowNull()][string]$Value)

    if ($null -eq $Value) {
        return 'NULL'
    }
    return "'$(($Value.Replace("'", "''")))'"
}

function Invoke-DbSql {
    param([Parameter(Mandatory)][string]$Sql)

    $psql = Get-Command psql -ErrorAction SilentlyContinue
    if ($psql -and -not [string]::IsNullOrWhiteSpace($script:DatabaseUrl)) {
        $output = $Sql | & $psql.Source $script:DatabaseUrl -v ON_ERROR_STOP=1 -A -t -q
    }
    else {
        Assert-DockerAvailable
        if ($IsWindows) {
            $output = $Sql | & wsl.exe --distribution $script:WslDistribution --exec docker exec -i $script:DbContainerName psql -U $script:DbUser -d $script:DbName -v ON_ERROR_STOP=1 -A -t -q
        }
        else {
            $output = $Sql | & docker exec -i $script:DbContainerName psql -U $script:DbUser -d $script:DbName -v ON_ERROR_STOP=1 -A -t -q
        }
    }
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "PostgreSQL command failed with exit code $exitCode."
    }
    return (($output -join [Environment]::NewLine).Trim())
}

function New-TestFixture {
    $teacherId = [guid]::NewGuid().ToString()
    $classId = [guid]::NewGuid().ToString()
    $assessmentId = [guid]::NewGuid().ToString()
    $teacherName = "capacity-teacher-$($script:RunId)"
    $teacherToken = "capacity-session-$($script:RunId)-teacher"

    $students = [System.Collections.Generic.List[object]]::new()
    $userRows = [System.Collections.Generic.List[string]]::new()
    $sessionRows = [System.Collections.Generic.List[string]]::new()
    $memberRows = [System.Collections.Generic.List[string]]::new()

    $userRows.Add(("({0},{1},{2},{3},'teacher')" -f (ConvertTo-SqlLiteral $teacherId), (ConvertTo-SqlLiteral $teacherName), (ConvertTo-SqlLiteral 'Capacity Validation Teacher'), (ConvertTo-SqlLiteral "$teacherName@example.test")))
    $memberRows.Add(("({0},{1},'teacher','active')" -f (ConvertTo-SqlLiteral $classId), (ConvertTo-SqlLiteral $teacherId)))
    $sessionRows.Add(("({0},{1},now()+interval '4 hours')" -f (ConvertTo-SqlLiteral $teacherToken), (ConvertTo-SqlLiteral $teacherId)))

    for ($index = 1; $index -le $script:StudentCount; $index++) {
        $ordinal = '{0:D3}' -f $index
        $userId = [guid]::NewGuid().ToString()
        $username = "capacity-student-$($script:RunId)-$ordinal"
        $displayName = "Capacity Validation Student $ordinal"
        $email = "$username@example.test"
        $token = "capacity-session-$($script:RunId)-$ordinal"
        $students.Add([pscustomobject]@{
                Index = $index
                UserId = $userId
                Username = $username
                Token = $token
            })
        $userRows.Add(("({0},{1},{2},{3},'student')" -f (ConvertTo-SqlLiteral $userId), (ConvertTo-SqlLiteral $username), (ConvertTo-SqlLiteral $displayName), (ConvertTo-SqlLiteral $email)))
        $sessionRows.Add(("({0},{1},now()+interval '4 hours')" -f (ConvertTo-SqlLiteral $token), (ConvertTo-SqlLiteral $userId)))
        $memberRows.Add(("({0},{1},'student','active')" -f (ConvertTo-SqlLiteral $classId), (ConvertTo-SqlLiteral $userId)))
    }

    $configJson = '{"duration_minutes":30,"max_attempts":1,"single_session":true,"shuffle_questions":false,"shuffle_options":false,"release_scores":true}'
    $questionsJson = '[{"id":"capacity-single","type":"single","prompt":"Capacity validation question","points":1,"options":[{"id":"capacity-correct","text":"Correct choice"},{"id":"capacity-wrong","text":"Other choice"}],"answer":"capacity-correct"}]'
    $sql = @"
BEGIN;
INSERT INTO users(id,username,display_name,email,platform_role) VALUES
$($userRows -join ",`n");
INSERT INTO sessions(token,user_id,expires_at) VALUES
$($sessionRows -join ",`n");
INSERT INTO classes(id,owner_id,name,description) VALUES
($(ConvertTo-SqlLiteral $classId),$(ConvertTo-SqlLiteral $teacherId),$(ConvertTo-SqlLiteral "Capacity Validation Class $($script:RunId)"),$(ConvertTo-SqlLiteral 'Synthetic capacity validation class'));
INSERT INTO members(class_id,user_id,role,status) VALUES
$($memberRows -join ",`n");
INSERT INTO assessments(id,class_id,title,mode,config,questions,published) VALUES
($(ConvertTo-SqlLiteral $assessmentId),$(ConvertTo-SqlLiteral $classId),$(ConvertTo-SqlLiteral "Capacity Validation Assessment $($script:RunId)"),'exam',$(ConvertTo-SqlLiteral $configJson)::jsonb,$(ConvertTo-SqlLiteral $questionsJson)::jsonb,true);
COMMIT;
"@

    return [pscustomobject]@{
        RunId = $script:RunId
        TeacherId = $teacherId
        TeacherToken = $teacherToken
        ClassId = $classId
        AssessmentId = $assessmentId
        Students = $students.ToArray()
        Sql = $sql
    }
}

function Get-Percentile {
    param(
        [double[]]$Values,
        [Parameter(Mandatory)][double]$Percentile
    )

    if ($null -eq $Values -or $Values.Count -eq 0) {
        return $null
    }
    $sorted = @($Values | Sort-Object)
    $rank = [Math]::Max(1, [Math]::Ceiling($Percentile * $sorted.Count))
    return [Math]::Round([double]$sorted[$rank - 1], 2)
}

function Get-StageSummary {
    param(
        [Parameter(Mandatory)][object[]]$Records,
        [Parameter(Mandatory)][string]$Stage
    )

    $stageRecords = @($Records | Where-Object { $_.Stage -eq $Stage })
    $observed = @($stageRecords | Where-Object { $_.Status -ne -1 })
    $latencies = @($observed | ForEach-Object { [double]$_.LatencyMs })
    $statusCounts = [ordered]@{}
    foreach ($record in $observed) {
        $key = [string]$record.Status
        if (-not $statusCounts.Contains($key)) {
            $statusCounts[$key] = 0
        }
        $statusCounts[$key]++
    }
    $success = @($observed | Where-Object { $_.Status -eq 200 })
    $failed = @($observed | Where-Object { $_.Status -ne 200 })
    $skipped = @($stageRecords | Where-Object { $_.Status -eq -1 })
    $transportErrors = @($observed | Where-Object { $_.Status -eq 0 })
    $httpErrors = @($observed | Where-Object { $_.Status -ge 400 -and $_.Status -le 599 })

    return [ordered]@{
        expected_requests = $script:StudentCount
        observed_requests = $observed.Count
        successful_requests = $success.Count
        failed_requests = $failed.Count
        skipped_requests = $skipped.Count
        transport_errors = $transportErrors.Count
        http_errors = $httpErrors.Count
        p50_ms = Get-Percentile -Values $latencies -Percentile 0.50
        p95_ms = Get-Percentile -Values $latencies -Percentile 0.95
        max_ms = if ($latencies.Count -gt 0) { [Math]::Round(($latencies | Measure-Object -Maximum).Maximum, 2) } else { $null }
        http_statuses = $statusCounts
    }
}

function Measure-OrdinaryApiLatency {
    param(
        [Parameter(Mandatory)][string]$SessionToken,
        [int]$Requests = 100
    )

    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $client = [System.Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(5)
    $latencies = [System.Collections.Generic.List[double]]::new()
    try {
        for ($index = 0; $index -lt $Requests; $index++) {
            $request = [System.Net.Http.HttpRequestMessage]::new(
                [System.Net.Http.HttpMethod]::Get,
                "$($script:ServerRoot)/api/v1/me"
            )
            $null = $request.Headers.TryAddWithoutValidation('Cookie', "smartcourse_session=$SessionToken")
            $timer = [System.Diagnostics.Stopwatch]::StartNew()
            try {
                $response = $client.Send($request)
                $timer.Stop()
                if ([int]$response.StatusCode -ne 200) {
                    throw "Ordinary API latency probe returned HTTP $([int]$response.StatusCode)."
                }
                $latencies.Add([Math]::Round($timer.Elapsed.TotalMilliseconds, 2))
                $response.Dispose()
            }
            finally {
                $request.Dispose()
            }
        }
    }
    finally {
        $client.Dispose()
        $handler.Dispose()
    }
    return [ordered]@{
        requests = $Requests
        p50_ms = Get-Percentile -Values $latencies.ToArray() -Percentile 0.50
        p95_ms = Get-Percentile -Values $latencies.ToArray() -Percentile 0.95
        max_ms = [Math]::Round(($latencies | Measure-Object -Maximum).Maximum, 2)
    }
}

function Set-SecureRoster {
    param(
        [Parameter(Mandatory)][object]$Fixture,
        [Parameter(Mandatory)][hashtable]$Body
    )

    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.UseCookies = $false
    $client = [System.Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(10)
    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::Post,
        "$($script:ServerRoot)/api/v1/assessments/$($Fixture.AssessmentId)/secure"
    )
    $null = $request.Headers.TryAddWithoutValidation('Cookie', "smartcourse_session=$($Fixture.TeacherToken)")
    $null = $request.Headers.TryAddWithoutValidation('Origin', $script:AllowedOrigin)
    $request.Content = [System.Net.Http.StringContent]::new(
        (ConvertTo-Json -InputObject $Body -Depth 4 -Compress),
        [System.Text.Encoding]::UTF8,
        'application/json'
    )
    try {
        $timer = [System.Diagnostics.Stopwatch]::StartNew()
        $response = $client.Send($request)
        $timer.Stop()
        try {
            $content = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            if ([int]$response.StatusCode -ne 200) {
                throw "Secure roster request returned HTTP $([int]$response.StatusCode): $content"
            }
            return [pscustomobject]@{
                Json = ConvertFrom-Json -InputObject $content -AsHashtable
                LatencyMs = [Math]::Round($timer.Elapsed.TotalMilliseconds, 2)
            }
        }
        finally { $response.Dispose() }
    }
    finally {
        $request.Dispose()
        $client.Dispose()
        $handler.Dispose()
    }
}

function Assert-AccessState {
    param(
        [Parameter(Mandatory)][System.IO.StreamReader]$Reader,
        [AllowNull()][string]$ExpectedExam
    )

    $source = [System.Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(10))
    try {
        $eventName = ''
        $data = ''
        while ($true) {
            $line = $Reader.ReadLineAsync($source.Token).AsTask().GetAwaiter().GetResult()
            if ($null -eq $line) { throw 'Access-mode stream closed unexpectedly.' }
            if ($line.Length -eq 0) {
                if ($eventName -or $data) { break }
                continue
            }
            if ($line.StartsWith('event:')) { $eventName = $line.Substring(6).Trim(); continue }
            if ($line.StartsWith('data:')) { $data = $line.Substring(5).Trim(); continue }
        }
        if ($eventName -ne 'access') { throw "Unexpected access-mode stream event: $eventName" }
        $state = ConvertFrom-Json -InputObject $data
        if ([string]::IsNullOrEmpty($ExpectedExam)) {
            if ($state.access_mode -ne 'normal' -or $null -ne $state.required_exam_id) {
                throw 'Access-mode stream did not report normal access.'
            }
        }
        elseif ($state.access_mode -ne 'exam' -or $state.required_exam_id -ne $ExpectedExam) {
            throw 'Access-mode stream did not report the assigned examination.'
        }
    }
    finally {
        $source.Dispose()
    }
}

function Close-AccessStreams {
    param([Parameter(Mandatory)][object]$Streams)
    foreach ($entry in $Streams.Entries) {
        if ($null -ne $entry.Reader) { $entry.Reader.Dispose() }
        if ($null -ne $entry.Response) { $entry.Response.Dispose() }
        $entry.Request.Dispose()
    }
    $Streams.Client.Dispose()
    $Streams.Handler.Dispose()
}

function Open-AccessStreams {
    param([Parameter(Mandatory)][object[]]$Students)
    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $false
    $client = [System.Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(30)
    $streams = [pscustomobject]@{
        Handler = $handler
        Client = $client
        Entries = [System.Collections.Generic.List[object]]::new()
    }
    try {
        foreach ($student in $Students) {
            $request = [System.Net.Http.HttpRequestMessage]::new(
                [System.Net.Http.HttpMethod]::Get,
                "$($script:ServerRoot)/api/v1/access-events"
            )
            $null = $request.Headers.TryAddWithoutValidation('Cookie', "smartcourse_session=$($student.Token)")
            $entry = [pscustomobject]@{
                Request = $request
                Pending = $null
                Response = $null
                Reader = $null
            }
            $streams.Entries.Add($entry)
            $entry.Pending = $client.SendAsync($request, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead)
        }
        foreach ($entry in $streams.Entries) {
            $entry.Response = $entry.Pending.GetAwaiter().GetResult()
            if ([int]$entry.Response.StatusCode -ne 200) {
                throw "Access-mode stream returned HTTP $([int]$entry.Response.StatusCode)."
            }
            $entry.Reader = [System.IO.StreamReader]::new($entry.Response.Content.ReadAsStream())
            Assert-AccessState -Reader $entry.Reader -ExpectedExam $null
        }
        return $streams
    }
    catch {
        Close-AccessStreams -Streams $streams
        throw
    }
}

function Invoke-ConcurrentLoad {
    param([Parameter(Mandatory)][object]$Fixture)

    $students = @($Fixture.Students)
    $serverRoot = $script:ServerRoot
    $allowedOrigin = $script:AllowedOrigin
    $assessmentId = $Fixture.AssessmentId
    $studentCount = $script:StudentCount

    $runs = @($students | ForEach-Object -Parallel {
            $student = $_
            $serverRootLocal = $using:serverRoot
            $allowedOriginLocal = $using:allowedOrigin
            $assessmentIdLocal = $using:assessmentId
            $clientHandler = [System.Net.Http.HttpClientHandler]::new()
            $clientHandler.AllowAutoRedirect = $false
            $client = [System.Net.Http.HttpClient]::new($clientHandler)
            $client.Timeout = [TimeSpan]::FromSeconds(30)
            $records = [System.Collections.Generic.List[object]]::new()
            $cookie = "smartcourse_session=$($student.Token)"
            $answers = @{ 'capacity-single' = 'capacity-correct' }

            function Invoke-Request {
                param(
                    [Parameter(Mandatory)][string]$Stage,
                    [Parameter(Mandatory)][string]$Method,
                    [Parameter(Mandatory)][string]$Path,
                    [string]$CookieValue,
                    [string]$OriginValue,
                    [AllowNull()][object]$Body
                )

                $request = $null
                $response = $null
                $timer = [System.Diagnostics.Stopwatch]::StartNew()
                try {
                    $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::new($Method), "$serverRootLocal$Path")
                    if (-not [string]::IsNullOrWhiteSpace($CookieValue)) {
                        $null = $request.Headers.TryAddWithoutValidation('Cookie', $CookieValue)
                    }
                    if (-not [string]::IsNullOrWhiteSpace($OriginValue)) {
                        $null = $request.Headers.TryAddWithoutValidation('Origin', $OriginValue)
                    }
                    if ($null -ne $Body) {
                        $json = ConvertTo-Json -InputObject $Body -Depth 20 -Compress
                        $request.Content = [System.Net.Http.StringContent]::new($json, [System.Text.Encoding]::UTF8, 'application/json')
                    }
                    $response = $client.SendAsync($request).GetAwaiter().GetResult()
                    $bodyText = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
                    $payload = $null
                    if (-not [string]::IsNullOrWhiteSpace($bodyText)) {
                        try {
                            $payload = ConvertFrom-Json -InputObject $bodyText -AsHashtable -DateKind String
                        }
                        catch {
                            $payload = $null
                        }
                    }
                    $timer.Stop()
                    $errorText = if ([int]$response.StatusCode -eq 200) {
                        ''
                    }
                    elseif ($null -eq $bodyText) {
                        ''
                    }
                    else {
                        $bodyText.Substring(0, [Math]::Min(500, $bodyText.Length))
                    }
                    return [pscustomobject]@{
                        Stage = $Stage
                        UserIndex = [int]$student.Index
                        Username = $student.Username
                        Status = [int]$response.StatusCode
                        LatencyMs = [Math]::Round($timer.Elapsed.TotalMilliseconds, 2)
                        Error = $errorText
                        Payload = $payload
                    }
                }
                catch {
                    $timer.Stop()
                    return [pscustomobject]@{
                        Stage = $Stage
                        UserIndex = [int]$student.Index
                        Username = $student.Username
                        Status = 0
                        LatencyMs = [Math]::Round($timer.Elapsed.TotalMilliseconds, 2)
                        Error = $_.Exception.Message
                        Payload = $null
                    }
                }
                finally {
                    if ($null -ne $response) {
                        $response.Dispose()
                    }
                    if ($null -ne $request) {
                        $request.Dispose()
                    }
                }
            }

            function New-Skipped {
                param([Parameter(Mandatory)][string]$Stage, [Parameter(Mandatory)][string]$Reason)
                return [pscustomobject]@{
                    Stage = $Stage
                    UserIndex = [int]$student.Index
                    Username = $student.Username
                    Status = -1
                    LatencyMs = 0
                    Error = $Reason
                    Payload = $null
                }
            }

            try {
                $login = Invoke-Request -Stage 'login-session' -Method 'GET' -Path '/api/v1/me' -CookieValue $cookie
                $null = $records.Add($login)
                if ($login.Status -eq 200) {
                    $start = Invoke-Request -Stage 'start-assessment' -Method 'POST' -Path "/api/v1/assessments/$assessmentIdLocal/start" -CookieValue $cookie -OriginValue $allowedOriginLocal -Body $null
                    $null = $records.Add($start)
                }
                else {
                    $start = New-Skipped -Stage 'start-assessment' -Reason 'Skipped because login-session failed.'
                    $null = $records.Add($start)
                }

                $attemptId = ''
                if ($start.Status -eq 200 -and $null -ne $start.Payload -and $start.Payload.ContainsKey('attempt_id')) {
                    $attemptId = [string]$start.Payload['attempt_id']
                }
                if ($start.Status -eq 200 -and -not [string]::IsNullOrWhiteSpace($attemptId)) {
                    $save = Invoke-Request -Stage 'save-answers' -Method 'PATCH' -Path "/api/v1/attempts/$attemptId/answers" -CookieValue $cookie -OriginValue $allowedOriginLocal -Body @{ version = 0; answers = $answers }
                    $null = $records.Add($save)
                }
                else {
                    $save = New-Skipped -Stage 'save-answers' -Reason 'Skipped because start-assessment did not return an attempt.'
                    $null = $records.Add($save)
                }

                if ($save.Status -eq 200 -and -not [string]::IsNullOrWhiteSpace($attemptId)) {
                    $submit = Invoke-Request -Stage 'submit-assessment' -Method 'POST' -Path "/api/v1/attempts/$attemptId/submit" -CookieValue $cookie -OriginValue $allowedOriginLocal -Body @{ version = 1; answers = $answers }
                    $null = $records.Add($submit)
                }
                else {
                    $submit = New-Skipped -Stage 'submit-assessment' -Reason 'Skipped because save-answers failed.'
                    $null = $records.Add($submit)
                }

                $complete = @($records | Where-Object { $_.Status -eq 200 }).Count -eq 4
                $requestArray = $records.ToArray()
                return [pscustomobject]@{
                    UserIndex = [int]$student.Index
                    Username = $student.Username
                    Complete = $complete
                    Requests = $requestArray
                }
            }
            finally {
                $client.Dispose()
                $clientHandler.Dispose()
            }
        } -ThrottleLimit $ThrottleLimit)

    $allRecords = [System.Collections.Generic.List[object]]::new()
    $completeCount = 0
    foreach ($run in $runs) {
        if ($run.Complete) {
            $completeCount++
        }
        foreach ($record in @($run.Requests)) {
            $null = $allRecords.Add($record)
        }
    }
    return [pscustomobject]@{
        Records = $allRecords.ToArray()
        CompletedStudents = $completeCount
        ObservedStudents = $runs.Count
    }
}

Assert-CommandAvailable -Name 'pwsh'
if ($PreflightOnly) {
    Assert-TestResourcesAvailable
    Write-Output "Docker preflight passed for project '$($script:ComposeProject)'. No services were started."
    exit 0
}
if ($StartServices) {
    Invoke-ComposeUp
}
Wait-ApiReady

$fixture = New-TestFixture
Invoke-DbSql -Sql $fixture.Sql | Out-Null
$seededStudents = [int](Invoke-DbSql -Sql "SELECT count(*) FROM users WHERE username LIKE 'capacity-student-$($script:RunId)-%';")
if ($seededStudents -ne $script:StudentCount) {
    throw "Expected $($script:StudentCount) seeded students, found $seededStudents."
}

$accessStreams = Open-AccessStreams -Students $fixture.Students
$streamStats = [ordered]@{
    connected = $accessStreams.Entries.Count
    activated = 0
    released = 0
}
$rosterMs = $null
try {
    $roster = Set-SecureRoster -Fixture $fixture -Body @{
        starts_at = [DateTimeOffset]::UtcNow.AddMinutes(-1).ToString('O')
        ends_at = [DateTimeOffset]::UtcNow.AddMinutes(30).ToString('O')
        participants = @($fixture.Students | ForEach-Object { $_.UserId }) + @($fixture.Students[0].UserId)
    }
    $rosterMs = $roster.LatencyMs
    $policyId = [string]$roster.Json.id
    $rosterSize = [int](Invoke-DbSql -Sql "SELECT count(*) FROM secure_exam_participants WHERE policy_id=$(ConvertTo-SqlLiteral $policyId);")
    if ($rosterSize -ne $script:StudentCount) {
        throw "Expected $($script:StudentCount) distinct roster members, found $rosterSize."
    }
    foreach ($entry in $accessStreams.Entries) {
        Assert-AccessState -Reader $entry.Reader -ExpectedExam $fixture.AssessmentId
        $streamStats.activated++
    }
    $load = Invoke-ConcurrentLoad -Fixture $fixture
    $release = Set-SecureRoster -Fixture $fixture -Body @{ enabled = $false }
    foreach ($entry in $accessStreams.Entries) {
        Assert-AccessState -Reader $entry.Reader -ExpectedExam $null
        $streamStats.released++
    }
    $ordinaryApi = Measure-OrdinaryApiLatency -SessionToken ([string]$fixture.Students[0].Token) -Requests 100
}
finally {
    Close-AccessStreams -Streams $accessStreams
}

$records = @($load.Records)
$stageSummary = [ordered]@{}
foreach ($stage in @('login-session', 'start-assessment', 'save-answers', 'submit-assessment')) {
    $stageSummary[$stage] = Get-StageSummary -Records $records -Stage $stage
}

$dbSummaryText = Invoke-DbSql -Sql @"
SELECT json_build_object(
  'attempt_count', count(*),
  'graded_count', count(*) FILTER (WHERE status='graded'),
  'correct_score_count', count(*) FILTER (WHERE status='graded' AND score=1.0),
  'correct_question_count', count(*) FILTER (WHERE grading->'capacity-single'->>'status'='graded' AND (grading->'capacity-single'->>'score')::double precision=1.0)
)::text
FROM attempts
WHERE assessment_id=$(ConvertTo-SqlLiteral $fixture.AssessmentId);
"@
$dbSummary = ConvertFrom-Json -InputObject $dbSummaryText -AsHashtable
$passed = [double]$ordinaryApi.p95_ms -lt 500 -and
    [double]$rosterMs -lt 2000 -and
    [double]$release.LatencyMs -lt 2000 -and
    $streamStats.connected -eq $script:StudentCount -and
    $streamStats.activated -eq $script:StudentCount -and
    $streamStats.released -eq $script:StudentCount -and
    $load.CompletedStudents -eq $script:StudentCount -and
    [int]$dbSummary['attempt_count'] -eq $script:StudentCount -and
    [int]$dbSummary['graded_count'] -eq $script:StudentCount -and
    [int]$dbSummary['correct_score_count'] -eq $script:StudentCount -and
    [int]$dbSummary['correct_question_count'] -eq $script:StudentCount

$publicRecords = @($records | Select-Object Stage,UserIndex,Username,Status,LatencyMs,Error)
$resultPath = Join-Path $script:OutputDirectory "run-$($script:RunId).results.json"
$summaryPath = Join-Path $script:OutputDirectory "run-$($script:RunId).summary.json"
$publicRecords | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $resultPath -Encoding UTF8
$summary = [ordered]@{
    run_id = $script:RunId
    server_root = $script:ServerRoot
    allowed_origin = $script:AllowedOrigin
    student_count = $script:StudentCount
    throttle_limit = $ThrottleLimit
    class_id = $fixture.ClassId
    assessment_id = $fixture.AssessmentId
    completed_students = $load.CompletedStudents
    observed_students = $load.ObservedStudents
    stages = $stageSummary
    ordinary_api = $ordinaryApi
    access_streams = $streamStats
    secure_roster = [ordered]@{ members = $rosterSize; enable_ms = $rosterMs; release_ms = $release.LatencyMs; target_ms = 2000 }
    database = $dbSummary
    passed = $passed
}
$summary | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $summaryPath -Encoding UTF8

Write-Output "Run: $($script:RunId)"
Write-Output "Completed students: $($load.CompletedStudents)/$($script:StudentCount)"
Write-Output "Access-mode SSE: connected=$($streamStats.connected) activated=$($streamStats.activated) released=$($streamStats.released)"
Write-Output "Secure roster API: members=$rosterSize enable=$($rosterMs)ms release=$($release.LatencyMs)ms target<2000ms"
Write-Output ("Ordinary API /api/v1/me: p50={0}ms p95={1}ms max={2}ms target_p95<500ms" -f $ordinaryApi.p50_ms, $ordinaryApi.p95_ms, $ordinaryApi.max_ms)
foreach ($stage in $stageSummary.Keys) {
    $s = $stageSummary[$stage]
    Write-Output ("{0}: p50={1}ms p95={2}ms max={3}ms success={4}/{5} http_errors={6} transport_errors={7} skipped={8}" -f $stage, $s.p50_ms, $s.p95_ms, $s.max_ms, $s.successful_requests, $s.expected_requests, $s.http_errors, $s.transport_errors, $s.skipped_requests)
}
Write-Output "Database: attempts=$($dbSummary['attempt_count']) graded=$($dbSummary['graded_count']) correct_scores=$($dbSummary['correct_score_count']) correct_questions=$($dbSummary['correct_question_count'])"
Write-Output "Summary: $summaryPath"
Write-Output "Results: $resultPath"

if (-not $passed) {
    throw "Capacity validation did not meet the $($script:StudentCount)-student completion, access-mode notification, scoring, roster latency, or ordinary API P95 target."
}
