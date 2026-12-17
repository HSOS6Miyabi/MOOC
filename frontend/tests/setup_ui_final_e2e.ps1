param(
    [string]$ConfigPath = '',
    [string]$PostgresContainer = '',
    [string]$Database = '',
    [string]$DatabaseUser = '',
    [string]$DatabaseUrl = $env:DATABASE_URL,
    [string]$Origin = 'http://localhost:5174',
    [string]$StoragePath = $env:SMARTCOURSE_TEST_STORAGE_PATH,
    [switch]$Cleanup,
    [switch]$RefreshTeacherSession
)

$ErrorActionPreference = 'Stop'
$workspaceRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if ([string]::IsNullOrWhiteSpace($StoragePath)) {
    $StoragePath = Join-Path $workspaceRoot '.local/storage-browser'
}
else {
    $StoragePath = [System.IO.Path]::GetFullPath($StoragePath, $workspaceRoot)
}
$pdfFixturePath = Join-Path $workspaceRoot 'frontend/tests/fixtures/pdfjs-preview-sample.pdf'
if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $ConfigPath = Join-Path $workspaceRoot '.local\ui-final-e2e-session.json'
}
if ([string]::IsNullOrWhiteSpace($PostgresContainer)) {
    $PostgresContainer = if ([string]::IsNullOrWhiteSpace($env:SMARTCOURSE_TEST_POSTGRES_CONTAINER)) { 'smartcourse-postgres' } else { $env:SMARTCOURSE_TEST_POSTGRES_CONTAINER }
}
if ([string]::IsNullOrWhiteSpace($Database)) {
    $Database = if ([string]::IsNullOrWhiteSpace($env:SMARTCOURSE_TEST_POSTGRES_DATABASE)) { 'smartcourse' } else { $env:SMARTCOURSE_TEST_POSTGRES_DATABASE }
}
if ([string]::IsNullOrWhiteSpace($DatabaseUser)) {
    $DatabaseUser = if ([string]::IsNullOrWhiteSpace($env:SMARTCOURSE_TEST_POSTGRES_USER)) { 'smartcourse' } else { $env:SMARTCOURSE_TEST_POSTGRES_USER }
}

function Invoke-TestSql {
    param([Parameter(Mandatory)][string]$Sql)
    $psql = Get-Command psql -ErrorAction SilentlyContinue
    if ($psql -and -not [string]::IsNullOrWhiteSpace($DatabaseUrl)) {
        $output = $Sql | & $psql.Source $DatabaseUrl -v ON_ERROR_STOP=1 -A -t -q
    }
    elseif ($IsWindows -and (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
        $output = $Sql | & wsl.exe -d Ubuntu2 -- docker exec -i $PostgresContainer psql -U $DatabaseUser -d $Database -v ON_ERROR_STOP=1 -A -t -q
    }
    else {
        $output = $Sql | & docker exec -i $PostgresContainer psql -U $DatabaseUser -d $Database -v ON_ERROR_STOP=1 -A -t -q
    }
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "PostgreSQL fixture command failed with exit code $exitCode."
    }
    return (($output -join [Environment]::NewLine).Trim())
}

function ConvertTo-SqlLiteral {
    param([Parameter(Mandatory)][string]$Value)
    return "'" + $Value.Replace("'", "''") + "'"
}

function New-SessionToken {
    return [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
}

if ($RefreshTeacherSession) {
    if ($Cleanup) { throw 'Session refresh and cleanup cannot run together.' }
    $ConfigPath = [System.IO.Path]::GetFullPath($ConfigPath)
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
        throw "Fixture configuration was not found: $ConfigPath"
    }
    $fixture = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
    $username = [string]$fixture.users.teacher.username
    $displayName = [string]$fixture.users.teacher.displayName
    if ($username -notmatch '^it-ui-e2e-teacher-[0-9a-f]{8}$' -or [string]::IsNullOrWhiteSpace($displayName)) {
        throw 'Session refresh requires a synthetic UI teacher.'
    }
    $teacher = ConvertTo-SqlLiteral $username
    $teacherName = ConvertTo-SqlLiteral $displayName
    $session = New-SessionToken
    $sessionSql = ConvertTo-SqlLiteral $session
    $teacherId = Invoke-TestSql -Sql "INSERT INTO sessions(token,user_id,expires_at) SELECT $sessionSql,id,now()+interval '8 hours' FROM users WHERE username=$teacher AND display_name=$teacherName AND platform_role='teacher' RETURNING user_id::text;"
    if ($teacherId -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') {
        throw 'The synthetic UI teacher was not found in the configured database.'
    }
    $fixture.users.teacher.session = $session
    $json = $fixture | ConvertTo-Json -Depth 6
    [System.IO.File]::WriteAllText($ConfigPath, $json, [System.Text.UTF8Encoding]::new($false))
    Write-Output 'Refreshed the synthetic UI teacher session.'
    exit 0
}

if ($Cleanup) {
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
        throw "Fixture configuration was not found: $ConfigPath"
    }
    $fixture = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
    foreach ($role in @('teacher', 'student')) {
        $username = [string]$fixture.users.$role.username
        if ($username -notmatch '^it-ui-e2e-(teacher|student)-[0-9a-f]{8}$') {
            throw "Cleanup refused an unexpected synthetic username: $username"
        }
    }
    $teacher = ConvertTo-SqlLiteral ([string]$fixture.users.teacher.username)
    $student = ConvertTo-SqlLiteral ([string]$fixture.users.student.username)
    $assetRows = Invoke-TestSql -Sql "SELECT concat_ws('|',path,COALESCE(preview_path,'')) FROM assets WHERE owner_id IN (SELECT id FROM users WHERE username IN ($teacher,$student)) ORDER BY id;"
    $adminToken = ConvertTo-SqlLiteral ([string]$fixture.users.admin.session)
    $teacherToken = ConvertTo-SqlLiteral ([string]$fixture.users.teacher.session)
    $studentToken = ConvertTo-SqlLiteral ([string]$fixture.users.student.session)
    $cleanupSql = @"
BEGIN;
DELETE FROM exam_events WHERE attempt_id IN (
    SELECT a.id FROM attempts a JOIN assessments e ON e.id=a.assessment_id
    JOIN classes c ON c.id=e.class_id WHERE c.owner_id=(SELECT id FROM users WHERE username=$teacher)
);
DELETE FROM jobs WHERE owner_id IN (SELECT id FROM users WHERE username IN ($teacher,$student))
    OR class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher));
DELETE FROM secure_exam_participants WHERE policy_id IN (
    SELECT s.id FROM secure_exams s JOIN assessments e ON e.id=s.assessment_id
    JOIN classes c ON c.id=e.class_id WHERE c.owner_id=(SELECT id FROM users WHERE username=$teacher)
);
DELETE FROM secure_exams WHERE assessment_id IN (
    SELECT e.id FROM assessments e JOIN classes c ON c.id=e.class_id
    WHERE c.owner_id=(SELECT id FROM users WHERE username=$teacher)
);
DELETE FROM quality_reports WHERE attempt_id IN (
    SELECT a.id FROM attempts a JOIN assessments e ON e.id=a.assessment_id
    JOIN classes c ON c.id=e.class_id WHERE c.owner_id=(SELECT id FROM users WHERE username=$teacher)
);
DELETE FROM attempts WHERE assessment_id IN (
    SELECT e.id FROM assessments e JOIN classes c ON c.id=e.class_id
    WHERE c.owner_id=(SELECT id FROM users WHERE username=$teacher)
);
DELETE FROM ai_messages WHERE conversation_id IN (
    SELECT id FROM ai_conversations WHERE user_id=(SELECT id FROM users WHERE username=$student)
);
DELETE FROM ai_conversations WHERE user_id=(SELECT id FROM users WHERE username=$student);
DELETE FROM learning_events WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher))
    OR user_id=(SELECT id FROM users WHERE username=$student);
DELETE FROM progress WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher))
    OR user_id=(SELECT id FROM users WHERE username=$student);
DELETE FROM comment_images WHERE comment_id IN (
    SELECT id FROM comments WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher))
);
DELETE FROM comments WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher));
DELETE FROM audit_log WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher))
    OR actor_id IN (SELECT id FROM users WHERE username IN ($teacher,$student));
DELETE FROM assessments WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher));
DELETE FROM question_bank WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher));
DELETE FROM invites WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher));
DELETE FROM class_collections WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher));
DELETE FROM members WHERE class_id IN (SELECT id FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher))
    OR user_id IN (SELECT id FROM users WHERE username IN ($teacher,$student));
DELETE FROM classes WHERE owner_id=(SELECT id FROM users WHERE username=$teacher);
DELETE FROM item_images WHERE item_id IN (
    SELECT i.id FROM items i JOIN collections c ON c.id=i.collection_id
    WHERE c.owner_id=(SELECT id FROM users WHERE username=$teacher)
);
DELETE FROM item_revisions WHERE item_id IN (
    SELECT i.id FROM items i JOIN collections c ON c.id=i.collection_id
    WHERE c.owner_id=(SELECT id FROM users WHERE username=$teacher)
);
DELETE FROM items WHERE collection_id IN (SELECT id FROM collections WHERE owner_id=(SELECT id FROM users WHERE username=$teacher));
DELETE FROM collaborators WHERE collection_id IN (SELECT id FROM collections WHERE owner_id=(SELECT id FROM users WHERE username=$teacher));
DELETE FROM collections WHERE owner_id=(SELECT id FROM users WHERE username=$teacher);
DELETE FROM assets WHERE owner_id IN (SELECT id FROM users WHERE username IN ($teacher,$student));
DELETE FROM sessions WHERE token IN ($adminToken,$teacherToken,$studentToken);
DELETE FROM users WHERE username IN ($teacher,$student);
COMMIT;
"@
    Invoke-TestSql -Sql $cleanupSql | Out-Null
    if (-not [string]::IsNullOrWhiteSpace($assetRows) -and (Test-Path -LiteralPath $StoragePath -PathType Container)) {
        $storageRoot = [System.IO.Path]::GetFullPath($StoragePath).TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
        foreach ($row in ($assetRows -split "\r?\n")) {
            if ([string]::IsNullOrWhiteSpace($row)) { continue }
            foreach ($relative in ($row -split '\|', 2)) {
                if ([string]::IsNullOrWhiteSpace($relative)) { continue }
                $candidate = [System.IO.Path]::GetFullPath((Join-Path $StoragePath $relative))
                if (-not $candidate.StartsWith($storageRoot, [StringComparison]::OrdinalIgnoreCase)) {
                    throw "Cleanup refused an asset path outside the configured storage directory: $candidate"
                }
                Remove-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
            }
        }
    }
    Write-Output "Synthetic UI users, class data, and teacher/student-owned assets were removed. Local session file remains at $ConfigPath."
    exit 0
}

if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
    throw "Fixture configuration already exists: $ConfigPath. Choose another -ConfigPath or clean the previous fixture first."
}
$adminId = (Invoke-TestSql -Sql "SELECT id::text FROM users WHERE username='admin';").Trim()
if ([string]::IsNullOrWhiteSpace($adminId)) {
    throw 'The local administrator account was not found in the configured database.'
}
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
$teacherUser = "it-ui-e2e-teacher-$suffix"
$studentUser = "it-ui-e2e-student-$suffix"
$studentNo = "E2E$suffix"
$teacherId = [guid]::NewGuid().ToString()
$studentId = [guid]::NewGuid().ToString()
$teacherSession = New-SessionToken
$studentSession = New-SessionToken
$adminSession = New-SessionToken
$teacherUserSql = ConvertTo-SqlLiteral $teacherUser
$studentUserSql = ConvertTo-SqlLiteral $studentUser
$studentNoSql = ConvertTo-SqlLiteral $studentNo
$teacherNameSql = ConvertTo-SqlLiteral "UI E2E Teacher $suffix"
$studentNameSql = ConvertTo-SqlLiteral "UI E2E Student $suffix"
$teacherEmailSql = ConvertTo-SqlLiteral "$teacherUser@example.test"
$studentEmailSql = ConvertTo-SqlLiteral "$studentUser@example.test"
$teacherIdSql = ConvertTo-SqlLiteral $teacherId
$studentIdSql = ConvertTo-SqlLiteral $studentId
$teacherSessionSql = ConvertTo-SqlLiteral $teacherSession
$studentSessionSql = ConvertTo-SqlLiteral $studentSession
$adminSessionSql = ConvertTo-SqlLiteral $adminSession
$setupSql = @"
BEGIN;
INSERT INTO users(id,username,display_name,platform_role,external_id,student_no,email) VALUES
($teacherIdSql,$teacherUserSql,$teacherNameSql,'teacher',$teacherUserSql,'',$teacherEmailSql),
($studentIdSql,$studentUserSql,$studentNameSql,'student',$studentUserSql,$studentNoSql,$studentEmailSql);
INSERT INTO sessions(token,user_id,expires_at) VALUES
($teacherSessionSql,$teacherIdSql,now()+interval '8 hours'),
($studentSessionSql,$studentIdSql,now()+interval '8 hours'),
($adminSessionSql,'$adminId'::uuid,now()+interval '8 hours');
COMMIT;
"@
Invoke-TestSql -Sql $setupSql | Out-Null
if (-not (Test-Path -LiteralPath $pdfFixturePath -PathType Leaf)) {
    throw "PDF.js test fixture was not found: $pdfFixturePath"
}
$config = [ordered]@{
    origin = $Origin
    pdfFixturePath = $pdfFixturePath
    users = [ordered]@{
        admin = [ordered]@{ username = 'admin'; session = $adminSession }
        teacher = [ordered]@{ username = $teacherUser; displayName = "UI E2E Teacher $suffix"; session = $teacherSession }
        student = [ordered]@{ username = $studentUser; displayName = "UI E2E Student $suffix"; studentNo = $studentNo; session = $studentSession }
    }
}
$configDirectory = Split-Path -Parent $ConfigPath
if (-not (Test-Path -LiteralPath $configDirectory -PathType Container)) {
    $null = New-Item -ItemType Directory -Path $configDirectory -Force
}
$json = $config | ConvertTo-Json -Depth 6
[System.IO.File]::WriteAllText($ConfigPath, $json, [System.Text.UTF8Encoding]::new($false))
Write-Output "Created synthetic teacher/student sessions. Config file: $ConfigPath"
Write-Output "Teacher: $teacherUser; student: $studentUser"
