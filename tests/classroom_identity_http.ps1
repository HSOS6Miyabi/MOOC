param(
    [switch]$ClassroomOnly,
    [switch]$IdentityOnly,
    [string]$ServerRoot = 'http://127.0.0.1:18300',
    [string]$AllowedOrigin = 'http://localhost:5173',
    [string]$DatabaseUrl = $env:DATABASE_URL,
    [string]$FallbackServerRoot = '',
    [switch]$SkipAdminLogin
)

$ErrorActionPreference = 'Stop'
if ($ClassroomOnly -and $IdentityOnly) {
    throw 'Select at most one focused test mode.'
}

$script:ServerRoot = $ServerRoot
$script:ApiRoot = "$($script:ServerRoot)/api/v1"
$script:AllowedOrigin = $AllowedOrigin
$script:DatabaseUrl = $DatabaseUrl
$script:HttpHandler = [System.Net.Http.HttpClientHandler]::new()
$script:HttpHandler.AllowAutoRedirect = $false
$script:HttpClient = [System.Net.Http.HttpClient]::new($script:HttpHandler)
$script:HttpClient.Timeout = [TimeSpan]::FromSeconds(15)

function Invoke-Api {
    param(
        [Parameter(Mandatory)][string]$Method,
        [Parameter(Mandatory)][string]$Path,
        [string]$Cookie,
        [string]$Origin,
        [hashtable]$Body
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
        $json = ConvertTo-Json -InputObject $Body -Depth 20 -Compress
        $request.Content = [System.Net.Http.StringContent]::new(
            $json,
            [System.Text.Encoding]::UTF8,
            'application/json'
        )
    }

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
            $payload = ConvertFrom-Json -InputObject $responseBody -AsHashtable
        }
        catch {
            $payload = $null
        }
    }
    $result = [pscustomobject]@{
        Status = [int]$response.StatusCode
        Headers = $headers
        Json = $payload
        Body = $responseBody
    }
    $response.Dispose()
    $request.Dispose()
    return $result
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

function Get-CookieValue {
    param([pscustomobject]$Response, [string]$Name)
    $setCookie = $Response.Headers['Set-Cookie']
    foreach ($value in @($setCookie)) {
        if ($value -match "(?:^|,\\s*)$([regex]::Escape($Name))=([^;]+)") {
            return $Matches[1]
        }
    }
    throw "Response did not set the expected $Name cookie."
}

function ConvertTo-SqlList {
    param([string[]]$Values)
    if ($Values.Count -eq 0) {
        return 'NULL'
    }
    return (($Values | ForEach-Object { "'" + $_.Replace("'", "''") + "'" }) -join ',')
}

$suffix = [guid]::NewGuid().ToString('N')
$teacherId = [guid]::NewGuid().ToString()
$otherTeacherId = [guid]::NewGuid().ToString()
$studentId = [guid]::NewGuid().ToString()
$otherStudentId = [guid]::NewGuid().ToString()
$applicantId = [guid]::NewGuid().ToString()
$ldapId = [guid]::NewGuid().ToString()
$classAId = [guid]::NewGuid().ToString()
$classBId = [guid]::NewGuid().ToString()
$identitySecureAssessmentId = [guid]::NewGuid().ToString()
$identitySecurePolicyId = [guid]::NewGuid().ToString()
$teacherName = "it-teacher-$suffix"
$otherTeacherName = "it-other-teacher-$suffix"
$studentName = "it-student-$suffix"
$otherStudentName = "it-other-student-$suffix"
$applicantName = "it-applicant-$suffix"
$ldapName = if ([string]::IsNullOrWhiteSpace($env:SMARTCOURSE_TEST_LDAP_USER)) { "it-ldap-$suffix" } else { $env:SMARTCOURSE_TEST_LDAP_USER }
$teacherSession = "it-session-teacher-$suffix"
$otherTeacherSession = "it-session-other-teacher-$suffix"
$studentSession = "it-session-student-$suffix"
$otherStudentSession = "it-session-other-student-$suffix"
$applicantSession = "it-session-applicant-$suffix"
$ldapDirectSession = "it-session-ldap-$suffix"
$adminDirectSession = "it-session-admin-$suffix"
$classIds = @($classAId, $classBId)
$userNames = @($teacherName, $otherTeacherName, $studentName, $otherStudentName, $applicantName, $ldapName)
$directSessions = @($teacherSession, $otherTeacherSession, $studentSession, $otherStudentSession, $applicantSession, $ldapDirectSession, $adminDirectSession)
$createdSessionCookies = [System.Collections.Generic.List[string]]::new()
$flowNonces = [System.Collections.Generic.List[string]]::new()
$seeded = $false
$createdClassId = $null

try {
    Assert-True (-not [string]::IsNullOrWhiteSpace($env:ADMIN_TOKEN)) 'ADMIN_TOKEN is set for the local server'
    $health = Invoke-Api -Method GET -Path '/api/v1/health'
    Assert-Status $health 200 'health endpoint'
    $page = Invoke-Api -Method GET -Path '/'
    Assert-Status $page 200 'frontend is served by the backend'

    $setupSql = @"
BEGIN;
INSERT INTO users(id,username,display_name,email,platform_role) VALUES
('$teacherId','$teacherName','Integration Teacher','teacher@example.test','teacher'),
('$otherTeacherId','$otherTeacherName','Other Integration Teacher','other-teacher@example.test','teacher'),
('$studentId','$studentName','Integration Student','student@example.test','student'),
('$otherStudentId','$otherStudentName','Other Integration Student','other-student@example.test','student'),
('$applicantId','$applicantName','Integration Applicant','applicant@example.test','student'),
('$ldapId','$ldapName','Existing LDAP Account','existing-ldap@example.test','teacher');
INSERT INTO sessions(token,user_id,expires_at) VALUES
('$teacherSession','$teacherId',now()+interval '2 hours'),
('$otherTeacherSession','$otherTeacherId',now()+interval '2 hours'),
('$studentSession','$studentId',now()+interval '2 hours'),
('$otherStudentSession','$otherStudentId',now()+interval '2 hours'),
('$applicantSession','$applicantId',now()+interval '2 hours'),
('$ldapDirectSession','$ldapId',now()+interval '2 hours');
INSERT INTO sessions(token,user_id,expires_at)
SELECT '$adminDirectSession',id,now()+interval '2 hours' FROM users WHERE username='admin';
INSERT INTO classes(id,owner_id,name,description) VALUES
('$classAId','$teacherId','Integration Class A $suffix','Temporary integration fixture'),
('$classBId','$otherTeacherId','Integration Class B $suffix','Temporary integration fixture');
INSERT INTO members(class_id,user_id,role,status) VALUES
('$classAId','$teacherId','teacher','active'),
('$classBId','$otherTeacherId','teacher','active'),
('$classBId','$teacherId','student','active'),
('$classAId','$studentId','student','active'),
('$classBId','$otherStudentId','student','active');
COMMIT;
"@
    Invoke-DbSql -Sql $setupSql | Out-Null
    $seeded = $true

    $options = Invoke-Api -Method GET -Path '/api/v1/auth/options' -Origin 'https://evil.example'
    Assert-Status $options 200 'read requests are unaffected by a foreign Origin'
    if ($ClassroomOnly) {
        Assert-True ($options.Json.cas -eq $false -and $options.Json.ldap -eq $false) 'optional identity providers are disabled in this server instance'
    }
    else {
        Assert-True ($options.Json.cas -eq $true -and $options.Json.ldap -eq $true) 'CAS and LDAP are advertised as configured'
    }

    $anonymous = Invoke-Api -Method GET -Path '/api/v1/me'
    Assert-Status $anonymous 401 'protected endpoint rejects an anonymous request'

    $badLogin = Invoke-Api -Method POST -Path '/api/v1/auth/admin' -Origin 'https://evil.example' -Body @{ token = $env:ADMIN_TOKEN }
    Assert-Status $badLogin 403 'administrator login rejects a foreign Origin'
    if ($SkipAdminLogin) {
        $adminSession = $adminDirectSession
    }
    else {
        $adminLogin = Invoke-Api -Method POST -Path '/api/v1/auth/admin' -Origin $script:AllowedOrigin -Body @{ token = $env:ADMIN_TOKEN }
        Assert-Status $adminLogin 200 'administrator login creates a session'
        $adminSession = Get-CookieValue $adminLogin 'smartcourse_session'
        $createdSessionCookies.Add($adminSession)
    }
    $adminCookie = "smartcourse_session=$adminSession"
    $adminIdentity = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $adminCookie
    Assert-Status $adminIdentity 200 'administrator session is accepted'
    Assert-True ($adminIdentity.Json.user.platform_role -eq 'admin') 'administrator session returns the administrator role'

    if (-not $IdentityOnly) {
    $teacherCookie = "smartcourse_session=$teacherSession"
    $otherTeacherCookie = "smartcourse_session=$otherTeacherSession"
    $studentCookie = "smartcourse_session=$studentSession"
    $otherStudentCookie = "smartcourse_session=$otherStudentSession"
    $applicantCookie = "smartcourse_session=$applicantSession"
    $ldapDirectCookie = "smartcourse_session=$ldapDirectSession"

    $teacherClasses = Invoke-Api -Method GET -Path '/api/v1/classes' -Cookie $teacherCookie
    Assert-Status $teacherClasses 200 'teacher class list'
    Assert-True (@($teacherClasses.Json.items | Where-Object id -eq $classAId).Count -eq 1) 'teacher sees the class where the account is a teacher'
    Assert-True (@($teacherClasses.Json.items | Where-Object id -eq $classBId).Count -eq 1) 'the same account also sees a different class where it is a student'
    $teacherStudentDetail = Invoke-Api -Method GET -Path "/api/v1/classes/$classBId" -Cookie $teacherCookie
    Assert-Status $teacherStudentDetail 200 'teacher-platform account can read a class where its membership role is student'
    Assert-True ($teacherStudentDetail.Json.my_role -eq 'student') 'class membership role remains student even when the platform role is teacher'
    $teacherStudentMembers = Invoke-Api -Method GET -Path "/api/v1/classes/$classBId/members" -Cookie $teacherCookie
    Assert-Status $teacherStudentMembers 403 'student membership cannot manage members even when the account has a teacher platform role'
    $teacherStudentSettings = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classBId/settings" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ name = 'Cross Role Change' }
    Assert-Status $teacherStudentSettings 403 'student membership cannot manage class settings even when the account has a teacher platform role'

    $studentClasses = Invoke-Api -Method GET -Path '/api/v1/classes' -Cookie $studentCookie
    Assert-Status $studentClasses 200 'student class list'
    Assert-True (@($studentClasses.Json.items | Where-Object id -eq $classAId).Count -eq 1) 'student sees an active member class'
    Assert-True (@($studentClasses.Json.items | Where-Object id -eq $classBId).Count -eq 0) 'student does not see a cross-class record'

    $studentDetail = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentCookie
    Assert-Status $studentDetail 200 'active student can read class details'
    $studentMembers = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/members" -Cookie $studentCookie
    Assert-Status $studentMembers 403 'student cannot manage class members'
    $studentSettings = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/settings" -Cookie $studentCookie -Origin $script:AllowedOrigin -Body @{ name = 'Should Not Change' }
    Assert-Status $studentSettings 403 'student cannot change class settings'
    $crossClass = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/settings" -Cookie $otherTeacherCookie -Origin $script:AllowedOrigin -Body @{ name = 'Cross Class Change' }
    Assert-Status $crossClass 403 'a teacher from another class is denied'
    $studentCreate = Invoke-Api -Method POST -Path '/api/v1/classes' -Cookie $studentCookie -Origin $script:AllowedOrigin -Body @{ name = "it-denied-$suffix" }
    Assert-Status $studentCreate 403 'student cannot create a class'

    $staffPath = "/api/v1/classes/$classAId/staff-roles"
    Assert-Status (Invoke-Api -Method GET -Path $staffPath -Cookie $otherTeacherCookie) 403 'teacher of another class cannot list staff'
    Assert-Status (Invoke-Api -Method GET -Path $staffPath -Cookie $studentCookie) 403 'student cannot list teaching staff assignments'
    $staff = Invoke-Api -Method GET -Path $staffPath -Cookie $teacherCookie
    Assert-Status $staff 200 'class teacher can list teaching staff'
    Assert-True (@($staff.Json.roles | Where-Object kind -eq 'assistant').Count -eq 1) 'assistant role is available'
    Assert-True (@($staff.Json.roles | Where-Object kind -eq 'representative').Count -eq 1) 'representative role is available'
    $staffMember = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $otherTeacherName; role = 'teacher'; status = 'active' }
    Assert-Status $staffMember 200 'owner adds a collaborating teacher'
    Assert-Status (Invoke-Api -Method GET -Path $staffPath -Cookie $otherTeacherCookie) 200 'collaborating teacher can list staff'
    $grantAssistant = Invoke-Api -Method POST -Path $staffPath -Cookie $otherTeacherCookie -Origin $script:AllowedOrigin -Body @{ username = $studentName; kind = 'assistant' }
    Assert-Status $grantAssistant 200 'collaborating teacher can appoint an assistant'
    $grantRepresentative = Invoke-Api -Method POST -Path $staffPath -Cookie $otherTeacherCookie -Origin $script:AllowedOrigin -Body @{ username = $studentName; kind = 'representative' }
    Assert-Status $grantRepresentative 200 'collaborating teacher can appoint a representative'
    $staffDetail = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentCookie
    Assert-Status $staffDetail 200 'student retains class access'
    Assert-True ($staffDetail.Json.my_role -eq 'student' -and $staffDetail.Json.permissions -contains 'class.grade.write') 'assistant authorization preserves student identity'
    Assert-Status (Invoke-Api -Method POST -Path $staffPath -Cookie $studentCookie -Origin $script:AllowedOrigin -Body @{ username = $studentName; kind = 'assistant' }) 403 'assistant cannot assign staff'
    Assert-Status (Invoke-Api -Method POST -Path $staffPath -Cookie $otherTeacherCookie -Origin $script:AllowedOrigin -Body @{ username = $studentName; kind = 'admin' }) 400 'teacher cannot assign arbitrary roles'
    Assert-Status (Invoke-Api -Method POST -Path $staffPath -Cookie $otherTeacherCookie -Origin $script:AllowedOrigin -Body @{ username = $otherStudentName; kind = 'representative' }) 400 'representative must belong to this class'
    Assert-Status (Invoke-Api -Method DELETE -Path "/api/v1/classes/$classBId/staff-roles/$($grantAssistant.Json.id)" -Cookie $otherTeacherCookie -Origin $script:AllowedOrigin) 404 'teacher cannot revoke staff in a different class'
    Assert-Status (Invoke-Api -Method DELETE -Path "$staffPath/$($grantAssistant.Json.id)" -Cookie $otherTeacherCookie -Origin $script:AllowedOrigin) 200 'collaborating teacher can revoke assistant'
    $representativeDetail = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $studentCookie
    Assert-Status $representativeDetail 200 'representative retains student class access'
    Assert-True ($representativeDetail.Json.permissions -contains 'class.discussion.moderate' -and $representativeDetail.Json.permissions -notcontains 'class.grade.write') 'representative can moderate discussion without grading permission'
    Assert-Status (Invoke-Api -Method DELETE -Path "$staffPath/$($grantRepresentative.Json.id)" -Cookie $otherTeacherCookie -Origin $script:AllowedOrigin) 200 'collaborating teacher can revoke representative'
    $ownerGrant = Invoke-Api -Method POST -Path $staffPath -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $studentName; kind = 'representative' }
    Assert-Status $ownerGrant 200 'class owner can appoint representative'
    Assert-Status (Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $studentName; role = 'student'; status = 'removed' }) 200 'teacher removes representative from student roster'
    $staffAfterRemoval = Invoke-Api -Method GET -Path $staffPath -Cookie $teacherCookie
    Assert-Status $staffAfterRemoval 200 'teacher can read updated staff roster'
    Assert-True (@($staffAfterRemoval.Json.items | Where-Object id -eq $ownerGrant.Json.id).Count -eq 0) 'departing student loses representative authorization'
    Assert-Status (Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $studentName; role = 'student'; status = 'active' }) 200 'teacher restores student membership'
    Assert-Status (Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $otherTeacherName; role = 'teacher'; status = 'removed' }) 200 'owner removes collaborating teacher'
    Assert-Status (Invoke-Api -Method GET -Path $staffPath -Cookie $otherTeacherCookie) 403 'removed teacher loses staff management'
    $createdClass = Invoke-Api -Method POST -Path '/api/v1/classes' -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ name = "it-created-$suffix"; description = 'Temporary integration class' }
    Assert-Status $createdClass 201 'teacher can create a class'
    $createdClassId = [string]$createdClass.Json.id
    $classIds += $createdClassId

    $classSettings = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/settings" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ name = "Integration Updated $suffix"; description = 'Updated by test'; archived = $false }
    Assert-Status $classSettings 200 'teacher can change class settings'
    Assert-True ($classSettings.Json.name -eq "Integration Updated $suffix") 'class settings update is persisted'

    $archiveClass = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/settings" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ name = "Integration Updated $suffix"; description = 'Updated by test'; archived = $true }
    Assert-Status $archiveClass 200 'teacher archives a teaching class'
    Assert-True ($archiveClass.Json.archived -eq $true) 'class archive flag is persisted'
    $partialSettings = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/settings" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ name = "Renamed $suffix" }
    Assert-Status $partialSettings 200 'renaming an archived class succeeds'
    Assert-True ($partialSettings.Json.archived -eq $true -and $partialSettings.Json.description -eq 'Updated by test') 'omitted settings preserve archive status and description'
    $invalidSettings = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/settings" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ name = 'Invalid change'; archived = 'false' }
    Assert-Status $invalidSettings 400 'invalid archive state is rejected'
    $unchangedSettings = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $teacherCookie
    Assert-Status $unchangedSettings 200 'class remains readable after an invalid update'
    Assert-True ((Invoke-DbSql -Sql "SELECT name || ':' || archived::text FROM classes WHERE id='$classAId';") -eq "Renamed ${suffix}:true") 'invalid update leaves class settings unchanged'
    $archivedDetail = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie $teacherCookie
    Assert-Status $archivedDetail 200 'archived class history remains readable'
    $archivedMembers = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie
    Assert-Status $archivedMembers 200 'archived class membership history remains readable'
    Assert-True (@($archivedMembers.Json.items).Count -ge 1) 'archiving a class does not remove its member records'
    $unarchiveClass = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/settings" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ name = "Integration Updated $suffix"; description = 'Updated by test'; archived = $false }
    Assert-Status $unarchiveClass 200 'teacher can resume an archived teaching class'

    $members = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie
    Assert-Status $members 200 'teacher can list class members'
    $ownerDowngrade = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $teacherName; role = 'student'; status = 'active' }
    Assert-Status $ownerDowngrade 400 'class owner cannot be downgraded'
    $ownerRow = Invoke-DbSql -Sql "SELECT role || ':' || status FROM members WHERE class_id='$classAId' AND user_id='$teacherId';"
    Assert-True ($ownerRow -eq 'teacher:active') 'owner role remains active after a rejected downgrade'

    $invalidTeacher = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $studentName; role = 'teacher'; status = 'active' }
    Assert-Status $invalidTeacher 400 'student platform account cannot be assigned a teacher membership'

    $memberAdd = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $applicantName; role = 'student'; status = 'pending' }
    Assert-Status $memberAdd 200 'teacher can create a pending membership'
    $invalidMemberStatus = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $applicantName; role = 'student'; status = $true }
    Assert-Status $invalidMemberStatus 400 'non-string membership status is rejected'
    Assert-True ((Invoke-DbSql -Sql "SELECT status FROM members WHERE class_id='$classAId' AND user_id='$applicantId';") -eq 'pending') 'invalid status cannot approve a pending member'
    $pendingList = Invoke-Api -Method GET -Path '/api/v1/classes' -Cookie $applicantCookie
    Assert-Status $pendingList 200 'pending user class list'
    Assert-True (@($pendingList.Json.items | Where-Object id -eq $classAId).Count -eq 0) 'pending membership is excluded from the class list'
    Invoke-DbSql -Sql "UPDATE users SET enabled=false WHERE id='$applicantId';" | Out-Null
    try {
        $disabledApproval = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $applicantName; role = 'student'; status = 'active' }
        Assert-Status $disabledApproval 400 'disabled account cannot become an active member'
    } finally {
        Invoke-DbSql -Sql "UPDATE users SET enabled=true WHERE id='$applicantId';" | Out-Null
    }
    $approval = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $applicantName; role = 'student'; status = 'active' }
    Assert-Status $approval 200 'teacher approves a pending member'
    $approvedList = Invoke-Api -Method GET -Path '/api/v1/classes' -Cookie $applicantCookie
    Assert-True (@($approvedList.Json.items | Where-Object id -eq $classAId).Count -eq 1) 'approved member can see the class'

    $inviteCountBefore = Invoke-DbSql -Sql "SELECT count(*) FROM invites WHERE class_id='$classAId';"
    foreach ($invalidInviteBody in @(@{ max_uses = '2' }, @{ max_uses = 1.5 }, @{ max_uses = 2147483648 }, @{ expires_at = 123 }, @{ approval = 'true' })) {
        $invalidInvite = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/invites" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $invalidInviteBody
        Assert-Status $invalidInvite 400 'malformed invitation fields are rejected'
    }
    Assert-True ((Invoke-DbSql -Sql "SELECT count(*) FROM invites WHERE class_id='$classAId';") -eq $inviteCountBefore) 'invalid invitations do not create records'
    $capacityInvite = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/invites" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ max_uses = 2; approval = $false }
    Assert-Status $capacityInvite 200 'teacher can create an invite link'
    $capacityToken = [string]$capacityInvite.Json.token
    $joinFirst = Invoke-Api -Method POST -Path "/api/v1/join/$capacityToken" -Cookie $otherStudentCookie -Origin $script:AllowedOrigin
    Assert-Status $joinFirst 200 'student can join through an active invite'
    Assert-True ($joinFirst.Json.status -eq 'active') 'non-approval invite activates membership'
    $usesAfterFirst = Invoke-DbSql -Sql "SELECT uses FROM invites WHERE token='$capacityToken';"
    Assert-True ($usesAfterFirst -eq '1') 'first join consumes one use'
    $joinDuplicate = Invoke-Api -Method POST -Path "/api/v1/join/$capacityToken" -Cookie $otherStudentCookie -Origin $script:AllowedOrigin
    Assert-Status $joinDuplicate 200 'repeated join is idempotent'
    $usesAfterDuplicate = Invoke-DbSql -Sql "SELECT uses FROM invites WHERE token='$capacityToken';"
    Assert-True ($usesAfterDuplicate -eq '1') 'repeated join does not consume another use'
    $joinSecond = Invoke-Api -Method POST -Path "/api/v1/join/$capacityToken" -Cookie $otherTeacherCookie -Origin $script:AllowedOrigin
    Assert-Status $joinSecond 200 'second applicant can use the remaining capacity'
    $joinFull = Invoke-Api -Method POST -Path "/api/v1/join/$capacityToken" -Cookie $ldapDirectCookie -Origin $script:AllowedOrigin
    Assert-Status $joinFull 400 'invite rejects another user after reaching its use limit'
    $usesAtLimit = Invoke-DbSql -Sql "SELECT uses FROM invites WHERE token='$capacityToken';"
    Assert-True ($usesAtLimit -eq '2') 'use count stops at the configured limit'
    $joinAtLimit = Invoke-Api -Method POST -Path "/api/v1/join/$capacityToken" -Cookie $otherStudentCookie -Origin $script:AllowedOrigin
    Assert-Status $joinAtLimit 200 'existing member can revisit an exhausted invitation'
    Assert-True ($joinAtLimit.Json.status -eq 'active') 'revisiting preserves membership status'
    Assert-True ((Invoke-DbSql -Sql "SELECT uses FROM invites WHERE token='$capacityToken';") -eq '2') 'revisiting does not consume capacity'

    $parallelTokens = @(foreach ($i in 1..8) {
        $invite = Invoke-Api -Method POST -Path "/api/v1/classes/$createdClassId/invites" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ max_uses = 1; approval = ($i % 2 -eq 0) }
        Assert-Status $invite 200 'teacher creates a concurrent invitation' | Out-Host
        [string]$invite.Json.token
    })
    $pendingRequests = @(foreach ($token in $parallelTokens) {
        $req = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, "$($script:ApiRoot)/join/$token")
        $null = $req.Headers.TryAddWithoutValidation('Cookie', $applicantCookie)
        $null = $req.Headers.TryAddWithoutValidation('Origin', $script:AllowedOrigin)
        [pscustomobject]@{ Request = $req; Task = $script:HttpClient.SendAsync($req) }
    })
    $joinStatuses = @(foreach ($pending in $pendingRequests) {
        $response = $pending.Task.GetAwaiter().GetResult()
        try {
            Assert-True ([int]$response.StatusCode -eq 200) 'concurrent invitation returns success' | Out-Host
            ($response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json).status
        }
        finally {
            $response.Dispose()
            $pending.Request.Dispose()
        }
    })
    $parallelTokenList = ConvertTo-SqlList -Values $parallelTokens
    Assert-True ((Invoke-DbSql -Sql "SELECT SUM(uses) FROM invites WHERE token IN ($parallelTokenList);") -eq '1') 'concurrent invitations consume exactly one use'
    Assert-True (@($joinStatuses | Select-Object -Unique).Count -eq 1) 'concurrent invitations return the same membership status'


    $approvalInvite = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/invites" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ approval = $true }
    Assert-Status $approvalInvite 200 'teacher can create an approval invite'
    $approvalToken = [string]$approvalInvite.Json.token
    $approvalJoin = Invoke-Api -Method POST -Path "/api/v1/join/$approvalToken" -Cookie $ldapDirectCookie -Origin $script:AllowedOrigin
    Assert-Status $approvalJoin 200 'student can request entry through an approval invite'
    Assert-True ($approvalJoin.Json.status -eq 'pending') 'approval invite creates pending membership'
    $approvalPendingList = Invoke-Api -Method GET -Path '/api/v1/classes' -Cookie $ldapDirectCookie
    Assert-Status $approvalPendingList 200 'approval applicant class list'
    Assert-True (@($approvalPendingList.Json.items | Where-Object id -eq $classAId).Count -eq 0) 'approval applicant cannot see the class while pending'
    $inviteApproval = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $ldapName; role = 'student'; status = 'active' }
    Assert-Status $inviteApproval 200 'teacher approves an invite applicant'
    $approvalActiveList = Invoke-Api -Method GET -Path '/api/v1/classes' -Cookie $ldapDirectCookie
    Assert-True (@($approvalActiveList.Json.items | Where-Object id -eq $classAId).Count -eq 1) 'approved invite applicant can see the class'

    $expiredInvite = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/invites" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ expires_at = [DateTimeOffset]::UtcNow.AddMinutes(-2).ToString('O') }
    Assert-Status $expiredInvite 200 'teacher can create an invite with an expiry time'
    $expiredJoin = Invoke-Api -Method POST -Path "/api/v1/join/$($expiredInvite.Json.token)" -Cookie $studentCookie -Origin $script:AllowedOrigin
    Assert-Status $expiredJoin 400 'expired invite cannot be used'

    $disabledInvite = Invoke-Api -Method POST -Path "/api/v1/classes/$classAId/invites" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ approval = $false }
    Assert-Status $disabledInvite 200 'teacher can create an invite for deactivation'
    $disabledToken = [string]$disabledInvite.Json.token
    $invalidToggle = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/invites/$disabledToken" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ enabled = 'false' }
    Assert-Status $invalidToggle 400 'invalid invitation state is rejected'
    Assert-True ((Invoke-DbSql -Sql "SELECT enabled FROM invites WHERE token='$disabledToken';") -eq 't') 'invalid state leaves the invitation enabled'
    $disabled = Invoke-Api -Method PATCH -Path "/api/v1/classes/$classAId/invites/$disabledToken" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ enabled = $false }
    Assert-Status $disabled 200 'teacher can deactivate an invite'
    $disabledJoin = Invoke-Api -Method POST -Path "/api/v1/join/$disabledToken" -Cookie $studentCookie -Origin $script:AllowedOrigin
    Assert-Status $disabledJoin 400 'deactivated invite cannot be used'

    $adminUsers = Invoke-Api -Method GET -Path '/api/v1/admin/users' -Cookie $adminCookie
    Assert-Status $adminUsers 200 'administrator can list users'
    $teacherUsers = Invoke-Api -Method GET -Path '/api/v1/admin/users' -Cookie $teacherCookie
    Assert-Status $teacherUsers 403 'teacher cannot list administrator users'
    $adminAiSettings = Invoke-Api -Method GET -Path '/api/v1/admin/ai-settings' -Cookie $adminCookie
    Assert-Status $adminAiSettings 200 'administrator can read server-side AI settings'
    Assert-True (-not ($adminAiSettings.Json.Keys -contains 'api_key')) 'AI settings response never returns an API key field'
    $teacherAiSettings = Invoke-Api -Method GET -Path '/api/v1/admin/ai-settings' -Cookie $teacherCookie
    Assert-Status $teacherAiSettings 403 'teacher cannot read administrator AI settings'
    $aiSecret = 'server-only-ai-secret-2026'
    $updateAiSettings = Invoke-Api -Method PATCH -Path '/api/v1/admin/ai-settings' -Cookie $adminCookie -Origin $script:AllowedOrigin -Body @{
        base_url = 'http://127.0.0.1:19090/v1'
        model = 'administrator-config-model'
        api_key = $aiSecret
        timeout_seconds = 47
        assistant_rate_limit_per_minute = 9
        quality_max_calls_per_job = 13
    }
    Assert-Status $updateAiSettings 200 'administrator updates persistent AI settings'
    Assert-True ($updateAiSettings.Json.base_url -eq 'http://127.0.0.1:19090/v1' -and $updateAiSettings.Json.model -eq 'administrator-config-model' -and $updateAiSettings.Json.api_key_configured -eq $true) 'administrator AI settings persist public fields and key presence'
    Assert-True (-not $updateAiSettings.Body.Contains($aiSecret)) 'administrator AI settings never echo the stored API key'
    Assert-True ([int]$updateAiSettings.Json.timeout_seconds -eq 47 -and [int]$updateAiSettings.Json.assistant_rate_limit_per_minute -eq 9 -and [int]$updateAiSettings.Json.quality_max_calls_per_job -eq 13) 'administrator AI quota and timeout settings persist'
    $selfRoleChange = Invoke-Api -Method POST -Path '/api/v1/admin/users' -Cookie $adminCookie -Origin $script:AllowedOrigin -Body @{ user_id = $adminIdentity.Json.user.id; role = 'teacher' }
    Assert-Status $selfRoleChange 400 'administrator cannot change their own role'
    $roleChange = Invoke-Api -Method POST -Path '/api/v1/admin/users' -Cookie $adminCookie -Origin $script:AllowedOrigin -Body @{ user_id = $otherStudentId; role = 'teacher' }
    Assert-Status $roleChange 200 'administrator can change another user role'
    $changedRole = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie $otherStudentCookie
    Assert-Status $changedRole 200 'session remains valid after a role change'
    Assert-True ($changedRole.Json.user.platform_role -eq 'teacher') 'updated platform role is reflected by the current session'
    }

    if (-not $ClassroomOnly) {
        $ldapAlias = $ldapName.ToUpperInvariant()
        $ldapWrongPassword = Invoke-Api -Method POST -Path '/api/v1/auth/ldap' -Origin $script:AllowedOrigin -Body @{ username = $ldapAlias; password = 'wrong-password' }
        Assert-Status $ldapWrongPassword 403 'LDAP rejects an invalid password'
        $ldapAdmin = Invoke-Api -Method POST -Path '/api/v1/auth/ldap' -Origin $script:AllowedOrigin -Body @{ username = 'admin'; password = 'test-password' }
        Assert-Status $ldapAdmin 403 'LDAP cannot authenticate the reserved administrator account'
        $ldapInjection = Invoke-Api -Method POST -Path '/api/v1/auth/ldap' -Origin $script:AllowedOrigin -Body @{ username = "$ldapName)(uid=*)"; password = 'test-password' }
        Assert-Status $ldapInjection 403 'LDAP search filter does not authenticate an injected username'
        $ldapLogin = Invoke-Api -Method POST -Path '/api/v1/auth/ldap' -Origin $script:AllowedOrigin -Body @{ username = $ldapAlias; password = 'test-password' }
        Assert-Status $ldapLogin 200 'LDAP authenticates a valid user over the LDAP protocol'
        $ldapSession = Get-CookieValue $ldapLogin 'smartcourse_session'
        $createdSessionCookies.Add($ldapSession)
        Assert-True ($ldapLogin.Json.user.id -eq $ldapId) 'case-insensitive LDAP alias resolves to the existing canonical account'
        Assert-True ($ldapLogin.Json.user.username -eq $ldapName) 'LDAP login stores the canonical uid'
        Assert-True ($ldapLogin.Json.user.platform_role -eq 'teacher') 'LDAP account update preserves the existing platform role'
        Assert-True ($ldapLogin.Json.user.display_name -eq 'LDAP Test User') 'LDAP attributes populate the display name'
        Assert-True ($ldapLogin.Json.user.email -eq 'ldap-test@example.test') 'LDAP attributes populate the email'
        Assert-True ($ldapLogin.Json.user.student_no -eq 'TEST-001') 'LDAP attributes populate the student number'
        Assert-True ($ldapLogin.Json.user.department -eq 'QA') 'LDAP attributes populate the department'
        $ldapMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie "smartcourse_session=$ldapSession"
        Assert-Status $ldapMe 200 'LDAP session is accepted by the common session endpoint'
        Assert-True ($ldapMe.Json.user.id -eq $ldapLogin.Json.user.id) 'LDAP login and common session use the same user record'

        $expiredNonce = "it-expired-$suffix"
        $flowNonces.Add($expiredNonce)
        $expiredService = "$($script:AllowedOrigin)/api/v1/auth/cas/callback?state=$expiredNonce"
        Invoke-DbSql -Sql "INSERT INTO login_flows(nonce,service_url,expires_at) VALUES('$expiredNonce','$expiredService',now()-interval '1 minute');" | Out-Null
        $expiredFlow = Invoke-Api -Method GET -Path "/api/v1/auth/cas/callback?state=$expiredNonce&ticket=ST-expired-$suffix" -Cookie "smartcourse_cas=$expiredNonce"
        Assert-Status $expiredFlow 403 'expired CAS flow is rejected'

        $casStart = Invoke-Api -Method GET -Path '/api/v1/auth/cas'
        Assert-Status $casStart 303 'CAS login starts with a redirect'
        $expectedCasPrefix = "$($env:CAS_URL.TrimEnd('/'))/login?"
        Assert-True ($casStart.Headers.Location.StartsWith($expectedCasPrefix)) 'CAS start redirects to the configured provider'
        $casNonce = Get-CookieValue $casStart 'smartcourse_cas'
        $flowNonces.Add($casNonce)
        $badCasCookie = Invoke-Api -Method GET -Path "/api/v1/auth/cas/callback?state=$casNonce&ticket=ST-$suffix" -Cookie 'smartcourse_cas=wrong-state'
        Assert-Status $badCasCookie 403 'CAS callback rejects a mismatched nonce cookie'
        $casCallback = Invoke-Api -Method GET -Path "/api/v1/auth/cas/callback?state=$casNonce&ticket=ST-$suffix" -Cookie "smartcourse_cas=$casNonce"
        Assert-Status $casCallback 303 'CAS validates the ticket and creates a session'
        $casSession = Get-CookieValue $casCallback 'smartcourse_session'
        $createdSessionCookies.Add($casSession)
        $casMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie "smartcourse_session=$casSession"
        Assert-Status $casMe 200 'CAS session is accepted by the common session endpoint'
        Assert-True ($casMe.Json.user.id -eq $ldapLogin.Json.user.id) 'CAS and LDAP resolve to the same user record'
        Assert-True ($casMe.Json.user.display_name -eq 'CAS Preferred Name') 'CAS profile values take precedence over LDAP values'
        Assert-True ($casMe.Json.user.email -eq 'cas-email@example.test') 'CAS email takes precedence over LDAP email'
        Assert-True ($casMe.Json.user.student_no -eq 'TEST-001' -and $casMe.Json.user.department -eq 'QA') 'LDAP fills profile fields omitted by CAS'

        $identitySecureSql = @"
BEGIN;
INSERT INTO members(class_id,user_id,role,status)
VALUES('$classAId','$ldapId','student','active')
ON CONFLICT(class_id,user_id) DO UPDATE SET role='student',status='active';
INSERT INTO assessments(id,class_id,title,mode,config,questions,published)
VALUES('$identitySecureAssessmentId','$classAId','Identity-provider secure exam','exam','{"duration_minutes":30,"max_attempts":1}'::jsonb,'[{"id":"identity-secure-q","type":"single","prompt":"Identity secure question","points":1,"options":[{"id":"a","text":"A"},{"id":"b","text":"B"}],"answer":"a"}]'::jsonb,true);
INSERT INTO secure_exams(id,assessment_id,starts_at,ends_at,enabled,created_by)
VALUES('$identitySecurePolicyId','$identitySecureAssessmentId',now()-interval '1 minute',now()+interval '10 minutes',true,'$teacherId');
INSERT INTO secure_exam_participants(policy_id,user_id)
VALUES('$identitySecurePolicyId','$ldapId');
COMMIT;
"@
        Invoke-DbSql -Sql $identitySecureSql | Out-Null
        $ldapRestrictedMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie "smartcourse_session=$ldapSession"
        Assert-Status $ldapRestrictedMe 200 'LDAP session reads secure-exam access mode'
        $casRestrictedMe = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie "smartcourse_session=$casSession"
        Assert-Status $casRestrictedMe 200 'CAS session reads secure-exam access mode'
        Assert-True (
            [string]$ldapRestrictedMe.Json.required_exam_id -eq $identitySecureAssessmentId -and
            [string]$casRestrictedMe.Json.required_exam_id -eq $identitySecureAssessmentId
        ) 'CAS and LDAP sessions for the same internal user receive the same required secure examination'
        $ldapRestrictedClass = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie "smartcourse_session=$ldapSession"
        Assert-Status $ldapRestrictedClass 423 'LDAP session receives the secure-exam class restriction'
        $casRestrictedClass = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId" -Cookie "smartcourse_session=$casSession"
        Assert-Status $casRestrictedClass 423 'CAS session receives the same secure-exam class restriction'
        Invoke-DbSql -Sql "DELETE FROM secure_exam_participants WHERE policy_id='$identitySecurePolicyId'; DELETE FROM secure_exams WHERE id='$identitySecurePolicyId'; DELETE FROM assessments WHERE id='$identitySecureAssessmentId'; DELETE FROM members WHERE class_id='$classAId' AND user_id='$ldapId';" | Out-Null

        $casReplay = Invoke-Api -Method GET -Path "/api/v1/auth/cas/callback?state=$casNonce&ticket=ST-$suffix" -Cookie "smartcourse_cas=$casNonce"
        Assert-Status $casReplay 403 'CAS flow cannot be replayed'
        foreach ($ticketKind in @('large-response','redirect-response')) {
            $providerFlow = Invoke-Api -Method GET -Path '/api/v1/auth/cas'
            Assert-Status $providerFlow 303 'CAS login starts for upstream response validation'
            $providerNonce = Get-CookieValue $providerFlow 'smartcourse_cas'
            $flowNonces.Add($providerNonce)
            $invalidProviderResponse = Invoke-Api -Method GET -Path "/api/v1/auth/cas/callback?state=$providerNonce&ticket=ST-$ticketKind-$suffix" -Cookie "smartcourse_cas=$providerNonce"
            Assert-Status $invalidProviderResponse 502 "CAS rejects $ticketKind"
            Assert-True (-not (@($invalidProviderResponse.Headers['Set-Cookie']) -match 'smartcourse_session=')) 'invalid CAS response does not create a session'
        }

        $inviteReturnPath = "/join/$capacityToken"
        $encodedInviteReturn = [Uri]::EscapeDataString($inviteReturnPath)
        $casInviteStart = Invoke-Api -Method GET -Path "/api/v1/auth/cas?return_to=$encodedInviteReturn"
        Assert-Status $casInviteStart 303 'CAS login from an invite link starts with a redirect'
        $casInviteNonce = Get-CookieValue $casInviteStart 'smartcourse_cas'
        $flowNonces.Add($casInviteNonce)
        $casInviteCallback = Invoke-Api -Method GET -Path "/api/v1/auth/cas/callback?state=$casInviteNonce&ticket=ST-invite-$suffix" -Cookie "smartcourse_cas=$casInviteNonce"
        Assert-Status $casInviteCallback 303 'CAS invite flow validates the ticket and creates a session'
        Assert-True ($casInviteCallback.Headers.Location -eq $inviteReturnPath) 'CAS invite flow returns to the original invite path'
        $casInviteSession = Get-CookieValue $casInviteCallback 'smartcourse_session'
        $createdSessionCookies.Add($casInviteSession)

        $unsafeReturn = [Uri]::EscapeDataString('https://example.invalid/redirect')
        $casUnsafeStart = Invoke-Api -Method GET -Path "/api/v1/auth/cas?return_to=$unsafeReturn"
        Assert-Status $casUnsafeStart 303 'CAS rejects an external return target by falling back to the application root'
        $casUnsafeNonce = Get-CookieValue $casUnsafeStart 'smartcourse_cas'
        $flowNonces.Add($casUnsafeNonce)
        $casUnsafeCallback = Invoke-Api -Method GET -Path "/api/v1/auth/cas/callback?state=$casUnsafeNonce&ticket=ST-unsafe-$suffix" -Cookie "smartcourse_cas=$casUnsafeNonce"
        Assert-Status $casUnsafeCallback 303 'CAS flow with an unsafe requested return target still authenticates normally'
        Assert-True ($casUnsafeCallback.Headers.Location -eq '/') 'CAS callback never redirects to an external requested target'
        $casUnsafeSession = Get-CookieValue $casUnsafeCallback 'smartcourse_session'
        $createdSessionCookies.Add($casUnsafeSession)

        $adminCasStart = Invoke-Api -Method GET -Path '/api/v1/auth/cas'
        Assert-Status $adminCasStart 303 'CAS reserved-account test starts'
        $adminCasNonce = Get-CookieValue $adminCasStart 'smartcourse_cas'
        $flowNonces.Add($adminCasNonce)
        $adminCas = Invoke-Api -Method GET -Path "/api/v1/auth/cas/callback?state=$adminCasNonce&ticket=ST-admin-$suffix" -Cookie "smartcourse_cas=$adminCasNonce"
        Assert-Status $adminCas 403 'CAS refuses the reserved administrator account'

        if ($FallbackServerRoot) {
            Invoke-DbSql -Sql "UPDATE users SET display_name='Cached LDAP Name' WHERE id='$ldapId';" | Out-Null
            $fallbackOptions = Invoke-Api -Method GET -Path "$($FallbackServerRoot.TrimEnd('/'))/api/v1/auth/options"
            Assert-Status $fallbackOptions 200 'fallback identity options'
            Assert-True ($fallbackOptions.Json.cas -eq $true -and $fallbackOptions.Json.ldap -eq $false) 'fallback server runs without LDAP configuration'
            $fallbackStart = Invoke-Api -Method GET -Path "$($FallbackServerRoot.TrimEnd('/'))/api/v1/auth/cas"
            Assert-Status $fallbackStart 303 'CAS starts while LDAP is unavailable'
            $fallbackNonce = Get-CookieValue $fallbackStart 'smartcourse_cas'
            $flowNonces.Add($fallbackNonce)
            $fallbackCallback = Invoke-Api -Method GET -Path "$($FallbackServerRoot.TrimEnd('/'))/api/v1/auth/cas/callback?state=$fallbackNonce&ticket=ST-fallback-$suffix" -Cookie "smartcourse_cas=$fallbackNonce"
            Assert-Status $fallbackCallback 303 'CAS login succeeds without LDAP enrichment'
            $fallbackSession = Get-CookieValue $fallbackCallback 'smartcourse_session'
            $createdSessionCookies.Add($fallbackSession)
            $fallbackMe = Invoke-Api -Method GET -Path "$($FallbackServerRoot.TrimEnd('/'))/api/v1/me" -Cookie "smartcourse_session=$fallbackSession"
            Assert-Status $fallbackMe 200 'fallback CAS session is accepted'
            Assert-True ($fallbackMe.Json.user.id -eq $ldapId) 'fallback CAS login reuses the cached account'
            Assert-True ($fallbackMe.Json.user.display_name -eq 'Cached LDAP Name') 'CAS login preserves the cached display name when LDAP is unavailable'
        }
    }

    if (-not $IdentityOnly) {
    $originCases = @(
        @{ Name = 'admin logout'; Method = 'POST'; Path = '/api/v1/auth/logout'; Cookie = $adminCookie; Body = $null },
        @{ Name = 'class creation'; Method = 'POST'; Path = '/api/v1/classes'; Cookie = $teacherCookie; Body = @{ name = 'blocked' } },
        @{ Name = 'class settings'; Method = 'PATCH'; Path = "/api/v1/classes/$classAId/settings"; Cookie = $teacherCookie; Body = @{ name = 'blocked' } },
        @{ Name = 'member update'; Method = 'POST'; Path = "/api/v1/classes/$classAId/members"; Cookie = $teacherCookie; Body = @{ username = $studentName; role = 'student'; status = 'active' } },
        @{ Name = 'invite creation'; Method = 'POST'; Path = "/api/v1/classes/$classAId/invites"; Cookie = $teacherCookie; Body = @{} },
        @{ Name = 'invite update'; Method = 'PATCH'; Path = "/api/v1/classes/$classAId/invites/$disabledToken"; Cookie = $teacherCookie; Body = @{ enabled = $true } },
        @{ Name = 'class join'; Method = 'POST'; Path = "/api/v1/join/$capacityToken"; Cookie = $studentCookie; Body = $null },
        @{ Name = 'administrator role update'; Method = 'POST'; Path = '/api/v1/admin/users'; Cookie = $adminCookie; Body = @{ user_id = $studentId; role = 'teacher' } },
        @{ Name = 'LDAP login'; Method = 'POST'; Path = '/api/v1/auth/ldap'; Cookie = ''; Body = @{ username = $ldapName; password = 'test-password' } },
        @{ Name = 'collection creation'; Method = 'POST'; Path = '/api/v1/collections'; Cookie = $teacherCookie; Body = @{} },
        @{ Name = 'collection update'; Method = 'PATCH'; Path = "/api/v1/collections/$classAId"; Cookie = $teacherCookie; Body = @{} },
        @{ Name = 'collaborator update'; Method = 'POST'; Path = "/api/v1/collections/$classAId/collaborators"; Cookie = $teacherCookie; Body = @{} },
        @{ Name = 'collection item creation'; Method = 'POST'; Path = "/api/v1/collections/$classAId/items"; Cookie = $teacherCookie; Body = @{} },
        @{ Name = 'collection item update'; Method = 'PATCH'; Path = "/api/v1/collections/$classAId/items/$classBId"; Cookie = $teacherCookie; Body = @{} },
        @{ Name = 'class collection link'; Method = 'POST'; Path = "/api/v1/classes/$classAId/collections"; Cookie = $teacherCookie; Body = @{} },
        @{ Name = 'class collection unlink'; Method = 'DELETE'; Path = "/api/v1/classes/$classAId/collections/$classBId"; Cookie = $teacherCookie; Body = $null }
    )
    foreach ($case in $originCases) {
        $response = Invoke-Api -Method $case.Method -Path $case.Path -Cookie $case.Cookie -Origin 'https://evil.example' -Body $case.Body
        Assert-Status $response 403 "foreign Origin blocks $($case.Name)"
    }
    }

    if (-not $IdentityOnly) {
        $directoryIds = Invoke-DbSql -Sql @"
WITH created AS (
    INSERT INTO classes(id,owner_id,name,description)
    SELECT gen_random_uuid(),'$teacherId','it-directory-$suffix-' || n,''
    FROM generate_series(1,205) AS n
    RETURNING id
), joined AS (
    INSERT INTO members(class_id,user_id,role,status)
    SELECT id,'$teacherId','teacher','active' FROM created
    RETURNING class_id
)
SELECT class_id FROM joined ORDER BY class_id;
"@
        $classIds += @($directoryIds -split '\r?\n')
        $directory = Invoke-Api -Method GET -Path '/api/v1/classes' -Cookie $teacherCookie
        Assert-Status $directory 200 'complete class directory'
        Assert-True (@($directory.Json.items | Where-Object id -eq $classAId).Count -eq 1) 'older class remains visible beyond 200 records'
        Assert-True (@($directory.Json.items | Where-Object name -like "it-directory-$suffix-*").Count -eq 205) 'complete directory includes all generated classes'
        $page1 = Invoke-Api -Method GET -Path '/api/v1/classes?page_size=100' -Cookie $teacherCookie
        Assert-Status $page1 200 'first class directory page'
        Assert-True ($page1.Json.items.Count -eq 100 -and $page1.Json.next_offset -eq 100) 'first class directory page reports next offset'
        $page2 = Invoke-Api -Method GET -Path '/api/v1/classes?page_size=100&offset=100' -Cookie $teacherCookie
        Assert-Status $page2 200 'second class directory page'
        $pagedIds = @($page1.Json.items.id) + @($page2.Json.items.id)
        Assert-True (@($pagedIds | Select-Object -Unique).Count -eq 200) 'directory pages do not overlap'
        $invalidPage = Invoke-Api -Method GET -Path '/api/v1/classes?page_size=0' -Cookie $teacherCookie
        Assert-Status $invalidPage 400 'invalid directory page size is rejected'
        try {
            Invoke-DbSql -Sql "INSERT INTO collections(id,owner_id,kind,name,description) SELECT gen_random_uuid(),'$teacherId','course','it-library-$suffix-' || n,'' FROM generate_series(1,505) AS n;" | Out-Null
            $library = Invoke-Api -Method GET -Path '/api/v1/collections' -Cookie $teacherCookie
            Assert-Status $library 200 'complete shared library directory'
            Assert-True (@($library.Json.items | Where-Object name -like "it-library-$suffix-*").Count -eq 505) 'complete library includes all generated collections'
            $libraryPage = Invoke-Api -Method GET -Path '/api/v1/collections?page_size=500' -Cookie $teacherCookie
            Assert-Status $libraryPage 200 'first shared library page'
            Assert-True ($libraryPage.Json.items.Count -eq 500 -and $libraryPage.Json.next_offset -eq 500) 'library page reports next offset'
            $libraryLast = Invoke-Api -Method GET -Path '/api/v1/collections?page_size=500&offset=500' -Cookie $teacherCookie
            Assert-Status $libraryLast 200 'last shared library page'
            Assert-True ($libraryLast.Json.items.Count -eq 5 -and $null -eq $libraryLast.Json.next_offset) 'last library page returns remaining records'
        }
        finally {
            Invoke-DbSql -Sql "DELETE FROM collections WHERE owner_id='$teacherId' AND name LIKE 'it-library-$suffix-%';" | Out-Null
        }
    }

    if (-not $IdentityOnly) {
        try {
            Invoke-DbSql -Sql "INSERT INTO users(id,username,display_name) SELECT gen_random_uuid(),'it-admin-directory-$suffix-' || n,'Directory user' FROM generate_series(1,1005) AS n;" | Out-Null
            $users = Invoke-Api -Method GET -Path '/api/v1/admin/users' -Cookie $adminCookie
            Assert-Status $users 200 'administrator can retrieve the complete user directory'
            Assert-True (@($users.Json.items | Where-Object username -like "it-admin-directory-$suffix-*").Count -eq 1005) 'user directory includes records beyond the former limit'
            $usersPage = Invoke-Api -Method GET -Path '/api/v1/admin/users?page_size=100' -Cookie $adminCookie
            Assert-Status $usersPage 200 'user directory supports pagination'
            Assert-True ($usersPage.Json.items.Count -eq 100 -and $usersPage.Json.next_offset -eq 100) 'user directory reports the next offset'
            $usersForbidden = Invoke-Api -Method GET -Path '/api/v1/admin/users?page_size=100' -Cookie $teacherCookie
            Assert-Status $usersForbidden 403 'teacher cannot access paginated platform user directory'
        }
        finally {
            Invoke-DbSql -Sql "DELETE FROM users WHERE username LIKE 'it-admin-directory-$suffix-%';" | Out-Null
        }
        try {
            Invoke-DbSql -Sql "INSERT INTO teaching_drafts(id,class_id,author_id,kind,title,body) SELECT gen_random_uuid(),'$classAId','$teacherId','lesson','it-draft-$suffix-' || n,'Synthetic lesson' FROM generate_series(1,205) AS n;" | Out-Null
            $drafts = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/teaching-drafts" -Cookie $teacherCookie
            Assert-Status $drafts 200 'teacher can retrieve all teaching drafts'
            Assert-True (@($drafts.Json.items | Where-Object title -like "it-draft-$suffix-*").Count -eq 205) 'draft directory includes every generated draft'
            $draftPage = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/teaching-drafts?page_size=200" -Cookie $teacherCookie
            Assert-Status $draftPage 200 'teaching draft directory supports pagination'
            Assert-True ($draftPage.Json.items.Count -eq 200 -and $draftPage.Json.next_offset -eq 200) 'draft directory reports the next offset'
            Assert-True ($draftPage.Json.ContainsKey('sources') -and $draftPage.Json.ContainsKey('collections') -and $draftPage.Json.ContainsKey('configured')) 'paginated draft response retains workspace metadata'
            $draftForbidden = Invoke-Api -Method GET -Path "/api/v1/classes/$classAId/teaching-drafts?page_size=100" -Cookie $otherStudentCookie
            Assert-Status $draftForbidden 403 'student cannot access paginated teaching drafts'
        }
        finally {
            Invoke-DbSql -Sql "DELETE FROM teaching_drafts WHERE class_id='$classAId' AND title LIKE 'it-draft-$suffix-%';" | Out-Null
        }
        try {
            Invoke-DbSql -Sql "INSERT INTO assets(id,owner_id,name,path,media_type,recycle_at,purge_after) SELECT gen_random_uuid(),'$teacherId','it-recycle-$suffix-' || n,'directory-fixture/$suffix/' || n,'application/octet-stream',now(),now()+interval '1 day' FROM generate_series(1,205) AS n;" | Out-Null
            $recycle = Invoke-Api -Method GET -Path '/api/v1/assets/recycle' -Cookie $teacherCookie
            Assert-Status $recycle 200 'teacher can retrieve all files in the legacy recycle directory'
            Assert-True (@($recycle.Json.items | Where-Object name -like "it-recycle-$suffix-*").Count -eq 205) 'legacy recycle directory includes every generated file'
            $recyclePage = Invoke-Api -Method GET -Path '/api/v1/assets/recycle?page_size=100' -Cookie $teacherCookie
            Assert-Status $recyclePage 200 'legacy recycle directory supports pagination'
            Assert-True ($recyclePage.Json.items.Count -eq 100 -and $recyclePage.Json.next_offset -eq 100) 'recycle directory reports the next offset'
            $otherRecycle = Invoke-Api -Method GET -Path '/api/v1/assets/recycle' -Cookie $otherTeacherCookie
            Assert-Status $otherRecycle 200 'another teacher can query their own file recycle directory'
            Assert-True (@($otherRecycle.Json.items | Where-Object name -like "it-recycle-$suffix-*").Count -eq 0) 'file recycle directory excludes another owner records'
        }
        finally {
            Invoke-DbSql -Sql "DELETE FROM assets WHERE owner_id='$teacherId' AND name LIKE 'it-recycle-$suffix-%';" | Out-Null
        }
    }

    $originSession = Invoke-Api -Method GET -Path '/api/v1/me' -Cookie "smartcourse_session=$studentSession" -Origin 'https://evil.example'
    Assert-Status $originSession 200 'read-only session request accepts a foreign Origin'
    $cacheControl = $originSession.Headers['Cache-Control']
    Assert-True (($cacheControl -match 'private') -and ($cacheControl -match 'no-store')) 'authenticated API responses are not cached'
}
finally {
    if ($seeded) {
        $userList = ConvertTo-SqlList -Values $userNames
        $classList = ConvertTo-SqlList -Values $classIds
        $directSessionList = ConvertTo-SqlList -Values $directSessions
        $createdCookieList = ConvertTo-SqlList -Values @($createdSessionCookies)
        $flowList = ConvertTo-SqlList -Values @($flowNonces)
        $cleanupSql = @"
BEGIN;
DELETE FROM secure_exam_participants WHERE policy_id='$identitySecurePolicyId';
DELETE FROM secure_exams WHERE id='$identitySecurePolicyId';
DELETE FROM assessments WHERE id='$identitySecureAssessmentId';
DELETE FROM login_flows WHERE nonce IN ($flowList);
DELETE FROM sessions WHERE token IN ($directSessionList,$createdCookieList)
  OR user_id IN (SELECT id FROM users WHERE username IN ($userList));
DELETE FROM invites WHERE class_id IN ($classList);
DELETE FROM members WHERE class_id IN ($classList)
  OR user_id IN (SELECT id FROM users WHERE username IN ($userList));
DELETE FROM audit_log WHERE class_id IN ($classList)
  OR actor_id IN (SELECT id FROM users WHERE username IN ($userList));
DELETE FROM classes WHERE id IN ($classList);
DELETE FROM users WHERE username IN ($userList);
COMMIT;
"@
        Invoke-DbSql -Sql $cleanupSql | Out-Null
        Write-Output 'Cleaned up isolated HTTP integration database records.'
    }
    $script:HttpClient.Dispose()
    $script:HttpHandler.Dispose()
}
