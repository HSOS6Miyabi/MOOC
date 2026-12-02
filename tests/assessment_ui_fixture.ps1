param(
    [string]$DatabaseUrl = 'postgres://smartcourse:smartcourse-local-development@127.0.0.1:15432/smartcourse',
    [switch]$Cleanup,
    [string]$Username = ''
)

$ErrorActionPreference = 'Stop'

function Invoke-DbSql {
    param([Parameter(Mandatory)][string]$Sql)
    $psql = Get-Command psql -ErrorAction SilentlyContinue
    if ($psql -and -not [string]::IsNullOrWhiteSpace($DatabaseUrl)) {
        $output = $Sql | & $psql.Source $DatabaseUrl -v ON_ERROR_STOP=1 -A -t -q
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

function ConvertTo-SqlLiteral {
    param([Parameter(Mandatory)][string]$Value)
    return "'" + $Value.Replace("'", "''") + "'"
}

if ($Cleanup) {
    if ($Username -notmatch '^it-assessment-ui-[0-9a-f]{8}$') {
        throw 'Cleanup requires the exact synthetic username printed by setup.'
    }
    $suffix = $Username.Substring('it-assessment-ui-'.Length)
    $className = "Assessment UI Test Class $suffix"
    $userLiteral = ConvertTo-SqlLiteral $Username
    $classLiteral = ConvertTo-SqlLiteral $className
    $cleanupSql = @"
BEGIN;
DELETE FROM exam_events WHERE attempt_id IN (
    SELECT a.id FROM attempts a JOIN assessments e ON e.id=a.assessment_id
    JOIN classes c ON c.id=e.class_id WHERE c.name=$classLiteral
);
DELETE FROM quality_reports WHERE attempt_id IN (
    SELECT a.id FROM attempts a JOIN assessments e ON e.id=a.assessment_id
    JOIN classes c ON c.id=e.class_id WHERE c.name=$classLiteral
);
DELETE FROM jobs WHERE owner_id=(SELECT id FROM users WHERE username=$userLiteral)
    OR class_id IN (SELECT id FROM classes WHERE name=$classLiteral)
    OR payload->>'attempt_id' IN (
        SELECT a.id::text FROM attempts a JOIN assessments e ON e.id=a.assessment_id
        JOIN classes c ON c.id=e.class_id WHERE c.name=$classLiteral
    );
DELETE FROM secure_exam_participants WHERE policy_id IN (
    SELECT s.id FROM secure_exams s JOIN assessments e ON e.id=s.assessment_id
    JOIN classes c ON c.id=e.class_id WHERE c.name=$classLiteral
);
DELETE FROM secure_exams WHERE assessment_id IN (
    SELECT e.id FROM assessments e JOIN classes c ON c.id=e.class_id WHERE c.name=$classLiteral
);
DELETE FROM attempts WHERE assessment_id IN (
    SELECT e.id FROM assessments e JOIN classes c ON c.id=e.class_id WHERE c.name=$classLiteral
);
DELETE FROM secure_exam_participants WHERE policy_id IN (
    SELECT s.id FROM secure_exams s JOIN assessments e ON e.id=s.assessment_id
    JOIN classes c ON c.id=e.class_id WHERE c.name=$classLiteral
);
DELETE FROM secure_exams WHERE assessment_id IN (
    SELECT e.id FROM assessments e JOIN classes c ON c.id=e.class_id WHERE c.name=$classLiteral
);
DELETE FROM ai_messages WHERE conversation_id IN (
    SELECT id FROM ai_conversations WHERE user_id=(SELECT id FROM users WHERE username=$userLiteral)
);
DELETE FROM ai_conversations WHERE user_id=(SELECT id FROM users WHERE username=$userLiteral);
DELETE FROM learning_events WHERE user_id=(SELECT id FROM users WHERE username=$userLiteral)
    OR class_id IN (SELECT id FROM classes WHERE name=$classLiteral);
DELETE FROM audit_log WHERE actor_id=(SELECT id FROM users WHERE username=$userLiteral)
    OR class_id IN (SELECT id FROM classes WHERE name=$classLiteral);
DELETE FROM assessments WHERE class_id IN (SELECT id FROM classes WHERE name=$classLiteral);
DELETE FROM class_collections WHERE class_id IN (SELECT id FROM classes WHERE name=$classLiteral);
DELETE FROM members WHERE class_id IN (SELECT id FROM classes WHERE name=$classLiteral)
    OR user_id=(SELECT id FROM users WHERE username=$userLiteral);
DELETE FROM classes WHERE name=$classLiteral;
DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE username=$userLiteral);
DELETE FROM users WHERE username=$userLiteral;
COMMIT;
SELECT concat_ws('|','remaining_users',count(*)::text) FROM users WHERE username=$userLiteral;
SELECT concat_ws('|','remaining_classes',count(*)::text) FROM classes WHERE name=$classLiteral;
"@
    Invoke-DbSql -Sql $cleanupSql
    exit 0
}

if ([string]::IsNullOrWhiteSpace($DatabaseUrl)) {
    throw 'Provide -DatabaseUrl to document the test database used for this fixture.'
}

$adminId = Invoke-DbSql -Sql "SELECT id FROM users WHERE username='admin';"
if ([string]::IsNullOrWhiteSpace($adminId)) {
    throw 'The seeded administrator account was not found.'
}

$suffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
$username = "it-assessment-ui-$suffix"
$displayName = "Assessment UI Student $suffix"
$className = "Assessment UI Test Class $suffix"
$assessmentTitle = "Assessment UI Test Exam $suffix"
$userId = [guid]::NewGuid().ToString()
$classId = [guid]::NewGuid().ToString()
$assessmentId = [guid]::NewGuid().ToString()
$sessionToken = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')

$now = [DateTimeOffset]::UtcNow
$config = @{
    duration_minutes = 60
    max_attempts = 3
    single_session = $true
    shuffle_questions = $false
    shuffle_options = $false
    opens_at = $now.AddMinutes(-5).ToString('O')
    closes_at = $now.AddHours(8).ToString('O')
    answer_release_at = $now.AddHours(8).ToString('O')
    release_scores = $true
}
$questions = @(
    @{
        id = 'ui-choice'
        type = 'single'
        prompt = 'Which expression evaluates to true for x equal to five?'
        points = 2
        options = @(
            @{ id = 'ui-choice-a'; text = 'x equals five' },
            @{ id = 'ui-choice-b'; text = 'x is less than five' }
        )
        answer = 'ui-choice-a'
        explanation = 'The equality expression is true when both values match.'
    },
    @{
        id = 'ui-fill'
        type = 'fill'
        prompt = 'Enter the keyword used to declare an immutable binding in Rust.'
        points = 2
        answer = @('let')
        trim = $true
        ignore_case = $true
    },
    @{
        id = 'ui-open'
        type = 'open'
        prompt = 'In one or two sentences, explain why a function parameter should have a clear type.'
        points = 3
    }
)
$configJson = ConvertTo-Json -InputObject $config -Depth 20 -Compress
$questionsJson = ConvertTo-Json -InputObject $questions -Depth 20 -Compress
$usernameLiteral = ConvertTo-SqlLiteral $username
$displayNameLiteral = ConvertTo-SqlLiteral $displayName
$classNameLiteral = ConvertTo-SqlLiteral $className
$assessmentTitleLiteral = ConvertTo-SqlLiteral $assessmentTitle
$tokenLiteral = ConvertTo-SqlLiteral $sessionToken
$configLiteral = ConvertTo-SqlLiteral $configJson
$questionsLiteral = ConvertTo-SqlLiteral $questionsJson

$setupSql = @"
BEGIN;
INSERT INTO users(id,username,display_name,platform_role,external_id)
VALUES('$userId',$usernameLiteral,$displayNameLiteral,'student',$usernameLiteral);
INSERT INTO sessions(token,user_id,expires_at)
VALUES($tokenLiteral,'$userId',now()+interval '8 hours');
INSERT INTO classes(id,owner_id,name,description)
VALUES('$classId','$adminId',$classNameLiteral,'Synthetic assessment UI test class');
INSERT INTO members(class_id,user_id,role,status) VALUES
('$classId','$adminId','teacher','active'),
('$classId','$userId','student','active');
INSERT INTO assessments(id,class_id,title,mode,config,questions,published)
VALUES('$assessmentId','$classId',$assessmentTitleLiteral,'exam',$configLiteral::jsonb,$questionsLiteral::jsonb,true);
COMMIT;
"@
Invoke-DbSql -Sql $setupSql | Out-Null

$fixture = @{
    username = $username
    display_name = $displayName
    platform_role = 'student'
    class_name = $className
    class_id = $classId
    assessment_title = $assessmentTitle
    assessment_id = $assessmentId
    session_cookie = "smartcourse_session=$sessionToken"
    cookie_instructions = "Set the smartcourse_session cookie for http://localhost:5173 in the Playwright browser context."
}
ConvertTo-Json -InputObject $fixture -Depth 4
