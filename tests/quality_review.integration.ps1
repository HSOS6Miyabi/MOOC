param(
    [int]$ApiPort = 18306,
    [int]$MockPort = 18307,
    [string]$BinaryPath = '',
    [string]$AdminDatabaseUrl = $env:SMARTCOURSE_TEST_ADMIN_DATABASE_URL
)

$ErrorActionPreference = 'Stop'
$script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$script:Exe = if ([string]::IsNullOrWhiteSpace($BinaryPath)) {
    if ($IsWindows) { Join-Path $script:Root 'target\debug\smartcourse.exe' }
    else { Join-Path $script:Root 'target/debug/smartcourse' }
}
else {
    (Resolve-Path -LiteralPath $BinaryPath).Path
}
$script:MockPath = Join-Path $PSScriptRoot 'quality_mock.py'
$script:ApiRoot = "http://127.0.0.1:$ApiPort/api/v1"
$script:MockRoot = "http://127.0.0.1:$MockPort"
$script:Http = [System.Net.Http.HttpClient]::new()
$script:Http.Timeout = [TimeSpan]::FromSeconds(12)
$script:ApiProcess = $null
$script:WorkerProcess = $null
$script:MockProcess = $null
$script:TestRoleCreated = $false
$script:TestDbCreated = $false
$script:TestFailed = $false
$script:TempDir = $null
$script:AdminDatabaseUrl = if ([string]::IsNullOrWhiteSpace($AdminDatabaseUrl)) {
    'postgresql://smartcourse:smartcourse-local-development@127.0.0.1:15432/postgres'
}
else {
    $AdminDatabaseUrl
}

function Assert-True {
    param([bool]$Condition, [string]$Label)
    if (-not $Condition) {
        throw "Assertion failed: $Label"
    }
    Write-Output "PASS $Label"
}

function Assert-Near {
    param([double]$Actual, [double]$Expected, [string]$Label)
    if ([Math]::Abs($Actual - $Expected) -gt 0.001) {
        throw "Assertion failed: $Label"
    }
    Write-Output "PASS $Label"
}

function Invoke-HttpJson {
    param(
        [Parameter(Mandatory)][string]$Method,
        [Parameter(Mandatory)][string]$Url,
        [AllowNull()][object]$Body = $null,
        [string]$Cookie = ''
    )

    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::new($Method),
        $Url
    )
    if ($Cookie) {
        $null = $request.Headers.TryAddWithoutValidation('Cookie', $Cookie)
    }
    if ($null -ne $Body) {
        $serialized = ConvertTo-Json -InputObject $Body -Depth 40 -Compress
        $request.Content = [System.Net.Http.StringContent]::new(
            $serialized,
            [System.Text.Encoding]::UTF8,
            'application/json'
        )
    }

    $response = $null
    try {
        $response = $script:Http.SendAsync($request).GetAwaiter().GetResult()
        $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        $json = $null
        if (-not [string]::IsNullOrWhiteSpace($text)) {
            try {
                $json = ConvertFrom-Json -InputObject $text -AsHashtable
            }
            catch {
                $json = $null
            }
        }
        return [pscustomobject]@{
            Status = [int]$response.StatusCode
            Json = $json
            Text = $text
        }
    }
    finally {
        if ($null -ne $response) {
            $response.Dispose()
        }
        $request.Dispose()
    }
}

function Invoke-AdminSql {
    param([Parameter(Mandatory)][string]$Sql)
    $psql = Get-Command psql -ErrorAction SilentlyContinue
    if ($psql -and -not [string]::IsNullOrWhiteSpace($script:AdminDatabaseUrl)) {
        $output = $Sql | & $psql.Source $script:AdminDatabaseUrl -v ON_ERROR_STOP=1 -A -t -q
    }
    elseif ($IsWindows -and (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
        $output = $Sql | & wsl.exe -d Ubuntu2 -- docker exec -i smartcourse-postgres psql -U smartcourse -d postgres -v ON_ERROR_STOP=1 -A -t -q
    }
    else {
        $output = $Sql | & docker exec -i smartcourse-postgres psql -U smartcourse -d postgres -v ON_ERROR_STOP=1 -A -t -q
    }
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL admin operation failed.' }
    return (($output -join [Environment]::NewLine).Trim())
}

function Invoke-TestSql {
    param([Parameter(Mandatory)][string]$Sql)
    $psql = Get-Command psql -ErrorAction SilentlyContinue
    if ($psql -and -not [string]::IsNullOrWhiteSpace($script:DatabaseUrl)) {
        $output = $Sql | & $psql.Source $script:DatabaseUrl -v ON_ERROR_STOP=1 -A -t -q
    }
    elseif ($IsWindows -and (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
        $output = $Sql | & wsl.exe -d Ubuntu2 -- docker exec -i smartcourse-postgres psql -U smartcourse -d $script:TestDbName -v ON_ERROR_STOP=1 -A -t -q
    }
    else {
        $output = $Sql | & docker exec -i smartcourse-postgres psql -U smartcourse -d $script:TestDbName -v ON_ERROR_STOP=1 -A -t -q
    }
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL test-fixture operation failed.' }
    return (($output -join [Environment]::NewLine).Trim())
}

function Start-ConfiguredProcess {
    param(
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$Arguments,
        [Parameter(Mandatory)][hashtable]$Environment,
        [Parameter(Mandatory)][string]$StdoutPath,
        [Parameter(Mandatory)][string]$StderrPath
    )
    $prior = @{}
    foreach ($key in $Environment.Keys) {
        $prior[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
    }
    try {
        foreach ($key in $Environment.Keys) {
            [Environment]::SetEnvironmentVariable($key, [string]$Environment[$key], 'Process')
        }
        $parameters = @{
            FilePath = $script:Exe
            ArgumentList = $Arguments
            WorkingDirectory = (Join-Path $script:Root 'backend')
            PassThru = $true
            RedirectStandardOutput = $StdoutPath
            RedirectStandardError = $StderrPath
        }
        if ($IsWindows) { $parameters.WindowStyle = 'Hidden' }
        return Start-Process @parameters
    }
    finally {
        foreach ($key in $Environment.Keys) {
            [Environment]::SetEnvironmentVariable($key, $prior[$key], 'Process')
        }
    }
}

function Test-TcpPortInUse {
    param([Parameter(Mandatory)][int]$Port)
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $task = $client.ConnectAsync('127.0.0.1', $Port)
        return $task.Wait(250) -and $client.Connected
    }
    catch { return $false }
    finally { $client.Dispose() }
}

function Wait-ForHttp {
    param([Parameter(Mandatory)][string]$Url, [int]$TimeoutSeconds = 30)
    $until = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        if (($null -ne $script:ApiProcess) -and $script:ApiProcess.HasExited) {
            throw 'The isolated API process exited during startup.'
        }
        if (($null -ne $script:MockProcess) -and $script:MockProcess.HasExited) {
            throw 'The local LLM mock exited during startup.'
        }
        try {
            $response = Invoke-HttpJson -Method GET -Url $Url
            if ($response.Status -eq 200) {
                return
            }
        }
        catch {
            Start-Sleep -Milliseconds 250
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $until)
    throw 'A local test service did not become ready in time.'
}

function Invoke-Api {
    param(
        [Parameter(Mandatory)][string]$Method,
        [Parameter(Mandatory)][string]$Path,
        [string]$Cookie = '',
        [AllowNull()][object]$Body = $null
    )
    return Invoke-HttpJson -Method $Method -Url "$($script:ApiRoot)$Path" -Body $Body -Cookie $Cookie
}

function Reset-Mock {
    param([Parameter(Mandatory)][object[]]$Responses)
    $result = Invoke-HttpJson -Method POST -Url "$($script:MockRoot)/__reset" -Body @{ responses = @($Responses) }
    if ($result.Status -ne 200) {
        throw 'The local LLM mock could not reset its response queue.'
    }
}

function Get-MockState {
    return Invoke-HttpJson -Method GET -Url "$($script:MockRoot)/__state"
}

function Wait-MockCalls {
    param([int]$Count, [int]$TimeoutSeconds = 15)
    $until = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $state = Get-MockState
        if (@($state.Json.calls).Count -ge $Count) {
            return $state.Json
        }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $until)
    throw 'The worker did not call the local LLM mock in time.'
}

function New-QualityJob {
    param([int]$Rounds, [string]$Cookie = $script:TeacherCookie, [int]$MaxCalls = 0)
    $body = @{
        question_id = 'q-java'
        rounds = $Rounds
        dimensions = @(
            @{ name = '代码正确性'; max = 45 },
            @{ name = '代码逻辑'; max = 40 },
            @{ name = '代码风格'; max = 15 }
        )
        guidelines = '只用于本地合成测试。'
    }
    if ($MaxCalls -gt 0) { $body.max_calls = $MaxCalls }
    return Invoke-Api -Method POST -Path "/attempts/$($script:AttemptId)/quality" -Cookie $Cookie -Body $body
}

function Wait-QualityJob {
    param(
        [Parameter(Mandatory)][string]$JobId,
        [Parameter(Mandatory)][string[]]$Statuses,
        [int]$TimeoutSeconds = 30
    )
    $until = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $view = Invoke-Api -Method GET -Path "/attempts/$($script:AttemptId)/quality" -Cookie $script:TeacherCookie
        $job = @($view.Json.jobs | Where-Object { $_.id -eq $JobId } | Select-Object -First 1)
        if ($job.Count -gt 0 -and $Statuses -contains [string]$job[0].status) {
            return $job[0]
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $until)
    throw 'A quality-review job did not reach the expected state.'
}

function Wait-QualityFailure {
    param([Parameter(Mandatory)][string]$JobId, [int]$TimeoutSeconds = 30)
    $until = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $view = Invoke-Api -Method GET -Path "/attempts/$($script:AttemptId)/quality" -Cookie $script:TeacherCookie
        $job = @($view.Json.jobs | Where-Object { $_.id -eq $JobId } | Select-Object -First 1)
        if ($job.Count -gt 0 -and $job[0].error -like '*模型评分格式无效*') {
            return $job[0]
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $until)
    throw 'A malformed quality review did not report its exhausted format-retry error.'
}

function Get-LatestReport {
    $view = Invoke-Api -Method GET -Path "/attempts/$($script:AttemptId)/quality" -Cookie $script:TeacherCookie
    if ($view.Status -ne 200 -or @($view.Json.reports).Count -eq 0) {
        throw 'The completed quality review report was not visible to its teacher.'
    }
    return $view.Json.reports[0].report
}

function Assert-ScoreVector {
    param([object[]]$Actual, [double[]]$Expected, [string]$Label)
    Assert-True ($Actual.Count -eq $Expected.Count) "$Label contains the configured number of scores"
    for ($index = 0; $index -lt $Expected.Count; $index++) {
        Assert-Near -Actual ([double]$Actual[$index]) -Expected $Expected[$index] -Label "$Label score $($index + 1)"
    }
}

function Stop-TrackedProcess {
    param([AllowNull()][System.Diagnostics.Process]$Process)
    if ($null -ne $Process -and -not $Process.HasExited) {
        Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
        try {
            Wait-Process -Id $Process.Id -Timeout 5 -ErrorAction SilentlyContinue
        }
        catch {
        }
    }
}

try {
    if (-not (Test-Path -LiteralPath $script:Exe -PathType Leaf)) {
        throw 'Build the backend binary before running this integration script.'
    }
    if (-not (Test-Path -LiteralPath $script:MockPath -PathType Leaf)) {
        throw 'The test-only local LLM mock is missing.'
    }
    foreach ($port in @($ApiPort, $MockPort)) {
        if (Test-TcpPortInUse -Port $port) {
            throw "A required local test port is already in use: $port"
        }
    }

    $suffix = [Guid]::NewGuid().ToString('N')
    $script:TestRole = "quality_test_$suffix"
    $script:TestDbName = "quality_test_$suffix"
    $script:TestPassword = [Guid]::NewGuid().ToString('N')
    $script:TestTeacherId = [Guid]::NewGuid().ToString()
    $script:TestStudentId = [Guid]::NewGuid().ToString()
    $script:TestClassId = [Guid]::NewGuid().ToString()
    $script:TestAssessmentId = [Guid]::NewGuid().ToString()
    $script:AttemptId = [Guid]::NewGuid().ToString()
    $script:StaleRecoveryJobId = [Guid]::NewGuid().ToString()
    $script:TeacherSession = "teacher_$([Guid]::NewGuid().ToString('N'))"
    $script:StudentSession = "student_$([Guid]::NewGuid().ToString('N'))"
    $script:TeacherCookie = "smartcourse_session=$($script:TeacherSession)"
    $script:StudentCookie = "smartcourse_session=$($script:StudentSession)"
    $adminUri = [Uri]$script:AdminDatabaseUrl
    $script:DatabaseUrl = "postgresql://$($script:TestRole):$($script:TestPassword)@$($adminUri.Host):$($adminUri.Port)/$($script:TestDbName)"

    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    $script:TempDir = Join-Path $tempRoot "smartcourse-quality-$suffix"
    $null = New-Item -ItemType Directory -Path $script:TempDir

    $null = Invoke-AdminSql -Sql "CREATE ROLE `"$($script:TestRole)`" LOGIN PASSWORD '$($script:TestPassword)';"
    $script:TestRoleCreated = $true
    $null = Invoke-AdminSql -Sql "CREATE DATABASE `"$($script:TestDbName)`" OWNER `"$($script:TestRole)`";"
    $script:TestDbCreated = $true

    $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
    if (-not $pythonCommand) { $pythonCommand = Get-Command python3 -ErrorAction Stop }
    $mockParameters = @{
        FilePath = $pythonCommand.Source
        ArgumentList = @($script:MockPath, '--port', [string]$MockPort)
        WorkingDirectory = $script:Root
        PassThru = $true
        RedirectStandardOutput = (Join-Path $script:TempDir 'mock.stdout.log')
        RedirectStandardError = (Join-Path $script:TempDir 'mock.stderr.log')
    }
    if ($IsWindows) { $mockParameters.WindowStyle = 'Hidden' }
    $script:MockProcess = Start-Process @mockParameters
    Wait-ForHttp -Url "$($script:MockRoot)/__state"

    $commonEnvironment = @{
        DATABASE_URL = $script:DatabaseUrl
        AI_BASE_URL = "$($script:MockRoot)/v1"
        AI_MODEL = 'quality-test-model'
        AI_API_KEY = 'local-quality-test-key'
        QUALITY_PROMPT_PREFIX = 'QUALITY_PROMPT_MARKER_2026'
        QUALITY_MAX_CALLS_PER_JOB = '20'
        QUALITY_MODEL_PRIORITY = '7'
        AI_MODEL_CONCURRENCY = '1'
        STORAGE_PATH = (Join-Path $script:TempDir 'storage')
        PISTON_URL = $null
    }
    $apiEnvironment = @{} + $commonEnvironment
    $apiEnvironment['BIND_ADDRESS'] = "127.0.0.1:$ApiPort"
    $script:ApiProcess = Start-ConfiguredProcess `
        -Name 'quality-test-api' `
        -Arguments @() `
        -Environment $apiEnvironment `
        -StdoutPath (Join-Path $script:TempDir 'api.stdout.log') `
        -StderrPath (Join-Path $script:TempDir 'api.stderr.log')
    Wait-ForHttp -Url "$($script:ApiRoot)/health"

    $fixtureSql = @"
INSERT INTO users(id,username,display_name,platform_role)
VALUES
('$($script:TestTeacherId)'::uuid,'teacher_$suffix','Synthetic Quality Teacher','teacher'),
('$($script:TestStudentId)'::uuid,'student_$suffix','Synthetic Quality Student','student');
INSERT INTO sessions(token,user_id,expires_at)
VALUES
('$($script:TeacherSession)','$($script:TestTeacherId)'::uuid,now()+interval '1 day'),
('$($script:StudentSession)','$($script:TestStudentId)'::uuid,now()+interval '1 day');
INSERT INTO classes(id,owner_id,name)
VALUES('$($script:TestClassId)'::uuid,'$($script:TestTeacherId)'::uuid,'Synthetic quality test class');
INSERT INTO members(class_id,user_id,role,status)
VALUES
('$($script:TestClassId)'::uuid,'$($script:TestTeacherId)'::uuid,'teacher','active'),
('$($script:TestClassId)'::uuid,'$($script:TestStudentId)'::uuid,'student','active');
INSERT INTO assessments(id,class_id,title,mode,config,questions,published)
VALUES(
  '$($script:TestAssessmentId)'::uuid,
  '$($script:TestClassId)'::uuid,
  'Synthetic quality review',
  'homework',
  '{}'::jsonb,
  jsonb_build_array(jsonb_build_object('id','q-java','type','java','prompt','Create a Java class that prints OK.','points',100)),
  true
);
INSERT INTO attempts(id,assessment_id,user_id,status,questions,answers,grading,score,deadline,session_token,submitted_at)
VALUES(
  '$($script:AttemptId)'::uuid,
  '$($script:TestAssessmentId)'::uuid,
  '$($script:TestStudentId)'::uuid,
  'graded',
  (SELECT questions FROM assessments WHERE id='$($script:TestAssessmentId)'::uuid),
  jsonb_build_object('q-java',jsonb_build_object('files',jsonb_build_array(jsonb_build_object('name','Main.java','content','public class Main { public static void main(String[] args) { System.out.println("OK"); } }')))),
  '{"q-java":{"status":"graded","score":61.25,"max_score":100,"verdict":"accepted","details":{"fixture":true}}}'::jsonb,
  61.25,
  now()+interval '1 day',
  'attempt_$suffix',
  now()
);
INSERT INTO jobs(id,kind,payload,status,tries,locked_at,heartbeat_at,lease_id)
VALUES(
  '$($script:StaleRecoveryJobId)'::uuid,
  'video',
  '{"options":{"encoder":"libvpx-vp9"}}'::jsonb,
  'running',
  1,
  now()-interval '5 minutes',
  now()-interval '5 minutes',
  gen_random_uuid()
);
"@
    $null = Invoke-TestSql -Sql $fixtureSql
    $script:BeforeScore = Invoke-TestSql -Sql "SELECT score::text FROM attempts WHERE id='$($script:AttemptId)'::uuid;"
    $script:BeforeGrading = Invoke-TestSql -Sql "SELECT grading::text FROM attempts WHERE id='$($script:AttemptId)'::uuid;"

    $workerEnvironment = @{} + $commonEnvironment
    $workerEnvironment['WORKER_ROLE'] = 'judge'
    $workerEnvironment['WORKER_CONCURRENCY'] = '2'
    $workerEnvironment['QUALITY_CONCURRENCY'] = '1'
    $script:WorkerProcess = Start-ConfiguredProcess `
        -Name 'quality-test-worker' `
        -Arguments @('worker') `
        -Environment $workerEnvironment `
        -StdoutPath (Join-Path $script:TempDir 'worker.stdout.log') `
        -StderrPath (Join-Path $script:TempDir 'worker.stderr.log')

    $recoveryDeadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $recoveryState = Invoke-TestSql -Sql "SELECT status||'|'||COALESCE(error,'')||'|'||COALESCE(lease_id::text,'') FROM jobs WHERE id='$($script:StaleRecoveryJobId)'::uuid;"
        if ($recoveryState.StartsWith('queued|执行进程中断，等待重试|') -and $recoveryState.EndsWith('|')) { break }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $recoveryDeadline)
    Assert-True ($recoveryState.StartsWith('queued|执行进程中断，等待重试|') -and $recoveryState.EndsWith('|')) 'worker restart requeues a task whose lease heartbeat expired'

    # A category concurrency limit of one keeps excess quality jobs queued.
    Reset-Mock -Responses @(
        @{ content = '{"comment":"first queued review","scores":[45,40,15]}'; delay_ms = 2500 },
        @{ content = '{"comment":"second queued review","scores":[45,40,15]}' }
    )
    $backlogFirst = New-QualityJob -Rounds 1 -MaxCalls 1
    $backlogSecond = New-QualityJob -Rounds 1 -MaxCalls 1
    $backlogFirstId = [string]$backlogFirst.Json.job_id
    $backlogSecondId = [string]$backlogSecond.Json.job_id
    $backlogDeadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        $backlogState = Invoke-TestSql -Sql "SELECT count(*) FILTER (WHERE status='running')::text||'|'||count(*) FILTER (WHERE status='queued')::text FROM jobs WHERE id IN ('$backlogFirstId'::uuid,'$backlogSecondId'::uuid);"
        if ($backlogState -eq '1|1') { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $backlogDeadline)
    Assert-True ($backlogState -eq '1|1') 'quality queue keeps one excess task waiting when QUALITY_CONCURRENCY is one'
    $null = Wait-QualityJob -JobId $backlogFirstId -Statuses @('completed')
    $null = Wait-QualityJob -JobId $backlogSecondId -Statuses @('completed')
    Assert-True (@((Get-MockState).Json.calls).Count -eq 2) 'queued quality tasks execute sequentially without being dropped'

    # One round: valid breakdown is returned, and the final score line is removed from the comment.
    Reset-Mock -Responses @(@{ content = '{"comment":"评语：代码结构清楚。","scores":[45,38,12]}' })
    $overBudget = New-QualityJob -Rounds 1 -MaxCalls 21
    Assert-True ($overBudget.Status -eq 400) 'quality review rejects a per-job model-call budget above the server cap'
    $created = New-QualityJob -Rounds 1 -MaxCalls 1
    Assert-True ($created.Status -eq 200) 'teacher can enqueue a one-round quality review with an explicit call budget'
    $jobId = [string]$created.Json.job_id
    $null = Wait-QualityJob -JobId $jobId -Statuses @('completed')
    $mockState = Get-MockState
    Assert-True (@($mockState.Json.calls).Count -eq 1) 'one-round review makes one initial completion request'
    Assert-True ($mockState.Json.calls[0].structured_request -eq $true) 'initial quality review requests a structured JSON result'
    Assert-True ([string]$mockState.Json.calls[0].system_content -like '*QUALITY_PROMPT_MARKER_2026*') 'configured institution quality prompt is appended to the mandatory review prompt'
    $report = Get-LatestReport
    Assert-True ([int]$report.model_calls -eq 1 -and [int]$report.call_limit -eq 1) 'quality report records the effective model call budget and usage'
    Assert-True ([int]$report.model_priority -eq 7) 'quality report records the configured model priority'
    Assert-True ($report.model -eq 'quality-test-model' -and $report.model_endpoint -eq "$($script:MockRoot)/v1") 'quality report records the model name and endpoint used for review'
    Assert-True (-not (($report | ConvertTo-Json -Depth 20 -Compress).Contains('local-quality-test-key'))) 'quality report never stores the model API key'
    Assert-Near -Actual ([double]$report.score) -Expected 95 -Label 'one-round total score'

    # The quality worker uses its assigned model even when the default provider is disabled.
    $disabledProviderId = [Guid]::NewGuid().ToString()
    $qualityProviderId = [Guid]::NewGuid().ToString()
    $null = Invoke-TestSql -Sql @"
INSERT INTO ai_model_providers(id,name,base_url,model,api_key,enabled)
VALUES
    ('$disabledProviderId'::uuid,'Disabled default','$($script:MockRoot)/v1','disabled-model','',false),
    ('$qualityProviderId'::uuid,'Quality provider','$($script:MockRoot)/v1','quality-specialized-model','local-quality-test-key',true);
INSERT INTO ai_model_assignments(feature,provider_id)
VALUES ('default','$disabledProviderId'::uuid),('quality','$qualityProviderId'::uuid);
"@
    Reset-Mock -Responses @(@{ content = '{"comment":"Assigned model review","scores":[45,40,15]}' })
    $assignedReview = New-QualityJob -Rounds 1 -MaxCalls 1
    Assert-True ($assignedReview.Status -eq 200) 'quality review can be queued with only its assigned provider enabled'
    $null = Wait-QualityJob -JobId ([string]$assignedReview.Json.job_id) -Statuses @('completed')
    Assert-True ((Get-LatestReport).model -eq 'quality-specialized-model') 'worker completes review using the assigned quality model'
    Assert-True (@((Get-MockState).Json.calls).Count -eq 1) 'quality provider receives the review request'
    $null = Invoke-TestSql -Sql "DELETE FROM ai_model_assignments WHERE feature IN ('default','quality'); DELETE FROM ai_model_providers WHERE id IN ('$disabledProviderId'::uuid,'$qualityProviderId'::uuid);"

    # Omitting rounds uses the planned single-round default.
    Reset-Mock -Responses @(@{ content = '{"comment":"默认单轮审阅。","scores":[45,40,15]}' })
    $defaultBody = @{
        question_id = 'q-java'
        max_calls = 1
        dimensions = @(
            @{ name = '代码正确性'; max = 45 },
            @{ name = '代码逻辑'; max = 40 },
            @{ name = '代码风格'; max = 15 }
        )
        guidelines = '验证缺省审阅轮次。'
    }
    $defaultCreated = Invoke-Api -Method POST -Path "/attempts/$($script:AttemptId)/quality" -Cookie $script:TeacherCookie -Body $defaultBody
    Assert-True ($defaultCreated.Status -eq 200) 'quality review accepts a request without an explicit rounds value'
    $defaultJobId = [string]$defaultCreated.Json.job_id
    $null = Wait-QualityJob -JobId $defaultJobId -Statuses @('completed')
    $defaultMockState = Get-MockState
    Assert-True (@($defaultMockState.Json.calls).Count -eq 1) 'quality review defaults to one model completion when rounds is omitted'
    $defaultReport = Get-LatestReport
    Assert-True (@($defaultReport.rounds).Count -eq 1) 'default quality report contains one review round'
    Assert-ScoreVector -Actual @($report.rounds[0].scores) -Expected @(45, 38, 12) -Label 'one-round breakdown'
    if ($report.rounds[0].comment -ne '评语：代码结构清楚。') {
        throw 'Assertion failed: valid final score line is excluded from the teacher comment'
    }
    Write-Output 'PASS valid final score line is excluded from the teacher comment'
    Assert-True ($report.grading_effect -eq 'teacher_reference') 'quality report is marked as teacher reference'

    # Strict final-line parsing rejects trailing text even when a prior line contains valid-looking scores.
    Reset-Mock -Responses @(
        @{ content = "原始评语。`n45 40 15`n总分 100" },
        @{ content = "45 40 15" }
    )
    $created = New-QualityJob -Rounds 1
    $null = Wait-QualityJob -JobId ([string]$created.Json.job_id) -Statuses @('completed')
    $mockState = Get-MockState
    Assert-True (@($mockState.Json.calls).Count -eq 2) 'malformed final line receives exactly one format correction'
    Assert-True ((@($mockState.Json.calls[1].roles) -join ',') -eq 'system,user,assistant,user') 'format correction retains the prior assistant response'
    Assert-True ($mockState.Json.calls[0].structured_request -eq $true -and $mockState.Json.calls[1].structured_request -eq $false) 'text compatibility path falls back from structured request to score-line correction'
    Assert-True ($mockState.Json.calls[1].repair_request -eq $true) 'format correction uses the dedicated score-only instruction'
    Assert-ScoreVector -Actual @((Get-LatestReport).rounds[0].scores) -Expected @(45, 40, 15) -Label 'strict final-line corrected breakdown'

    # Negative and per-dimension over-limit scores are rejected and corrected.
    foreach ($scenario in @(
        @{ Label = 'negative score'; Invalid = "-1 40 15"; Fixed = '45 40 15' },
        @{ Label = 'dimension score above its maximum'; Invalid = '46 39 15'; Fixed = '40 40 15' }
    )) {
        Reset-Mock -Responses @(
            @{ content = $scenario.Invalid },
            @{ content = $scenario.Fixed }
        )
        $created = New-QualityJob -Rounds 1
        $null = Wait-QualityJob -JobId ([string]$created.Json.job_id) -Statuses @('completed')
        $mockState = Get-MockState
        Assert-True (@($mockState.Json.calls).Count -eq 2) "$($scenario.Label) is rejected before one correction call"
        Assert-ScoreVector -Actual @((Get-LatestReport).rounds[0].scores) -Expected @([double[]]([string]$scenario.Fixed -split ' ')) -Label "$($scenario.Label) corrected breakdown"
    }

    # Median behavior is exercised at every accepted review-round count.
    $roundCases = @(
        @{ Rounds = 3; Contents = @("r1`n30 0 0", "r2`n45 25 0", "r3`n45 15 0"); Median = 60 },
        @{ Rounds = 5; Contents = @("r1`n20 0 0", "r2`n45 30 5", "r3`n40 0 0", "r4`n45 15 0", "r5`n45 40 15"); Median = 60 }
    )
    foreach ($roundCase in $roundCases) {
        $responses = @($roundCase.Contents | ForEach-Object { @{ content = $_ } })
        Reset-Mock -Responses $responses
        $created = New-QualityJob -Rounds $roundCase.Rounds
        $null = Wait-QualityJob -JobId ([string]$created.Json.job_id) -Statuses @('completed')
        $mockState = Get-MockState
        Assert-True (@($mockState.Json.calls).Count -eq $roundCase.Rounds) "$($roundCase.Rounds)-round review requests the configured number of model completions"
        $report = Get-LatestReport
        Assert-True (@($report.rounds).Count -eq $roundCase.Rounds) "$($roundCase.Rounds)-round report retains every round"
        Assert-Near -Actual ([double]$report.score) -Expected ([double]$roundCase.Median) -Label "$($roundCase.Rounds)-round median total"
    }

    # One invalid response receives one correction; a second format failure is terminal.
    Reset-Mock -Responses @(
        @{ content = 'invalid first response' },
        @{ content = 'invalid correction' }
    )
    $created = New-QualityJob -Rounds 1
    $finiteJobId = [string]$created.Json.job_id
    $failedAttempt = Wait-QualityFailure -JobId $finiteJobId
    $mockState = Get-MockState
    if (@($mockState.Json.calls).Count -ne 2) {
        Write-Output ("Observed finite-retry calls: " + (ConvertTo-Json -InputObject $mockState.Json.calls -Compress))
        throw 'Assertion failed: invalid output receives exactly one format correction'
    }
    Write-Output 'PASS invalid output receives exactly one format correction'
    Assert-True ($failedAttempt.status -eq 'failed') 'exhausted format correction fails the quality task without a worker retry'
    $tries = [int](Invoke-TestSql -Sql "SELECT tries FROM jobs WHERE id='$finiteJobId'::uuid;")
    Assert-True ($tries -eq 1) 'format exhaustion performs exactly one worker attempt'
    $null = Invoke-TestSql -Sql "UPDATE jobs SET status='failed' WHERE id='$finiteJobId'::uuid AND status='queued';"

    # Model service failures use the persistent worker retry policy and stop after three attempts.
    Reset-Mock -Responses @(
        @{ status = 503; error = 'synthetic upstream failure 1' },
        @{ status = 503; error = 'synthetic upstream failure 2' },
        @{ status = 503; error = 'synthetic upstream failure 3' }
    )
    $created = New-QualityJob -Rounds 1 -MaxCalls 1
    $networkJobId = [string]$created.Json.job_id
    for ($expectedTry = 1; $expectedTry -le 3; $expectedTry++) {
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        do {
            $networkState = Invoke-TestSql -Sql "SELECT status||'|'||tries::text||'|'||COALESCE(error,'') FROM jobs WHERE id='$networkJobId'::uuid;"
            $parts = $networkState.Split('|',3)
            if ([int]$parts[1] -ge $expectedTry -and (($expectedTry -lt 3 -and $parts[0] -eq 'queued') -or ($expectedTry -eq 3 -and $parts[0] -eq 'failed'))) { break }
            Start-Sleep -Milliseconds 200
        } while ([DateTime]::UtcNow -lt $deadline)
        if ($expectedTry -lt 3) {
            Assert-True ($parts[0] -eq 'queued' -and [int]$parts[1] -eq $expectedTry) "model service failure $expectedTry is queued for a bounded retry"
            $null = Invoke-TestSql -Sql "UPDATE jobs SET available_at=now() WHERE id='$networkJobId'::uuid AND status='queued';"
        }
        else {
            Assert-True ($parts[0] -eq 'failed' -and [int]$parts[1] -eq 3) 'model service failure stops after the third worker attempt'
        }
    }
    Assert-True (@((Get-MockState).Json.calls).Count -eq 3) 'network failure retry policy makes exactly three model requests'

    # Reports are teacher-only, and student requests do not create jobs.
    $teacherView = Invoke-Api -Method GET -Path "/attempts/$($script:AttemptId)/quality" -Cookie $script:TeacherCookie
    Assert-True ($teacherView.Status -eq 200 -and @($teacherView.Json.reports).Count -ge 5) 'teacher can read completed reports'
    $questionView = Invoke-Api -Method GET -Path "/attempts/$($script:AttemptId)/quality?question_id=q-java" -Cookie $script:TeacherCookie
    Assert-True ($questionView.Status -eq 200 -and @($questionView.Json.reports).Count -eq @($teacherView.Json.reports).Count -and @($questionView.Json.jobs).Count -gt 0) 'question review returns its reports and jobs'
    $emptyQuestionView = Invoke-Api -Method GET -Path "/attempts/$($script:AttemptId)/quality?question_id=other-question" -Cookie $script:TeacherCookie
    Assert-True ($emptyQuestionView.Status -eq 200 -and @($emptyQuestionView.Json.reports).Count -eq 0 -and @($emptyQuestionView.Json.jobs).Count -eq 0) 'question review excludes unrelated reports and jobs'
    $studentView = Invoke-Api -Method GET -Path "/attempts/$($script:AttemptId)/quality" -Cookie $script:StudentCookie
    Assert-True ($studentView.Status -eq 403) 'student cannot read teacher quality reports'
    $jobCountBeforeDeniedRequest = [int](Invoke-TestSql -Sql "SELECT count(*) FROM jobs WHERE kind='quality' AND payload->>'attempt_id'='$($script:AttemptId)';")
    $studentEnqueue = New-QualityJob -Rounds 1 -Cookie $script:StudentCookie
    Assert-True ($studentEnqueue.Status -eq 403) 'student cannot enqueue a teacher quality review'
    $jobCountAfterDeniedRequest = [int](Invoke-TestSql -Sql "SELECT count(*) FROM jobs WHERE kind='quality' AND payload->>'attempt_id'='$($script:AttemptId)';")
    Assert-True ($jobCountAfterDeniedRequest -eq $jobCountBeforeDeniedRequest) 'student request creates no quality job'

    # Cancellation while the mock is delayed must prevent report insertion.
    Reset-Mock -Responses @(@{ content = "遅延评语。`n45 40 15"; delay_ms = 15000 })
    $reportCountBeforeCancel = [int](Invoke-TestSql -Sql "SELECT count(*) FROM quality_reports WHERE attempt_id='$($script:AttemptId)'::uuid;")
    $created = New-QualityJob -Rounds 1
    $cancelJobId = [string]$created.Json.job_id
    $null = Wait-MockCalls -Count 1
    $null = Invoke-TestSql -Sql "UPDATE jobs SET status='cancelled',lease_id=NULL WHERE id='$cancelJobId'::uuid;"
    Start-Sleep -Seconds 3
    $reportCountAfterCancel = [int](Invoke-TestSql -Sql "SELECT count(*) FROM quality_reports WHERE attempt_id='$($script:AttemptId)'::uuid;")
    Assert-True ($reportCountAfterCancel -eq $reportCountBeforeCancel) 'cancelled in-flight review inserts no report'
    Assert-True (@((Get-MockState).Json.calls).Count -eq 1) 'cancelled request does not begin another model call'

    # Replacing the lease during an in-flight request must prevent report insertion.
    Reset-Mock -Responses @(@{ content = "延迟租约评语。`n45 40 15"; delay_ms = 15000 })
    $reportCountBeforeLease = [int](Invoke-TestSql -Sql "SELECT count(*) FROM quality_reports WHERE attempt_id='$($script:AttemptId)'::uuid;")
    $created = New-QualityJob -Rounds 1
    $leaseJobId = [string]$created.Json.job_id
    $null = Wait-MockCalls -Count 1
    $replacementLease = [Guid]::NewGuid().ToString()
    $null = Invoke-TestSql -Sql "UPDATE jobs SET lease_id='$replacementLease'::uuid WHERE id='$leaseJobId'::uuid AND status='running';"
    Start-Sleep -Seconds 3
    $storedLease = Invoke-TestSql -Sql "SELECT lease_id::text FROM jobs WHERE id='$leaseJobId'::uuid;"
    $reportCountAfterLease = [int](Invoke-TestSql -Sql "SELECT count(*) FROM quality_reports WHERE attempt_id='$($script:AttemptId)'::uuid;")
    Assert-True ($storedLease -eq $replacementLease) 'replacement lease remains owned by the new lease id'
    Assert-True ($reportCountAfterLease -eq $reportCountBeforeLease) 'stale worker lease inserts no report'
    Assert-True (@((Get-MockState).Json.calls).Count -eq 1) 'stale lease stops before another model call'

    # AI quality review is independent of the stored attempt grade and grading details.
    $afterScore = Invoke-TestSql -Sql "SELECT score::text FROM attempts WHERE id='$($script:AttemptId)'::uuid;"
    $afterGrading = Invoke-TestSql -Sql "SELECT grading::text FROM attempts WHERE id='$($script:AttemptId)'::uuid;"
    Assert-True ($afterScore -eq $script:BeforeScore) 'quality review leaves the attempt score unchanged until a teacher applies it'
    Assert-True ($afterGrading -eq $script:BeforeGrading) 'quality review leaves judged grading data unchanged until a teacher applies it'

    # A teacher can explicitly combine a completed quality report with the functional score.
    $reportId = Invoke-TestSql -Sql "SELECT id::text FROM quality_reports WHERE attempt_id='$($script:AttemptId)'::uuid ORDER BY created_at DESC,id DESC LIMIT 1;"
    $qualityScore = [double](Invoke-TestSql -Sql "SELECT (report->>'score')::text FROM quality_reports WHERE id='$reportId'::uuid;")
    $apply = Invoke-Api -Method POST -Path "/attempts/$($script:AttemptId)/quality/$reportId/apply" -Cookie $script:TeacherCookie -Body @{ weight = 0.25 }
    Assert-True ($apply.Status -eq 200) 'teacher can apply a completed quality report with an explicit weight'
    $expectedCombined = [Math]::Round(61.25 * 0.75 + $qualityScore * 0.25, 4)
    Assert-Near -Actual ([double]$apply.Json.score) -Expected $expectedCombined -Label 'quality weighting returns the expected combined score'
    $storedCombined = [double](Invoke-TestSql -Sql "SELECT score::text FROM attempts WHERE id='$($script:AttemptId)'::uuid;")
    Assert-Near -Actual $storedCombined -Expected $expectedCombined -Label 'quality weighting updates the attempt score'
    $storedWeight = [double](Invoke-TestSql -Sql "SELECT (grading->'q-java'->>'quality_weight')::text FROM attempts WHERE id='$($script:AttemptId)'::uuid;")
    $storedFunctional = [double](Invoke-TestSql -Sql "SELECT (grading->'q-java'->>'functional_score')::text FROM attempts WHERE id='$($script:AttemptId)'::uuid;")
    Assert-Near -Actual $storedWeight -Expected 0.25 -Label 'quality weighting stores the teacher-selected weight'
    Assert-Near -Actual $storedFunctional -Expected 61.25 -Label 'quality weighting preserves the functional score for later recalculation'
    $studentApply = Invoke-Api -Method POST -Path "/attempts/$($script:AttemptId)/quality/$reportId/apply" -Cookie $script:StudentCookie -Body @{ weight = 0.5 }
    Assert-True ($studentApply.Status -eq 403) 'student cannot apply a quality report to grading'

    Write-Output 'All quality review integration checks passed.'
}
catch {
    $script:TestFailed = $true
    $message = $_.Exception.Message
    if ($script:DatabaseUrl) {
        $message = $message.Replace($script:DatabaseUrl, '[isolated DATABASE_URL omitted]')
    }
    Write-Output "FAILED $message"
}
finally {
    Stop-TrackedProcess -Process $script:WorkerProcess
    Stop-TrackedProcess -Process $script:ApiProcess
    Stop-TrackedProcess -Process $script:MockProcess
    $null = $script:Http.Dispose()

    if ($script:TestDbCreated -and $script:TestDbName -match '^quality_test_[0-9a-f]{32}$') {
        try {
            $null = Invoke-AdminSql -Sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$($script:TestDbName)' AND pid<>pg_backend_pid();"
            $null = Invoke-AdminSql -Sql "DROP DATABASE `"$($script:TestDbName)`";"
            $script:TestDbCreated = $false
        }
        catch {
            $script:TestFailed = $true
            Write-Output 'FAILED isolated quality test database cleanup'
        }
    }
    if ($script:TestRoleCreated -and $script:TestRole -match '^quality_test_[0-9a-f]{32}$') {
        try {
            $null = Invoke-AdminSql -Sql "DROP ROLE `"$($script:TestRole)`";"
            $script:TestRoleCreated = $false
        }
        catch {
            $script:TestFailed = $true
            Write-Output 'FAILED isolated quality test role cleanup'
        }
    }

    if ($script:TempDir -and (Test-Path -LiteralPath $script:TempDir)) {
        $resolvedTemp = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $script:TempDir).Path)
        $resolvedTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
        $insideTemp = $resolvedTemp.StartsWith($resolvedTempRoot, [StringComparison]::OrdinalIgnoreCase)
        $hasExpectedPrefix = [IO.Path]::GetFileName($resolvedTemp).StartsWith('smartcourse-quality-', [StringComparison]::Ordinal)
        if ($insideTemp -and $hasExpectedPrefix) {
            if ($IsWindows) {
                Add-Type -AssemblyName Microsoft.VisualBasic
                [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(
                    $resolvedTemp,
                    [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
                    [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
                )
            }
            else {
                Remove-Item -LiteralPath $resolvedTemp -Recurse -Force
            }
        }
        else {
            $script:TestFailed = $true
            Write-Output 'FAILED temporary test directory failed the cleanup path check'
        }
    }
}

if ($script:TestFailed) {
    exit 1
}
