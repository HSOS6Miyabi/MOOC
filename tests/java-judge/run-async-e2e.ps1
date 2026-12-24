param([string]$ApiRoot = 'http://127.0.0.1:18308/api/v1')

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$outDir = Join-Path $root 'tests/.local/java-async-e2e'
$null = New-Item -ItemType Directory -Force -Path $outDir
$api = $ApiRoot.TrimEnd('/')
$studentSession = $env:SMARTCOURSE_JAVA_ASYNC_STUDENT_SESSION
$adminSession = $env:SMARTCOURSE_JAVA_ASYNC_ADMIN_SESSION
if ([string]::IsNullOrWhiteSpace($studentSession) -or [string]::IsNullOrWhiteSpace($adminSession)) { throw 'Set SMARTCOURSE_JAVA_ASYNC_STUDENT_SESSION and SMARTCOURSE_JAVA_ASYNC_ADMIN_SESSION.' }
$studentCookie = "smartcourse_session=$studentSession"
$adminCookie = "smartcourse_session=$adminSession"
$collectionTeacherCookie = 'smartcourse_session=java-async-collection-teacher-session-ci'
$peerTeacherCookie = 'smartcourse_session=java-async-peer-teacher-session-ci'
$assessment = '33333333-3333-4333-8333-333333333333'
$collectionTeacherId = '44444444-4444-4444-8444-444444444444'
$collectionId = '66666666-6666-4666-8666-666666666666'
$report = [ordered]@{ started = (Get-Date).ToUniversalTime().ToString('o'); checks = [ordered]@{} }

function Invoke-Api {
    param([string]$Method,[string]$Path,[string]$Cookie,[AllowNull()][object]$Body=$null)
    $params = @{ Method=$Method; Uri="$api$Path"; SkipHttpErrorCheck=$true; TimeoutSec=20 }
    if ($Cookie) { $params.Headers = @{ Cookie = $Cookie } }
    if ($null -ne $Body) { $params.ContentType='application/json'; $params.Body=(ConvertTo-Json $Body -Depth 40 -Compress) }
    $response = Invoke-WebRequest @params
    $json = $null
    if ($response.Content) { try { $json = ConvertFrom-Json $response.Content -AsHashtable } catch {} }
    return [pscustomobject]@{ Status=[int]$response.StatusCode; Json=$json; Text=$response.Content }
}
function Require-Status { param($Response,[int]$Expected,[string]$Label)
    if ($Response.Status -ne $Expected) { throw "$Label HTTP $($Response.Status): $($Response.Text)" }
    $report.checks[$Label] = 'ok'
}
function Wait-ApiJob { param([string]$Attempt,[string]$Job,[string]$Cookie,[int]$TimeoutSeconds=90)
    $until=(Get-Date).ToUniversalTime().AddSeconds($TimeoutSeconds)
    do {
        $r=Invoke-Api GET "/attempts/$Attempt/jobs/$Job" $Cookie
        if ($r.Status -eq 200 -and $r.Json.status -in @('completed','failed','cancelled')) { return $r.Json }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date).ToUniversalTime() -lt $until)
    throw "java_run job timeout $Job"
}
function Wait-Task { param([string]$Job,[int]$TimeoutSeconds=120,[string]$Cookie=$adminCookie)
    $until=(Get-Date).ToUniversalTime().AddSeconds($TimeoutSeconds)
    do {
        $r=Invoke-Api GET "/jobs/$Job" $Cookie
        if ($r.Status -eq 200 -and $r.Json.status -in @('completed','failed','cancelled')) { return $r.Json }
        Start-Sleep -Milliseconds 400
    } while ((Get-Date).ToUniversalTime() -lt $until)
    throw "judge job timeout $Job"
}
function Invoke-DatabaseQuery { param([string]$Sql)
    if ([string]::IsNullOrWhiteSpace($env:DATABASE_URL) -or -not ([Uri]$env:DATABASE_URL).IsLoopback) { throw 'Collection run fixture requires a loopback database' }
    $output = & psql $env:DATABASE_URL -X -q -t -A -v ON_ERROR_STOP=1 -c $Sql
    if ($LASTEXITCODE -ne 0) { throw 'Collection run database query failed' }
    return (($output -join [Environment]::NewLine).Trim())
}

function Require-JudgePhaseEvidence {
    param([Guid]$Job,[int]$Phase)
    if (-not ([Uri]$ApiRoot).IsLoopback -or -not ([Uri]$env:DATABASE_URL).IsLoopback) {
        throw 'Judge producer regression requires loopback API and DB'
    }
    $seen = & psql $env:DATABASE_URL -X -q -t -A -v ON_ERROR_STOP=1 -c "SELECT judge_phase FROM jobs WHERE id='$Job' AND status='completed';"
    if ($LASTEXITCODE -ne 0 -or ([string]$seen).Trim() -ne [string]$Phase) {
        throw 'Real judge worker did not persist the expected coarse phase'
    }
}

Require-Status (Invoke-Api GET '/health' '') 200 'health'
$me = Invoke-Api GET '/me' $studentCookie
Require-Status $me 200 'student_session'
$start = Invoke-Api POST "/assessments/$assessment/start" $studentCookie @{}
Require-Status $start 200 'attempt_start'
$attempt = [string]$start.Json.attempt_id
$sourceGood = 'public class Solution { static int answer(){ return TeacherSupport.answer(); } public static void main(String[] args){ System.out.println("debug-output"); } }'
$sourceCompileBad = 'public class Solution { static int answer(){ return ; } }'
$answers = @{
    'q-pass' = @{ files = @(@{ name='Solution.java'; content=$sourceGood }) }
    'q-partial' = @{ files = @(@{ name='Solution.java'; content=$sourceGood }) }
    'q-compile' = @{ files = @(@{ name='Solution.java'; content=$sourceCompileBad }) }
}
$saved = Invoke-Api PATCH "/attempts/$attempt/answers" $studentCookie @{ version=0; answers=$answers }
Require-Status $saved 200 'answers_saved'
$detailWorking = Invoke-Api GET "/attempts/$attempt" $studentCookie
Require-Status $detailWorking 200 'student_detail_working'
$workingText = $detailWorking.Text
if ($workingText.Contains('HiddenPass') -or $workingText.Contains('HiddenPartial') -or $workingText.Contains('assertEquals') -or $workingText.Contains('public class TeacherSupport')) { throw 'student detail leaked hidden JUnit or teacher dependency source' }
$passQuestion = @($detailWorking.Json.questions | Where-Object { $_.id -eq 'q-pass' })[0]
$partialQuestion = @($detailWorking.Json.questions | Where-Object { $_.id -eq 'q-partial' })[0]
if (@($passQuestion.samples).Count -ne 1 -or [string]$passQuestion.samples[0].expected -ne "debug-output`n" -or $passQuestion.ContainsKey('dependencies')) { throw 'public sample or hidden dependency projection is incorrect' }
if ($partialQuestion.ContainsKey('junit_classes') -or $partialQuestion.ContainsKey('junit_weights') -or $partialQuestion.ContainsKey('junit')) { throw 'student detail leaked hidden JUnit class or weight metadata' }
$report.checks['public_sample_visible_dependency_hidden_working'] = 'ok'
$report.checks['junit_weight_metadata_hidden_working'] = 'ok'
$report.checks['hidden_junit_not_leaked_working'] = 'ok'

$debug = Invoke-Api POST "/attempts/$attempt/run" $studentCookie @{ question_id='q-pass'; files=@(@{name='Solution.java';content=$sourceGood}); stdin='' }
Require-Status $debug 200 'debug_enqueue'
$debugJob = [string]$debug.Json.job_id
$debugResult = Wait-ApiJob $attempt $debugJob $studentCookie
if ($debugResult.Contains("judge_phase")) { throw "terminal student job must not expose its former phase" }
Require-JudgePhaseEvidence $debugJob 1
if ($debugResult.status -ne 'completed' -or -not ([string]$debugResult.result.stdout).Contains('debug-output')) { throw "debug result unexpected: $($debugResult | ConvertTo-Json -Depth 20)" }
$report.checks['debug_stdout_stderr'] = 'ok'

$badPublicSource = 'public class Solution { public static int answer(){ return notDefinedInStudent; } }'
$badPublic = Invoke-Api POST "/attempts/$attempt/run" $studentCookie @{ question_id='q-pass'; files=@(@{name='Solution.java';content=$badPublicSource}); stdin='' }
Require-Status $badPublic 200 'debug_compile_diagnostics_enqueue'
$badPublicResult = Wait-ApiJob $attempt ([string]$badPublic.Json.job_id) $studentCookie
$publicDiagnostics = @($badPublicResult.result.diagnostics)
if ($badPublicResult.status -ne 'completed' -or $badPublicResult.result.status -ne 'compile_error' -or $publicDiagnostics.Count -lt 1 -or $publicDiagnostics[0].file -ne 'Solution.java' -or [int]$publicDiagnostics[0].line -ne 1 -or $publicDiagnostics[0].code -ne 'unknown_symbol') {
    throw 'public compile run did not expose the owned source position and safe reason'
}
if ($badPublicResult.result.stderr -or (($publicDiagnostics | ConvertTo-Json -Depth 8 -Compress) -match 'notDefinedInStudent|TeacherSupport|HiddenPass|[A-Za-z]:\\|/opt/')) {
    throw 'public compile diagnostics leaked the compiler transcript or private sources'
}
$report.checks['public_compile_diagnostics_owned_and_redacted'] = 'ok'

# Model a pre-upgrade job record in the same disposable CI PostgreSQL service.
if (-not ([Uri]$ApiRoot).IsLoopback -or -not ([Uri]$env:DATABASE_URL).IsLoopback) { throw 'Legacy result fixture requires loopback API and DB' }
$legacyJob = [Guid]::NewGuid().ToString()
$fixtureAttempt = ([Guid]$attempt).ToString()
$sqlLegacy = @"
INSERT INTO jobs(id,kind,status,owner_id,class_id,payload,result,error,log)
SELECT '$legacyJob','java_run','completed',t.user_id,a.class_id,
       jsonb_build_object('attempt_id',t.id::text,'question_id','q-pass'),
       '{"status":"compile_error","stdout":"LEGACY_PRIVATE_SENTINEL","stderr":"/var/lib/hidden/expected","window_png":"fixture"}',
       'LEGACY_PRIVATE_SENTINEL','LEGACY_PRIVATE_SENTINEL'
FROM attempts t JOIN assessments a ON a.id=t.assessment_id
WHERE t.id='$fixtureAttempt';
"@
$sqlLegacy | psql $env:DATABASE_URL -X -q -v ON_ERROR_STOP=1
if ($LASTEXITCODE -ne 0) { throw 'Could not install loopback-only legacy fixture' }
$legacyRead = Invoke-Api GET "/attempts/$attempt/jobs/$legacyJob" $studentCookie
Require-Status $legacyRead 200 'historical_public_run_read'
if ($legacyRead.Json.result.output_unavailable -ne $true -or $legacyRead.Text -match 'LEGACY_PRIVATE_SENTINEL|/var/lib/hidden|window_png') {
    throw 'archived attempt-run endpoint exposed old private output'
}
$legacyGenericRead = Invoke-Api GET "/jobs/$legacyJob" $studentCookie
if ($legacyGenericRead.Status -eq 200) {
    if ($legacyGenericRead.Json.result.output_unavailable -ne $true -or $legacyGenericRead.Text -match 'LEGACY_PRIVATE_SENTINEL|/var/lib/hidden|window_png') {
        throw 'generic student task endpoint exposed old private output'
    }
} elseif ($legacyGenericRead.Status -ne 403) { throw 'unexpected authorization result on archived generic task' }
$report.checks['historic_raw_outputs_are_not_reopened'] = 'ok'


$teacherAssessment = Invoke-Api GET "/assessments/$assessment" $adminCookie
Require-Status $teacherAssessment 200 'teacher_trial_assessment'
$teacherCompile = Invoke-Api POST "/assessments/$assessment/trial" $adminCookie @{
    async_id = [Guid]::NewGuid().ToString()
    revision = [int]$teacherAssessment.Json.revision
    question_ids = @('q-compile')
    run_question = 'q-compile'
    answers = @{ 'q-compile' = @{ files = @(@{name='Solution.java';content=$badPublicSource}) } }
}
Require-Status $teacherCompile 200 'teacher_junit_compile_enqueue'
$teacherCompileJob = [string]$teacherCompile.Json.job_id
if (-not $teacherCompileJob) { throw 'teacher JUnit preview was not queued' }
Require-Status (Invoke-Api GET "/jobs/$teacherCompileJob" $studentCookie) 403 'student_cannot_read_teacher_junit_job'
$teacherCompileResult = Wait-Task $teacherCompileJob
$teacherDiagnostic = @($teacherCompileResult.result.diagnostics)[0]
if ($teacherCompileResult.status -ne 'completed' -or $teacherCompileResult.result.verdict -ne 'compile_error' -or $teacherDiagnostic.file -ne 'Solution.java' -or [int]$teacherDiagnostic.line -ne 1 -or $teacherDiagnostic.code -ne 'unknown_symbol') {
    throw 'real teacher JUnit preview omitted the student source location or safe compiler reason'
}
$report.checks['real_teacher_junit_compile_diagnostics'] = 'ok'


$collectionRunSource = 'public class Main { public static void main(String[] args) throws Exception { java.io.BufferedReader reader = new java.io.BufferedReader(new java.io.InputStreamReader(System.in)); System.out.print(reader.readLine() + "\n" + reader.readLine() + "\n"); } }'
$collectionRunInput = "teacher collection line one`nteacher collection line two"
$collectionRunOutput = "teacher collection line one`nteacher collection line two`n"
$collectionRunBody = @{
    language = 'java'
    entrypoint = 'Main'
    files = @(@{ name = 'Main.java'; content = $collectionRunSource })
    stdin = $collectionRunInput
}
$initialCollectionRunCount = [int](Invoke-DatabaseQuery "SELECT count(*) FROM jobs WHERE kind='java_run' AND owner_id='$collectionTeacherId' AND payload->>'collection_id'='$collectionId';")
$ownCollectionRun = Invoke-Api POST "/collections/$collectionId/run" $collectionTeacherCookie $collectionRunBody
Require-Status $ownCollectionRun 200 'teacher_own_collection_run_enqueue'
$collectionRunJob = [string]$ownCollectionRun.Json.job_id
if (-not $collectionRunJob) { throw 'Collection run did not return a job id' }
try { [void][Guid]::Parse($collectionRunJob) } catch { throw 'Collection run returned an invalid job id' }
$collectionRunResult = Wait-Task -Job $collectionRunJob -Cookie $collectionTeacherCookie
if ($collectionRunResult.status -ne 'completed' -or [string]$collectionRunResult.result.stdout -cne $collectionRunOutput) {
    throw "Collection run returned an unexpected task result: $($collectionRunResult | ConvertTo-Json -Depth 20 -Compress)"
}
$collectionJobJson = Invoke-DatabaseQuery "SELECT jsonb_build_object('kind',kind,'owner_id',owner_id::text,'payload',payload)::text FROM jobs WHERE id='$collectionRunJob'::uuid;"
if (-not $collectionJobJson) { throw 'Collection run job was not persisted' }
$collectionJob = ConvertFrom-Json $collectionJobJson -AsHashtable
$collectionFiles = @($collectionJob.payload.files)
$incorrectCollectionJob =
    $collectionJob.kind -ne 'java_run' -or
    $collectionJob.owner_id -ne $collectionTeacherId -or
    $collectionJob.payload.collection_id -ne $collectionId -or
    $collectionJob.payload.entrypoint -ne 'Main' -or
    $collectionJob.payload.stdin -cne $collectionRunInput -or
    $collectionFiles.Count -ne 1 -or
    $collectionFiles[0].name -ne 'Main.java' -or
    $collectionFiles[0].content -cne $collectionRunSource -or
    $collectionJob.payload.ContainsKey('attempt_id')
if ($incorrectCollectionJob) {
    throw 'Collection run persisted an incorrect task payload or attached it to an assessment attempt'
}
$report.checks['teacher_collection_run_task_payload_and_result'] = 'ok'

Require-Status (Invoke-Api POST "/collections/$collectionId/run" '' $collectionRunBody) 401 'collection_run_requires_session'
Require-Status (Invoke-Api POST "/collections/$collectionId/run" $studentCookie $collectionRunBody) 403 'student_cannot_run_collection_code'
Require-Status (Invoke-Api POST "/collections/$collectionId/run" $peerTeacherCookie $collectionRunBody) 403 'other_teacher_cannot_run_collection_code'

$badLanguageBody = $collectionRunBody.Clone()
$badLanguageBody.language = 'javascript'
$badEntrypointBody = $collectionRunBody.Clone()
$badEntrypointBody.entrypoint = 'Main/invalid'
$badFileBody = $collectionRunBody.Clone()
$badFileBody.files = @(@{ name = 'Main.txt'; content = $collectionRunSource })
$badStdinBody = $collectionRunBody.Clone()
$badStdinBody.stdin = [string]::new([char]'x', 65537)
foreach ($case in @(
    @{ Label = 'collection_run_rejects_unknown_language'; Body = $badLanguageBody },
    @{ Label = 'collection_run_rejects_invalid_entrypoint'; Body = $badEntrypointBody },
    @{ Label = 'collection_run_rejects_invalid_file'; Body = $badFileBody },
    @{ Label = 'collection_run_rejects_oversized_stdin'; Body = $badStdinBody }
)) {
    Require-Status (Invoke-Api POST "/collections/$collectionId/run" $collectionTeacherCookie $case.Body) 400 $case.Label
}
$finalCollectionRunCount = [int](Invoke-DatabaseQuery "SELECT count(*) FROM jobs WHERE kind='java_run' AND owner_id='$collectionTeacherId' AND payload->>'collection_id'='$collectionId';")
$teacherAttemptCount = [int](Invoke-DatabaseQuery "SELECT count(*) FROM attempts WHERE user_id='$collectionTeacherId';")
if ($finalCollectionRunCount -ne ($initialCollectionRunCount + 1) -or $teacherAttemptCount -ne 0) {
    throw 'Rejected collection runs created jobs or the collection run created a grade attempt'
}
$report.checks['collection_run_permissions_invalid_inputs_and_no_grade'] = 'ok'



$submitted = Invoke-Api POST "/attempts/$attempt/submit" $studentCookie @{ version=1; answers=$answers }
Require-Status $submitted 200 'submit_enqueue'
$submittedJobs = @($submitted.Json.jobs)
if ($submittedJobs.Count -ne 3) { throw "submit did not return all Java judge task ids: $($submitted.Text)" }
$submittedQuestions = @($submittedJobs | ForEach-Object { [string]$_.question_id } | Sort-Object)
if (($submittedQuestions -join ',') -ne 'q-compile,q-partial,q-pass' -or @($submittedJobs | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.job_id) }).Count -ne 0) {
    throw "submit returned invalid Java judge task mapping: $($submitted.Text)"
}
$report.checks['submit_returns_judge_task_ids'] = 'ok'
$report.submit_jobs = $submittedJobs
$judgeJobs = @{}
$until=(Get-Date).ToUniversalTime().AddSeconds(150)
do {
    $teacherDetail = Invoke-Api GET "/attempts/$attempt" $adminCookie
    if ($teacherDetail.Status -eq 200 -and $teacherDetail.Json.status -eq 'graded') { break }
    Start-Sleep -Milliseconds 500
} while ((Get-Date).ToUniversalTime() -lt $until)
if ($teacherDetail.Status -ne 200 -or $teacherDetail.Json.status -ne 'graded') { throw "attempt did not reach graded: $($teacherDetail.Text)" }
$grading = $teacherDetail.Json.grading
$pass = $grading.'q-pass'; $partial=$grading.'q-partial'; $compile=$grading.'q-compile'
if ($pass.verdict -ne 'accepted' -or [double]$pass.score -ne 4) { throw "pass grading unexpected" }
if ($partial.verdict -ne 'wrong_answer' -or [double]$partial.score -ne 3) { throw "weighted partial grading unexpected" }
$partialClasses = @($partial.details.classes)
if ($partialClasses.Count -ne 2 -or [double]$partialClasses[0].weight -ne 3 -or [int]$partialClasses[0].passed -ne 1 -or [double]$partialClasses[1].weight -ne 1 -or [int]$partialClasses[1].passed -ne 0) {
    throw "weighted JUnit class details unexpected: $($partial | ConvertTo-Json -Depth 20 -Compress)"
}
if ($compile.verdict -ne 'compile_error' -or [double]$compile.score -ne 0) { throw "compile grading unexpected" }
$compileDiagnostics = @($compile.diagnostics)
if ($compileDiagnostics.Count -lt 1 -or $compileDiagnostics[0].file -ne 'Solution.java' -or [int]$compileDiagnostics[0].line -lt 1 -or -not $compileDiagnostics[0].message) {
    throw 'real JUnit automatic grade did not retain a safe student-source diagnostic'
}
if (($compileDiagnostics | ConvertTo-Json -Depth 10 -Compress) -match 'HiddenCompile|TeacherSupport|[A-Za-z]:\\|/opt/') {
    throw 'formal grade leaked hidden test or runner path via diagnostics'
}
$report.checks['real_junit_formal_compile_diagnostics_are_student_scoped'] = 'ok'

$report.checks['junit_weighted_partial_compile'] = 'ok'
$report.grading = $grading
$report.attempt_status_after_grade = $teacherDetail.Json.status

$studentDone = Invoke-Api GET "/attempts/$attempt" $studentCookie
Require-Status $studentDone 200 'student_detail_graded'
if ($studentDone.Text.Contains('HiddenPass') -or $studentDone.Text.Contains('HiddenPartial') -or $studentDone.Text.Contains('assertEquals') -or $studentDone.Text.Contains('public class TeacherSupport')) { throw 'student detail leaked hidden JUnit or teacher dependency source after grading' }
$report.checks['hidden_junit_not_leaked_graded'] = 'ok'

foreach ($entry in @(@{k='q-pass';v=$pass},@{k='q-partial';v=$partial},@{k='q-compile';v=$compile})) {
    $jobId = [string]$entry.v.job_id
    if ($jobId) {
        $task = Wait-Task $jobId
        if ($task.status -ne 'completed') { throw "judge task $($entry.k) did not complete" }
        if ($null -ne $task.judge_phase) { throw "terminal job must not expose its former phase" }
        Require-JudgePhaseEvidence $jobId 2
        $judgeJobs[$entry.k]=$task
    }
}
$report.checks['judge_jobs_terminal_persisted'] = 'ok'
$report.judge_timings = [ordered]@{}
foreach ($entry in $judgeJobs.GetEnumerator()) {
    $task = $entry.Value
    if ([double]$task.queue_ms -lt 0 -or [double]$task.execution_ms -lt 0) {
        throw "judge task $($entry.Key) did not report valid queue/execution timing"
    }
    $report.judge_timings[$entry.Key] = [ordered]@{
        queue_ms = [double]$task.queue_ms
        execution_ms = [double]$task.execution_ms
    }
}
$report.checks['judge_queue_execution_timing'] = 'ok'

$manual = Invoke-Api POST "/attempts/$attempt/grade" $adminCookie @{ grades = @{ 'q-partial' = @{ score=4; comment='manual correction' } } }
Require-Status $manual 200 'manual_override'
$afterManual = Invoke-Api GET "/attempts/$attempt" $adminCookie
if (-not $afterManual.Json.grading.'q-partial'.manual_override -or [double]$afterManual.Json.grading.'q-partial'.score -ne 4) { throw 'manual override was not persisted' }
$report.checks['manual_override_persisted'] = 'ok'

$regrade = Invoke-Api POST "/attempts/$attempt/regrade" $adminCookie @{}
Require-Status $regrade 200 'regrade_enqueue'
$regradeJobs = @($regrade.Json.jobs)
$regradeQuestions = @($regradeJobs | ForEach-Object { [string]$_.question_id } | Sort-Object)
if ($regradeJobs.Count -ne 2 -or ($regradeQuestions -join ',') -ne 'q-compile,q-pass') {
    throw "regrade returned unexpected judge task mapping: $($regrade.Text)"
}
$report.checks['regrade_returns_current_judge_task_ids'] = 'ok'
$report.regrade_jobs = $regradeJobs
$until=(Get-Date).ToUniversalTime().AddSeconds(150)
do {
    $afterRegrade = Invoke-Api GET "/attempts/$attempt" $adminCookie
    if ($afterRegrade.Status -eq 200 -and $afterRegrade.Json.status -eq 'graded' -and [int]$afterRegrade.Json.version -gt [int]$afterManual.Json.version) { break }
    Start-Sleep -Milliseconds 500
} while ((Get-Date).ToUniversalTime() -lt $until)
if ($afterRegrade.Status -ne 200 -or [int]$afterRegrade.Json.version -le [int]$afterManual.Json.version) { throw 'regrade generation/version did not advance' }
if (-not $afterRegrade.Json.grading.'q-partial'.manual_override -or [double]$afterRegrade.Json.grading.'q-partial'.score -ne 4) { throw 'manual override was lost on regrade' }
$report.checks['regrade_generation_preserved_override'] = 'ok'

$report.finished = (Get-Date).ToUniversalTime().ToString('o')
$report | ConvertTo-Json -Depth 40 | Set-Content -LiteralPath (Join-Path $outDir 'report.json')
Write-Output ($report | ConvertTo-Json -Depth 40)
