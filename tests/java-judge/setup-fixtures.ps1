param([string]$DatabaseUrl = $env:DATABASE_URL)

$ErrorActionPreference = 'Stop'
$studentSession = $env:SMARTCOURSE_JAVA_ASYNC_STUDENT_SESSION
$adminSession = $env:SMARTCOURSE_JAVA_ASYNC_ADMIN_SESSION
if ([string]::IsNullOrWhiteSpace($studentSession) -or [string]::IsNullOrWhiteSpace($adminSession)) { throw 'Set SMARTCOURSE_JAVA_ASYNC_STUDENT_SESSION and SMARTCOURSE_JAVA_ASYNC_ADMIN_SESSION.' }
if ($studentSession -notmatch '^[A-Za-z0-9._-]{8,128}$' -or $adminSession -notmatch '^[A-Za-z0-9._-]{8,128}$') { throw 'Session values contain unsupported characters.' }
$studentId = '11111111-1111-4111-8111-111111111111'
$classId = '22222222-2222-4222-8222-222222222222'
$assessmentId = '33333333-3333-4333-8333-333333333333'
$sql = @"
INSERT INTO users(id,username,display_name,email,student_no,department,platform_role,external_id)
VALUES ('11111111-1111-4111-8111-111111111111','java_async_student','Java Async Student','java-async@example.invalid','ASYNC-001','Testing','student','java_async_student')
ON CONFLICT (username) DO UPDATE SET display_name=EXCLUDED.display_name;
INSERT INTO sessions(token,user_id,expires_at) VALUES ('$studentSession','11111111-1111-4111-8111-111111111111',now()+interval '2 hours') ON CONFLICT(token) DO UPDATE SET expires_at=EXCLUDED.expires_at;
INSERT INTO sessions(token,user_id,expires_at) SELECT '$adminSession',id,now()+interval '2 hours' FROM users WHERE username='admin' ON CONFLICT(token) DO UPDATE SET expires_at=EXCLUDED.expires_at;
INSERT INTO classes(id,owner_id,name,description) SELECT '22222222-2222-4222-8222-222222222222',id,'Java Async E2E Class','Synthetic isolated integration fixture' FROM users WHERE username='admin' ON CONFLICT(id) DO NOTHING;
INSERT INTO members(class_id,user_id,role,status) VALUES ('22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','student','active') ON CONFLICT(class_id,user_id) DO UPDATE SET status='active';
INSERT INTO assessments(id,class_id,title,mode,config,questions,published)
VALUES ('33333333-3333-4333-8333-333333333333','22222222-2222-4222-8222-222222222222','Java Async Hidden JUnit','homework','{"duration_minutes":30,"max_attempts":5,"single_session":true,"release_scores":true}'::jsonb,
'[
{"id":"q-pass","type":"java","prompt":"Return 42","points":4,"entrypoint":"Solution","judge_mode":"junit","time_limit_ms":3000,"memory_limit_mb":512,"samples":[{"input":"","expected":"debug-output\n"}],"dependencies":[{"name":"TeacherSupport.java","content":"public class TeacherSupport { static int answer(){ return 42; } }"}],"junit_classes":["HiddenPass"],"junit":[{"name":"HiddenPass.java","content":"import org.junit.jupiter.api.Test; import static org.junit.jupiter.api.Assertions.*; public class HiddenPass { @Test void hiddenPass(){ assertEquals(42, Solution.answer()); } }"}]},
{"id":"q-partial","type":"java","prompt":"Return expected values","points":4,"entrypoint":"Solution","judge_mode":"junit","time_limit_ms":3000,"memory_limit_mb":512,"dependencies":[{"name":"TeacherSupport.java","content":"public class TeacherSupport { static int answer(){ return 42; } }"}],"junit_classes":["HiddenPartialPass","HiddenPartialFail"],"junit_weights":{"HiddenPartialPass":3,"HiddenPartialFail":1},"junit":[{"name":"HiddenPartialPass.java","content":"import org.junit.jupiter.api.Test; import static org.junit.jupiter.api.Assertions.*; public class HiddenPartialPass { @Test void pass(){ assertEquals(42, Solution.answer()); } }"},{"name":"HiddenPartialFail.java","content":"import org.junit.jupiter.api.Test; import static org.junit.jupiter.api.Assertions.*; public class HiddenPartialFail { @Test void fail(){ assertEquals(99, Solution.answer()); } }"}]},
{"id":"q-compile","type":"java","prompt":"Compile failure","points":2,"entrypoint":"Solution","judge_mode":"junit","time_limit_ms":3000,"memory_limit_mb":512,"junit_classes":["HiddenCompile"],"junit":[{"name":"HiddenCompile.java","content":"import org.junit.jupiter.api.Test; public class HiddenCompile { @Test void smoke(){ Solution.answer(); } }"}]}
]'::jsonb,true) ON CONFLICT(id) DO UPDATE SET questions=EXCLUDED.questions,published=true,config=EXCLUDED.config;
DELETE FROM jobs WHERE payload->>'attempt_id' IN (SELECT id::text FROM attempts WHERE assessment_id='33333333-3333-4333-8333-333333333333');
DELETE FROM attempts WHERE assessment_id='33333333-3333-4333-8333-333333333333' AND user_id='11111111-1111-4111-8111-111111111111';
"@
if ([string]::IsNullOrWhiteSpace($DatabaseUrl)) { throw 'Set DATABASE_URL or pass -DatabaseUrl.' }
$psql = Get-Command psql -ErrorAction Stop
$sql | & $psql.Source $DatabaseUrl -v ON_ERROR_STOP=1 -A -t -q
if ($LASTEXITCODE -ne 0) { throw 'fixture SQL failed' }
Write-Output "$studentId`n$classId`n$assessmentId"
