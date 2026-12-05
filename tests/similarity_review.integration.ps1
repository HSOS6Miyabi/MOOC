param(
    [int]$ApiPort = 18306,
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
$script:ApiRoot = "http://127.0.0.1:$ApiPort/api/v1"
$script:Http = [System.Net.Http.HttpClient]::new()
$script:Http.Timeout = [TimeSpan]::FromSeconds(8)
$script:ApiProcess = $null
$script:WorkerProcess = $null
$script:TestDbCreated = $false
$script:TestRoleCreated = $false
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

function Invoke-HttpJson {
    param(
        [Parameter(Mandatory)][string]$Method,
        [Parameter(Mandatory)][string]$Url,
        [AllowNull()][object]$Body = $null,
        [string]$Cookie = ''
    )
    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::new($Method), $Url
    )
    if ($Cookie) {
        $null = $request.Headers.TryAddWithoutValidation('Cookie', $Cookie)
    }
    if ($null -ne $Body) {
        $serialized = ConvertTo-Json -InputObject $Body -Depth 40 -Compress
        $request.Content = [System.Net.Http.StringContent]::new(
            $serialized, [System.Text.Encoding]::UTF8, 'application/json'
        )
    }
    $response = $null
    try {
        $response = $script:Http.SendAsync($request).GetAwaiter().GetResult()
        $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        $parsed = $null
        if (-not [string]::IsNullOrWhiteSpace($text)) {
            try { $parsed = ConvertFrom-Json -InputObject $text -AsHashtable }
            catch { $parsed = $null }
        }
        return [pscustomobject]@{ Status = [int]$response.StatusCode; Json = $parsed; Text = $text }
    }
    finally {
        if ($null -ne $response) { $response.Dispose() }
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
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL fixture operation failed.' }
    return (($output -join [Environment]::NewLine).Trim())
}

function ConvertTo-SqlLiteral {
    param([Parameter(Mandatory)][string]$Value)
    return "'" + $Value.Replace("'", "''") + "'"
}

function ConvertTo-JsonSql {
    param([Parameter(Mandatory)][object]$Value)
    $json = ConvertTo-Json -InputObject $Value -Depth 40 -Compress
    return (ConvertTo-SqlLiteral -Value $json) + '::jsonb'
}

function Start-TestProcess {
    param(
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
            [Environment]::SetEnvironmentVariable($key, $Environment[$key], 'Process')
        }
        $parameters = @{
            FilePath = $script:Exe
            ArgumentList = $Arguments
            WorkingDirectory = $script:TempDir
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

function Wait-ForApi {
    param([int]$TimeoutSeconds = 30)
    $until = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        if ($null -ne $script:ApiProcess -and $script:ApiProcess.HasExited) {
            throw 'The isolated API process exited during startup.'
        }
        try {
            $response = Invoke-HttpJson -Method GET -Url "$($script:ApiRoot)/health"
            if ($response.Status -eq 200) { return }
        }
        catch { Start-Sleep -Milliseconds 200 }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $until)
    throw 'The isolated API did not become ready.'
}

function Invoke-Api {
    param(
        [Parameter(Mandatory)][string]$Method,
        [Parameter(Mandatory)][string]$Path,
        [string]$Cookie = '',
        [AllowNull()][object]$Body = $null
    )
    return Invoke-HttpJson -Method $Method -Url "$($script:ApiRoot)$Path" -Cookie $Cookie -Body $Body
}

function Wait-Job {
    param([Parameter(Mandatory)][string]$JobId, [int]$TimeoutSeconds = 35)
    $until = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $job = Invoke-Api -Method GET -Path "/jobs/$JobId" -Cookie $script:TeacherCookie
        if ($job.Status -eq 200 -and $job.Json.status -in @('completed', 'failed', 'cancelled')) {
            return $job.Json
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $until)
    throw 'A similarity job did not reach a terminal state.'
}

function New-Question {
    param([string]$Id, [string]$Prompt, [AllowNull()][object[]]$StarterFiles = $null)
    $question = @{ id = $Id; type = 'java'; prompt = $Prompt }
    if ($null -ne $StarterFiles) { $question['starter_files'] = @($StarterFiles) }
    return $question
}

function New-Answer {
    param([string]$QuestionId, [string]$Source)
    return @{ $QuestionId = @{ files = @(@{ name = 'Main.java'; content = $Source }) } }
}

function Add-Attempt {
    param(
        [string]$AttemptId,
        [string]$UserId,
        [object]$Question,
        [string]$Source,
        [string]$SubmittedAtSql
    )
    $questionsSql = ConvertTo-JsonSql -Value @($Question)
    $answersSql = ConvertTo-JsonSql -Value (New-Answer -QuestionId $Question.id -Source $Source)
    $sessionToken = "attempt_$([Guid]::NewGuid().ToString('N'))"
    $sql = @"
INSERT INTO attempts(id,assessment_id,user_id,status,questions,answers,grading,score,deadline,session_token,submitted_at)
VALUES('$AttemptId'::uuid,'$($script:AssessmentId)'::uuid,'$UserId'::uuid,'submitted',$questionsSql,$answersSql,'{"sentinel":"untouched"}'::jsonb,73.5,now()+interval '1 day','$sessionToken',$SubmittedAtSql);
"@
    $null = Invoke-TestSql -Sql $sql
}

function New-CloneSource {
    param([string]$ClassName, [string]$MethodName, [string]$ParameterName, [string]$ValueName, [string]$AccumulatorName, [string]$Comment)
    return @"
// $Comment
public class $ClassName {
    public static int $MethodName(int $ParameterName) {
        int $AccumulatorName = 0;
        for (int index = 0; index < $ParameterName; index++) {
            int $ValueName = index * 3 + 7;
            if ($ValueName % 2 == 0) {
                $AccumulatorName += $ValueName;
            } else {
                $AccumulatorName -= $ValueName;
            }
        }
        return $AccumulatorName;
    }
}
"@
}

function New-DifferentSource {
    return @'
import java.util.List;
import java.util.ArrayList;
public class Different {
    private static String transform(String input) {
        StringBuilder result = new StringBuilder();
        try {
            for (String part : input.split(",")) {
                switch (part.length()) {
                    case 0: result.append("empty"); break;
                    case 1: result.append(part.toUpperCase()); break;
                    default: result.insert(0, part.trim().toLowerCase());
                }
            }
        } catch (RuntimeException error) {
            return error.getMessage();
        }
        List<String> values = new ArrayList<>();
        values.add(result.toString());
        return String.join("|", values);
    }
}
'@
}

function Stop-TestProcess {
    param([AllowNull()][System.Diagnostics.Process]$Process)
    if ($null -ne $Process -and -not $Process.HasExited) {
        Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
        try { Wait-Process -Id $Process.Id -Timeout 5 -ErrorAction SilentlyContinue }
        catch { }
    }
}

try {
    if (-not (Test-Path -LiteralPath $script:Exe -PathType Leaf)) {
        throw 'Build the backend binary before running this integration script.'
    }
    if (Test-TcpPortInUse -Port $ApiPort) { throw "The isolated API port is already in use: $ApiPort" }

    $suffix = [Guid]::NewGuid().ToString('N')
    $script:TestRole = "similarity_test_$suffix"
    $script:TestDbName = "similarity_test_$suffix"
    $script:TestPassword = [Guid]::NewGuid().ToString('N')
    $script:TeacherId = [Guid]::NewGuid().ToString()
    $script:ClassId = [Guid]::NewGuid().ToString()
    $script:AssessmentId = [Guid]::NewGuid().ToString()
    $script:StudentIds = @{}
    foreach ($label in @('a', 'b', 'c', 'd', 'e', 'f', 'g')) {
        $script:StudentIds[$label] = [Guid]::NewGuid().ToString()
    }
    $script:TeacherSession = "teacher_$suffix"
    $script:StudentSession = "student_$suffix"
    $script:TeacherCookie = "smartcourse_session=$($script:TeacherSession)"
    $script:StudentCookie = "smartcourse_session=$($script:StudentSession)"
    $adminUri = [Uri]$script:AdminDatabaseUrl
    $databaseUrl = "postgresql://$($script:TestRole):$($script:TestPassword)@$($adminUri.Host):$($adminUri.Port)/$($script:TestDbName)"
    $script:DatabaseUrl = $databaseUrl
    $script:TempDir = Join-Path ([IO.Path]::GetTempPath()) "smartcourse-similarity-$suffix"
    $null = New-Item -ItemType Directory -Path $script:TempDir

    $null = Invoke-AdminSql -Sql "CREATE ROLE `"$($script:TestRole)`" LOGIN PASSWORD '$($script:TestPassword)';"
    $script:TestRoleCreated = $true
    $null = Invoke-AdminSql -Sql "CREATE DATABASE `"$($script:TestDbName)`" OWNER `"$($script:TestRole)`";"
    $script:TestDbCreated = $true

    $commonEnvironment = @{
        DATABASE_URL = $databaseUrl
        STORAGE_PATH = (Join-Path $script:TempDir 'storage')
        AI_BASE_URL = $null
        AI_MODEL = $null
        AI_API_KEY = $null
        PISTON_URL = $null
        PISTON_API_KEY = $null
    }
    $apiEnvironment = @{} + $commonEnvironment
    $apiEnvironment['BIND_ADDRESS'] = "127.0.0.1:$ApiPort"
    $script:ApiProcess = Start-TestProcess `
        -Arguments @() `
        -Environment $apiEnvironment `
        -StdoutPath (Join-Path $script:TempDir 'api.stdout.log') `
        -StderrPath (Join-Path $script:TempDir 'api.stderr.log')
    Wait-ForApi

    $teacherInsert = @"
INSERT INTO users(id,username,display_name,platform_role)
VALUES('$($script:TeacherId)'::uuid,'teacher_$suffix','Synthetic Similarity Teacher','teacher');
INSERT INTO sessions(token,user_id,expires_at)
VALUES('$($script:TeacherSession)','$($script:TeacherId)'::uuid,now()+interval '1 day');
INSERT INTO classes(id,owner_id,name)
VALUES('$($script:ClassId)'::uuid,'$($script:TeacherId)'::uuid,'Synthetic similarity class');
INSERT INTO members(class_id,user_id,role,status)
VALUES('$($script:ClassId)'::uuid,'$($script:TeacherId)'::uuid,'teacher','active');
INSERT INTO assessments(id,class_id,title,mode,config,questions,published)
VALUES('$($script:AssessmentId)'::uuid,'$($script:ClassId)'::uuid,'Synthetic similarity test','homework','{}'::jsonb,'[]'::jsonb,true);
"@
    $null = Invoke-TestSql -Sql $teacherInsert
    foreach ($label in @('a', 'b', 'c', 'd', 'e', 'f', 'g')) {
        $studentId = $script:StudentIds[$label]
        $token = if ($label -eq 'a') { $script:StudentSession } else { "student_${suffix}_$label" }
        $null = Invoke-TestSql -Sql "INSERT INTO users(id,username,display_name,student_no) VALUES('$studentId'::uuid,'student_${suffix}_$label','Synthetic Student $label','SYNTH-$label'); INSERT INTO members(class_id,user_id,role,status) VALUES('$($script:ClassId)'::uuid,'$studentId'::uuid,'student','active'); INSERT INTO sessions(token,user_id,expires_at) VALUES('$token','$studentId'::uuid,now()+interval '1 day');"
    }

    $q1 = New-Question -Id 'q1' -Prompt 'Implement a Java integer accumulator.'
    $q2Base = New-CloneSource -ClassName 'Starter' -MethodName 'calculate' -ParameterName 'input' -ValueName 'value' -AccumulatorName 'total' -Comment 'synthetic starter code'
    $q2 = New-Question -Id 'q2' -Prompt 'Complete the supplied Java starter.' -StarterFiles @(@{ name = 'Main.java'; content = $q2Base })
    $q3 = New-Question -Id 'q3' -Prompt 'Implement an independent task.'
    $sourceA = New-CloneSource -ClassName 'Alpha' -MethodName 'compute' -ParameterName 'input' -ValueName 'value' -AccumulatorName 'accumulator' -Comment 'PRIVATE_SIMILARITY_SOURCE_MARKER'
    $sourceB = New-CloneSource -ClassName 'Renamed' -MethodName 'calculate' -ParameterName 'limit' -ValueName 'item' -AccumulatorName 'result' -Comment 'comments should be ignored'
    $sourceC = New-DifferentSource
    $sourceShort = 'public class Short { }'
    $sourceQ3 = New-CloneSource -ClassName 'QuestionThree' -MethodName 'sum' -ParameterName 'limit' -ValueName 'entry' -AccumulatorName 'answer' -Comment 'different question'

    $attemptAOld = [Guid]::NewGuid().ToString()
    $attemptA = [Guid]::NewGuid().ToString()
    $attemptB = [Guid]::NewGuid().ToString()
    $attemptC = [Guid]::NewGuid().ToString()
    $attemptD = [Guid]::NewGuid().ToString()
    $attemptE = [Guid]::NewGuid().ToString()
    $attemptF = [Guid]::NewGuid().ToString()
    $attemptG = [Guid]::NewGuid().ToString()
    $null = Add-Attempt -AttemptId $attemptAOld -UserId $script:StudentIds['a'] -Question $q1 -Source $sourceC -SubmittedAtSql "now()-interval '1 hour'"
    $null = Add-Attempt -AttemptId $attemptA -UserId $script:StudentIds['a'] -Question $q1 -Source $sourceA -SubmittedAtSql 'now()'
    $null = Add-Attempt -AttemptId $attemptB -UserId $script:StudentIds['b'] -Question $q1 -Source $sourceB -SubmittedAtSql 'now()'
    $null = Add-Attempt -AttemptId $attemptC -UserId $script:StudentIds['c'] -Question $q1 -Source $sourceC -SubmittedAtSql 'now()'
    $null = Add-Attempt -AttemptId $attemptD -UserId $script:StudentIds['d'] -Question $q2 -Source $q2Base -SubmittedAtSql 'now()'
    $null = Add-Attempt -AttemptId $attemptE -UserId $script:StudentIds['e'] -Question $q2 -Source $q2Base -SubmittedAtSql 'now()'
    $null = Add-Attempt -AttemptId $attemptF -UserId $script:StudentIds['f'] -Question $q1 -Source $sourceShort -SubmittedAtSql 'now()'
    $null = Add-Attempt -AttemptId $attemptG -UserId $script:StudentIds['g'] -Question $q3 -Source $sourceQ3 -SubmittedAtSql 'now()'
    $beforeScore = Invoke-TestSql -Sql "SELECT score::text FROM attempts WHERE id='$attemptA'::uuid;"
    $beforeGrading = Invoke-TestSql -Sql "SELECT grading::text FROM attempts WHERE id='$attemptA'::uuid;"

    foreach ($threshold in @(0.29, 1.01)) {
        $response = Invoke-Api -Method POST -Path "/assessments/$($script:AssessmentId)/similarity" -Cookie $script:TeacherCookie -Body @{ threshold = $threshold }
        Assert-True ($response.Status -eq 400) "threshold $threshold is rejected"
    }
    $studentRead = Invoke-Api -Method GET -Path "/assessments/$($script:AssessmentId)/similarity" -Cookie $script:StudentCookie
    Assert-True ($studentRead.Status -eq 403) 'student cannot read similarity results'
    $studentCreate = Invoke-Api -Method POST -Path "/assessments/$($script:AssessmentId)/similarity" -Cookie $script:StudentCookie -Body @{ threshold = 0.75 }
    Assert-True ($studentCreate.Status -eq 403) 'student cannot enqueue similarity review'

    $lowerThreshold = Invoke-Api -Method POST -Path "/assessments/$($script:AssessmentId)/similarity" -Cookie $script:TeacherCookie -Body @{ threshold = 0.3 }
    Assert-True ($lowerThreshold.Status -eq 200) 'lower threshold boundary is accepted'
    $lowerJobId = [string]$lowerThreshold.Json.job_id
    $cancelResponse = Invoke-Api -Method POST -Path "/jobs/$lowerJobId/cancel" -Cookie $script:TeacherCookie
    Assert-True ($cancelResponse.Status -eq 200) 'queued similarity job can be cancelled'
    $cancelledJob = Invoke-Api -Method GET -Path "/jobs/$lowerJobId" -Cookie $script:TeacherCookie
    Assert-True ($cancelledJob.Status -eq 200 -and $cancelledJob.Json.status -eq 'cancelled') 'cancelled similarity job status is visible'
    $retryResponse = Invoke-Api -Method POST -Path "/jobs/$lowerJobId/retry" -Cookie $script:TeacherCookie
    Assert-True ($retryResponse.Status -eq 200) 'cancelled similarity job can be retried'

    $upperThreshold = Invoke-Api -Method POST -Path "/assessments/$($script:AssessmentId)/similarity" -Cookie $script:TeacherCookie -Body @{ threshold = 1.0 }
    Assert-True ($upperThreshold.Status -eq 200) 'upper threshold boundary is accepted'
    $upperJobId = [string]$upperThreshold.Json.job_id
    $defaultThreshold = Invoke-Api -Method POST -Path "/assessments/$($script:AssessmentId)/similarity" -Cookie $script:TeacherCookie -Body @{ threshold = 0.75 }
    Assert-True ($defaultThreshold.Status -eq 200) 'default similarity threshold is accepted'
    $defaultJobId = [string]$defaultThreshold.Json.job_id
    $workerEnvironment = @{} + $commonEnvironment
    $workerEnvironment['WORKER_ROLE'] = 'judge'
    $workerEnvironment['WORKER_CONCURRENCY'] = '1'
    $script:WorkerProcess = Start-TestProcess `
        -Arguments @('worker') `
        -Environment $workerEnvironment `
        -StdoutPath (Join-Path $script:TempDir 'worker.stdout.log') `
        -StderrPath (Join-Path $script:TempDir 'worker.stderr.log')

    $capabilityDeadline = [DateTime]::UtcNow.AddSeconds(20)
    $capabilityView = $null
    do {
        $capabilityView = Invoke-Api -Method GET -Path '/media/encoders' -Cookie $script:TeacherCookie
        if ($capabilityView.Status -eq 200 -and @($capabilityView.Json.workers).Count -gt 0) { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $capabilityDeadline)
    Assert-True ($null -ne $capabilityView -and $capabilityView.Status -eq 200 -and @($capabilityView.Json.workers).Count -gt 0) 'worker registers without AI and Piston configuration'
    Assert-True (@($capabilityView.Json.workers)[0].capabilities.java -eq $false) 'worker reports Java execution unavailable without Piston'

    $completedUpper = Wait-Job -JobId $upperJobId
    $completedLower = Wait-Job -JobId $lowerJobId
    $completedDefault = Wait-Job -JobId $defaultJobId
    Assert-True ($completedUpper.status -eq 'completed') 'threshold 1.0 similarity job completes without AI or Piston'
    Assert-True ($completedLower.status -eq 'completed') 'retried similarity job completes without AI or Piston'
    Assert-True ($completedDefault.status -eq 'completed') 'default-threshold similarity job completes'

    $report = $completedDefault.result
    Assert-True ([int]$report.submissions -eq 4) 'latest submissions are retained while starter copies and short code are skipped'
    Assert-True ([int]$report.total_pairs -eq 1) 'only the exact normalized same-question clone passes threshold 1.0'
    $pair = @($report.pairs)[0]
    $pairIds = @([string]$pair.left.attempt_id, [string]$pair.right.attempt_id)
    Assert-True ($pairIds -contains $attemptA -and $pairIds -contains $attemptB) 'renamed code with added comments matches across different students'
    Assert-True ($pair.left.user_id -ne $pair.right.user_id) 'similarity pairs contain different students'
    Assert-True (-not ($pairIds -contains $attemptAOld)) 'only the latest attempt per student is compared'
    Assert-True ($pair.left.question_id -eq 'q1' -and $pair.right.question_id -eq 'q1') 'matches from different questions are excluded'
    Assert-True ([double]$pair.similarity -eq 1.0) 'identifier renaming and comments preserve normalized similarity'
    Assert-True (@($pair.left_locations).Count -gt 0 -and @($pair.right_locations).Count -gt 0) 'matching pair reports similar code line locations for both submissions'
    Assert-True ([int]$pair.left_locations[0].start_line -ge 1 -and [int]$pair.left_locations[0].end_line -ge [int]$pair.left_locations[0].start_line) 'reported left-side line range is valid'
    Assert-True ([int]$pair.right_locations[0].start_line -ge 1 -and [int]$pair.right_locations[0].end_line -ge [int]$pair.right_locations[0].start_line) 'reported right-side line range is valid'
    Assert-True ([int]$completedUpper.result.total_pairs -eq 1) 'structurally different code stays below threshold 1.0'
    Assert-True ([int]$report.total_pairs -eq 1) 'structurally different code stays below the default 0.75 threshold'
    Assert-True (-not (ConvertTo-Json -InputObject $report -Depth 40 -Compress).Contains('PRIVATE_SIMILARITY_SOURCE_MARKER')) 'completed result omits source text'
    Assert-True ($null -eq $pair.left.source -and $null -eq $pair.right.source -and $null -eq $pair.left.starter -and $null -eq $pair.right.starter) 'pair entries contain no source or starter fields'
    Assert-True ([double]$completedLower.result.threshold -eq 0.3) 'retried task retains the accepted lower threshold'
    $history = Invoke-Api -Method GET -Path "/assessments/$($script:AssessmentId)/similarity" -Cookie $script:TeacherCookie
    Assert-True ($history.Status -eq 200 -and @($history.Json.items).Count -ge 3) 'teacher can inspect completed similarity tasks'
    $summaries = Invoke-Api -Method GET -Path "/assessments/$($script:AssessmentId)/similarity?summary=true" -Cookie $script:TeacherCookie
    Assert-True ($summaries.Status -eq 200 -and @($summaries.Json.items).Count -eq @($history.Json.items).Count) 'summary polling preserves task history'
    Assert-True (@($summaries.Json.items | Where-Object { $null -ne $_.result }).Count -eq 0) 'summary polling does not transfer completed report bodies'
    $studentSummary = Invoke-Api -Method GET -Path "/assessments/$($script:AssessmentId)/similarity?summary=true" -Cookie $script:StudentCookie
    Assert-True ($studentSummary.Status -eq 403) 'student cannot retrieve similarity task summaries'
    $afterScore = Invoke-TestSql -Sql "SELECT score::text FROM attempts WHERE id='$attemptA'::uuid;"
    $afterGrading = Invoke-TestSql -Sql "SELECT grading::text FROM attempts WHERE id='$attemptA'::uuid;"
    Assert-True ($afterScore -eq $beforeScore) 'similarity review leaves the attempt score unchanged'
    Assert-True ($afterGrading -eq $beforeGrading) 'similarity review leaves judged grading data unchanged'

    $scaleAssessmentId = [Guid]::NewGuid().ToString()
    $scaleQuestionSql = ConvertTo-JsonSql -Value @($q1)
    $scaleAnswerSql = ConvertTo-JsonSql -Value (New-Answer -QuestionId $q1.id -Source $sourceA)
    $null = Invoke-TestSql -Sql @"
BEGIN;
INSERT INTO assessments(id,class_id,title,mode,config,questions,published)
VALUES('$scaleAssessmentId','$($script:ClassId)','Scale similarity','homework','{}'::jsonb,$scaleQuestionSql,true);
INSERT INTO users(id,username,display_name,student_no)
SELECT gen_random_uuid(),'similarity-scale-$suffix-'||n,'Scale student '||n,n::text FROM generate_series(1,1000) n;
INSERT INTO members(class_id,user_id,role,status)
SELECT '$($script:ClassId)',id,'student','active' FROM users WHERE username LIKE 'similarity-scale-$suffix-%';
INSERT INTO attempts(id,assessment_id,user_id,status,questions,answers,grading,deadline,session_token,submitted_at)
SELECT gen_random_uuid(),'$scaleAssessmentId',id,'submitted',$scaleQuestionSql,$scaleAnswerSql,'{}'::jsonb,now()+interval '1 day',gen_random_uuid()::text,now()
FROM users WHERE username LIKE 'similarity-scale-$suffix-%';
COMMIT;
"@
    $scaleTimer = [System.Diagnostics.Stopwatch]::StartNew()
    $scaleTask = Invoke-Api -Method POST -Path "/assessments/$scaleAssessmentId/similarity" -Cookie $script:TeacherCookie -Body @{ threshold = 1.0 }
    Assert-True ($scaleTask.Status -eq 200) 'teacher submits a 1000-student similarity task'
    $scaleResult = Wait-Job -JobId ([string]$scaleTask.Json.job_id) -TimeoutSeconds 60
    $scaleTimer.Stop()
    Assert-True ($scaleResult.status -eq 'completed' -and [int]$scaleResult.result.submissions -eq 1000) '1000-student similarity task completes'
    Assert-True ([int]$scaleResult.result.total_pairs -eq 499500 -and @($scaleResult.result.pairs).Count -eq 1000) 'large comparison counts all 499500 pairs and retains 1000 reports'
    Assert-True (@($scaleResult.result.pairs | Where-Object { [double]$_.similarity -ne 1.0 }).Count -eq 0) 'all retained normalized clones have exact similarity one'
    $workerProcess = Get-Process -Id $script:WorkerProcess.Id
    $peakBytes = $workerProcess.PeakWorkingSet64
    Assert-True ($scaleTimer.Elapsed.TotalSeconds -lt 45) '1000-student similarity completes within 45 seconds in CI'
    if ($peakBytes -gt 0) {
        Assert-True ($peakBytes -lt 536870912) 'worker peak resident memory stays below 512 MiB for the scale fixture'
    }
    Write-Output ("Similarity scale: students=1000 pairs=499500 reports=1000 latency_ms={0:N2} peak_worker_bytes={1}" -f $scaleTimer.Elapsed.TotalMilliseconds,$peakBytes)

    Write-Output 'All similarity review integration checks passed.'
}
catch {
    $script:TestFailed = $true
    $message = $_.Exception.Message
    if ($databaseUrl) { $message = $message.Replace($databaseUrl, '[isolated DATABASE_URL omitted]') }
    Write-Output "FAILED $message"
}
finally {
    Stop-TestProcess -Process $script:WorkerProcess
    Stop-TestProcess -Process $script:ApiProcess
    $null = $script:Http.Dispose()

    if ($script:TestDbCreated -and $script:TestDbName -match '^similarity_test_[0-9a-f]{32}$') {
        try {
            $null = Invoke-AdminSql -Sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$($script:TestDbName)' AND pid<>pg_backend_pid();"
            $null = Invoke-AdminSql -Sql "DROP DATABASE `"$($script:TestDbName)`";"
            $script:TestDbCreated = $false
        }
        catch {
            $script:TestFailed = $true
            Write-Output 'FAILED isolated similarity database cleanup'
        }
    }
    if ($script:TestRoleCreated -and $script:TestRole -match '^similarity_test_[0-9a-f]{32}$') {
        try {
            $null = Invoke-AdminSql -Sql "DROP ROLE `"$($script:TestRole)`";"
            $script:TestRoleCreated = $false
        }
        catch {
            $script:TestFailed = $true
            Write-Output 'FAILED isolated similarity role cleanup'
        }
    }
    if ($script:TempDir -and (Test-Path -LiteralPath $script:TempDir)) {
        $resolvedTemp = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $script:TempDir).Path)
        $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
        $insideTemp = $resolvedTemp.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase)
        $hasPrefix = [IO.Path]::GetFileName($resolvedTemp).StartsWith('smartcourse-similarity-', [StringComparison]::Ordinal)
        if ($insideTemp -and $hasPrefix) {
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

if ($script:TestFailed) { exit 1 }
