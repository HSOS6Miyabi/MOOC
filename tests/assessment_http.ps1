param(
    [string]$ServerRoot = 'http://127.0.0.1:18303',
    [string]$AllowedOrigin = 'http://localhost:5173',
    [string]$DatabaseUrl = $env:DATABASE_URL,
    [string]$WorkerExecutable = '',
    [switch]$SkipTimeoutWorker
)

$ErrorActionPreference = 'Stop'
$script:ServerRoot = $ServerRoot.TrimEnd('/')
$script:AllowedOrigin = $AllowedOrigin
$script:DatabaseUrl = $DatabaseUrl
$script:ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$script:WorkerExecutable = if ([string]::IsNullOrWhiteSpace($WorkerExecutable)) {
    if ($IsWindows) {
        Join-Path $script:ProjectRoot 'target\debug\smartcourse.exe'
    }
    else {
        Join-Path $script:ProjectRoot 'target/debug/smartcourse'
    }
}
else {
    $WorkerExecutable
}
$script:ApiRoot = "$($script:ServerRoot)/api/v1"
$script:HttpHandler = [System.Net.Http.HttpClientHandler]::new()
$script:HttpHandler.AllowAutoRedirect = $false
$script:HttpClient = [System.Net.Http.HttpClient]::new($script:HttpHandler)
$script:HttpClient.Timeout = [TimeSpan]::FromSeconds(15)
$script:TemporaryWorker = $null
$script:TemporaryWorkerId = ''

function Invoke-Api {
    param(
        [Parameter(Mandatory)][string]$Method,
        [Parameter(Mandatory)][string]$Path,
        [string]$Cookie,
        [string]$Origin,
        [AllowNull()][object]$Body
    )

    $uri = if ($Path.StartsWith('http')) { $Path } else { "$($script:ServerRoot)$Path" }
    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::new($Method),
        $uri
    )
    if ($Origin) {
        $null = $request.Headers.TryAddWithoutValidation('Origin', $Origin)
    }
    if ($Cookie) {
        $null = $request.Headers.TryAddWithoutValidation('Cookie', $Cookie)
    }
    if ($null -ne $Body) {
        $json = ConvertTo-Json -InputObject $Body -Depth 30 -Compress
        $request.Content = [System.Net.Http.StringContent]::new(
            $json,
            [System.Text.Encoding]::UTF8,
            'application/json'
        )
    }

    try {
        $response = $script:HttpClient.SendAsync($request).GetAwaiter().GetResult()
        $responseBody = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        $headers = @{}
        foreach ($header in $response.Headers) {
            $headers[$header.Key] = $header.Value -join ', '
        }
        foreach ($header in $response.Content.Headers) {
            $headers[$header.Key] = $header.Value -join ', '
        }
        $payload = $null
        if (-not [string]::IsNullOrWhiteSpace($responseBody)) {
            try {
                $payload = ConvertFrom-Json -InputObject $responseBody -AsHashtable -DateKind String
            }
            catch {
                $payload = $null
            }
        }
        return [pscustomobject]@{
            Status = [int]$response.StatusCode
            Headers = $headers
            Json = $payload
            Body = $responseBody
        }
    }
    finally {
        if ($null -ne $response) {
            $response.Dispose()
        }
        $request.Dispose()
    }
}

function Upload-TestAsset {
    param(
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][string]$Text,
        [Parameter(Mandatory)][string]$Cookie
    )

    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::Post,
        "$($script:ApiRoot)/assets"
    )
    $null = $request.Headers.TryAddWithoutValidation('Origin', $script:AllowedOrigin)
    $null = $request.Headers.TryAddWithoutValidation('Cookie', $Cookie)
    $multipart = [System.Net.Http.MultipartFormDataContent]::new()
    $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($Text)
    $file = [System.Net.Http.ByteArrayContent]::new($bytes)
    $multipart.Add($file, 'file', $Name)
    $request.Content = $multipart
    try {
        $response = $script:HttpClient.SendAsync($request).GetAwaiter().GetResult()
        try {
            $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            $payload = if ([string]::IsNullOrWhiteSpace($body)) { $null } else {
                ConvertFrom-Json -InputObject $body -AsHashtable -DateKind String
            }
            return [pscustomobject]@{
                Status = [int]$response.StatusCode
                Json = $payload
                Body = $body
            }
        }
        finally {
            $response.Dispose()
        }
    }
    finally {
        $request.Dispose()
        $multipart.Dispose()
    }
}

function Invoke-CodeZipImport {
    param(
        [Parameter(Mandatory)][string]$AttemptId,
        [Parameter(Mandatory)][string]$QuestionId,
        [Parameter(Mandatory)][string]$EntryName,
        [Parameter(Mandatory)][string]$Source,
        [Parameter(Mandatory)][string]$Cookie
    )

    Add-Type -AssemblyName System.IO.Compression
    $stream = [System.IO.MemoryStream]::new()
    try {
        $archive = [System.IO.Compression.ZipArchive]::new(
            $stream,
            [System.IO.Compression.ZipArchiveMode]::Create,
            $true
        )
        try {
            $entry = $archive.CreateEntry($EntryName)
            $writer = [System.IO.StreamWriter]::new(
                $entry.Open(),
                [System.Text.UTF8Encoding]::new($false)
            )
            try { $writer.Write($Source) }
            finally { $writer.Dispose() }
        }
        finally { $archive.Dispose() }

        $request = [System.Net.Http.HttpRequestMessage]::new(
            [System.Net.Http.HttpMethod]::Post,
            "$($script:ApiRoot)/attempts/$AttemptId/import-code?question_id=$([Uri]::EscapeDataString($QuestionId))"
        )
        $null = $request.Headers.TryAddWithoutValidation('Origin', $script:AllowedOrigin)
        $null = $request.Headers.TryAddWithoutValidation('Cookie', $Cookie)
        $multipart = [System.Net.Http.MultipartFormDataContent]::new()
        $file = [System.Net.Http.ByteArrayContent]::new($stream.ToArray())
        $multipart.Add($file, 'file', 'sources.zip')
        $request.Content = $multipart
        try {
            $response = $script:HttpClient.SendAsync($request).GetAwaiter().GetResult()
            try {
                $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
                return [pscustomobject]@{
                    Status = [int]$response.StatusCode
                    Body = $body
                }
            }
            finally { $response.Dispose() }
        }
        finally {
            $request.Dispose()
            $multipart.Dispose()
        }
    }
    finally { $stream.Dispose() }
}

function Assert-Status {
    param([pscustomobject]$Response, [int]$Expected, [string]$Label)
    if ($Response.Status -ne $Expected) {
        throw "$Label expected HTTP $Expected, received $($Response.Status): $($Response.Body)"
    }
    Write-Output "PASS $Label (HTTP $Expected)"
}

function Assert-True {
    param([bool]$Condition, [string]$Label)
    if (-not $Condition) {
        throw "FAILED $Label"
    }
    Write-Output "PASS $Label"
}

function Read-SseEvent {
    param(
        [Parameter(Mandatory)][System.IO.StreamReader]$Reader,
        [int]$TimeoutSeconds = 8
    )
    $source = [System.Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds($TimeoutSeconds))
    try {
        $eventName = ''
        $data = ''
        while ($true) {
            $line = $Reader.ReadLineAsync($source.Token).AsTask().GetAwaiter().GetResult()
            if ($null -eq $line) { break }
            if ($line.Length -eq 0) {
                if ($eventName -or $data) { break }
                continue
            }
            if ($line.StartsWith('event:')) { $eventName = $line.Substring(6).Trim(); continue }
            if ($line.StartsWith('data:')) { $data = $line.Substring(5).Trim(); continue }
        }
        return [pscustomobject]@{ Event = $eventName; Data = $data }
    }
    finally {
        $source.Dispose()
    }
}

function Invoke-DbSql {
    param([Parameter(Mandatory)][string]$Sql)
    $psql = Get-Command psql -ErrorAction SilentlyContinue
    if ($psql -and -not [string]::IsNullOrWhiteSpace($script:DatabaseUrl)) {
        $output = $Sql | & $psql.Source $script:DatabaseUrl -v ON_ERROR_STOP=1 -A -t -q
    }
    elseif ($IsWindows -and (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
        $output = $Sql | & wsl.exe -d Ubuntu2 -- docker exec -i smartcourse-postgres psql -U smartcourse -d smartcourse -v ON_ERROR_STOP=1 -A -t -q
    }
    else {
        $output = $Sql | & docker exec -i smartcourse-postgres psql -U smartcourse -d smartcourse -v ON_ERROR_STOP=1 -A -t -q
    }
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "PostgreSQL command failed with exit code $exitCode."
    }
    return (($output -join [Environment]::NewLine).Trim())
}

function New-SingleQuestion {
    param(
        [string]$Id,
        [string]$Prompt,
        [string]$Answer,
        [double]$Points = 1
    )
    return @{
        id = $Id
        type = 'single'
        prompt = $Prompt
        points = $Points
        options = @(
            @{ id = "$Id-correct"; text = 'Correct choice' },
            @{ id = "$Id-wrong"; text = 'Other choice' }
        )
        answer = $Answer
    }
}

function New-AssessmentBody {
    param(
        [string]$Title,
        [string]$Mode,
        [hashtable]$Config,
        [object[]]$Questions,
        [bool]$Published = $true
    )
    return @{
        title = $Title
        mode = $Mode
        config = $Config
        questions = @($Questions)
        published = $Published
    }
}

function Ensure-TestWorker {
    param([Parameter(Mandatory)][string]$TestAttemptId)

    $activeWorkers = [int](Invoke-DbSql -Sql "SELECT count(*) FROM worker_capabilities WHERE updated_at > now()-interval '8 seconds';")
    if ($activeWorkers -gt 0) {
        Write-Output 'Using the already active assessment worker.'
        return
    }
    $otherExpired = [int](Invoke-DbSql -Sql "SELECT count(*) FROM attempts WHERE status='working' AND deadline<=now() AND id<>'$TestAttemptId';")
    if ($otherExpired -gt 0) {
        throw 'An unrelated expired attempt exists; refusing to start a worker that would modify it.'
    }
    $pendingMediaJobs = [int](Invoke-DbSql -Sql "SELECT count(*) FROM jobs WHERE kind IN ('document','video','probe') AND status='queued' AND available_at<=now();")
    if ($pendingMediaJobs -gt 0) {
        throw 'Pending media jobs exist; refusing to start a worker that could claim them.'
    }
    if ([string]::IsNullOrWhiteSpace($script:DatabaseUrl)) {
        throw 'Set DATABASE_URL or pass -DatabaseUrl so the timeout test can start its worker.'
    }
    if (-not (Test-Path -LiteralPath $script:WorkerExecutable -PathType Leaf)) {
        throw "Worker executable was not found: $($script:WorkerExecutable)"
    }

    $previousDatabaseUrl = [Environment]::GetEnvironmentVariable('DATABASE_URL', 'Process')
    try {
        $env:DATABASE_URL = $script:DatabaseUrl
        $parameters = @{
            FilePath = $script:WorkerExecutable
            ArgumentList = @('worker')
            WorkingDirectory = $script:ProjectRoot
            PassThru = $true
        }
        if ($IsWindows) {
            $parameters.WindowStyle = 'Hidden'
        }
        $script:TemporaryWorker = Start-Process @parameters
    }
    finally {
        if ($null -eq $previousDatabaseUrl) {
            Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
        }
        else {
            $env:DATABASE_URL = $previousDatabaseUrl
        }
    }

    for ($attempt = 0; $attempt -lt 15; $attempt++) {
        if ($null -eq (Get-Process -Id $script:TemporaryWorker.Id -ErrorAction SilentlyContinue)) {
            throw 'Temporary assessment worker exited before publishing its capability record.'
        }
        $workerId = Invoke-DbSql -Sql "SELECT id FROM worker_capabilities WHERE updated_at > now()-interval '8 seconds' ORDER BY updated_at DESC LIMIT 1;"
        if (-not [string]::IsNullOrWhiteSpace($workerId)) {
            $script:TemporaryWorkerId = $workerId
            Write-Output 'Started a hidden temporary worker for automatic submission.'
            return
        }
        Start-Sleep -Seconds 1
    }
    throw 'Temporary assessment worker did not publish its capability record in time.'
}

$suffix = [guid]::NewGuid().ToString('N')
$teacherId = [guid]::NewGuid().ToString()
$studentAId = [guid]::NewGuid().ToString()
$studentBId = [guid]::NewGuid().ToString()
$outsideStudentId = [guid]::NewGuid().ToString()
$otherTeacherId = [guid]::NewGuid().ToString()
$classAId = [guid]::NewGuid().ToString()
$classBId = [guid]::NewGuid().ToString()
$teacherName = "it-assessment-teacher-$suffix"
$studentAName = "it-assessment-student-a-$suffix"
$studentBName = "it-assessment-student-b-$suffix"
$outsideStudentName = "it-assessment-outside-$suffix"
$otherTeacherName = "it-assessment-other-teacher-$suffix"
$teacherSession = "it-assessment-session-teacher-$suffix"
$studentASession = "it-assessment-session-student-a-$suffix"
$studentAAltSession = "it-assessment-session-student-a-alt-$suffix"
$studentBSession = "it-assessment-session-student-b-$suffix"
$studentBAltSession = "it-assessment-session-student-b-alt-$suffix"
$outsideSession = "it-assessment-session-outside-$suffix"
$otherTeacherSession = "it-assessment-session-other-teacher-$suffix"
$userIds = @($teacherId, $studentAId, $studentBId, $outsideStudentId, $otherTeacherId)
$classIds = @($classAId, $classBId)
$seeded = $false

try {
    $expiredBeforeTest = [int](Invoke-DbSql -Sql "SELECT count(*) FROM attempts WHERE status='working' AND deadline<=now();")
    Assert-True ($expiredBeforeTest -eq 0) 'database has no pre-existing expired attempts before worker startup'

    $setupSql = @"
BEGIN;
INSERT INTO users(id,username,display_name,platform_role) VALUES
('$teacherId','$teacherName','Assessment Integration Teacher','teacher'),
('$studentAId','$studentAName','Assessment Student A','student'),
('$studentBId','$studentBName','Assessment Student B','student'),
('$outsideStudentId','$outsideStudentName','Assessment Outside Student','student'),
('$otherTeacherId','$otherTeacherName','Assessment Other Teacher','teacher');
INSERT INTO sessions(token,user_id,expires_at) VALUES
('$teacherSession','$teacherId',now()+interval '4 hours'),
('$studentASession','$studentAId',now()+interval '4 hours'),
('$studentAAltSession','$studentAId',now()+interval '4 hours'),
('$studentBSession','$studentBId',now()+interval '4 hours'),
('$studentBAltSession','$studentBId',now()+interval '4 hours'),
('$outsideSession','$outsideStudentId',now()+interval '4 hours'),
('$otherTeacherSession','$otherTeacherId',now()+interval '4 hours');
INSERT INTO classes(id,owner_id,name,description) VALUES
('$classAId','$teacherId','Assessment Test Class A $suffix','Temporary assessment integration fixture'),
('$classBId','$otherTeacherId','Assessment Test Class B $suffix','Temporary assessment integration fixture');
INSERT INTO members(class_id,user_id,role,status) VALUES
('$classAId','$teacherId','teacher','active'),
('$classAId','$studentAId','student','active'),
('$classAId','$studentBId','student','active'),
('$classBId','$otherTeacherId','teacher','active'),
('$classBId','$outsideStudentId','student','active');
COMMIT;
"@
    Invoke-DbSql -Sql $setupSql | Out-Null
    $seeded = $true

    $teacherCookie = "smartcourse_session=$teacherSession"
    $studentACookie = "smartcourse_session=$studentASession"
    $studentAAltCookie = "smartcourse_session=$studentAAltSession"
    $studentBCookie = "smartcourse_session=$studentBSession"
    $studentBAltCookie = "smartcourse_session=$studentBAltSession"
    $outsideCookie = "smartcourse_session=$outsideSession"
    $otherTeacherCookie = "smartcourse_session=$otherTeacherSession"

    $health = Invoke-Api -Method GET -Path '/api/v1/health'
    Assert-Status $health 200 'assessment service health'

    $defaultHomeworkCloseTime = [DateTimeOffset]::UtcNow.AddHours(3)
    $defaultHomeworkConfig = @{
        closes_at = $defaultHomeworkCloseTime.ToString('O')
        max_attempts = 100
        single_session = $false
    }
    $defaultHomeworkBody = New-AssessmentBody -Title 'Default deadline homework' -Mode 'homework' -Config $defaultHomeworkConfig -Questions @(
        (New-SingleQuestion -Id 'default-homework-choice' -Prompt 'Default deadline policy' -Answer 'default-homework-choice-correct')
    )
    $defaultHomeworkCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $defaultHomeworkBody
    Assert-Status $defaultHomeworkCreate 200 'teacher creates homework without a per-attempt duration'
    $defaultHomeworkId = [string]$defaultHomeworkCreate.Json.id
    $defaultHomeworkStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$defaultHomeworkId/start" -Cookie $studentACookie -Origin $AllowedOrigin
    Assert-Status $defaultHomeworkStart 200 'student starts homework that uses the assessment deadline'
    $defaultHomeworkDeadline = [DateTimeOffset]::Parse([string]$defaultHomeworkStart.Json.deadline)
    Assert-True ([Math]::Abs(($defaultHomeworkDeadline - $defaultHomeworkCloseTime).TotalSeconds) -lt 2) 'homework without a per-attempt duration inherits the configured assessment deadline'
    $defaultHomeworkSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$($defaultHomeworkStart.Json.attempt_id)/submit" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{
        version = 0
        answers = @{ 'default-homework-choice' = 'default-homework-choice-correct' }
    }
    Assert-Status $defaultHomeworkSubmit 200 'student can submit the deadline-based homework attempt'

    $bankQuestion = New-SingleQuestion -Id 'bank-question' -Prompt 'Bank original prompt' -Answer 'bank-question-correct' -Points 2
    $bankQuestion['difficulty'] = 'hard'
    $bankQuestion['topics'] = @('Java', 'branching')
    $bankCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/questions" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $bankQuestion
    Assert-Status $bankCreate 200 'teacher creates a question-bank entry'
    $bankQuestionId = [string]$bankCreate.Json.spec.id
    Assert-True (-not [string]::IsNullOrWhiteSpace($bankQuestionId)) 'question-bank entry receives an identifier'
    $bankList = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/questions" -Cookie $teacherCookie
    Assert-Status $bankList 200 'teacher lists question-bank entries'
    Assert-True (@($bankList.Json.items | Where-Object { $_.id -eq $bankQuestionId }).Count -eq 1) 'created question appears in the question bank'
    $bankFiltered = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/questions?type=single&difficulty=hard&topic=Java" -Cookie $teacherCookie
    Assert-Status $bankFiltered 200 'teacher filters question bank by type, difficulty, and topic'
    Assert-True (@($bankFiltered.Json.items | Where-Object { $_.id -eq $bankQuestionId }).Count -eq 1) 'matching question remains visible after classification filters'
    $bankWrongDifficulty = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/questions?difficulty=easy" -Cookie $teacherCookie
    Assert-Status $bankWrongDifficulty 200 'teacher can apply a different difficulty filter'
    Assert-True (@($bankWrongDifficulty.Json.items | Where-Object { $_.id -eq $bankQuestionId }).Count -eq 0) 'difficulty filter excludes nonmatching question'
    $studentBank = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/questions" -Cookie $studentACookie
    Assert-Status $studentBank 403 'student cannot read the teacher question bank'
    $studentBankCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/questions" -Cookie $studentACookie -Origin $AllowedOrigin -Body $bankQuestion
    Assert-Status $studentBankCreate 403 'student cannot create a question-bank entry'
    $bankQuestion.prompt = 'Bank updated prompt'
    $bankUpdate = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/questions/$bankQuestionId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $bankQuestion
    Assert-Status $bankUpdate 200 'teacher updates a question-bank entry'
    $bankAfterUpdate = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/questions" -Cookie $teacherCookie
    Assert-True ((@($bankAfterUpdate.Json.items | Where-Object { $_.id -eq $bankQuestionId })[0].spec.prompt) -eq 'Bank updated prompt') 'question-bank update is persisted'
    $bankDelete = Invoke-Api -Method DELETE -Path "/api/v1/classes/$classAId/questions/$bankQuestionId" -Cookie $teacherCookie -Origin $AllowedOrigin
    Assert-Status $bankDelete 200 'teacher deletes a question-bank entry'
    $bankAfterDelete = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/questions" -Cookie $teacherCookie
    Assert-True (@($bankAfterDelete.Json.items | Where-Object { $_.id -eq $bankQuestionId }).Count -eq 0) 'deleted question is absent from the bank'

    $draftConfig = @{ duration_minutes = 10; max_attempts = 2; single_session = $false }
    $draftQuestion = New-SingleQuestion -Id 'draft-question' -Prompt 'Draft question' -Answer 'draft-question-correct' -Points 1
    $draftBody = New-AssessmentBody -Title 'Assessment CRUD draft' -Mode 'homework' -Config $draftConfig -Questions @($draftQuestion) -Published $false
    $draftCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $draftBody
    Assert-Status $draftCreate 200 'teacher creates a draft homework assessment'
    $draftId = [string]$draftCreate.Json.id
    $teacherDraft = Invoke-Api -Method GET -Path "/api/v1/assessments/$draftId" -Cookie $teacherCookie
    Assert-Status $teacherDraft 200 'teacher reads draft assessment details'
    Assert-True ($teacherDraft.Json.questions[0].answer -eq 'draft-question-correct') 'teacher can read the draft answer key'
    $studentDraftList = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/assessments" -Cookie $studentACookie
    Assert-Status $studentDraftList 200 'student lists class assessments'
    Assert-True (@($studentDraftList.Json.items | Where-Object { $_.id -eq $draftId }).Count -eq 0) 'student list omits unpublished assessments'
    $studentDraftDetail = Invoke-Api -Method GET -Path "/api/v1/assessments/$draftId" -Cookie $studentACookie
    Assert-Status $studentDraftDetail 403 'student cannot read an unpublished assessment'
    $outsideDraftList = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/assessments" -Cookie $otherTeacherCookie
    Assert-Status $outsideDraftList 403 'teacher from another class cannot read assessments'

    $draftUpdateBody = $teacherDraft.Json
    $draftUpdateBody['title'] = 'Assessment CRUD updated'
    $draftUpdateBody['published'] = $true
    $draftUpdateBody['deleted'] = $false
    $draftUpdate = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$draftId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $draftUpdateBody
    Assert-Status $draftUpdate 200 'teacher updates a full assessment object with deleted false and publishes it'
    $studentPublishedDraft = Invoke-Api -Method GET -Path "/api/v1/assessments/$draftId" -Cookie $studentACookie
    Assert-Status $studentPublishedDraft 200 'student can read a published assessment shell'
    Assert-True (@($studentPublishedDraft.Json.questions).Count -eq 0 -and $studentPublishedDraft.Json.question_count -eq 1) 'published assessment detail hides the question body from students'
    Assert-True (-not ($studentPublishedDraft.Json.Keys -contains 'answers')) 'published assessment detail does not contain an answer field'
    $updatedDraft = Invoke-Api -Method GET -Path "/api/v1/assessments/$draftId" -Cookie $teacherCookie
    Assert-Status $updatedDraft 200 'teacher rereads the updated full assessment'
    Assert-True ($updatedDraft.Json.title -eq 'Assessment CRUD updated' -and $updatedDraft.Json.published -eq $true -and $updatedDraft.Json.deleted -eq $false) 'full assessment update persists title, publication, and active state'
    $draftDelete = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$draftId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ deleted = $true }
    Assert-Status $draftDelete 200 'teacher soft-deletes an assessment'
    $deletedFlag = Invoke-DbSql -Sql "SELECT deleted FROM assessments WHERE id='$draftId';"
    Assert-True ($deletedFlag -eq 't') 'soft-delete state is persisted'
    $deletedTeacherList = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie
    Assert-True (@($deletedTeacherList.Json.items | Where-Object { $_.id -eq $draftId }).Count -eq 0) 'soft-deleted assessment is hidden from the teacher list'
    $deletedStudentDetail = Invoke-Api -Method GET -Path "/api/v1/assessments/$draftId" -Cookie $studentACookie
    Assert-Status $deletedStudentDetail 404 'student cannot read a soft-deleted assessment'
    $deletedDraftDetail = Invoke-Api -Method GET -Path "/api/v1/assessments/$draftId" -Cookie $teacherCookie
    Assert-Status $deletedDraftDetail 200 'teacher can read a soft-deleted assessment for restoration'
    $draftRestore = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$draftId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ deleted = $false }
    Assert-Status $draftRestore 200 'teacher restores a soft-deleted assessment'
    $restoredFlag = Invoke-DbSql -Sql "SELECT deleted FROM assessments WHERE id='$draftId';"
    Assert-True ($restoredFlag -eq 'f') 'restore clears the soft-delete state'

    $labQuestion = New-SingleQuestion -Id 'lab-question' -Prompt 'Lab classification question' -Answer 'lab-question-correct' -Points 1
    $labBody = New-AssessmentBody -Title 'Published laboratory activity' -Mode 'lab' -Config @{ duration_minutes = 30; max_attempts = 2; single_session = $false } -Questions @($labQuestion)
    $labCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $labBody
    Assert-Status $labCreate 200 'teacher creates a published laboratory assessment'
    $labId = [string]$labCreate.Json.id
    $labStudentDetail = Invoke-Api -Method GET -Path "/api/v1/assessments/$labId" -Cookie $studentACookie
    Assert-Status $labStudentDetail 200 'student can open a published laboratory activity'

    $normalClose = [DateTimeOffset]::UtcNow.AddMinutes(-1).ToString('O')
    $lateUntil = [DateTimeOffset]::UtcNow.AddMinutes(30).ToString('O')
    $lateBody = New-AssessmentBody -Title 'Late submission activity' -Mode 'homework' -Config @{ duration_minutes = 20; max_attempts = 1; closes_at = $normalClose; allow_late = $true; late_until = $lateUntil; single_session = $false } -Questions @((New-SingleQuestion -Id 'late-q' -Prompt 'Late question' -Answer 'late-q-correct'))
    $lateCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $lateBody
    Assert-Status $lateCreate 200 'teacher creates an activity with a late-submission window'
    $lateId = [string]$lateCreate.Json.id
    $lateStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$lateId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
    Assert-Status $lateStart 200 'student can start after the normal deadline while the late window is open'
    Assert-True ($lateStart.Json.late -eq $true) 'late start is marked as late'
    $lateAttemptId = [string]$lateStart.Json.attempt_id
    $lateAttempt = Invoke-Api -Method GET -Path "/api/v1/attempts/$lateAttemptId" -Cookie $studentBCookie
    Assert-Status $lateAttempt 200 'student can read a late attempt'
    Assert-True ($lateAttempt.Json.late -eq $true) 'working attempt reports the late state'
    $lateSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$lateAttemptId/submit" -Cookie $studentBCookie -Origin $AllowedOrigin -Body @{ version = 0; answers = @{ 'late-q' = 'late-q-correct' } }
    Assert-Status $lateSubmit 200 'student submits inside the late window'
    $lateAttempts = Invoke-Api -Method GET -Path "/api/v1/assessments/$lateId/attempts" -Cookie $teacherCookie
    Assert-Status $lateAttempts 200 'teacher lists attempts for the late-submission activity'
    Assert-True ((@($lateAttempts.Json.items | Where-Object { $_.id -eq $lateAttemptId })[0].late) -eq $true) 'teacher attempt list identifies the late submission'
    $invalidLate = New-AssessmentBody -Title 'Invalid late window' -Mode 'homework' -Config @{ duration_minutes = 20; closes_at = $normalClose; allow_late = $true; late_until = [DateTimeOffset]::UtcNow.AddMinutes(-2).ToString('O') } -Questions @((New-SingleQuestion -Id 'invalid-late-q' -Prompt 'Invalid late question' -Answer 'invalid-late-q-correct'))
    $invalidLateCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $invalidLate
    Assert-Status $invalidLateCreate 400 'late-submission deadline must be later than the normal deadline'

    $opensAt = [DateTimeOffset]::UtcNow.AddMinutes(10).ToString('O')
    $windowExamBody = New-AssessmentBody -Title 'Future opening assessment' -Mode 'homework' -Config @{ duration_minutes = 60; max_attempts = 1; opens_at = $opensAt } -Questions @((New-SingleQuestion -Id 'future-q' -Prompt 'Future question' -Answer 'future-q-correct'))
    $windowExamCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $windowExamBody
    Assert-Status $windowExamCreate 200 'teacher creates an assessment with a future opening time'
    $windowExamId = [string]$windowExamCreate.Json.id
    $earlyStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$windowExamId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
    Assert-Status $earlyStart 400 'student cannot start before the assessment opens'
    $closedAt = [DateTimeOffset]::UtcNow.AddMinutes(-1).ToString('O')
    $closedExamBody = New-AssessmentBody -Title 'Closed assessment' -Mode 'homework' -Config @{ duration_minutes = 60; max_attempts = 1; closes_at = $closedAt } -Questions @((New-SingleQuestion -Id 'closed-q' -Prompt 'Closed question' -Answer 'closed-q-correct'))
    $closedExamCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $closedExamBody
    Assert-Status $closedExamCreate 200 'teacher creates an assessment with a past closing time'
    $closedExamId = [string]$closedExamCreate.Json.id
    $closedStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$closedExamId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
    Assert-Status $closedStart 400 'student cannot start after the assessment closes'

    $snapshotConfig = @{
        duration_minutes = 20
        max_attempts = 1
        single_session = $true
        shuffle_questions = $true
        shuffle_options = $true
        random_count = 2
        opens_at = [DateTimeOffset]::UtcNow.AddMinutes(-1).ToString('O')
        closes_at = [DateTimeOffset]::UtcNow.AddHours(2).ToString('O')
        answer_release_at = [DateTimeOffset]::UtcNow.AddHours(3).ToString('O')
        release_scores = $false
    }
    $snapshotQuestions = @(
        (New-SingleQuestion -Id 'snapshot-q1' -Prompt 'Snapshot question one' -Answer 'snapshot-q1-correct' -Points 2),
        (New-SingleQuestion -Id 'snapshot-q2' -Prompt 'Snapshot question two' -Answer 'snapshot-q2-correct' -Points 2),
        (New-SingleQuestion -Id 'snapshot-q3' -Prompt 'Snapshot question three' -Answer 'snapshot-q3-correct' -Points 2)
    )
    $snapshotBody = New-AssessmentBody -Title 'Random snapshot examination' -Mode 'exam' -Config $snapshotConfig -Questions $snapshotQuestions
    $snapshotCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $snapshotBody
    Assert-Status $snapshotCreate 200 'teacher creates a randomized examination'
    $snapshotId = [string]$snapshotCreate.Json.id
    $studentAssessmentList = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/assessments" -Cookie $studentACookie
    Assert-Status $studentAssessmentList 200 'student lists published assessments'
    Assert-True (@($studentAssessmentList.Json.items | Where-Object { $_.id -eq $snapshotId }).Count -eq 1) 'published assessment appears in the student list'
    $studentAssessmentDetail = Invoke-Api -Method GET -Path "/api/v1/assessments/$snapshotId" -Cookie $studentACookie
    Assert-Status $studentAssessmentDetail 200 'student reads the published examination shell'
    Assert-True (@($studentAssessmentDetail.Json.questions).Count -eq 0) 'student examination shell contains no questions'

    $startBefore = [DateTimeOffset]::UtcNow
    $snapshotStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$snapshotId/start" -Cookie $studentACookie -Origin $AllowedOrigin
    Assert-Status $snapshotStart 200 'student starts the examination'
    Assert-True ($snapshotStart.Json.resumed -eq $false) 'first start creates a new attempt'
    $snapshotAttemptId = [string]$snapshotStart.Json.attempt_id
    $snapshotDeadline = [DateTimeOffset]::Parse([string]$snapshotStart.Json.deadline)
    Assert-True ($snapshotDeadline -gt [DateTimeOffset]::UtcNow.AddMinutes(19) -and $snapshotDeadline -le $startBefore.AddMinutes(20).AddSeconds(5)) 'attempt deadline reflects configured duration'
    $snapshotResume = Invoke-Api -Method POST -Path "/api/v1/assessments/$snapshotId/start" -Cookie $studentACookie -Origin $AllowedOrigin
    Assert-Status $snapshotResume 200 'student resumes an existing attempt in the same session'
    Assert-True ($snapshotResume.Json.deadline -eq $snapshotStart.Json.deadline) 'resuming preserves the original deadline'
    Assert-True ($snapshotResume.Json.resumed -eq $true -and $snapshotResume.Json.attempt_id -eq $snapshotAttemptId) 'resume keeps the same attempt and snapshot'
    $otherSessionStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$snapshotId/start" -Cookie $studentAAltCookie -Origin $AllowedOrigin
    Assert-Status $otherSessionStart 409 'single-session examination rejects a second login session'
    $startConflictEvents = [int](Invoke-DbSql -Sql "SELECT count(*) FROM exam_events WHERE attempt_id='$snapshotAttemptId' AND kind='device_conflict' AND details->>'source'='assessment_start';")
    Assert-True ($startConflictEvents -eq 1) 'second login session conflict is recorded on the server'
    $studentSessionReset = Invoke-Api -Method POST -Path "/api/v1/attempts/$snapshotAttemptId/reset-session" -Cookie $studentAAltCookie -Origin $AllowedOrigin
    Assert-Status $studentSessionReset 403 'student cannot reset an attempt session'
    $teacherSessionReset = Invoke-Api -Method POST -Path "/api/v1/attempts/$snapshotAttemptId/reset-session" -Cookie $teacherCookie -Origin $AllowedOrigin
    Assert-Status $teacherSessionReset 200 'teacher can reset an attempt session'
    $snapshotSessionTakeover = Invoke-Api -Method POST -Path "/api/v1/assessments/$snapshotId/start" -Cookie $studentAAltCookie -Origin $AllowedOrigin
    Assert-Status $snapshotSessionTakeover 200 'student can resume after teacher resets the attempt session'
    Assert-True ($snapshotSessionTakeover.Json.deadline -eq $snapshotStart.Json.deadline) 'resuming preserves the original deadline'
    Assert-True ($snapshotSessionTakeover.Json.resumed -eq $true -and $snapshotSessionTakeover.Json.attempt_id -eq $snapshotAttemptId) 'session reset preserves the existing attempt'
    $snapshotOldSessionDetail = Invoke-Api -Method GET -Path "/api/v1/attempts/$snapshotAttemptId" -Cookie $studentACookie
    Assert-Status $snapshotOldSessionDetail 409 'previous session loses edit access after session reset'
    $accessConflictEvents = [int](Invoke-DbSql -Sql "SELECT count(*) FROM exam_events WHERE attempt_id='$snapshotAttemptId' AND kind='device_conflict' AND details->>'source'='attempt_access';")
    Assert-True ($accessConflictEvents -eq 1) 'stale session access conflict is recorded on the server'
    $staleSessionSave = Invoke-Api -Method PATCH -Path "/api/v1/attempts/$snapshotAttemptId/answers" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{ version = 0; answers = @{} }
    Assert-Status $staleSessionSave 409 'revoked login cannot save after a teacher resets the session'
    $staleSessionSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$snapshotAttemptId/submit" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{ version = 0; answers = @{} }
    Assert-Status $staleSessionSubmit 409 'revoked login cannot submit after a teacher resets the session'
    $snapshotCookie = $studentAAltCookie

    $snapshotDetail1 = Invoke-Api -Method GET -Path "/api/v1/attempts/$snapshotAttemptId" -Cookie $snapshotCookie
    Assert-Status $snapshotDetail1 200 'student reads their working attempt'
    Assert-True (@($snapshotDetail1.Json.questions).Count -eq 2) 'random-count selects a fixed subset of questions'
    $snapshotQuestionsJson = ConvertTo-Json -InputObject @($snapshotDetail1.Json.questions) -Depth 30 -Compress
    $snapshotIds = @($snapshotDetail1.Json.questions | ForEach-Object { [string]$_.id })
    Assert-True (@($snapshotIds | Where-Object { $_ -in @('snapshot-q1','snapshot-q2','snapshot-q3') }).Count -eq 2) 'attempt snapshot contains questions from the original examination'
    foreach ($question in $snapshotDetail1.Json.questions) {
        Assert-True (-not ($question.Keys -contains 'answer')) "student attempt hides answer key for $($question.id)"
    }
    $unsafeConfig = $snapshotConfig.Clone()
    $unsafeConfig.restrict_browser = $false
    $unsafeBody = New-AssessmentBody -Title 'Random snapshot examination' -Mode 'exam' -Config $unsafeConfig -Questions $snapshotQuestions
    $unsafeUpdate = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$snapshotId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $unsafeBody
    Assert-Status $unsafeUpdate 400 'teacher cannot remove browser restrictions during an active exam attempt'
    $unpublishedBody = $snapshotBody.Clone()
    $unpublishedBody.published = $false
    $unpublishedUpdate = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$snapshotId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $unpublishedBody
    Assert-Status $unpublishedUpdate 400 'teacher cannot unpublish an examination during an active attempt'

    $snapshotUpdatedConfig = $snapshotConfig.Clone()
    $snapshotUpdatedConfig.random_count = 1
    $snapshotUpdatedConfig.release_scores = $true
    $snapshotUpdatedConfig.answer_release_at = [DateTimeOffset]::UtcNow.AddMinutes(-1).ToString('O')
    $replacementQuestion = New-SingleQuestion -Id 'replacement-question' -Prompt 'Updated question after attempt start' -Answer 'replacement-question-correct' -Points 1
    $snapshotUpdatedBody = New-AssessmentBody -Title 'Updated examination revision' -Mode 'exam' -Config $snapshotUpdatedConfig -Questions @($replacementQuestion)
    $snapshotUpdate = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$snapshotId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $snapshotUpdatedBody
    Assert-Status $snapshotUpdate 200 'teacher updates an examination while an attempt is active'
    $snapshotDetail2 = Invoke-Api -Method GET -Path "/api/v1/attempts/$snapshotAttemptId" -Cookie $snapshotCookie
    Assert-Status $snapshotDetail2 200 'student rereads the attempt after an examination revision'
    $snapshotQuestionsJson2 = ConvertTo-Json -InputObject @($snapshotDetail2.Json.questions) -Depth 30 -Compress
    Assert-True ($snapshotQuestionsJson -eq $snapshotQuestionsJson2) 'attempt question and option order remains fixed after refresh and examination edits'
    Assert-True (@($snapshotDetail2.Json.questions | Where-Object { $_.id -eq 'replacement-question' }).Count -eq 0) 'active attempt remains isolated from later examination revisions'

    $snapshotCorrect = @{
        'snapshot-q1' = 'snapshot-q1-correct'
        'snapshot-q2' = 'snapshot-q2-correct'
        'snapshot-q3' = 'snapshot-q3-correct'
    }
    $snapshotAnswers = @{}
    foreach ($question in $snapshotDetail1.Json.questions) {
        $snapshotAnswers[[string]$question.id] = $snapshotCorrect[[string]$question.id]
    }
    $snapshotSave1 = Invoke-Api -Method PATCH -Path "/api/v1/attempts/$snapshotAttemptId/answers" -Cookie $snapshotCookie -Origin $AllowedOrigin -Body @{ version = 0; answers = $snapshotAnswers }
    Assert-Status $snapshotSave1 200 'student saves answers with the current version'
    Assert-True ($snapshotSave1.Json.version -eq 1) 'successful answer save increments the version'
    $snapshotStaleSave = Invoke-Api -Method PATCH -Path "/api/v1/attempts/$snapshotAttemptId/answers" -Cookie $snapshotCookie -Origin $AllowedOrigin -Body @{ version = 0; answers = $snapshotAnswers }
    Assert-Status $snapshotStaleSave 409 'stale answer version is rejected'
    $snapshotSave2 = Invoke-Api -Method PATCH -Path "/api/v1/attempts/$snapshotAttemptId/answers" -Cookie $snapshotCookie -Origin $AllowedOrigin -Body @{ version = 1; answers = $snapshotAnswers }
    Assert-Status $snapshotSave2 200 'student saves answers after refreshing the version'
    $snapshotSubmitBody = @{ version = 2; answers = $snapshotAnswers }
    $snapshotSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$snapshotAttemptId/submit" -Cookie $snapshotCookie -Origin $AllowedOrigin -Body $snapshotSubmitBody
    Assert-Status $snapshotSubmit 200 'student submits an examination attempt'
    $embargoedAttempt = Invoke-Api -Method GET -Path "/api/v1/attempts/$snapshotAttemptId" -Cookie $snapshotCookie
    Assert-Status $embargoedAttempt 200 'submitted examination status remains accessible'
    Assert-True ($null -eq $embargoedAttempt.Json.score -and @($embargoedAttempt.Json.questions).Count -eq 0 -and @($embargoedAttempt.Json.answers.Keys).Count -eq 0) 'early answer and score release settings cannot disclose examination data while the exam remains open'
    $embargoedList = Invoke-Api -Method GET -Path "/api/v1/assessments/$snapshotId/attempts" -Cookie $snapshotCookie
    Assert-True ($null -eq $embargoedList.Json.items[0].score) 'attempt history also withholds examination scores until closing'
    $snapshotDbBeforeDuplicate = Invoke-DbSql -Sql "SELECT status||'|'||version::text||'|'||grading_revision::text||'|'||submitted_at::text FROM attempts WHERE id='$snapshotAttemptId';"
    Assert-True ($snapshotDbBeforeDuplicate.StartsWith('graded|')) 'objective answers are automatically graded after submission'
    $duplicateSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$snapshotAttemptId/submit" -Cookie $snapshotCookie -Origin $AllowedOrigin -Body @{}
    Assert-Status $duplicateSubmit 200 'repeated submission is idempotent'
    $snapshotDbAfterDuplicate = Invoke-DbSql -Sql "SELECT status||'|'||version::text||'|'||grading_revision::text||'|'||submitted_at::text FROM attempts WHERE id='$snapshotAttemptId';"
    Assert-True ($snapshotDbAfterDuplicate -eq $snapshotDbBeforeDuplicate) 'repeated submission does not change grading generation or submission time'
    $snapshotLimit = Invoke-Api -Method POST -Path "/api/v1/assessments/$snapshotId/start" -Cookie $studentACookie -Origin $AllowedOrigin
    Assert-Status $snapshotLimit 400 'maximum attempt count is enforced after submission'
    $teacherAttempts = Invoke-Api -Method GET -Path "/api/v1/assessments/$snapshotId/attempts" -Cookie $teacherCookie
    Assert-Status $teacherAttempts 200 'teacher lists examination attempts'
    Assert-True (@($teacherAttempts.Json.items | Where-Object { $_.id -eq $snapshotAttemptId }).Count -eq 1) 'teacher attempt list includes the submitted student attempt'

    $privateChoiceQuestion = @{
        id = 'private-choice'
        type = 'single'
        prompt = 'Private answer question'
        points = 2
        options = @(
            @{ id = 'private-choice-option-a'; text = 'Choice A'; private_marker = 'PRIVATE_OPTION_MARKER_222' },
            @{ id = 'private-choice-option-b'; text = 'Choice B' }
        )
        answer = 'private-choice-option-a'
        explanation = 'PRIVATE_ANSWER_NOTE_381'
    }
    $privateQuestions = @(
        $privateChoiceQuestion,
        @{
            id = 'private-java'
            type = 'java'
            prompt = 'Java question with private tests'
            points = 4
            judge_mode = 'stdin'
            entrypoint = 'Main'
            time_limit_ms = 3000
            memory_limit_mb = 512
            samples = @(@{ input = 'PUBLIC_SAMPLE_INPUT_2026'; expected = 'PUBLIC_SAMPLE_OUTPUT_2026' })
            starter_files = @(@{ name = 'Main.java'; content = 'public class Main { /* PUBLIC_STARTER_2026 */ }' })
            dependencies = @(@{ name = 'TeacherDependency.java'; content = 'public class TeacherDependency { static int value(){ return 42; } }' })
            tests = @(@{ input = 'PRIVATE_TEST_INPUT_481'; expected = 'PRIVATE_TEST_EXPECTED_927'; weight = 1 })
        },
        @{ id = 'private-open'; type = 'open'; prompt = 'Private assessment open response'; points = 3 }
    )
    $privateConfig = @{ duration_minutes = 20; max_attempts = 1; single_session = $false; answer_release_at = [DateTimeOffset]::UtcNow.AddHours(2).ToString('O'); release_scores = $false; private_marker = 'PRIVATE_CONFIG_MARKER_733' }
    $privateBody = New-AssessmentBody -Title 'Private grader data examination' -Mode 'homework' -Config $privateConfig -Questions $privateQuestions
    $invalidStarterBody = ConvertFrom-Json -AsHashtable -InputObject (ConvertTo-Json -InputObject $privateBody -Depth 40)
    $invalidStarterBody.questions[1].starter_files = @(@{ name = '../Escape.java'; content = 'class Escape {}' })
    $invalidStarter = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $invalidStarterBody
    Assert-Status $invalidStarter 400 'teacher starter source rejects invalid file paths'
    $privateCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $privateBody
    Assert-Status $privateCreate 200 'teacher creates an assessment with hidden answer and grader data'
    $privateId = [string]$privateCreate.Json.id
    $privateShell = Invoke-Api -Method GET -Path "/api/v1/assessments/$privateId" -Cookie $studentACookie
    Assert-Status $privateShell 200 'student reads private-data examination shell'
    Assert-True (@($privateShell.Json.questions).Count -eq 0) 'student cannot fetch questions from assessment detail'
    $privateShellConfigJson = ConvertTo-Json -InputObject $privateShell.Json.config -Depth 10 -Compress
    Assert-True (-not $privateShell.Json.config.ContainsKey('private_marker') -and -not $privateShellConfigJson.Contains('PRIVATE_CONFIG_MARKER_733')) 'student assessment shell omits unapproved configuration fields'
    $privateTeacherShell = Invoke-Api -Method GET -Path "/api/v1/assessments/$privateId" -Cookie $teacherCookie
    Assert-Status $privateTeacherShell 200 'teacher reads the full assessment configuration'
    Assert-True ($privateTeacherShell.Json.config.private_marker -eq 'PRIVATE_CONFIG_MARKER_733') 'teacher assessment view retains its private configuration field'
    $privateStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$privateId/start" -Cookie $studentACookie -Origin $AllowedOrigin
    Assert-Status $privateStart 200 'student starts the private-data assessment'
    $privateAttemptId = [string]$privateStart.Json.attempt_id
    $privateAttempt = Invoke-Api -Method GET -Path "/api/v1/attempts/$privateAttemptId" -Cookie $studentACookie
    Assert-Status $privateAttempt 200 'student reads the private-data attempt'
    $privateVisibleJson = ConvertTo-Json -InputObject @($privateAttempt.Json.questions) -Depth 30 -Compress
    $privateAttemptConfigJson = ConvertTo-Json -InputObject $privateAttempt.Json.config -Depth 10 -Compress
    Assert-True (-not $privateAttemptConfigJson.Contains('PRIVATE_CONFIG_MARKER_733')) 'student attempt omits unapproved configuration fields'
    Assert-True (-not $privateVisibleJson.Contains('PRIVATE_ANSWER_NOTE_381') -and -not $privateVisibleJson.Contains('PRIVATE_TEST_INPUT_481') -and -not $privateVisibleJson.Contains('PRIVATE_TEST_EXPECTED_927') -and -not $privateVisibleJson.Contains('PRIVATE_OPTION_MARKER_222')) 'student attempt omits private explanations, hidden tests, and extra option fields'
    $privateJavaVisible = @($privateAttempt.Json.questions | Where-Object { $_.id -eq 'private-java' })[0]
    Assert-True (@($privateJavaVisible.samples).Count -eq 1 -and $privateJavaVisible.samples[0].input -eq 'PUBLIC_SAMPLE_INPUT_2026' -and $privateJavaVisible.samples[0].expected -eq 'PUBLIC_SAMPLE_OUTPUT_2026') 'student attempt exposes configured Java public samples'
    Assert-True (@($privateJavaVisible.starter_files).Count -eq 1 -and $privateJavaVisible.starter_files[0].name -eq 'Main.java' -and $privateJavaVisible.starter_files[0].content.Contains('PUBLIC_STARTER_2026')) 'student attempt exposes teacher-configured starter source'
    Assert-True (-not ($privateJavaVisible.Keys -contains 'dependencies') -and -not $privateVisibleJson.Contains('TeacherDependency')) 'student attempt omits teacher dependency source'
    foreach ($question in $privateAttempt.Json.questions) {
        Assert-True (-not ($question.Keys -contains 'answer') -and -not ($question.Keys -contains 'tests') -and -not ($question.Keys -contains 'explanation')) "student view omits private fields for $($question.id)"
    }
    foreach ($option in $privateAttempt.Json.questions[0].options) {
        Assert-True (@($option.Keys | Where-Object { $_ -notin @('id', 'text') }).Count -eq 0) 'student choice options expose only identifiers and text'
    }
    $maliciousZip = Invoke-CodeZipImport -AttemptId $privateAttemptId -QuestionId 'private-java' -EntryName '../Evil.java' -Source 'public class Evil {}' -Cookie $studentACookie
    Assert-True ($maliciousZip.Status -eq 400 -and $maliciousZip.Body.Contains('文件路径无效')) 'Java ZIP import rejects parent-directory traversal entries'

    # Advertise a disposable local test capability; this case tests task-creation
    # transactions and safe handoff, not executing or timing the student program.
    $runRequestId = [Guid]::NewGuid().ToString()
    $requestWorkerId = "run-request-fixture-$runRequestId"
    $raceRequestId = [Guid]::NewGuid().ToString()
    $lookupPath = "/api/v1/attempts/$privateAttemptId/jobs/${runRequestId}?lookup=run_request"
    $codeRunPath = "/api/v1/attempts/$privateAttemptId/run"
    $originalRequest = @{ request_id=$runRequestId; question_id='private-java'; files=@(@{name='Main.java'; content='public class Main { public static void main(String[] args) {} }'}); stdin='first input' }
    try {
        Invoke-DbSql -Sql "INSERT INTO worker_capabilities (id,capabilities) VALUES ('$requestWorkerId', '{`"judge_runtimes`":[`"java:21`",`"java:25`"]}');" | Out-Null
        Assert-Status (Invoke-Api -Method GET -Path $lookupPath -Cookie $studentACookie) 404 'a missing run request is not yet visible and lookup never queues work'
        $runFirst = Invoke-Api -Method POST -Path $codeRunPath -Cookie $studentACookie -Origin $AllowedOrigin -Body $originalRequest
        Assert-Status $runFirst 200 'valid ordinary test run is accepted'
        $foundRun = Invoke-Api -Method GET -Path $lookupPath -Cookie $studentACookie
        Assert-Status $foundRun 200 'owner can reconcile a committed run response using the scoped request id'
        Assert-True ($foundRun.Json.id -eq $runFirst.Json.job_id -and -not $foundRun.Json.ContainsKey('payload') -and -not $foundRun.Json.ContainsKey('request_id')) 'lookup exposes only the existing safe judge status, not the source or key'
        $runAgain = Invoke-Api -Method POST -Path $codeRunPath -Cookie $studentACookie -Origin $AllowedOrigin -Body $originalRequest
        Assert-Status $runAgain 200 'explicit retry of the identical request succeeds'
        Assert-True ($runAgain.Json.job_id -eq $runFirst.Json.job_id) 'same authorized exact request uses one job'
        $changedRequest = $originalRequest.Clone()
        $changedRequest.stdin = 'different input'
        Assert-Status (Invoke-Api -Method POST -Path $codeRunPath -Cookie $studentACookie -Origin $AllowedOrigin -Body $changedRequest) 409 'same request key cannot be reused with different input'
        $changedRequest = $originalRequest.Clone()
        $changedRequest.files = @(@{name='Main.java'; content='public class Main {}'})
        Assert-Status (Invoke-Api -Method POST -Path $codeRunPath -Cookie $studentACookie -Origin $AllowedOrigin -Body $changedRequest) 409 'same request key cannot be reused with different source'
        Assert-Status (Invoke-Api -Method GET -Path $lookupPath -Cookie $studentBCookie) 403 'a second actor cannot reconcile a known owner request key'
        $count = [int](Invoke-DbSql -Sql "SELECT count(*) FROM jobs WHERE kind='java_run' AND payload->>'attempt_id'='$privateAttemptId' AND payload->>'run_request_id'='$runRequestId';")
        Assert-True ($count -eq 1) 'only one persisted run for an explicitly retried action'
        $raceBody = $originalRequest.Clone()
        $raceBody.request_id = $raceRequestId
        $raceJson = ConvertTo-Json -InputObject $raceBody -Compress -Depth 20
        $raceMessages = @()
        $raceTasks = @()
        try {
            foreach ($i in 1..2) {
                $message = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, "$($script:ServerRoot)$codeRunPath")
                $raceMessages += $message
                $null = $message.Headers.TryAddWithoutValidation('Origin', $AllowedOrigin)
                $null = $message.Headers.TryAddWithoutValidation('Cookie', $studentACookie)
                $message.Content = [System.Net.Http.StringContent]::new($raceJson, [System.Text.Encoding]::UTF8, 'application/json')
                $raceTasks += $script:HttpClient.SendAsync($message)
            }
            $raceIds = @()
            foreach ($task in $raceTasks) {
                $response = $task.GetAwaiter().GetResult()
                try {
                    Assert-True ($response.IsSuccessStatusCode) 'parallel identical run request succeeds'
                    $answer = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json -AsHashtable
                    $raceIds += [string]$answer.job_id
                } finally {
                    $response.Dispose()
                }
            }
            Assert-True ($raceIds.Count -eq 2 -and $raceIds[0] -and $raceIds[0] -eq $raceIds[1]) 'parallel first requests converge to one persisted job'
        } finally {
            foreach ($message in $raceMessages) { $message.Dispose() }
        }
    } finally {
        Invoke-DbSql -Sql "DELETE FROM jobs WHERE kind='java_run' AND payload->>'attempt_id'='$privateAttemptId' AND payload->>'run_request_id' IN ('$runRequestId','$raceRequestId'); DELETE FROM worker_capabilities WHERE id='$requestWorkerId';" | Out-Null
    }

    $strictExamBody = ConvertFrom-Json -AsHashtable -InputObject (ConvertTo-Json -InputObject $privateBody -Depth 40)
    $strictExamBody.title = 'Examination with private Java dependencies'
    $strictExamBody.mode = 'exam'
    $strictExamBody.config = @{duration_minutes=15; max_attempts=1}
    $strictExamCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $strictExamBody
    Assert-Status $strictExamCreate 200 'teacher creates a strict examination with private Java dependencies'
    $strictExamId = [string]$strictExamCreate.Json.id
    $strictStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$strictExamId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
    Assert-Status $strictStart 200 'student starts strict examination'
    $strictAttemptId = [string]$strictStart.Json.attempt_id
    $strictMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $studentBCookie
    Assert-True ($strictMe.Json.required_exam_id -eq $strictExamId) 'ordinary strict examination automatically restricts the account during an active attempt'
    $strictClass = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentBCookie
    Assert-Status $strictClass 423 'ordinary strict examination blocks unrelated classroom access'
    $strictAlternateClass = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentBAltCookie
    Assert-Status $strictAlternateClass 423 'strict examination restrictions apply to all login sessions of the student'
    $strictDetail = Invoke-Api -Method GET -Path "/api/v1/attempts/$strictAttemptId" -Cookie $studentBCookie
    Assert-True ($strictDetail.Json.config.restrict_browser -eq $true -and $strictDetail.Json.config.disable_copy_paste -eq $true -and $strictDetail.Json.config.require_fullscreen -eq $true -and $strictDetail.Json.config.single_session -eq $true) 'new examination defaults enable all browser and session protections'
    Assert-True (-not $strictDetail.Json.config.ContainsKey('shuffle_questions') -and -not $strictDetail.Json.config.ContainsKey('shuffle_options') -and -not $strictDetail.Json.config.ContainsKey('random_count')) 'student working attempt exposes only necessary controls'
    $strictStudentDetail = Invoke-Api -Method GET -Path "/api/v1/assessments/$strictExamId" -Cookie $studentBCookie
    Assert-Status $strictStudentDetail 200 'student reads examination description'
    Assert-True (-not $strictStudentDetail.Json.config.ContainsKey('single_session') -and -not $strictStudentDetail.Json.config.ContainsKey('restrict_browser') -and -not $strictStudentDetail.Json.config.ContainsKey('disable_copy_paste')) 'examination description omits internal controls'
    $strictJava = @($strictDetail.Json.questions | Where-Object { $_.id -eq 'private-java' })[0]
    Assert-True ($strictJava.public_run_allowed -eq $false -and -not $strictJava.ContainsKey('dependencies')) 'private teacher source stays unavailable to interactive runs'
    $strictRun = Invoke-Api -Method POST -Path "/api/v1/attempts/$strictAttemptId/run" -Cookie $studentBCookie -Origin $AllowedOrigin -Body @{question_id='private-java'; files=@(@{name='Main.java';content='public class Main {}'}); stdin=''}
    Assert-Status $strictRun 400 'direct Java run cannot include private teacher source during an examination'
    $strictLookup = "/api/v1/attempts/$strictAttemptId/jobs/${runRequestId}?lookup=run_request"
    Assert-Status (Invoke-Api -Method GET -Path $strictLookup -Cookie $studentBAltCookie) 409 'same-user alternate session cannot reconcile within a bound exam'
    Assert-Status (Invoke-Api -Method GET -Path $strictLookup -Cookie $studentBCookie) 404 'a valid exam session does not see another attempt request'
    $strictImport = Invoke-CodeZipImport -AttemptId $strictAttemptId -QuestionId 'private-java' -EntryName 'Main.java' -Source 'public class Main {}' -Cookie $studentBCookie
    Assert-Status $strictImport 403 'direct ZIP import is forbidden when examination clipboard restrictions apply'
    $strictRemoved = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ username = $studentBName; role = 'student'; status = 'removed' }
    Assert-Status $strictRemoved 200 'teacher removes a student during examination'
    $strictRemovedMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $studentBCookie
    Assert-Status $strictRemovedMe 200 'removed student can read identity'
    Assert-True ($null -eq $strictRemovedMe.Json.required_exam_id) 'removed student is no longer restricted to an inaccessible examination'
    $strictRemovedExam = Invoke-Api -Method GET -Path "/api/v1/attempts/$strictAttemptId" -Cookie $studentBCookie
    Assert-Status $strictRemovedExam 403 'removed student cannot read the former class examination'
    $strictRestored = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ username = $studentBName; role = 'student'; status = 'active' }
    Assert-Status $strictRestored 200 'teacher restores the student membership'
    $strictRestoredMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $studentBCookie
    Assert-True ($strictRestoredMe.Json.required_exam_id -eq $strictExamId) 'the active examination restricts the restored student again'

    $overlapExamBody = New-AssessmentBody -Title 'Overlapping exam continuity' -Mode 'exam' -Config @{duration_minutes=30} -Questions @((New-SingleQuestion -Id 'overlap-q' -Prompt 'Overlap question' -Answer 'overlap-q-correct'))
    $overlapExam = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $overlapExamBody
    Assert-Status $overlapExam 200 'teacher creates another exam for overlap protection'
    $overlapExamId = [string]$overlapExam.Json.id
    $overlapRoster = Invoke-Api -Method POST -Path "/api/v1/assessments/$overlapExamId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ starts_at = [DateTimeOffset]::UtcNow.ToString('O'); ends_at = [DateTimeOffset]::UtcNow.AddMinutes(30).ToString('O'); participants = @($studentBId) }
    Assert-Status $overlapRoster 400 'secure roster cannot interrupt a working examination'
    $strictStillWorking = Invoke-Api -Method GET -Path "/api/v1/attempts/$strictAttemptId" -Cookie $studentBCookie
    Assert-Status $strictStillWorking 200 'working exam remains accessible after rejected overlapping roster'

    $strictSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$strictAttemptId/submit" -Cookie $studentBCookie -Origin $AllowedOrigin -Body @{version=0;answers=@{}}
    Assert-Status $strictSubmit 200 'strict examination still permits normal submission'
    $strictAfterSubmit = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $studentBCookie
    Assert-True ($null -eq $strictAfterSubmit.Json.required_exam_id) 'ordinary examination releases the account after submission when no roster restriction exists'

    $privateAnswers = @{
        'private-choice' = 'private-choice-option-a'
        'private-java' = @{ files = @(@{ name = 'Main.java'; content = 'public class Main {}' }) }
        'private-open' = 'A synthetic open response for the teacher.'
    }
    $privateSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$privateAttemptId/submit" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{ version = 0; answers = $privateAnswers }
    Assert-Status $privateSubmit 200 'student submits the assessment with a Java response'
    $privateJobId = [string]$privateSubmit.Json.jobs[0].job_id
    Assert-True (-not [string]::IsNullOrWhiteSpace($privateJobId)) 'submission returns the official judging task ID'
    $privateStudentProgress = Invoke-Api -Method GET -Path "/api/v1/attempts/$privateAttemptId" -Cookie $studentACookie
    Assert-Status $privateStudentProgress 200 'student can retrieve their submitted attempt progress'
    Assert-True ($privateStudentProgress.Json.judge_jobs[0].job_id -eq $privateJobId -and @($privateStudentProgress.Json.grading.Keys).Count -eq 0) 'student receives task IDs without unpublished grades'
    $privateJobProgress = Invoke-Api -Method GET -Path "/api/v1/attempts/$privateAttemptId/jobs/$privateJobId" -Cookie $studentACookie
    Assert-Status $privateJobProgress 200 'student reads official judging progress'
    Assert-True ($privateJobProgress.Json.kind -eq 'judge' -and $privateJobProgress.Json.status -eq 'queued' -and -not $privateJobProgress.Json.Contains('result') -and -not $privateJobProgress.Json.Contains('error') -and -not $privateJobProgress.Json.Contains('log')) 'official student job status omits hidden results, errors and logs'
    $privateJobForeign = Invoke-Api -Method GET -Path "/api/v1/attempts/$privateAttemptId/jobs/$privateJobId" -Cookie $studentBCookie
    Assert-Status $privateJobForeign 403 'another student cannot access the official task'
    $privateJobRaw = Invoke-Api -Method GET -Path "/api/v1/jobs/$privateJobId" -Cookie $studentACookie
    Assert-Status $privateJobRaw 403 'student cannot access the unrestricted teacher task endpoint'
    $judgeStreamClient = [System.Net.Http.HttpClient]::new()
    $judgeStreamClient.Timeout = [TimeSpan]::FromSeconds(10)
    $judgeStreamRequest = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, "$($script:ApiRoot)/attempts/$privateAttemptId/jobs/$privateJobId/events")
    $null = $judgeStreamRequest.Headers.TryAddWithoutValidation('Cookie', $studentACookie)
    $judgeStreamResponse = $judgeStreamClient.SendAsync($judgeStreamRequest, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    Assert-True ([int]$judgeStreamResponse.StatusCode -eq 200) 'student can subscribe to official judging progress'
    $judgeStreamReader = [System.IO.StreamReader]::new($judgeStreamResponse.Content.ReadAsStream())
    $judgeEvent = Read-SseEvent -Reader $judgeStreamReader -TimeoutSeconds 4
    Assert-True ($judgeEvent.Event -eq 'job' -and $judgeEvent.Data.Contains($privateJobId) -and -not $judgeEvent.Data.Contains('result') -and -not $judgeEvent.Data.Contains('log')) 'official SSE sends only authorized progress data'
    Assert-True (($judgeEvent.Data | ConvertFrom-Json).judge_phase -eq 'queued') 'queued phase is present in the initial SSE snapshot'
    $phaseLease = [Guid]::NewGuid().ToString()
    $wrongLease = [Guid]::NewGuid().ToString()
    try {
        Invoke-DbSql -Sql "UPDATE jobs SET status='running',lease_id='$phaseLease',locked_at=now() WHERE id='$privateJobId' AND status='queued';" | Out-Null
        $claimed = (Read-SseEvent -Reader $judgeStreamReader -TimeoutSeconds 4).Data | ConvertFrom-Json
        Assert-True ($claimed.status -eq 'running' -and $claimed.judge_phase -eq 'preparing') 'claimed phase describes only application preparation'
        foreach ($phase in @(@{ Code=1; Name='provider_requested' }, @{ Code=2; Name='scoring' })) {
            $phaseCode = $phase.Code
            # Mirror the worker's conditional update and atomic notification. Other
            # attempts/leases cannot mutate the lifecycle of the current owner.
            $phaseSql = "WITH moved AS (UPDATE jobs SET judge_phase=$phaseCode WHERE id='$privateJobId' AND lease_id='{0}' AND status='running' AND kind IN ('judge','java_run') AND COALESCE(judge_phase,0)<$phaseCode RETURNING id) SELECT pg_notify('smartcourse_job_event_v1','job:'||id::text) FROM moved;"
            Invoke-DbSql -Sql ($phaseSql -f $wrongLease) | Out-Null
            $before = Invoke-Api -Method GET -Path "/api/v1/attempts/$privateAttemptId/jobs/$privateJobId" -Cookie $studentACookie
            Assert-True ($before.Json.judge_phase -ne $phase.Name) 'phase updates from stale leases are rejected'
            Invoke-DbSql -Sql ($phaseSql -f $phaseLease) | Out-Null
            $livePhase = (Read-SseEvent -Reader $judgeStreamReader -TimeoutSeconds 4).Data | ConvertFrom-Json -AsHashtable
            Assert-True ($livePhase.judge_phase -eq $phase.Name -and -not $livePhase.Contains('result') -and -not $livePhase.Contains('error') -and -not $livePhase.Contains('log')) 'exact phase arrives by existing SSE without hidden results, error or logs'
        }
    }
    finally {
        Invoke-DbSql -Sql "UPDATE jobs SET status='queued',lease_id=NULL,locked_at=NULL,judge_phase=NULL WHERE id='$privateJobId' AND lease_id='$phaseLease';" | Out-Null
    }
    $judgeStreamReader.Dispose()
    $judgeStreamResponse.Dispose()
    $judgeStreamRequest.Dispose()
    $judgeStreamClient.Dispose()
    $privateTeacherAttempt = Invoke-Api -Method GET -Path "/api/v1/attempts/$privateAttemptId" -Cookie $teacherCookie
    Assert-Status $privateTeacherAttempt 200 'teacher reads the submitted attempt and private grader data'
    Assert-True (@($privateTeacherAttempt.Json.questions | Where-Object { $_.id -eq 'private-java' })[0].tests[0].input -eq 'PRIVATE_TEST_INPUT_481') 'teacher can inspect hidden Java test data'
    Assert-True (@($privateTeacherAttempt.Json.questions | Where-Object { $_.id -eq 'private-java' })[0].dependencies[0].name -eq 'TeacherDependency.java') 'teacher can inspect configured hidden Java dependencies'
    Assert-True ($privateTeacherAttempt.Json.config.private_marker -eq 'PRIVATE_CONFIG_MARKER_733') 'teacher attempt view retains its full configuration'
    $firstJudgeGeneration = Invoke-DbSql -Sql "SELECT payload->>'generation' FROM jobs WHERE kind='judge' AND payload->>'attempt_id'='$privateAttemptId' ORDER BY created_at;"
    Assert-True ($firstJudgeGeneration -eq '1') 'first asynchronous judging job uses generation one'
    $regrade = Invoke-Api -Method POST -Path "/api/v1/attempts/$privateAttemptId/regrade" -Cookie $teacherCookie -Origin $AllowedOrigin
    Assert-Status $regrade 200 'teacher requests a regrade'
    $judgeGenerations = Invoke-DbSql -Sql "SELECT string_agg(payload->>'generation',',' ORDER BY created_at) FROM jobs WHERE kind='judge' AND payload->>'attempt_id'='$privateAttemptId';"
    Assert-True ($judgeGenerations -eq '1,2') 'regrade creates a new judging generation without reusing the old one'
    $judgeJobStatuses = Invoke-DbSql -Sql "SELECT string_agg(status,',' ORDER BY created_at) FROM jobs WHERE kind='judge' AND payload->>'attempt_id'='$privateAttemptId';"
    Assert-True ($judgeJobStatuses -eq 'cancelled,queued') 'regrade cancels the previous judging job and queues the new generation'
    $openBeforeOverride = Invoke-Api -Method GET -Path "/api/v1/attempts/$privateAttemptId" -Cookie $teacherCookie
    Assert-Status $openBeforeOverride 200 'teacher reads the open response after the first regrade'
    Assert-True ($openBeforeOverride.Json.grading['private-open'].status -eq 'manual' -and -not ($openBeforeOverride.Json.grading['private-open'].manual_override -eq $true)) 'ungraded open response remains available for manual grading'
    $privateManualGrade = Invoke-Api -Method POST -Path "/api/v1/attempts/$privateAttemptId/grade" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ grades = @{
        'private-java' = @{ score = 3; comment = 'Java score overridden by teacher' }
        'private-open' = @{ score = 2; comment = 'Open response score from teacher' }
    } }
    Assert-Status $privateManualGrade 200 'teacher manually overrides Java and open-response scores'
    $privateManualState = Invoke-Api -Method GET -Path "/api/v1/attempts/$privateAttemptId" -Cookie $teacherCookie
    Assert-Status $privateManualState 200 'teacher reads both manual overrides before regrading'
    Assert-True ($privateManualState.Json.grading['private-java'].manual_override -eq $true -and $privateManualState.Json.grading['private-open'].manual_override -eq $true) 'Java and open-response grades are marked as manual overrides'
    $manualOverrideRegrade = Invoke-Api -Method POST -Path "/api/v1/attempts/$privateAttemptId/regrade" -Cookie $teacherCookie -Origin $AllowedOrigin
    Assert-Status $manualOverrideRegrade 200 'teacher regrades an attempt with manual Java and open-response overrides'
    $overrideJudgeQuestions = Invoke-DbSql -Sql "SELECT string_agg(payload->>'question_id',',' ORDER BY created_at) FROM jobs WHERE kind='judge' AND payload->>'attempt_id'='$privateAttemptId';"
    Assert-True ($overrideJudgeQuestions -eq 'private-java,private-java') 'regrade creates no judging job for an overridden open response'
    $overrideJudgeStatuses = Invoke-DbSql -Sql "SELECT string_agg(status,',' ORDER BY created_at) FROM jobs WHERE kind='judge' AND payload->>'attempt_id'='$privateAttemptId';"
    Assert-True ($overrideJudgeStatuses -eq 'cancelled,cancelled') 'regrade cancels the previous Java judging generation without queuing another job for overrides'
    $gradingRevision = [int](Invoke-DbSql -Sql "SELECT grading_revision FROM attempts WHERE id='$privateAttemptId';")
    Assert-True ($gradingRevision -eq 3) 'attempt records the latest grading generation after manual overrides are retained'
    $privateAfterRegrade = Invoke-Api -Method GET -Path "/api/v1/attempts/$privateAttemptId" -Cookie $teacherCookie
    Assert-Status $privateAfterRegrade 200 'teacher rereads the attempt after regrading manual overrides'
    Assert-True ($privateAfterRegrade.Json.status -eq 'graded' -and [double]$privateAfterRegrade.Json.grading['private-java'].score -eq 3 -and $privateAfterRegrade.Json.grading['private-java'].comment -eq 'Java score overridden by teacher' -and $privateAfterRegrade.Json.grading['private-open'].score -eq 2 -and $privateAfterRegrade.Json.grading['private-open'].comment -eq 'Open response score from teacher') 'regrading preserves manually overridden scores and comments for Java and open questions'

    $manualQuestions = @(
        (New-SingleQuestion -Id 'manual-single' -Prompt 'Single choice grading' -Answer 'manual-single-correct' -Points 2),
        @{
            id = 'manual-fill'
            type = 'fill'
            prompt = 'Normalized fill grading'
            points = 3
            answer = @('answer', '  ')
            trim = $true
            ignore_case = $true
        },
        @{ id = 'manual-open'; type = 'open'; prompt = 'Open response grading'; points = 5 }
    )
    $manualConfig = @{ duration_minutes = 20; max_attempts = 2; single_session = $false; answer_release_at = [DateTimeOffset]::UtcNow.AddMinutes(-1).ToString('O'); release_scores = $true }
    $manualBody = New-AssessmentBody -Title 'Automatic and manual grading' -Mode 'homework' -Config $manualConfig -Questions $manualQuestions
    $manualCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $manualBody
    Assert-Status $manualCreate 200 'teacher creates a mixed grading assessment'
    $manualId = [string]$manualCreate.Json.id
    $manualStartTime = [DateTimeOffset]::UtcNow
    $manualStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$manualId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
    Assert-Status $manualStart 200 'student starts the mixed grading assessment'
    $manualAttemptId = [string]$manualStart.Json.attempt_id
    $manualDeadline = [DateTimeOffset]::Parse([string]$manualStart.Json.deadline)
    Assert-True ($manualDeadline -gt [DateTimeOffset]::UtcNow.AddMinutes(19) -and $manualDeadline -le $manualStartTime.AddMinutes(20).AddSeconds(5)) 'homework attempt receives its configured deadline'
    $manualResumeAlt = Invoke-Api -Method POST -Path "/api/v1/assessments/$manualId/start" -Cookie $studentBAltCookie -Origin $AllowedOrigin
    Assert-Status $manualResumeAlt 200 'homework allows a second session to resume an attempt'
    Assert-True ($manualResumeAlt.Json.resumed -eq $true -and $manualResumeAlt.Json.attempt_id -eq $manualAttemptId) 'homework resume returns the existing attempt'
    $manualAnswers = @{
        'manual-single' = 'manual-single-correct'
        'manual-fill' = '  ANSWER  '
        'manual-open' = 'A written response for the teacher.'
    }
    $manualSave = Invoke-Api -Method PATCH -Path "/api/v1/attempts/$manualAttemptId/answers" -Cookie $studentBCookie -Origin $AllowedOrigin -Body @{ version = 0; answers = $manualAnswers }
    Assert-Status $manualSave 200 'student saves mixed question types'
    $manualSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$manualAttemptId/submit" -Cookie $studentBCookie -Origin $AllowedOrigin -Body @{ version = 1; answers = $manualAnswers }
    Assert-Status $manualSubmit 200 'student submits mixed question types'
    $manualPending = Invoke-Api -Method GET -Path "/api/v1/attempts/$manualAttemptId" -Cookie $teacherCookie
    Assert-Status $manualPending 200 'teacher reads pending manual grading'
    Assert-True ($manualPending.Json.grading['manual-single'].score -eq 2) 'single-choice question is automatically graded'
    Assert-True ($manualPending.Json.grading['manual-fill'].score -eq 3) 'fill question is graded with configured normalization'
    Assert-True ($manualPending.Json.grading['manual-open'].status -eq 'manual' -and $null -eq $manualPending.Json.score) 'open response awaits teacher grading'
    $invalidGrade = Invoke-Api -Method POST -Path "/api/v1/attempts/$manualAttemptId/grade" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ grades = @{ 'manual-open' = @{ score = 6; comment = 'Above maximum' } } }
    Assert-Status $invalidGrade 400 'teacher cannot assign more points than the question allows'
    $manualGrade = Invoke-Api -Method POST -Path "/api/v1/attempts/$manualAttemptId/grade" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ grades = @{ 'manual-open' = @{ score = 4; comment = 'Clear explanation' } } }
    Assert-Status $manualGrade 200 'teacher manually grades an open response'
    $manualGraded = Invoke-Api -Method GET -Path "/api/v1/attempts/$manualAttemptId" -Cookie $teacherCookie
    Assert-Status $manualGraded 200 'teacher reads the completed grade'
    Assert-True ($manualGraded.Json.status -eq 'graded' -and [double]$manualGraded.Json.score -eq 9) 'manual grade completes the attempt and sums all question scores'
    Assert-True ($manualGraded.Json.grading['manual-open'].comment -eq 'Clear explanation' -and $manualGraded.Json.grading['manual-open'].manual_override -eq $true) 'manual grade stores teacher feedback and override state'
    $studentGraded = Invoke-Api -Method GET -Path "/api/v1/attempts/$manualAttemptId" -Cookie $studentBCookie
    Assert-True ([double]$studentGraded.Json.score -eq 9) 'released score is visible to the student'
    $manualSecondAttempt = Invoke-Api -Method POST -Path "/api/v1/assessments/$manualId/start" -Cookie $studentBAltCookie -Origin $AllowedOrigin
    Assert-Status $manualSecondAttempt 200 'student can start the second permitted homework attempt'
    Assert-True ($manualSecondAttempt.Json.resumed -eq $false -and $manualSecondAttempt.Json.attempt_id -ne $manualAttemptId) 'second permitted attempt receives a new identifier'
    $manualSecondAttemptId = [string]$manualSecondAttempt.Json.attempt_id
    $manualSecondSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$manualSecondAttemptId/submit" -Cookie $studentBAltCookie -Origin $AllowedOrigin -Body @{ version = 0; answers = @{ 'manual-fill' = ' ' } }
    Assert-Status $manualSecondSubmit 200 'student submits the second homework attempt'
    $blankFill = Invoke-Api -Method GET -Path "/api/v1/attempts/$manualSecondAttemptId" -Cookie $teacherCookie
    Assert-Status $blankFill 200 'teacher reads the second homework grade'
    Assert-True ($blankFill.Json.grading['manual-fill'].score -eq 0) 'blank lines in the answer key never award credit for an empty response'
    $manualAttemptLimit = Invoke-Api -Method POST -Path "/api/v1/assessments/$manualId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
    Assert-Status $manualAttemptLimit 400 'homework maximum attempt count is enforced'
    $studentBAttempts = Invoke-Api -Method GET -Path "/api/v1/assessments/$manualId/attempts" -Cookie $studentBCookie
    Assert-Status $studentBAttempts 200 'student lists their homework attempts'
    Assert-True (@($studentBAttempts.Json.items).Count -eq 2 -and @($studentBAttempts.Json.items | Where-Object { $_.user_id -ne $studentBId }).Count -eq 0) 'student attempt list contains only their own submissions'
    $studentAAttempts = Invoke-Api -Method GET -Path "/api/v1/assessments/$manualId/attempts" -Cookie $studentACookie
    Assert-Status $studentAAttempts 200 'another student lists their attempts for the same class assessment'
    Assert-True (@($studentAAttempts.Json.items).Count -eq 0) 'student cannot inspect another students attempts'

    $secureAttachmentUpload = Upload-TestAsset -Name 'secure-note.txt' -Text 'SECURE_ATTACHED_TEXT_2026' -Cookie $teacherCookie
    Assert-Status $secureAttachmentUpload 200 'teacher uploads an attachment for the secure examination'
    $secureAttachmentId = [string]$secureAttachmentUpload.Json.id
    $unrelatedAttachmentUpload = Upload-TestAsset -Name 'unrelated-note.txt' -Text 'UNRELATED_ATTACHED_TEXT_2026' -Cookie $teacherCookie
    Assert-Status $unrelatedAttachmentUpload 200 'teacher uploads an unrelated attachment for authorization testing'
    $unrelatedAttachmentId = [string]$unrelatedAttachmentUpload.Json.id

    $secureQuestion = New-SingleQuestion -Id 'secure-choice' -Prompt 'Secure examination question' -Answer 'secure-choice-correct' -Points 3
    $secureQuestion['attachments'] = @(@{ id = $secureAttachmentId; name = 'forged-name.bin'; media_type = 'application/octet-stream' })
    $secureConfig = @{ duration_minutes = 60; max_attempts = 1; single_session = $true; disable_copy_paste = $true; require_fullscreen = $true; answer_release_at = [DateTimeOffset]::UtcNow.AddHours(3).ToString('O'); release_scores = $false }
    $secureBody = New-AssessmentBody -Title 'Secure roster examination' -Mode 'exam' -Config $secureConfig -Questions @($secureQuestion)
    $secureCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $secureBody
    Assert-Status $secureCreate 200 'teacher creates a secure examination'
    $secureId = [string]$secureCreate.Json.id
    $secureTeacherDetail = Invoke-Api -Method GET -Path "/api/v1/assessments/$secureId" -Cookie $teacherCookie
    Assert-Status $secureTeacherDetail 200 'teacher reads the secure examination with attachment metadata'
    $canonicalAttachment = $secureTeacherDetail.Json.questions[0].attachments[0]
    Assert-True ($canonicalAttachment.id -eq $secureAttachmentId -and $canonicalAttachment.name -eq 'secure-note.txt' -and $canonicalAttachment.media_type -eq 'text/plain') 'server replaces client-provided question attachment metadata with canonical asset metadata'
    Invoke-DbSql -Sql "INSERT INTO members(class_id,user_id,role,status) VALUES('$classAId','$otherTeacherId','teacher','active');" | Out-Null
    try {
        $collaboratingTeacherAttachment = Invoke-Api -Method GET -Path "/api/v1/assets/$secureAttachmentId" -Cookie $otherTeacherCookie
        Assert-Status $collaboratingTeacherAttachment 200 'another active teacher in the class can read an existing question attachment'
        Assert-True ($collaboratingTeacherAttachment.Body.Contains('SECURE_ATTACHED_TEXT_2026')) 'collaborating teacher receives the expected question attachment'
    }
    finally {
        Invoke-DbSql -Sql "DELETE FROM members WHERE class_id='$classAId' AND user_id='$otherTeacherId';" | Out-Null
    }
    $secureOtherConfig = $secureConfig.Clone()
    $secureOtherConfig.closes_at = [DateTimeOffset]::UtcNow.AddHours(1).ToString('O')
    $secureOtherBody = New-AssessmentBody -Title 'Overlapping secure examination' -Mode 'exam' -Config $secureOtherConfig -Questions @((New-SingleQuestion -Id 'secure-other-q' -Prompt 'Second secure question' -Answer 'secure-other-q-correct'))
    $secureOtherCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $secureOtherBody
    Assert-Status $secureOtherCreate 200 'teacher creates a second secure examination for conflict and scheduling tests'
    $secureOtherId = [string]$secureOtherCreate.Json.id

    $outsideWindow = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureOtherId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ starts_at = [DateTimeOffset]::UtcNow.ToString('O'); ends_at = [DateTimeOffset]::UtcNow.AddHours(2).ToString('O'); participants = @($studentBId) }
    Assert-Status $outsideWindow 400 'secure roster cannot extend beyond the final assessment deadline'

    $scheduledStartTime = [DateTimeOffset]::UtcNow.AddSeconds(10)
    $scheduledEndTime = [DateTimeOffset]::UtcNow.AddMinutes(10)
    $scheduledSecure = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureOtherId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ starts_at = $scheduledStartTime.ToString('O'); ends_at = $scheduledEndTime.ToString('O'); participants = @($studentBId) }
    Assert-Status $scheduledSecure 200 'teacher schedules a secure exam to activate in the near future'
    $scheduledBeforeStart = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $studentBCookie
    Assert-Status $scheduledBeforeStart 200 'scheduled secure-exam student reads identity before activation'
    Assert-True ($null -eq $scheduledBeforeStart.Json.required_exam_id) 'scheduled secure exam does not restrict the student before its start time'
    $scheduledClassBeforeStart = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentBCookie
    Assert-Status $scheduledClassBeforeStart 200 'scheduled secure exam leaves ordinary class access available before activation'
    $scheduledEarlyStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureOtherId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
    Assert-Status $scheduledEarlyStart 403 'scheduled roster student cannot open the examination before the secure start time'
    $scheduledDeadline = [DateTimeOffset]::UtcNow.AddSeconds(18)
    $scheduledActivated = $false
    do {
        Start-Sleep -Milliseconds 500
        $scheduledState = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $studentBCookie
        $scheduledActivated = $scheduledState.Status -eq 200 -and [string]$scheduledState.Json.required_exam_id -eq $secureOtherId
    } while (-not $scheduledActivated -and [DateTimeOffset]::UtcNow -lt $scheduledDeadline)
    Assert-True $scheduledActivated 'scheduled secure exam automatically becomes active at its configured start time'
    $scheduledClassLocked = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentBCookie
    Assert-Status $scheduledClassLocked 423 'scheduled secure exam restricts ordinary class access after activation'
    $scheduledUnlistedStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureOtherId/start" -Cookie $studentACookie -Origin $AllowedOrigin
    Assert-Status $scheduledUnlistedStart 403 'another active class student cannot open a roster-restricted examination'
    $scheduledUnpublishBody = $secureOtherBody.Clone()
    $scheduledUnpublishBody.published = $false
    $scheduledUnpublish = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$secureOtherId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $scheduledUnpublishBody
    Assert-Status $scheduledUnpublish 400 'teacher cannot unpublish an examination with an active secure roster'
    $scheduledModeBody = $secureOtherBody.Clone()
    $scheduledModeBody.mode = 'homework'
    $scheduledMode = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$secureOtherId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $scheduledModeBody
    Assert-Status $scheduledMode 400 'teacher cannot change the type of an examination with an active secure roster'
    $scheduledShortBody = $secureOtherBody.Clone()
    $scheduledShortBody.config = $secureOtherConfig.Clone()
    $scheduledShortBody.config.closes_at = [DateTimeOffset]::UtcNow.AddMinutes(1).ToString('O')
    $scheduledShort = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$secureOtherId" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $scheduledShortBody
    Assert-Status $scheduledShort 400 'teacher cannot shorten the assessment window below the active secure roster'
    $scheduledStillAvailable = Invoke-Api -Method GET -Path "/api/v1/assessments/$secureOtherId" -Cookie $studentBCookie
    Assert-Status $scheduledStillAvailable 200 'secure examination remains accessible after rejected changes'
    $scheduledRemoved = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ username = $studentBName; role = 'student'; status = 'removed' }
    Assert-Status $scheduledRemoved 200 'teacher removes a student during examination'
    $scheduledRemovedMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $studentBCookie
    Assert-Status $scheduledRemovedMe 200 'removed student can read identity'
    Assert-True ($null -eq $scheduledRemovedMe.Json.required_exam_id) 'removed student is no longer restricted to an inaccessible examination'
    $scheduledRemovedExam = Invoke-Api -Method GET -Path "/api/v1/assessments/$secureOtherId" -Cookie $studentBCookie
    Assert-Status $scheduledRemovedExam 403 'removed student cannot read the former class examination'
    $scheduledRestored = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ username = $studentBName; role = 'student'; status = 'active' }
    Assert-Status $scheduledRestored 200 'teacher restores the student membership'
    $scheduledRestoredMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $studentBCookie
    Assert-True ($scheduledRestoredMe.Json.required_exam_id -eq $secureOtherId) 'the active examination restricts the restored student again'

    $scheduledRelease = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureOtherId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ enabled = $false }
    Assert-Status $scheduledRelease 200 'teacher releases the scheduled secure exam after activation'
    $scheduledClassRestored = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentBCookie
    Assert-Status $scheduledClassRestored 200 'student class access returns after the scheduled secure exam is released'

    $futureRoster = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureOtherId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ starts_at = [DateTimeOffset]::UtcNow.AddMinutes(10).ToString('O'); ends_at = [DateTimeOffset]::UtcNow.AddMinutes(20).ToString('O'); participants = @($studentBId) }
    Assert-Status $futureRoster 200 'teacher schedules another secure exam in the future'
    $overlapStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
    Assert-Status $overlapStart 400 'student cannot start an exam whose deadline overlaps an upcoming secure exam'
    $futureRelease = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureOtherId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ enabled = $false }
    Assert-Status $futureRelease 200 'teacher releases the future roster'

    $secureStarts = [DateTimeOffset]::UtcNow.AddMinutes(-1).ToString('O')
    $secureEndsTime = [DateTimeOffset]::UtcNow.AddMinutes(30)
    $secureEnds = $secureEndsTime.ToString('O')
    $invalidRoster = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ starts_at = $secureStarts; ends_at = $secureEnds; participants = @($outsideStudentId) }
    Assert-Status $invalidRoster 400 'secure roster rejects a student from another class'
    $secureRosterRequest = @{ starts_at = $secureStarts; ends_at = $secureEnds; participants = @($studentAId) }

    $sseJobId = [guid]::NewGuid().ToString()
    Invoke-DbSql -Sql "INSERT INTO jobs(id,kind,payload,status,owner_id,locked_at,heartbeat_at,lease_id) VALUES('$sseJobId','video','{}'::jsonb,'running','$studentAId',now(),now(),gen_random_uuid());" | Out-Null
    $sseHandler = [System.Net.Http.HttpClientHandler]::new()
    $sseHandler.AllowAutoRedirect = $false
    $sseHandler.UseCookies = $false
    $sseClient = [System.Net.Http.HttpClient]::new($sseHandler)
    $sseClient.Timeout = [System.Threading.Timeout]::InfiniteTimeSpan

    # The observation-only stream must settle the identical stale teacher trial
    # as the single status endpoint, but never on an unauthorized request.
    $expiryJobId = [guid]::NewGuid().ToString()
    Invoke-DbSql -Sql "INSERT INTO jobs(id,kind,payload,status,owner_id,class_id,created_at) VALUES('$expiryJobId','teacher_trial','{}'::jsonb,'queued','$teacherId','$classAId',now()-interval '6 minutes');" | Out-Null
    try {
        $forbiddenTrial = Invoke-Api -Method GET -Path "/api/v1/jobs/$expiryJobId" -Cookie $studentACookie
        Assert-Status $forbiddenTrial 403 'a student cannot read or expire another user teacher trial'
        Assert-True ((Invoke-DbSql -Sql "SELECT status FROM jobs WHERE id='$expiryJobId';") -eq 'queued') 'the unauthorized request leaves the stale trial untouched'
        $expiryRequest = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, "$($script:ApiRoot)/jobs/$expiryJobId/events")
        $null = $expiryRequest.Headers.TryAddWithoutValidation('Cookie', $teacherCookie)
        $expiryCancel = [System.Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(8))
        try {
            $expiryResponse = $sseClient.SendAsync($expiryRequest, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead, $expiryCancel.Token).GetAwaiter().GetResult()
            try {
                Assert-True ([int]$expiryResponse.StatusCode -eq 200) 'the trial owner can subscribe'
                Assert-True (($expiryResponse.Headers.CacheControl.ToString() -match 'no-transform') -and (@($expiryResponse.Headers.GetValues('x-accel-buffering')) -contains 'no')) 'job SSE disables proxy buffering and transformation'
                $expiryReader = [System.IO.StreamReader]::new($expiryResponse.Content.ReadAsStream())
                try {
                    $expiryEvent = Read-SseEvent -Reader $expiryReader
                    $expiryValue = $expiryEvent.Data | ConvertFrom-Json
                    Assert-True ($expiryEvent.Event -eq 'job' -and $expiryValue.id -eq $expiryJobId -and $expiryValue.status -eq 'failed' -and $expiryValue.error -match '5') 'the authenticated SSE initial snapshot settles a stale trial without needing a separate authorized GET'
                    Assert-True ($null -eq $expiryValue.log -and $null -eq $expiryValue.result) 'the stale trial SSE retains safe output shaping'
                    $expiryEof = Read-SseEvent -Reader $expiryReader
                    Assert-True ([string]::IsNullOrEmpty($expiryEof.Event)) 'the terminal trial status closes its SSE stream'
                }
                finally { $expiryReader.Dispose() }
            }
            finally { $expiryResponse.Dispose() }
        }
        finally { $expiryCancel.Dispose(); $expiryRequest.Dispose() }
        Assert-True ((Invoke-DbSql -Sql "SELECT status FROM jobs WHERE id='$expiryJobId';") -eq 'failed') 'the SSE expiry persisted the guarded state transition'

        # A synthetic operator category on the existing terminal fixture must not
        # alter the existing API/SSE contract or replace its explanatory text.
        Invoke-DbSql -Sql "UPDATE jobs SET judge_failure_reason=1 WHERE id='$expiryJobId';" | Out-Null
        Assert-True ((Invoke-DbSql -Sql "SELECT failure_reason FROM judge_infrastructure_failures WHERE id='$expiryJobId';") -eq 'infrastructure_timeout') 'the typed database value has a readable operator label'
        $typedRequest = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, "$($script:ApiRoot)/jobs/$expiryJobId/events")
        $null = $typedRequest.Headers.TryAddWithoutValidation('Cookie', $teacherCookie)
        $typedCancel = [System.Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(10))
        try {
            $typedResponse = $sseClient.SendAsync($typedRequest, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead, $typedCancel.Token).GetAwaiter().GetResult()
            try {
                Assert-True ([int]$typedResponse.StatusCode -eq 200) 'typed failure retains normal authorized SSE'
                $typedReader = [System.IO.StreamReader]::new($typedResponse.Content.ReadAsStream())
                try {
                    $typedEvent = Read-SseEvent -Reader $typedReader
                    $typedValue = $typedEvent.Data | ConvertFrom-Json
                    Assert-True ($typedEvent.Event -eq 'job' -and $typedValue.id -eq $expiryJobId -and $typedValue.status -eq 'failed' -and $typedValue.error -match '5') 'typed failure preserves the terminal job and its original error'
                    Assert-True ($typedEvent.Data -notmatch 'judge_failure_reason|infrastructure_timeout') 'authorized SSE does not gain operator-only data'
                }
                finally { $typedReader.Dispose() }
            }
            finally { $typedResponse.Dispose() }
        }
        finally { $typedCancel.Dispose(); $typedRequest.Dispose() }
    }
    finally { Invoke-DbSql -Sql "DELETE FROM jobs WHERE id='$expiryJobId';" | Out-Null }

    $revokedStreamToken = "assessment-stream-$suffix"
    Invoke-DbSql -Sql "INSERT INTO sessions(token,user_id,expires_at) VALUES('$revokedStreamToken','$studentAId',now()+interval '1 hour');" | Out-Null
    $revokedStreamRequest = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, "$($script:ApiRoot)/jobs/$sseJobId/events")
    $null = $revokedStreamRequest.Headers.TryAddWithoutValidation('Cookie', "smartcourse_session=$revokedStreamToken")
    $revokedStreamResponse = $sseClient.SendAsync($revokedStreamRequest, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    Assert-True ([int]$revokedStreamResponse.StatusCode -eq 200) 'temporary authenticated session opens a task event stream'
    $revokedStreamReader = [System.IO.StreamReader]::new($revokedStreamResponse.Content.ReadAsStream())
    try {
        $first = Read-SseEvent -Reader $revokedStreamReader
        Assert-True ($first.Event -eq 'job') 'temporary session receives the initial job state'
        Invoke-DbSql -Sql "DELETE FROM sessions WHERE token='$revokedStreamToken';" | Out-Null
        $terminated = $false
        for ($index = 0; $index -lt 4; $index++) {
            $entry = Read-SseEvent -Reader $revokedStreamReader -TimeoutSeconds 4
            if ($entry.Event -eq 'error' -or [string]::IsNullOrEmpty($entry.Event)) {
                $terminated = $true
                break
            }
        }
        Assert-True $terminated 'job event stream terminates when the authenticated session is revoked'
    }
    finally {
        $revokedStreamReader.Dispose()
        $revokedStreamResponse.Dispose()
        $revokedStreamRequest.Dispose()
        Invoke-DbSql -Sql "DELETE FROM sessions WHERE token='$revokedStreamToken';" | Out-Null
    }
    $sseRequest = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, "$($script:ApiRoot)/jobs/$sseJobId/events")
    $null = $sseRequest.Headers.TryAddWithoutValidation('Cookie', $studentACookie)
    $sseResponse = $sseClient.SendAsync($sseRequest, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    Assert-True ([int]$sseResponse.StatusCode -eq 200) 'student opens a task SSE connection before secure-exam restriction'
    $sseStream = $sseResponse.Content.ReadAsStream()
    $sseReader = [System.IO.StreamReader]::new($sseStream)
    $initialSse = Read-SseEvent -Reader $sseReader
    Assert-True ($initialSse.Event -eq 'job' -and $initialSse.Data.Contains($sseJobId)) 'pre-existing task SSE connection initially publishes its job state'

    Invoke-DbSql -Sql "UPDATE jobs SET progress=17,updated_at=now() WHERE id='$sseJobId';" | Out-Null
    $updatedSse = Read-SseEvent -Reader $sseReader
    $updatedSseValue = $updatedSse.Data | ConvertFrom-Json
    Assert-True ($updatedSse.Event -eq 'job' -and $updatedSseValue.id -eq $sseJobId -and $updatedSseValue.progress -eq 17) 'the same stream emits a committed job-state change'

    $accessRequest = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, "$($script:ApiRoot)/access-events")
    $null = $accessRequest.Headers.TryAddWithoutValidation('Cookie', $studentACookie)
    $accessResponse = $sseClient.SendAsync($accessRequest, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    Assert-True ([int]$accessResponse.StatusCode -eq 200) 'student opens an authenticated access-mode stream'
    $accessReader = [System.IO.StreamReader]::new($accessResponse.Content.ReadAsStream())
    $initialAccess = Read-SseEvent -Reader $accessReader
    $initialAccessValue = $initialAccess.Data | ConvertFrom-Json
    Assert-True ($initialAccess.Event -eq 'access' -and $initialAccessValue.access_mode -eq 'normal' -and $null -eq $initialAccessValue.required_exam_id) 'access-mode stream sends the initial normal state'

    $secureFirstRoster = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $secureRosterRequest
    Assert-Status $secureFirstRoster 200 'teacher creates a secure roster for an active class student'
    $restrictedAccess = Read-SseEvent -Reader $accessReader
    $restrictedAccessValue = $restrictedAccess.Data | ConvertFrom-Json
    Assert-True ($restrictedAccess.Event -eq 'access' -and $restrictedAccessValue.access_mode -eq 'exam' -and $restrictedAccessValue.required_exam_id -eq $secureId) 'existing access-mode stream publishes the assigned examination on activation'
    $secureSse = $null
    $secureSseClosed = $false
    $bufferedJobEvents = 0
    for ($sseAttempt = 0; $sseAttempt -lt 6; $sseAttempt++) {
        $candidate = Read-SseEvent -Reader $sseReader -TimeoutSeconds 4
        if ($candidate.Event -eq 'error') {
            $secureSse = $candidate
            break
        }
        if ([string]::IsNullOrEmpty($candidate.Event) -and [string]::IsNullOrEmpty($candidate.Data)) {
            $secureSseClosed = $true
            break
        }
        if ($candidate.Event -eq 'job') {
            $bufferedJobEvents++
        }
    }
    Assert-True (
        $secureSseClosed -or
        ($null -ne $secureSse -and $secureSse.Data.Contains('安全考试期间任务状态推送已停止'))
    ) 'an existing non-exam SSE connection terminates after secure-exam restriction becomes active'
    Assert-True ($bufferedJobEvents -le 2) 'secure-exam activation allows only already-buffered task events before terminating the stream'
    $sseReader.Dispose()
    $sseResponse.Dispose()
    $sseRequest.Dispose()
    Invoke-DbSql -Sql "DELETE FROM jobs WHERE id='$sseJobId';" | Out-Null
    $secureSecondRoster = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ starts_at = $secureStarts; ends_at = $secureEnds; participants = @($studentAId, $studentBId) }
    Assert-Status $secureSecondRoster 200 'teacher replaces the secure roster with multiple participants'
    $secureRoster = Invoke-Api -Method GET -Path "/api/v1/assessments/$secureId/secure" -Cookie $teacherCookie
    Assert-Status $secureRoster 200 'teacher reads secure policies and participants'
    Assert-True (@($secureRoster.Json.items | Where-Object { $_.enabled -eq $true }).Count -eq 1) 'only the current secure roster remains enabled'
    $activeSecurePolicy = @($secureRoster.Json.items | Where-Object { $_.enabled -eq $true })[0]
    Assert-True (@($activeSecurePolicy.participants).Count -eq 2) 'secure roster contains both selected students'
    $secureEnableHistory = @($secureRoster.Json.history | Where-Object { $_.action -eq 'secure_exam_enabled' })
    Assert-True ($secureEnableHistory.Count -eq 2) 'secure policy response records each enable or replacement operation'
    $latestSecureEnable = $secureEnableHistory[0]
    Assert-True ($latestSecureEnable.actor_id -eq $teacherId -and -not [string]::IsNullOrWhiteSpace([string]$latestSecureEnable.created_at)) 'secure enable history records the acting teacher and operation time'
    Assert-True (@($latestSecureEnable.details.participants).Count -eq 2 -and @($latestSecureEnable.details.replaced_policy_ids).Count -eq 1) 'secure enable history records the selected roster and replaced policy'
    $secureDatabaseEnd = Invoke-DbSql -Sql "SELECT ends_at::text FROM secure_exams WHERE assessment_id='$secureId' AND enabled ORDER BY starts_at DESC LIMIT 1;"
    $secureDatabaseEndTime = [DateTimeOffset]::Parse($secureDatabaseEnd)
    Assert-True ([Math]::Abs(($secureDatabaseEndTime - $secureEndsTime).TotalSeconds) -lt 0.001) 'secure roster persists the requested UTC end time'
    $secureConflict = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureOtherId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ starts_at = $secureStarts; ends_at = $secureEnds; participants = @($studentAId) }
    Assert-Status $secureConflict 400 'overlapping secure exams cannot reserve the same student'
    $secureClassLocked = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentACookie
    Assert-Status $secureClassLocked 423 'active secure exam restricts unrelated class routes'
    $secureMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $studentACookie
    Assert-Status $secureMe 200 'student can still read their identity during a secure exam'
    $unrelatedAssessmentLocked = Invoke-Api -Method GET -Path "/api/v1/assessments/$manualId" -Cookie $studentACookie
    Assert-Status $unrelatedAssessmentLocked 423 'active secure exam blocks unrelated assessment access'
    $secureDetail = Invoke-Api -Method GET -Path "/api/v1/assessments/$secureId" -Cookie $studentACookie
    Assert-Status $secureDetail 200 'student can access the assigned secure examination'
    $secureStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureId/start" -Cookie $studentACookie -Origin $AllowedOrigin
    Assert-Status $secureStart 200 'secure roster student starts the assigned examination'
    $secureAttemptId = [string]$secureStart.Json.attempt_id
    $secureDeadline = [DateTimeOffset]::Parse([string]$secureStart.Json.deadline)
    Assert-True ($secureDeadline -le $secureEndsTime.AddSeconds(2) -and $secureDeadline -gt $secureEndsTime.AddMinutes(-1)) 'secure attempt deadline is capped by the roster end time'
    $excludedWorkingStudent = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ starts_at = $secureStarts; ends_at = $secureEnds; participants = @($studentBId) }
    Assert-Status $excludedWorkingStudent 400 'teacher cannot exclude a student with an active examination attempt'
    $delayedWorkingExam = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ starts_at = [DateTimeOffset]::UtcNow.AddMinutes(5).ToString('O'); ends_at = $secureEnds; participants = @($studentAId, $studentBId) }
    Assert-Status $delayedWorkingExam 400 'teacher cannot delay an examination while students are working'
    $secureAttemptWorking = Invoke-Api -Method GET -Path "/api/v1/attempts/$secureAttemptId" -Cookie $studentACookie
    Assert-Status $secureAttemptWorking 200 'secure student can read their own working attempt'
    Assert-True (-not ($secureAttemptWorking.Json.questions[0].Keys -contains 'answer')) 'secure attempt hides correct answers while working'
    Assert-True ($secureAttemptWorking.Json.questions[0].attachments[0].id -eq $secureAttachmentId) 'secure attempt snapshot includes the approved question attachment'
    Assert-True ($secureAttemptWorking.Json.config.disable_copy_paste -eq $true -and $secureAttemptWorking.Json.config.require_fullscreen -eq $true) 'secure attempt exposes copy-paste and fullscreen behavior controls'
    $behaviorKinds = @('visibility_hidden','visibility_visible','fullscreen_enter','fullscreen_exit','paste_blocked','copy_blocked','reconnected','window_blur','shortcut_blocked','context_menu_blocked','drag_blocked','print_requested')
    foreach ($behaviorKind in $behaviorKinds) {
        $behaviorEvent = Invoke-Api -Method POST -Path "/api/v1/attempts/$secureAttemptId/events" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{ kind = $behaviorKind; details = @{ source = 'assessment-http'; marker = $behaviorKind } }
        Assert-Status $behaviorEvent 200 "student records allowed examination behavior event $behaviorKind"
    }
    $invalidBehaviorEvent = Invoke-Api -Method POST -Path "/api/v1/attempts/$secureAttemptId/events" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{ kind = 'unsupported_client_event'; details = @{} }
    Assert-Status $invalidBehaviorEvent 400 'examination behavior endpoint rejects an unrecognized event type'
    $behaviorRows = Invoke-DbSql -Sql "SELECT string_agg(kind,',' ORDER BY kind) FROM exam_events WHERE attempt_id='$secureAttemptId';"
    foreach ($behaviorKind in $behaviorKinds) {
        Assert-True ($behaviorRows -match [regex]::Escape($behaviorKind)) "examination behavior event $behaviorKind persists in exam_events"
    }
    $oversizedEvent = Invoke-Api -Method POST -Path "/api/v1/attempts/$secureAttemptId/events" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{kind='window_blur';details=@{marker=('x' * 1500)}}
    Assert-Status $oversizedEvent 400 'oversized client monitoring data is rejected'
    Invoke-DbSql -Sql "INSERT INTO exam_events(id,attempt_id,kind,details) SELECT gen_random_uuid(),'$secureAttemptId','window_blur',jsonb_build_object('rate_test',true) FROM generate_series(1,120);" | Out-Null
    $rateLimitedEvent = Invoke-Api -Method POST -Path "/api/v1/attempts/$secureAttemptId/events" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{kind='window_blur';details=@{}}
    Assert-Status $rateLimitedEvent 429 'client monitoring writes are rate limited'
    Invoke-DbSql -Sql "DELETE FROM exam_events WHERE attempt_id='$secureAttemptId' AND details->>'rate_test'='true';" | Out-Null
    $genericSecureAttachment = Invoke-Api -Method GET -Path "/api/v1/assets/$secureAttachmentId" -Cookie $studentACookie
    Assert-Status $genericSecureAttachment 423 'secure exam blocks the generic asset address even for an exam attachment'
    $scopedSecureAttachment = Invoke-Api -Method GET -Path "/api/v1/attempts/$secureAttemptId/assets/$secureAttachmentId" -Cookie $studentACookie
    Assert-Status $scopedSecureAttachment 200 'secure student reads an attachment through the current attempt scope'
    Assert-True ($scopedSecureAttachment.Body.Contains('SECURE_ATTACHED_TEXT_2026')) 'attempt-scoped attachment returns the expected file'
    Assert-True ([string]$scopedSecureAttachment.Headers['Cache-Control'] -match 'no-store') 'secure attempt attachment disables browser caching'
    $unrelatedScopedAttachment = Invoke-Api -Method GET -Path "/api/v1/attempts/$secureAttemptId/assets/$unrelatedAttachmentId" -Cookie $studentACookie
    Assert-Status $unrelatedScopedAttachment 404 'attempt scope rejects an unrelated asset id'
    $secureSubmit = Invoke-Api -Method POST -Path "/api/v1/attempts/$secureAttemptId/submit" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{ version = 0; answers = @{ 'secure-choice' = 'secure-choice-correct' } }
    Assert-Status $secureSubmit 200 'secure student can submit their assigned attempt'
    $lateEvent = Invoke-Api -Method POST -Path "/api/v1/attempts/$secureAttemptId/events" -Cookie $studentACookie -Origin $AllowedOrigin -Body @{kind='window_blur';details=@{}}
    Assert-Status $lateEvent 403 'submitted attempts reject new client monitoring events'
    $secureAttemptSubmitted = Invoke-Api -Method GET -Path "/api/v1/attempts/$secureAttemptId" -Cookie $studentACookie
    Assert-Status $secureAttemptSubmitted 200 'secure student can read their submitted attempt'
    Assert-True (@($secureAttemptSubmitted.Json.questions).Count -eq 0 -and @($secureAttemptSubmitted.Json.answers.Keys).Count -eq 0) 'secure submitted attempt hides questions and answers'
    $submittedAttachment = Invoke-Api -Method GET -Path "/api/v1/attempts/$secureAttemptId/assets/$secureAttachmentId" -Cookie $studentACookie
    Assert-Status $submittedAttachment 403 'submitted secure attempt no longer serves question attachments before roster release'
    $secureStillLocked = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentBCookie
    Assert-Status $secureStillLocked 423 'submission does not release the secure roster'
    $secureRelease = Invoke-Api -Method POST -Path "/api/v1/assessments/$secureId/secure" -Cookie $teacherCookie -Origin $AllowedOrigin -Body @{ enabled = $false }
    Assert-Status $secureRelease 200 'teacher releases all secure policies for the examination'
    $releasedAccess = Read-SseEvent -Reader $accessReader
    $releasedAccessValue = $releasedAccess.Data | ConvertFrom-Json
    Assert-True ($releasedAccess.Event -eq 'access' -and $releasedAccessValue.access_mode -eq 'normal' -and $null -eq $releasedAccessValue.required_exam_id) 'existing access-mode stream publishes restoration of normal access'
    $accessReader.Dispose()
    $accessResponse.Dispose()
    $accessRequest.Dispose()
    $sseClient.Dispose()
    $sseHandler.Dispose()
    $secureAfterRelease = Invoke-Api -Method GET -Path "/api/v1/assessments/$secureId/secure" -Cookie $teacherCookie
    Assert-True (@($secureAfterRelease.Json.items | Where-Object { $_.enabled -eq $true }).Count -eq 0) 'release disables every secure policy for the examination'
    $secureDisableHistory = @($secureAfterRelease.Json.history | Where-Object { $_.action -eq 'secure_exam_disabled' })
    Assert-True ($secureDisableHistory.Count -eq 1) 'secure policy response records the manual release operation'
    $secureReleaseAudit = $secureDisableHistory[0]
    Assert-True ($secureReleaseAudit.actor_id -eq $teacherId -and -not [string]::IsNullOrWhiteSpace([string]$secureReleaseAudit.created_at)) 'secure release history records the acting teacher and operation time'
    Assert-True ($secureReleaseAudit.details.reason -eq 'manual' -and @($secureReleaseAudit.details.policy_ids).Count -eq 1) 'secure release history records the disabled policy'
    $secureAuditActions = Invoke-DbSql -Sql "SELECT string_agg(action,',' ORDER BY created_at) FROM audit_log WHERE class_id='$classAId' AND details->>'assessment_id'='$secureId' AND action LIKE 'secure_exam_%';"
    Assert-True ($secureAuditActions -match 'secure_exam_enabled' -and $secureAuditActions -match 'secure_exam_disabled') 'secure exam enable and release operations persist in audit_log'
    foreach ($cookie in @($studentACookie, $studentBCookie)) {
        $releasedClass = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $cookie
        Assert-Status $releasedClass 200 'all secure roster students regain class access after release'
    }

    if ($SkipTimeoutWorker) {
        Write-Output 'Skipped timeout worker integration because this run must not claim unrelated queued jobs.'
    }
    else {
        $timeoutQuestion = @{ id = 'timeout-open'; type = 'open'; prompt = 'Automatic timeout submission'; points = 5 }
        $timeoutConfig = @{ duration_minutes = 20; max_attempts = 1; single_session = $false }
        $timeoutBody = New-AssessmentBody -Title 'Automatic timeout submission' -Mode 'homework' -Config $timeoutConfig -Questions @($timeoutQuestion)
        $timeoutCreate = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/assessments" -Cookie $teacherCookie -Origin $AllowedOrigin -Body $timeoutBody
        Assert-Status $timeoutCreate 200 'teacher creates an assessment for timeout submission'
        $timeoutId = [string]$timeoutCreate.Json.id
        $timeoutStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$timeoutId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
        Assert-Status $timeoutStart 200 'student starts the timeout assessment'
        $timeoutAttemptId = [string]$timeoutStart.Json.attempt_id
        $timeoutSave = Invoke-Api -Method PATCH -Path "/api/v1/attempts/$timeoutAttemptId/answers" -Cookie $studentBCookie -Origin $AllowedOrigin -Body @{ version = 0; answers = @{ 'timeout-open' = 'Saved before the deadline' } }
        Assert-Status $timeoutSave 200 'student saves an answer before timeout'
        $brokenStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$timeoutId/start" -Cookie $studentACookie -Origin $AllowedOrigin
        Assert-Status $brokenStart 200 'another student starts the timeout assessment'
        $brokenAttempt = [string]$brokenStart.Json.attempt_id
        $leaseStart = Invoke-Api -Method POST -Path "/api/v1/assessments/$privateId/start" -Cookie $studentBCookie -Origin $AllowedOrigin
        Assert-Status $leaseStart 200 'student starts a separate attempt for final judging lease recovery'
        $leaseAttempt = [string]$leaseStart.Json.attempt_id
        $leaseSubmission = Invoke-Api -Method POST -Path "/api/v1/attempts/$leaseAttempt/submit" -Cookie $studentBCookie -Origin $AllowedOrigin -Body @{ version = 0; answers = $privateAnswers }
        Assert-Status $leaseSubmission 200 'student submits the judging recovery fixture'
        $leaseJobId = [string]$leaseSubmission.Json.jobs[0].job_id
        Invoke-DbSql -Sql "UPDATE jobs SET status='running',tries=3,lease_id=gen_random_uuid(),locked_at=now()-interval '5 minutes',heartbeat_at=now()-interval '5 minutes' WHERE id='$leaseJobId';" | Out-Null
        Ensure-TestWorker -TestAttemptId $timeoutAttemptId
        Invoke-DbSql -Sql "UPDATE attempts SET deadline=CASE WHEN id='$brokenAttempt' THEN now()-interval '10 seconds' ELSE now()-interval '1 second' END, questions=CASE WHEN id='$brokenAttempt' THEN '{}'::jsonb ELSE questions END WHERE id IN ('$brokenAttempt','$timeoutAttemptId');" | Out-Null
        $leaseDeadline = [DateTimeOffset]::UtcNow.AddSeconds(20)
        do {
            $leaseState = Invoke-DbSql -Sql "SELECT j.status||'|'||(t.grading->'private-java'->>'status') FROM jobs j JOIN attempts t ON t.id='$leaseAttempt' WHERE j.id='$leaseJobId';"
            if ($leaseState -eq 'failed|error') { break }
            Start-Sleep -Milliseconds 200
        } while ([DateTimeOffset]::UtcNow -lt $leaseDeadline)
        Assert-True ($leaseState -eq 'failed|error') 'final expired judging lease and related grade fail atomically'
        $expiredJob = Invoke-Api -Method GET -Path "/api/v1/jobs/$leaseJobId" -Cookie $teacherCookie
        Assert-Status $expiredJob 200 'teacher reads the recovered task'
        Assert-True ($expiredJob.Json.execution_ms -ge 300000) 'an expired final attempt retains its execution time'
        $timeoutStatus = 'working'
        for ($poll = 0; $poll -lt 30; $poll++) {
            $timeoutStatus = Invoke-DbSql -Sql "SELECT status FROM attempts WHERE id='$timeoutAttemptId';"
            if ($timeoutStatus -ne 'working') {
                break
            }
            Start-Sleep -Seconds 1
        }
        Assert-True ($timeoutStatus -eq 'submitted') 'worker automatically submits an expired open-response attempt'
        $timeoutState = Invoke-DbSql -Sql "SELECT status||'|'||(answers->>'timeout-open')||'|'||(submitted_at=deadline)::text FROM attempts WHERE id='$timeoutAttemptId';"
        Assert-True ($timeoutState -eq 'submitted|Saved before the deadline|true') 'automatic timeout submission preserves the saved response and records the attempt deadline'
        $brokenState = Invoke-DbSql -Sql "SELECT status||'|'||(auto_submit_retry_at>now())::text FROM attempts WHERE id='$brokenAttempt';"
        Assert-True ($brokenState -eq 'working|true') 'a malformed historical attempt is deferred without blocking other submissions'
        Invoke-DbSql -Sql "UPDATE attempts SET questions=(SELECT questions FROM attempts WHERE id='$timeoutAttemptId'),auto_submit_retry_at=now()-interval '1 second' WHERE id='$brokenAttempt';" | Out-Null
        for ($poll = 0; $poll -lt 30; $poll++) {
            $brokenState = Invoke-DbSql -Sql "SELECT status||'|'||(auto_submit_retry_at IS NULL)::text FROM attempts WHERE id='$brokenAttempt';"
            if ($brokenState -eq 'graded|true') { break }
            Start-Sleep -Seconds 1
        }
        Assert-True ($brokenState -eq 'graded|true') 'a repaired attempt can be automatically submitted on retry'
        $timeoutTeacherAttempt = Invoke-Api -Method GET -Path "/api/v1/attempts/$timeoutAttemptId" -Cookie $teacherCookie
        Assert-Status $timeoutTeacherAttempt 200 'teacher reads the automatically submitted attempt'
        Assert-True ($timeoutTeacherAttempt.Json.grading['timeout-open'].status -eq 'manual') 'timeout submission leaves open response available for manual grading'
    }
}
finally {
    if ($null -ne $script:TemporaryWorker) {
        $worker = Get-Process -Id $script:TemporaryWorker.Id -ErrorAction SilentlyContinue
        if ($null -ne $worker -and $worker.Path -eq $script:WorkerExecutable) {
            Stop-Process -Id $worker.Id
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($script:TemporaryWorkerId)) {
        try {
            Invoke-DbSql -Sql "DELETE FROM worker_capabilities WHERE id='$script:TemporaryWorkerId';" | Out-Null
        }
        catch {
            Write-Output 'Temporary worker capability cleanup failed.'
        }
    }
    if ($seeded) {
        $cleanupSql = @"
BEGIN;
DELETE FROM exam_events WHERE attempt_id IN (SELECT id FROM attempts WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id IN ('$classAId','$classBId')));
DELETE FROM quality_reports WHERE attempt_id IN (SELECT id FROM attempts WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id IN ('$classAId','$classBId')));
DELETE FROM secure_exam_participants WHERE policy_id IN (SELECT id FROM secure_exams WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id IN ('$classAId','$classBId')));
DELETE FROM secure_exams WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id IN ('$classAId','$classBId'));
DELETE FROM attempts WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id IN ('$classAId','$classBId'));
DELETE FROM jobs WHERE class_id IN ('$classAId','$classBId') OR owner_id IN ('$teacherId','$studentAId','$studentBId','$outsideStudentId','$otherTeacherId');
DELETE FROM audit_log WHERE class_id IN ('$classAId','$classBId');
DELETE FROM question_bank WHERE class_id IN ('$classAId','$classBId');
DELETE FROM assessments WHERE class_id IN ('$classAId','$classBId');
DELETE FROM assets WHERE owner_id IN ('$teacherId','$studentAId','$studentBId','$outsideStudentId','$otherTeacherId');
DELETE FROM progress WHERE class_id IN ('$classAId','$classBId');
DELETE FROM learning_events WHERE class_id IN ('$classAId','$classBId');
DELETE FROM members WHERE class_id IN ('$classAId','$classBId') OR user_id IN ('$teacherId','$studentAId','$studentBId','$outsideStudentId','$otherTeacherId');
DELETE FROM sessions WHERE user_id IN ('$teacherId','$studentAId','$studentBId','$outsideStudentId','$otherTeacherId');
DELETE FROM classes WHERE id IN ('$classAId','$classBId');
DELETE FROM users WHERE id IN ('$teacherId','$studentAId','$studentBId','$outsideStudentId','$otherTeacherId');
COMMIT;
SELECT 'remaining_test_users',count(*) FROM users WHERE id IN ('$teacherId','$studentAId','$studentBId','$outsideStudentId','$otherTeacherId');
SELECT 'remaining_test_classes',count(*) FROM classes WHERE id IN ('$classAId','$classBId');
SELECT 'remaining_test_assessments',count(*) FROM assessments WHERE class_id IN ('$classAId','$classBId');
"@
        try {
            $cleanupResult = Invoke-DbSql -Sql $cleanupSql
            Write-Output 'Cleaned up isolated assessment integration database records.'
            Write-Output $cleanupResult
        }
        catch {
            Write-Output 'Assessment integration database cleanup failed.'
            throw
        }
    }
    $script:HttpClient.Dispose()
}
