param(
    [string]$ServerRoot = 'http://127.0.0.1:18303',
    [string]$DatabaseUrl = 'postgres://smartcourse:smartcourse-local-development@127.0.0.1:15432/smartcourse',
    [string]$AllowedOrigin = 'http://localhost:5173'
)

$ErrorActionPreference = 'Stop'
$script:ServerRoot = $ServerRoot.TrimEnd('/')
$script:ApiRoot = "$($script:ServerRoot)/api/v1"
$script:AllowedOrigin = $AllowedOrigin
$script:DatabaseUrl = $DatabaseUrl
$script:HttpClient = [System.Net.Http.HttpClient]::new()
$script:HttpClient.Timeout = [TimeSpan]::FromSeconds(15)
$seeded = $false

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

function Invoke-Api {
    param(
        [Parameter(Mandatory)][string]$Method,
        [Parameter(Mandatory)][string]$Path,
        [string]$Cookie,
        [string]$Origin,
        [AllowNull()][object]$Body
    )

    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::new($Method),
        "$($script:ServerRoot)$Path"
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
        try {
            $responseBody = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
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
                Json = $payload
                Text = $responseBody
            }
        }
        finally {
            $response.Dispose()
        }
    }
    finally {
        $request.Dispose()
    }
}

function Assert-Status {
    param(
        [Parameter(Mandatory)][object]$Response,
        [Parameter(Mandatory)][int]$Expected,
        [Parameter(Mandatory)][string]$Label
    )
    if ($Response.Status -ne $Expected) {
        throw "FAILED $Label (expected HTTP $Expected, received $($Response.Status): $($Response.Text))"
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

function New-SingleQuestion {
    param([string]$Id, [string]$Prompt)
    return @{
        id = $Id
        type = 'single'
        prompt = $Prompt
        points = 2
        options = @(
            @{ id = 'choice-correct'; text = 'Correct' },
            @{ id = 'choice-wrong'; text = 'Incorrect' }
        )
        answer = 'choice-correct'
    }
}

function Create-Assessment {
    param(
        [string]$Title,
        [string]$ClassId,
        [string]$Cookie,
        [string]$ScorePolicy,
        [bool]$ReleaseScores
    )
    $config = @{
        duration_minutes = 30
        max_attempts = 2
        single_session = $false
        score_policy = $ScorePolicy
        answer_release_at = [DateTimeOffset]::UtcNow.AddHours(2).ToString('O')
        release_scores = $ReleaseScores
    }
    $body = @{
        title = $Title
        mode = 'homework'
        config = $config
        questions = @((New-SingleQuestion -Id 'score-policy-choice' -Prompt 'Select the correct option.'))
        published = $true
    }
    $response = Invoke-Api -Method POST -Path "/api/v1/classes/$ClassId/assessments" -Cookie $Cookie -Origin $script:AllowedOrigin -Body $body
    Assert-Status $response 200 "teacher creates a $ScorePolicy score-policy assessment"
    return [string]$response.Json.id
}

function Start-And-Submit {
    param(
        [string]$AssessmentId,
        [string]$Cookie,
        [bool]$Correct,
        [string]$Label
    )
    $start = Invoke-Api -Method POST -Path "/api/v1/assessments/$AssessmentId/start" -Cookie $Cookie -Origin $script:AllowedOrigin
    Assert-Status $start 200 "$Label starts"
    $attemptId = [string]$start.Json.attempt_id
    $answer = if ($Correct) { 'choice-correct' } else { 'choice-wrong' }
    $submit = Invoke-Api -Method POST -Path "/api/v1/attempts/$attemptId/submit" -Cookie $Cookie -Origin $script:AllowedOrigin -Body @{ version = 0; answers = @{ 'score-policy-choice' = $answer } }
    Assert-Status $submit 200 "$Label submits"
    return $attemptId
}

$suffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
$teacherId = [guid]::NewGuid().ToString()
$collaboratorId = [guid]::NewGuid().ToString()
$studentAId = [guid]::NewGuid().ToString()
$studentBId = [guid]::NewGuid().ToString()
$outsiderId = [guid]::NewGuid().ToString()
$classId = [guid]::NewGuid().ToString()
$discussionClassId = [guid]::NewGuid().ToString()
$assetId = [guid]::NewGuid().ToString()
$imageAId = [guid]::NewGuid().ToString()
$imageBId = [guid]::NewGuid().ToString()
$downloadAssetId = [guid]::NewGuid().ToString()
$downloadAssetFile = "download-permission-$suffix.txt"
$ordinaryFile = "ordinary-attachment-$suffix.txt"
$ordinaryBody = "ORDINARY_COURSE_ATTACHMENT_FIXTURE_2026"
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$storageRoot = Join-Path $projectRoot '.local/storage-core'
$downloadAssetPath = Join-Path $storageRoot $downloadAssetFile
$ordinaryFilePath = Join-Path $storageRoot $ordinaryFile
New-Item -ItemType Directory -Force -Path $storageRoot | Out-Null
[System.IO.File]::WriteAllText($downloadAssetPath, 'DOWNLOAD_PERMISSION_FIXTURE_2026', [System.Text.UTF8Encoding]::new($false))
$teacherName = "it-learning-teacher-$suffix"
$collaboratorName = "it-learning-collaborator-$suffix"
$studentAName = "it-learning-student-a-$suffix"
$studentBName = "it-learning-student-b-$suffix"
$outsiderName = "it-learning-outsider-$suffix"
$className = "Learning Integration Class $suffix"
$teacherSession = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$collaboratorSession = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$studentASession = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$studentBSession = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$outsiderSession = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$userIds = @($teacherId, $collaboratorId, $studentAId, $studentBId, $outsiderId)
$assetIds = @($assetId, $imageAId, $imageBId, $downloadAssetId)

try {
    if ([string]::IsNullOrWhiteSpace($DatabaseUrl)) {
        throw 'Set DATABASE_URL or pass -DatabaseUrl for the test database.'
    }
    $health = Invoke-Api -Method GET -Path '/api/v1/health'
    Assert-Status $health 200 'learning/content service health'

    $setupSql = @"
BEGIN;
INSERT INTO users(id,username,display_name,platform_role) VALUES
('$teacherId','$teacherName','Learning Integration Teacher','teacher'),
('$collaboratorId','$collaboratorName','Learning Integration Collaborator','teacher'),
('$studentAId','$studentAName','Learning Integration Student A','student'),
('$studentBId','$studentBName','Learning Integration Student B','student'),
('$outsiderId','$outsiderName','Learning Integration Outsider','student');
INSERT INTO sessions(token,user_id,expires_at) VALUES
('$teacherSession','$teacherId',now()+interval '4 hours'),
('$collaboratorSession','$collaboratorId',now()+interval '4 hours'),
('$studentASession','$studentAId',now()+interval '4 hours'),
('$studentBSession','$studentBId',now()+interval '4 hours'),
('$outsiderSession','$outsiderId',now()+interval '4 hours');
INSERT INTO classes(id,owner_id,name,description) VALUES
('$classId','$teacherId','$className','Synthetic learning and statistics class'),
('$discussionClassId','$teacherId','Discussion Isolation Class $suffix','Synthetic second class for shared-course discussion isolation');
INSERT INTO members(class_id,user_id,role,status) VALUES
('$classId','$teacherId','teacher','active'),
('$classId','$studentAId','student','active'),
('$classId','$studentBId','student','active'),
('$discussionClassId','$teacherId','teacher','active'),
('$discussionClassId','$studentBId','student','active');
INSERT INTO assets(id,owner_id,name,path,media_type,size,state,metadata)
VALUES('$assetId','$teacherId','learning-fixture.mp4','learning-fixture-$suffix.mp4','video/mp4',1,'ready','{"duration":100}'::jsonb);
INSERT INTO assets(id,owner_id,name,path,media_type,size,state,metadata) VALUES
('$imageAId','$teacherId','learning-fixture-a.avif','learning-fixture-a-$suffix.avif','image/avif',1,'ready','{"width":8,"height":8}'::jsonb),
('$imageBId','$collaboratorId','learning-fixture-b.avif','learning-fixture-b-$suffix.avif','image/avif',1,'ready','{"width":8,"height":8}'::jsonb),
('$downloadAssetId','$teacherId','download-permission.txt','$downloadAssetFile','text/plain',32,'ready','{}'::jsonb);
COMMIT;
"@
    Invoke-DbSql -Sql $setupSql | Out-Null
    $seeded = $true

    $teacherCookie = "smartcourse_session=$teacherSession"
    $collaboratorCookie = "smartcourse_session=$collaboratorSession"
    $studentACookie = "smartcourse_session=$studentASession"
    $studentBCookie = "smartcourse_session=$studentBSession"
    $outsiderCookie = "smartcourse_session=$outsiderSession"

    $collectionCreate = Invoke-Api -Method POST -Path '/api/v1/collections' -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ kind = 'course'; name = "Learning Test Course $suffix"; description = 'Synthetic learning collection' }
    Assert-Status $collectionCreate 200 'teacher creates a course collection'
    $collectionId = [string]$collectionCreate.Json.id
    $ownerCollectionsBeforeEdit = Invoke-Api -Method GET -Path '/api/v1/collections' -Cookie $teacherCookie
    Assert-Status $ownerCollectionsBeforeEdit 200 'teacher reads the newly created course collection'
    $collectionEditBody = @($ownerCollectionsBeforeEdit.Json.items | Where-Object { $_.id -eq $collectionId })[0]
    Assert-True ($null -ne $collectionEditBody) 'new course collection appears in its owner list'
    $collectionEditBody['name'] = "Learning Test Course $suffix"
    $collectionEditBody['description'] = 'Synthetic learning collection updated from the read object'
    $collectionEditBody['published'] = $true
    $collectionEditBody['deleted'] = $false
    $collectionPublish = Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $collectionEditBody
    Assert-Status $collectionPublish 200 'teacher updates and publishes a full course object with deleted false'
    $updatedCollectionList = Invoke-Api -Method GET -Path '/api/v1/collections' -Cookie $teacherCookie
    Assert-Status $updatedCollectionList 200 'teacher rereads the updated course collection'
    $updatedCollection = @($updatedCollectionList.Json.items | Where-Object { $_.id -eq $collectionId })[0]
    Assert-True ($updatedCollection.name -eq "Learning Test Course $suffix" -and $updatedCollection.description -eq 'Synthetic learning collection updated from the read object' -and $updatedCollection.published -eq $true -and $updatedCollection.deleted -eq $false) 'full course update persists editable fields and retains its active state'
    $nameOnly = Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ name = "Learning Test Course $suffix" }
    Assert-Status $nameOnly 200 'collection accepts an update to only its name'
    $afterNameOnly = @((Invoke-Api -Method GET -Path '/api/v1/collections' -Cookie $teacherCookie).Json.items | Where-Object { $_.id -eq $collectionId })[0]
    Assert-True ($afterNameOnly.published -eq $true -and $afterNameOnly.description -eq $updatedCollection.description) 'partial collection update retains description and publication status'
    $invalidPublish = Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ published = 'false' }
    Assert-Status $invalidPublish 400 'collection rejects a string publication flag'

    $collectionLink = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ collection_id = $collectionId; position = 1; allow_download = $true }
    Assert-Status $collectionLink 200 'teacher links the collection to the class'
    $invalidCollectionPosition = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ collection_id = $collectionId; position = [long]2147483648; allow_download = $false }
    Assert-Status $invalidCollectionPosition 400 'collection link rejects an overflowing position'
    $linkedCollections = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie
    Assert-Status $linkedCollections 200 'teacher rereads the class collection'
    $linkedCollection = @($linkedCollections.Json.items | Where-Object { $_.id -eq $collectionId })[0]
    Assert-True ($linkedCollection.position -eq 1 -and $linkedCollection.allow_download -eq $true) 'invalid link position leaves existing settings unchanged'
    $futureOpen = [DateTimeOffset]::UtcNow.AddDays(2).ToString('o')
    $scheduleCollection = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ collection_id = $collectionId; open_at = $futureOpen; allow_download = $false }
    Assert-Status $scheduleCollection 200 'teacher schedules a linked course and disables downloads'
    $reorderCollection = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ collection_id = $collectionId; position = 2 }
    Assert-Status $reorderCollection 200 'teacher updates only the course position'
    $afterReorder = @((Invoke-Api -Method GET -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie).Json.items | Where-Object { $_.id -eq $collectionId })[0]
    Assert-True ($afterReorder.position -eq 2 -and $afterReorder.allow_download -eq $false -and [DateTimeOffset]::Parse($afterReorder.open_at) -gt [DateTimeOffset]::UtcNow.AddDays(1)) 'partial link update preserves the scheduled opening and download restriction'
    $scheduledItems = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/items?class_id=$classId" -Cookie $studentACookie
    Assert-Status $scheduledItems 403 'reordering does not open a scheduled collection early'
    $invalidDownload = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ collection_id = $collectionId; allow_download = 'false' }
    Assert-Status $invalidDownload 400 'link rejects a malformed download flag'
    $restoreLink = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ collection_id = $collectionId; position = 1; open_at = $null; allow_download = $true }
    Assert-Status $restoreLink 200 'teacher explicitly clears the opening time and restores downloads'
    $discussionCollectionLink = Invoke-Api -Method POST -Path "/api/v1/classes/$discussionClassId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ collection_id = $collectionId; position = 1; allow_download = $true }
    Assert-Status $discussionCollectionLink 200 'teacher links the same shared collection to the second class'

    $downloadItem = Invoke-Api -Method POST -Path "/api/v1/collections/$collectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{
        title = 'Download permission attachment'
        kind = 'file'
        asset_id = $downloadAssetId
        body_markdown = ''
        chapter = 'Unit 1'
        position = 90
        reading_seconds = 0
        completion_ratio = 0.9
    }
    Assert-Status $downloadItem 200 'teacher creates a downloadable file item'
    $disableDownload = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ collection_id = $collectionId; position = 1; allow_download = $false }
    Assert-Status $disableDownload 200 'teacher disables original-file download for the class collection'
    $studentFileMetadata = Invoke-Api -Method GET -Path "/api/v1/assets/$downloadAssetId/metadata" -Cookie $studentACookie
    Assert-Status $studentFileMetadata 200 'student can still read file metadata when original download is disabled'
    Invoke-DbSql -Sql "UPDATE classes SET archived=true,deleted_at=now() WHERE id='$classId';" | Out-Null
    try {
        $recycledClassAsset = Invoke-Api -Method GET -Path "/api/v1/assets/$downloadAssetId/metadata" -Cookie $studentACookie
        Assert-Status $recycledClassAsset 403 'deleted class cannot authorize attachments even if a membership is still active'
    } finally {
        Invoke-DbSql -Sql "UPDATE classes SET archived=false,deleted_at=NULL WHERE id='$classId';" | Out-Null
    }
    $restoredClassAsset = Invoke-Api -Method GET -Path "/api/v1/assets/$downloadAssetId/metadata" -Cookie $studentACookie
    Assert-Status $restoredClassAsset 200 'restored class authorizes its attachments again'
    $studentFileBlocked = Invoke-Api -Method GET -Path "/api/v1/assets/$downloadAssetId" -Cookie $studentACookie
    Assert-Status $studentFileBlocked 403 'student cannot bypass disabled download permission with the direct asset address'
    $teacherFileAllowed = Invoke-Api -Method GET -Path "/api/v1/assets/$downloadAssetId" -Cookie $teacherCookie
    Assert-Status $teacherFileAllowed 200 'asset owner can read the original file while student download is disabled'
    Assert-True ($teacherFileAllowed.Text.Contains('DOWNLOAD_PERMISSION_FIXTURE_2026')) 'owner receives the expected original attachment'
    $enableDownload = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ collection_id = $collectionId; position = 1; allow_download = $true }
    Assert-Status $enableDownload 200 'teacher re-enables original-file download'
    $studentFileAllowed = Invoke-Api -Method GET -Path "/api/v1/assets/$downloadAssetId" -Cookie $studentACookie
    Assert-Status $studentFileAllowed 200 'student can read the original file after download is enabled'
    Assert-True ($studentFileAllowed.Text.Contains('DOWNLOAD_PERMISSION_FIXTURE_2026')) 'student receives the expected original attachment after permission is restored'


    # Exercise the ordinary endpoints with structured values and an independent draft/ACL fixture.
    $blockCollection = Invoke-Api -Method POST -Path '/api/v1/collections' -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{kind='course';name="Structured $suffix"}
    Assert-Status $blockCollection 200 'teacher creates a draft structured course'
    $blockCollectionId = [string]$blockCollection.Json.id
    $bp = "/api/v1/collections/$blockCollectionId"
    $zip = [guid]::NewGuid().ToString()
    $vtt = [guid]::NewGuid().ToString()
    $ordinaryAsset = [guid]::NewGuid().ToString()
    [System.IO.File]::WriteAllText($ordinaryFilePath, $ordinaryBody, [System.Text.UTF8Encoding]::new($false))
    $ordinarySize = [System.Text.Encoding]::UTF8.GetByteCount($ordinaryBody)
    Invoke-DbSql -Sql @"
INSERT INTO assets(id,owner_id,name,path,media_type,size) VALUES
('$zip','$teacherId','structured-fixture.zip','structured-fixture-$suffix.zip','application/zip',1),
('$vtt','$teacherId','structured-fixture.vtt','structured-fixture-$suffix.vtt','text/vtt',1),
('$ordinaryAsset','$teacherId','ordinary-attachment.txt','$ordinaryFile','text/plain',$ordinarySize);
"@ | Out-Null
    $m1 = @{id=[guid]::NewGuid().ToString();kind='markdown';markdown='## Intro';html='<script>do not trust</script>'}
    $imageMarkup = 'Conclusion ![Diagram](https://images.example.com/diagram.png)'
    $m2 = @{id=[guid]::NewGuid().ToString();kind='markdown';markdown=$imageMarkup}
    $bv = @{id=[guid]::NewGuid().ToString();kind='video';asset_id=$assetId;subtitle_asset_id=$vtt}
    $bd = @{id=[guid]::NewGuid().ToString();kind='document';asset_id=$zip}
    $bc = @{id=[guid]::NewGuid().ToString();kind='code';language='java';entrypoint='src/Main.java';files=@(
        @{name='src/Main.java';content='// synthetic example, never executed';language='java'},
        @{name='sources.txt';content='unchanged second file'}
    )}
    $attachment = @{id=[guid]::NewGuid().ToString();kind='attachment';asset_id=$ordinaryAsset;title='合成课程附件'}
    $blocks = @($m1,$bv,$bc,$bd,$m2,$attachment)
    Assert-Status (Invoke-Api -Method POST -Path "$bp/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Empty blocks';blocks=@()}) 400 'explicit empty is not legacy mode'
    Assert-Status (Invoke-Api -Method POST -Path "$bp/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Explicit null on create';kind='content';body_markdown='Legacy text';blocks=$null}) 400 'only the PATCH round trip of an existing legacy row accepts explicit null'
    $newBlocks = Invoke-Api -Method POST -Path "$bp/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='All five block types';blocks=$blocks}
    Assert-Status $newBlocks 200 'teacher saves five types, repeated Markdown, and multiple code files'
    $blockItemId = [string]$newBlocks.Json.id
    $bi = "$bp/items/$blockItemId"
    $ordinaryDownload = "/api/v1/assets/$ordinaryAsset`?proxy=1"
    Assert-True ((Invoke-DbSql -Sql "SELECT count(*) FROM item_block_assets WHERE item_id='$blockItemId' AND asset_id='$ordinaryAsset'") -eq '1') 'a non-primary attachment has one typed relation'
    $wrongAttachment = @{id=$attachment.id;kind='attachment';asset_id=$vtt}
    Assert-Status (Invoke-Api -Method POST -Path "$bp/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Subtitle is not an ordinary attachment';blocks=@($wrongAttachment)}) 400 'attachment does not inherit inline subtitle delivery'
    $got = @((Invoke-Api -Method GET -Path "$bp/items" -Cookie $teacherCookie).Json.items | Where-Object {$_.id -eq $blockItemId})[0]
    Assert-True ((@($got.blocks | ForEach-Object {$_.id}) -join ',') -eq (@($blocks | ForEach-Object {$_.id}) -join ',')) 'block IDs and order round trip'
    Assert-True ($got.blocks[0].html.Contains('<h2>Intro</h2>') -and -not $got.blocks[0].html.Contains('do not trust')) 'Markdown HTML is server-derived'
    Assert-True ($got.blocks[4].html.Contains('src="https://images.example.com/diagram.png"')) 'explicit course Markdown can store/render a safe HTTPS image without a server fetch'
    Assert-Status (Invoke-Api -Method POST -Path "$bp/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Legacy ordinary course Markdown';kind='content';body_markdown=$imageMarkup}) 200 'legacy ordinary course Markdown uses the same explicit site scope'
    $insecure = @{id=$m2.id;kind='markdown';markdown='![Diagram](http://images.example.com/diagram.png)'}
    Assert-Status (Invoke-Api -Method POST -Path "$bp/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Disallowed HTTP image';blocks=@($insecure)}) 400 'ordinary course scope still rejects insecure HTTP images'
    Assert-True ($got.blocks[2].files[1].content -eq 'unchanged second file' -and $got.kind -eq 'content') 'source remains text and legacy mixed content is derived'
    Assert-Status (Invoke-Api -Method POST -Path "$bp/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Code only';blocks=@($bc)}) 200 'code-only needs no old body or attachment'
    $urlBlock=@{id=[guid]::NewGuid().ToString();kind='video';url='https://example.invalid/training.mp4'}
    Assert-Status (Invoke-Api -Method POST -Path "$bp/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Remote video only';blocks=@($urlBlock)}) 200 'URL-only video saves without old asset or fetch'
    Assert-Status (Invoke-Api -Method POST -Path "$bp/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Wrong MIME';blocks=@(@{id=$bv.id;kind='video';asset_id=$zip})}) 400 'generic file cannot be used as uploaded video'
    Assert-Status (Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{collection_id=$blockCollectionId;allow_download=$true}) 200 'teacher links structured course'
    $studentItems = "$bp/items?class_id=$classId"
    $mp = "/api/v1/assets/$zip/metadata"
    Assert-Status (Invoke-Api -Method GET -Path $studentItems -Cookie $studentACookie) 403 'draft is hidden from student'
    Assert-Status (Invoke-Api -Method GET -Path $mp -Cookie $studentACookie) 403 'draft secondary asset is not public'
    Assert-Status (Invoke-Api -Method GET -Path $ordinaryDownload -Cookie $studentACookie) 403 'student cannot download the ordinary attachment before publication'
    Assert-Status (Invoke-Api -Method PATCH -Path $bp -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{published=$true}) 200 'teacher publishes the structured course'
    Assert-Status (Invoke-Api -Method GET -Path $studentItems -Cookie $studentACookie) 200 'eligible student reads published content'
    $selectedItems = "$studentItems&item_id=$blockItemId"
    $onlyOne = Invoke-Api -Method GET -Path $selectedItems -Cookie $studentACookie
    Assert-Status $onlyOne 200 'eligible student can selectively reauthorize one current item'
    Assert-True (@($onlyOne.Json.items).Count -eq 1 -and $onlyOne.Json.items[0].id -eq $blockItemId) 'selector returns exactly the requested item while old list still works'
    $otherItem = [string]$downloadItem.Json.id
    $wrongCollection = Invoke-Api -Method GET -Path "$studentItems&item_id=$otherItem" -Cookie $studentACookie
    Assert-Status $wrongCollection 200 'selector is scoped to the already authorized collection'
    Assert-True (@($wrongCollection.Json.items).Count -eq 0) 'cross-collection ID does not leak item metadata'
    Assert-Status (Invoke-Api -Method GET -Path "$bp/items?class_id=$discussionClassId&item_id=$blockItemId" -Cookie $studentBCookie) 403 'membership in a different class cannot authorize a known item ID'
    Assert-Status (Invoke-Api -Method GET -Path $selectedItems -Cookie $outsiderCookie) 403 'outsider cannot bypass class access by supplying item ID'
    Assert-Status (Invoke-Api -Method PATCH -Path $bi -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{deleted=$true}) 200 'current item removed for selective-read authorization test'
    $hidden = Invoke-Api -Method GET -Path "$selectedItems&include_deleted=true" -Cookie $studentACookie
    Assert-Status $hidden 200 'student cannot request a trashed item'
    Assert-True (@($hidden.Json.items).Count -eq 0) 'selector does not grant trash access or expose attachment data'
    Assert-Status (Invoke-Api -Method PATCH -Path $bi -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{deleted=$false}) 200 'teacher restores item for revision tests'
    Assert-Status (Invoke-Api -Method GET -Path $mp -Cookie $studentACookie) 200 'eligible student reads non-primary asset metadata'
    Assert-Status (Invoke-Api -Method GET -Path $mp -Cookie $outsiderCookie) 403 'outsider cannot read a published secondary attachment'
    Assert-Status (Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{collection_id=$blockCollectionId;allow_download=$false}) 200 'teacher turns off original downloads for structured course'
    Assert-Status (Invoke-Api -Method GET -Path $ordinaryDownload -Cookie $studentACookie) 403 'ordinary attachment respects disabled original downloads'
    Assert-Status (Invoke-Api -Method POST -Path "/api/v1/classes/$classId/collections" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{collection_id=$blockCollectionId;allow_download=$true}) 200 'teacher restores structured course original downloads'
    $ordinaryRead = Invoke-Api -Method GET -Path $ordinaryDownload -Cookie $studentACookie
    Assert-Status $ordinaryRead 200 'active member downloads the ordinary file through the existing asset gate'
    Assert-True ($ordinaryRead.Text -ceq $ordinaryBody) 'download returns the original synthetic text'
    Assert-Status (Invoke-Api -Method GET -Path $ordinaryDownload -Cookie $outsiderCookie) 403 'ordinary attachment does not change publication or class scope'
    Assert-Status (Invoke-Api -Method PATCH -Path $bi -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{expected_content_revision=$got.content_revision;blocks=@($bc,$m2,$bv,$m1)}) 200 'teacher reorders and removes a document'
    Assert-Status (Invoke-Api -Method PATCH -Path $bi -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{expected_content_revision=$got.content_revision;blocks=$blocks}) 409 'stale update cannot overwrite order'
    Assert-Status (Invoke-Api -Method PATCH -Path $bi -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Old client draft';body_markdown='Must not erase structured data'}) 400 'old client cannot erase blocks'
    Assert-Status (Invoke-Api -Method PATCH -Path $bi -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Metadata only'}) 200 'old metadata-only update preserves blocks'
    $beforeNull = @((Invoke-Api -Method GET -Path "$bp/items" -Cookie $teacherCookie).Json.items | Where-Object {$_.id -eq $blockItemId})[0]
    Assert-Status (Invoke-Api -Method PATCH -Path $bi -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Stale legacy draft';body_markdown='Must not erase structured data';blocks=$null}) 400 'explicit null cannot erase a structured row'
    $afterNull = @((Invoke-Api -Method GET -Path "$bp/items" -Cookie $teacherCookie).Json.items | Where-Object {$_.id -eq $blockItemId})[0]
    Assert-True (($afterNull.content_revision -eq $beforeNull.content_revision) -and ((ConvertTo-Json -InputObject $afterNull.blocks -Depth 30 -Compress) -ceq (ConvertTo-Json -InputObject $beforeNull.blocks -Depth 30 -Compress))) 'rejected null leaves the structured revision and full array unchanged'
    Assert-Status (Invoke-Api -Method GET -Path $mp -Cookie $studentACookie) 403 'removed doc is not granted to student by history'
    Assert-Status (Invoke-Api -Method GET -Path $ordinaryDownload -Cookie $studentACookie) 403 'removed ordinary file is not granted to student by history'
    Assert-True ((Invoke-DbSql -Sql "SELECT count(*) FROM item_revision_block_assets WHERE item_id='$blockItemId' AND revision=$($got.content_revision) AND asset_id='$ordinaryAsset'") -eq '1') 'ordinary attachment remains referenced by its historical revision'
    $bh = Invoke-Api -Method GET -Path "$bi/revisions" -Cookie $teacherCookie
    Assert-Status $bh 200 'teacher reads immutable structured history'
    $br = @($bh.Json.items | Where-Object {$_.revision -eq $got.content_revision})[0]
    Assert-True ($br.snapshot.blocks[3].asset_id -eq $zip -and $br.snapshot.blocks[2].files[1].name -eq 'sources.txt') 'earlier revision preserves removed document and full sources'
    Assert-Status (Invoke-Api -Method GET -Path "$bi/revisions" -Cookie $studentACookie) 403 'structured history stays editor-only'
    # Leave existing class statistics unchanged for legacy assertions below.
    Assert-Status (Invoke-Api -Method PATCH -Path $bp -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{published=$false}) 200 'structured course can return to draft'
    Invoke-DbSql -Sql "DELETE FROM class_collections WHERE collection_id='$blockCollectionId';" | Out-Null

    $resourceCollection = Invoke-Api -Method POST -Path '/api/v1/collections' -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ kind = 'resource'; name = "Learning Test Resources $suffix"; description = 'Synthetic hierarchical resources' }
    Assert-Status $resourceCollection 200 'teacher creates a resource collection'
    $resourceCollectionId = [string]$resourceCollection.Json.id
    Assert-Status (Invoke-Api -Method POST -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Resource is internal only';blocks=@($m2)}) 400 'the same HTTPS image is not authorized in the resource collection'
    Assert-Status (Invoke-Api -Method POST -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{title='Legacy resource is internal only';kind='content';body_markdown=$imageMarkup}) 400 'the legacy resource route enforces the same internal-only policy'
    $resourceItem = Invoke-Api -Method POST -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{
        title = 'Hierarchical resource'
        kind = 'content'
        body_markdown = 'Resource directory validation.'
        chapter = '实验\第一周//附件'
        position = 1
        reading_seconds = 0
        completion_ratio = 0.9
    }
    Assert-Status $resourceItem 200 'resource item accepts a hierarchical directory path'
    $resourceItems = Invoke-Api -Method GET -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie
    Assert-Status $resourceItems 200 'teacher reads hierarchical resource items'
    $storedResource = @($resourceItems.Json.items | Where-Object { $_.id -eq $resourceItem.Json.id })[0]
    Assert-True ($storedResource.chapter -eq '实验/第一周/附件') 'resource directory path is normalized before storage'
    $resourceItemId = [string]$resourceItem.Json.id
    $invalidPositionBody = @{ title = 'Invalid position'; kind = 'content'; body_markdown = 'Valid content.'; position = [long]-2147483649 }
    $invalidItemPosition = Invoke-Api -Method POST -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $invalidPositionBody
    Assert-Status $invalidItemPosition 400 'item creation rejects a position below the integer range'
    $invalidPositionBody.position = '1'
    $invalidItemUpdate = Invoke-Api -Method PATCH -Path "/api/v1/collections/$resourceCollectionId/items/$resourceItemId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $invalidPositionBody
    Assert-Status $invalidItemUpdate 400 'item update rejects a noninteger position'
    foreach ($invalid in @(
        @{ reading_seconds = '60' }, @{ reading_seconds = 1.5 },
        @{ completion_ratio = '0.9' }, @{ completion_ratio = $false },
        @{ asset_id = 123 }, @{ subtitle_asset_id = @() },
        @{ deleted = 'false' }, @{ chapter = 3 }, @{ description = $true }
    )) {
        $badItemBody = @{ title = 'Invalid item'; kind = 'content'; body_markdown = 'Valid content.'; position = 1 }
        foreach ($key in $invalid.Keys) { $badItemBody[$key] = $invalid[$key] }
        Assert-Status (Invoke-Api -Method POST -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $badItemBody) 400 'item creation rejects incorrectly typed fields'
        Assert-Status (Invoke-Api -Method PATCH -Path "/api/v1/collections/$resourceCollectionId/items/$resourceItemId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $badItemBody) 400 'item update rejects incorrectly typed fields'
    }
    $positionItems = Invoke-Api -Method GET -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie
    Assert-Status $positionItems 200 'teacher rereads items after invalid position requests'
    $positionItem = @($positionItems.Json.items | Where-Object { $_.id -eq $resourceItemId })[0]
    Assert-True ($positionItems.Json.items.Count -eq $resourceItems.Json.items.Count -and $positionItem.position -eq 1 -and $positionItem.title -eq $storedResource.title -and $positionItem.content_revision -eq $storedResource.content_revision) 'invalid positions leave collection items and revisions unchanged'
    $deleteResourceItem = Invoke-Api -Method PATCH -Path "/api/v1/collections/$resourceCollectionId/items/$resourceItemId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ deleted = $true }
    Assert-Status $deleteResourceItem 200 'teacher moves a resource item to the application recycle state'
    $activeResourceItems = Invoke-Api -Method GET -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie
    Assert-Status $activeResourceItems 200 'teacher rereads active resource items after deletion'
    Assert-True (@($activeResourceItems.Json.items | Where-Object { $_.id -eq $resourceItemId }).Count -eq 0) 'deleted resource item is hidden from the active list'
    $recycledResourceItems = Invoke-Api -Method GET -Path "/api/v1/collections/$resourceCollectionId/items?include_deleted=true" -Cookie $teacherCookie
    Assert-Status $recycledResourceItems 200 'teacher reads resource items including the application recycle state'
    Assert-True (@($recycledResourceItems.Json.items | Where-Object { $_.id -eq $resourceItemId -and $_.deleted -eq $true }).Count -eq 1) 'deleted resource item remains available for restoration'
    $restoreResourceItem = Invoke-Api -Method PATCH -Path "/api/v1/collections/$resourceCollectionId/items/$resourceItemId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ deleted = $false }
    Assert-Status $restoreResourceItem 200 'teacher restores a resource item from the application recycle state'
    $restoredResourceItems = Invoke-Api -Method GET -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie
    Assert-Status $restoredResourceItems 200 'teacher rereads active resource items after restoration'
    Assert-True (@($restoredResourceItems.Json.items | Where-Object { $_.id -eq $resourceItemId -and $_.deleted -eq $false }).Count -eq 1) 'restored resource item returns to the active list'
    $invalidResource = Invoke-Api -Method POST -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{
        title = 'Invalid resource directory'
        kind = 'content'
        body_markdown = 'This item must be rejected.'
        chapter = '../私有'
        position = 2
        reading_seconds = 0
        completion_ratio = 0.9
    }
    Assert-Status $invalidResource 400 'resource directory rejects parent traversal segments'

    $unsafeMarkdown = @'
<script>window.SMARTCOURSE_MARKDOWN_PWNED=1</script>

[unsafe link](javascript:alert(1))

**safe rendered text**
'@
    $safeItem = Invoke-Api -Method POST -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{
        title = 'Markdown safety fixture'
        kind = 'content'
        body_markdown = $unsafeMarkdown
        chapter = '安全'
        position = 3
        reading_seconds = 0
        completion_ratio = 0.9
    }
    Assert-Status $safeItem 200 'teacher stores Markdown containing hostile raw HTML and URL input as source text'
    $safeItems = Invoke-Api -Method GET -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie
    Assert-Status $safeItems 200 'teacher reads rendered Markdown safety fixture'
    $safeRendered = [string](@($safeItems.Json.items | Where-Object { $_.id -eq $safeItem.Json.id })[0].body_html)
    Assert-True (-not $safeRendered.Contains('<script') -and -not $safeRendered.Contains('javascript:') -and $safeRendered.Contains('safe rendered text')) 'Markdown renderer escapes raw HTML and removes unsafe URI schemes'
    $externalImageItem = Invoke-Api -Method POST -Path "/api/v1/collections/$resourceCollectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{
        title = 'External image rejection fixture'
        kind = 'content'
        body_markdown = '![outside](https://example.invalid/image.png)'
        chapter = '安全'
        position = 4
        reading_seconds = 0
        completion_ratio = 0.9
    }
    Assert-Status $externalImageItem 400 'Markdown source rejects images that were not uploaded as authorized site assets'

    $videoItem = Invoke-Api -Method POST -Path "/api/v1/collections/$collectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{
        title = 'Learning interval video'
        description = 'Synthetic learning record video'
        kind = 'video'
        asset_id = $assetId
        body_markdown = "Original video notes. `n`n![Original illustration](/api/v1/assets/$imageAId)"
        chapter = 'Unit 1'
        position = 1
        reading_seconds = 1
        completion_ratio = 0.2
    }
    Assert-Status $videoItem 200 'teacher creates a video item with an existing asset'
    $videoItemId = [string]$videoItem.Json.id

    $classACommentBody = "Class A shared-course discussion $suffix"
    $classBCommentBody = "Class B shared-course discussion $suffix"
    $classAComment = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/comments" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ target_kind = 'course'; item_id = $videoItemId; body = $classACommentBody }
    Assert-Status $classAComment 200 'student A posts a discussion to the shared course in class A'
    $classACommentId = [string]$classAComment.Json.id
    $classBComment = Invoke-Api -Method POST -Path "/api/v1/classes/$discussionClassId/comments" -Cookie $studentBCookie -Origin $script:AllowedOrigin -Body @{ target_kind = 'course'; item_id = $videoItemId; body = $classBCommentBody }
    Assert-Status $classBComment 200 'student B posts a discussion to the same shared course in class B'
    $classBCommentId = [string]$classBComment.Json.id

    $classAComments = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/comments?target_kind=course&item_id=$videoItemId" -Cookie $studentACookie
    Assert-Status $classAComments 200 'student A reads shared-course discussions in class A'
    Assert-True (@($classAComments.Json.items | Where-Object { $_.id -eq $classACommentId -and $_.body -eq $classACommentBody }).Count -eq 1) 'class A discussion contains its own shared-course comment'
    Assert-True (@($classAComments.Json.items | Where-Object { $_.id -eq $classBCommentId -or $_.body -eq $classBCommentBody }).Count -eq 0) 'class A discussion does not expose class B shared-course comments'

    $classBComments = Invoke-Api -Method GET -Path "/api/v1/classes/$discussionClassId/comments?target_kind=course&item_id=$videoItemId" -Cookie $studentBCookie
    Assert-Status $classBComments 200 'student B reads shared-course discussions in class B'
    Assert-True (@($classBComments.Json.items | Where-Object { $_.id -eq $classBCommentId -and $_.body -eq $classBCommentBody }).Count -eq 1) 'class B discussion contains its own shared-course comment'
    Assert-True (@($classBComments.Json.items | Where-Object { $_.id -eq $classACommentId -or $_.body -eq $classACommentBody }).Count -eq 0) 'class B discussion does not expose class A shared-course comments'

    $crossClassReply = Invoke-Api -Method POST -Path "/api/v1/classes/$discussionClassId/comments" -Cookie $studentBCookie -Origin $script:AllowedOrigin -Body @{ target_kind = 'course'; item_id = $videoItemId; body = 'cross-class reply must be rejected'; parent_id = $classACommentId }
    Assert-Status $crossClassReply 400 'a reply cannot reference a comment from the other class context'
    $invalidParent = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/comments" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ target_kind = 'course'; item_id = $videoItemId; body = 'Invalid reply'; parent_id = 123 }
    Assert-Status $invalidParent 400 'numeric parent identifiers are rejected'
    $invalidKind = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/comments" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ target_kind = 123; body = 'Invalid target' }
    Assert-Status $invalidKind 400 'numeric discussion kinds are rejected'
    $invalidItem = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/comments" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ target_kind = 'class'; item_id = 123; body = 'Invalid item' }
    Assert-Status $invalidItem 400 'numeric item identifiers are rejected'
    $readingItem = Invoke-Api -Method POST -Path "/api/v1/collections/$collectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{
        title = 'Reading completion item'
        kind = 'content'
        body_markdown = 'Read these notes and confirm completion.'
        chapter = 'Unit 2'
        position = 2
        reading_seconds = 5
        completion_ratio = 0.9
    }
    Assert-Status $readingItem 200 'teacher creates a reading item'
    $readingItemId = [string]$readingItem.Json.id
    $unconfirmedItem = Invoke-Api -Method POST -Path "/api/v1/collections/$collectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{
        title = 'Unconfirmed reading item'
        kind = 'content'
        body_markdown = 'Read these notes without confirming completion.'
        chapter = 'Unit 2'
        position = 3
        reading_seconds = 5
        completion_ratio = 0.9
    }
    Assert-Status $unconfirmedItem 200 'teacher creates an unconfirmed reading item'
    $unconfirmedItemId = [string]$unconfirmedItem.Json.id

    $studentCollections = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/collections" -Cookie $studentACookie
    Assert-Status $studentCollections 200 'student lists published class collections'
    Assert-True (@($studentCollections.Json.items | Where-Object { $_.id -eq $collectionId }).Count -eq 1) 'published collection appears in the student class list'
    $studentItems = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/items?class_id=$classId" -Cookie $studentACookie
    Assert-Status $studentItems 200 'student reads items in a linked collection'
    Assert-True (@($studentItems.Json.items | Where-Object { $_.id -eq $videoItemId }).Count -eq 1) 'student can see the published video item'
    $studentAsset = Invoke-Api -Method GET -Path "/api/v1/assets/$assetId/metadata" -Cookie $studentACookie
    Assert-Status $studentAsset 200 'student reads metadata for a published item asset'
    $studentImageA = Invoke-Api -Method GET -Path "/api/v1/assets/$imageAId/metadata" -Cookie $studentACookie
    Assert-Status $studentImageA 200 'student reads metadata for a published illustration'

    $learningEvents = @(
        @{ id = [guid]::NewGuid().ToString(); item = $videoItemId },
        @{ id = [guid]::NewGuid().ToString(); item = $readingItemId },
        @{ id = [guid]::NewGuid().ToString(); item = $unconfirmedItemId }
    )
    $progressSeed = @"
INSERT INTO progress(class_id,user_id,item_id,revision,updated_at)
VALUES('$classId','$studentAId','$videoItemId',1,now()-interval '30 seconds'),
('$classId','$studentAId','$readingItemId',1,now()-interval '10 seconds'),
('$classId','$studentAId','$unconfirmedItemId',1,now()-interval '10 seconds');
"@
    Invoke-DbSql -Sql $progressSeed | Out-Null

    $ranges = [object[]]::new(2)
    $ranges[0] = [double[]]@(0, 5)
    $ranges[1] = [double[]]@(3, 10)
    $videoEventId = $learningEvents[0].id
    $videoRecord = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$videoItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{
        event_id = $videoEventId
        revision = 1
        active_seconds = 60
        ranges = $ranges
        last_position = 20
        confirm = $false
    }
    Assert-Status $videoRecord 200 'student records video learning activity'
    Assert-True ([double]$videoRecord.Json.active_seconds -eq 30 -and [Math]::Abs([double]$videoRecord.Json.watched_ratio - 0.1) -lt 0.0001) 'video learning time is capped and overlapping ranges are merged'
    Assert-True ([double]$videoRecord.Json.last_position -eq 20 -and $videoRecord.Json.completed -eq $false) 'video progress stores position without completing below the watched threshold'

    $duplicateRanges = [object[]]::new(1)
    $duplicateRanges[0] = [double[]]@(10, 20)
    $duplicateVideoRecord = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$videoItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{
        event_id = $videoEventId
        revision = 1
        active_seconds = 60
        ranges = $duplicateRanges
        last_position = 50
        confirm = $false
    }
    Assert-Status $duplicateVideoRecord 200 'duplicate learning event is accepted idempotently'
    Assert-True ([double]$duplicateVideoRecord.Json.active_seconds -eq 30 -and [Math]::Abs([double]$duplicateVideoRecord.Json.watched_ratio - 0.1) -lt 0.0001 -and [double]$duplicateVideoRecord.Json.last_position -eq 20) 'duplicate event does not add time, watched ranges, or position'
    $duplicateEventCount = [int](Invoke-DbSql -Sql "SELECT count(*) FROM learning_events WHERE id='$videoEventId';")
    Assert-True ($duplicateEventCount -eq 1) 'duplicate event identifier creates one learning event row'
    $crossUserEvent = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$videoItemId/learning" -Cookie $studentBCookie -Origin $script:AllowedOrigin -Body @{ event_id = $videoEventId; revision = 1; active_seconds = 0 }
    Assert-Status $crossUserEvent 409 'event identifier cannot be reused by another student'
    $crossItemEvent = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$readingItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ event_id = $videoEventId; revision = 1; active_seconds = 0 }
    Assert-Status $crossItemEvent 409 'event identifier cannot be reused for another item'

    $invalidSecondsEventId = [guid]::NewGuid().ToString()
    $invalidSeconds = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$videoItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ event_id = $invalidSecondsEventId; revision = 1; active_seconds = 61; ranges = @(); last_position = 0 }
    Assert-Status $invalidSeconds 400 'learning API rejects an excessive activity duration'
    $invalidSecondsCount = [int](Invoke-DbSql -Sql "SELECT count(*) FROM learning_events WHERE id='$invalidSecondsEventId';")
    Assert-True ($invalidSecondsCount -eq 0) 'invalid activity duration is not recorded'

    $tooManyRanges = [System.Collections.Generic.List[object]]::new()
    for ($index = 0; $index -lt 33; $index++) {
        $tooManyRanges.Add([double[]]@(0, 1))
    }
    $tooManyEventId = [guid]::NewGuid().ToString()
    $tooManyRecord = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$videoItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ event_id = $tooManyEventId; revision = 1; active_seconds = 60; ranges = $tooManyRanges.ToArray(); last_position = 0 }
    Assert-Status $tooManyRecord 400 'learning API rejects more than 32 watch ranges'

    $outOfDurationRanges = [object[]]::new(1)
    $outOfDurationRanges[0] = [double[]]@(0, 101)
    $invalidRange = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$videoItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ event_id = [guid]::NewGuid().ToString(); revision = 1; active_seconds = 60; ranges = $outOfDurationRanges; last_position = 99 }
    Assert-Status $invalidRange 200 'learning API accepts an event with an out-of-duration range'
    Assert-True ([Math]::Abs([double]$invalidRange.Json.watched_ratio - 0.1) -lt 0.0001) 'out-of-duration watch range is ignored'
    $zeroTimeRanges = [object[]]::new(1)
    $zeroTimeRanges[0] = [double[]]@(40, 40.25)
    $zeroTimeRecord = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$videoItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ event_id = [guid]::NewGuid().ToString(); revision = 1; active_seconds = 0; ranges = $zeroTimeRanges }
    Assert-Status $zeroTimeRecord 200 'zero-duration heartbeat is accepted'
    Assert-True ([Math]::Abs([double]$zeroTimeRecord.Json.watched_ratio - 0.1) -lt 0.0001) 'zero-duration heartbeat cannot add a watched range'
    Assert-True ([double]$zeroTimeRecord.Json.active_seconds -eq [double]$invalidRange.Json.active_seconds) 'zero-duration heartbeat cannot add active time'

    $readingEventId = $learningEvents[1].id
    $readingRecord = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$readingItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ event_id = $readingEventId; revision = 1; active_seconds = 60; confirm = $true; last_position = 0 }
    Assert-Status $readingRecord 200 'student records reading activity and confirms completion'
    Assert-True ($readingRecord.Json.completed -eq $true -and [double]$readingRecord.Json.active_seconds -ge 5) 'reading completes after the minimum active time and confirmation'

    $unconfirmedEventId = $learningEvents[2].id
    $unconfirmedRecord = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$unconfirmedItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ event_id = $unconfirmedEventId; revision = 1; active_seconds = 60; confirm = $false; last_position = 0 }
    Assert-Status $unconfirmedRecord 200 'student records reading time without confirming completion'
    Assert-True ($unconfirmedRecord.Json.completed -eq $false -and [double]$unconfirmedRecord.Json.active_seconds -ge 5) 'reading time alone does not complete an unconfirmed item'

    $studentProgress = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/progress" -Cookie $studentACookie
    Assert-Status $studentProgress 200 'student reads their learning progress'
    Assert-True (@($studentProgress.Json.items).Count -eq 3) 'student progress lists only the students own item records'
    $singleProgress = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/progress?item_id=$videoItemId" -Cookie $studentACookie
    Assert-Status $singleProgress 200 'student reads progress for one item'
    Assert-True (@($singleProgress.Json.items).Count -eq 1 -and $singleProgress.Json.items[0].item_id -eq $videoItemId) 'item filter omits all other progress records'
    Assert-True ([Math]::Abs([double]$singleProgress.Json.items[0].watched_ratio - [double]$zeroTimeRecord.Json.watched_ratio) -lt 0.0001) 'saved video progress exposes the same watched ratio as the learning event response'
    $savedReadingProgress = @($studentProgress.Json.items | Where-Object { $_.item_id -eq $readingItemId })[0]
    Assert-True ($savedReadingProgress.ContainsKey('watched_ratio') -and [double]$savedReadingProgress.watched_ratio -eq 0) 'reading progress exposes a zero watched ratio'
    $studentBProgress = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/progress" -Cookie $studentBCookie
    Assert-Status $studentBProgress 200 'another student reads their own progress'
    Assert-True (@($studentBProgress.Json.items).Count -eq 0) 'student progress does not expose another students records'

    # Exercise the natural first-visit race in the same real app/PG transaction
    # isolation used by ordinary learning requests. Keep the original fixtures intact.
    $firstIds = @([guid]::NewGuid().ToString(), [guid]::NewGuid().ToString())
    $invalidFirstId = [guid]::NewGuid().ToString()
    $firstPath = "/api/v1/classes/$classId/items/$unconfirmedItemId/learning"
    $firstRequests = @()
    $firstTasks = @()
    try {
        $badFirst = Invoke-Api -Method POST -Path $firstPath -Cookie $studentBCookie -Origin $script:AllowedOrigin -Body @{
            event_id = $invalidFirstId; revision = 1; active_seconds = 0; ranges = 'invalid fixture format'
        }
        Assert-Status $badFirst 400 'invalid first learning event rolls back tentative progress'
        Assert-True ((Invoke-DbSql -Sql "SELECT count(*) FROM progress WHERE class_id='$classId' AND user_id='$studentBId' AND item_id='$unconfirmedItemId' AND revision=1;") -eq '0') 'first-event rollback leaves no progress row'
        foreach ($id in $firstIds) {
            $req = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, "$($script:ServerRoot)$firstPath")
            $null = $req.Headers.TryAddWithoutValidation('Origin', $script:AllowedOrigin)
            $null = $req.Headers.TryAddWithoutValidation('Cookie', $studentBCookie)
            $json = ConvertTo-Json -InputObject @{ event_id=$id; revision=1; active_seconds=0; confirm=$false } -Compress
            $req.Content = [System.Net.Http.StringContent]::new($json, [System.Text.Encoding]::UTF8, 'application/json')
            $firstRequests += $req
            $firstTasks += $script:HttpClient.SendAsync($req)
        }
        foreach ($task in $firstTasks) {
            $response = $task.GetAwaiter().GetResult()
            try { Assert-True ([int]$response.StatusCode -eq 200) 'both concurrent first learning events succeed' }
            finally { $response.Dispose() }
        }
        $rowCount = Invoke-DbSql -Sql "SELECT count(*) FROM progress WHERE class_id='$classId' AND user_id='$studentBId' AND item_id='$unconfirmedItemId' AND revision=1 AND active_seconds=0 AND NOT completed;"
        $eventCount = Invoke-DbSql -Sql "SELECT count(*) FROM learning_events WHERE id IN ('$($firstIds[0])','$($firstIds[1])');"
        Assert-True ($rowCount -eq '1' -and $eventCount -eq '2') 'concurrent first events preserve one progress row and two accepted event IDs'
        $again = Invoke-Api -Method POST -Path $firstPath -Cookie $studentBCookie -Origin $script:AllowedOrigin -Body @{event_id=$firstIds[0];revision=1;active_seconds=0;confirm=$false}
        Assert-Status $again 200 'existing progress duplicate remains idempotent'
        Assert-True ((Invoke-DbSql -Sql "SELECT count(*) FROM learning_events WHERE id IN ('$($firstIds[0])','$($firstIds[1])');") -eq '2') 'duplicate event does not add a log row'
    } finally {
        if ($firstTasks.Count) {
            try { [System.Threading.Tasks.Task]::WhenAll([System.Threading.Tasks.Task[]]$firstTasks).GetAwaiter().GetResult() | Out-Null } catch { }
        }
        foreach ($req in $firstRequests) { $req.Dispose() }
        Invoke-DbSql -Sql "DELETE FROM learning_events WHERE id IN ('$invalidFirstId','$($firstIds[0])','$($firstIds[1])'); DELETE FROM progress WHERE class_id='$classId' AND user_id='$studentBId' AND item_id='$unconfirmedItemId' AND revision=1;" | Out-Null
    }

    $studentLearningStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics" -Cookie $studentACookie
    Assert-Status $studentLearningStatistics 200 'student reads their class learning statistics'
    Assert-True ($studentLearningStatistics.Json.can_manage -eq $false -and @($studentLearningStatistics.Json.students).Count -eq 1 -and $studentLearningStatistics.Json.students[0].id -eq $studentAId) 'student statistics include only the current student'
    Assert-True ([int]$studentLearningStatistics.Json.total_courses -eq 4 -and @($studentLearningStatistics.Json.details).Count -eq 3) 'student statistics include all published learning items and only the students own progress details'
    $teacherLearningStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics" -Cookie $teacherCookie
    Assert-Status $teacherLearningStatistics 200 'teacher reads class learning statistics'
    Assert-True ($teacherLearningStatistics.Json.can_manage -eq $true -and @($teacherLearningStatistics.Json.students).Count -eq 2) 'teacher statistics include all active students'
    $courseWithCollection = @($teacherLearningStatistics.Json.courses | Where-Object { $_.id -eq $videoItemId })[0]
    Assert-True ($courseWithCollection.collection_id -eq $collectionId -and -not [string]::IsNullOrWhiteSpace([string]$courseWithCollection.collection_name)) 'learning statistics expose collection identity for collection filtering'
    $activityFrom = [Uri]::EscapeDataString([DateTimeOffset]::UtcNow.AddHours(-1).ToString('O'))
    $activityUntil = [Uri]::EscapeDataString([DateTimeOffset]::UtcNow.AddHours(1).ToString('O'))
    $filteredLearningStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics?collection_id=$collectionId&item_id=$videoItemId&student_id=$studentAId&from=$activityFrom&until=$activityUntil" -Cookie $teacherCookie
    Assert-Status $filteredLearningStatistics 200 'teacher filters learning activity by collection course student and time'
    Assert-True (@($filteredLearningStatistics.Json.activity).Count -eq 1 -and $filteredLearningStatistics.Json.activity[0].user_id -eq $studentAId -and $filteredLearningStatistics.Json.activity[0].item_id -eq $videoItemId) 'learning activity filter returns only the selected student and course'
    $futureFrom = [Uri]::EscapeDataString([DateTimeOffset]::UtcNow.AddDays(1).ToString('O'))
    $compact = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics?summary=true&collection_id=$collectionId&item_id=$videoItemId&student_id=$studentAId&from=$activityFrom&until=$activityUntil" -Cookie $teacherCookie
    Assert-Status $compact 200 'teacher reads compact learning statistics'
    Assert-True ($compact.Json.summary -eq $true -and @($compact.Json.students).Count -eq 1 -and @($compact.Json.courses).Count -eq 1 -and @($compact.Json.student_choices).Count -eq 2 -and @($compact.Json.course_choices).Count -eq 4) 'summary aggregates follow filters while preserving all filter choices'
    Assert-True ([double]$compact.Json.students[0].active_seconds -eq [double]$filteredLearningStatistics.Json.activity[0].active_seconds -and [double]$compact.Json.courses[0].active_seconds -eq [double]$compact.Json.students[0].active_seconds) 'summary activity equals detailed activity totals'
    Assert-True (-not $compact.Json.ContainsKey('details') -and -not $compact.Json.ContainsKey('activity')) 'summary avoids transferring individual progress and activity records'
    $compactStudent = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics?summary=true&student_id=$studentBId" -Cookie $studentACookie
    Assert-Status $compactStudent 200 'student requests another student in compact statistics'
    Assert-True (@($compactStudent.Json.students).Count -eq 0 -and @($compactStudent.Json.student_choices).Count -eq 1 -and $compactStudent.Json.student_choices[0].id -eq $studentAId) 'compact statistics preserve student privacy'
    $futureLearningStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics?collection_id=$collectionId&student_id=$studentAId&from=$futureFrom" -Cookie $teacherCookie
    Assert-Status $futureLearningStatistics 200 'teacher applies a future learning activity time filter'
    Assert-True (@($futureLearningStatistics.Json.activity).Count -eq 0 -and @($futureLearningStatistics.Json.daily).Count -eq 0) 'learning activity time filter excludes events outside the selected period'
    $historicalEvent = [Guid]::NewGuid()
    Invoke-DbSql -Sql @"
INSERT INTO learning_events(id,class_id,user_id,item_id,revision,payload,created_at)
SELECT '$historicalEvent','$classId','$studentAId',id,revision,'{"active_seconds":12}','2000-01-01T18:00:00Z'
FROM items WHERE id='$videoItemId';
"@ | Out-Null
    foreach ($summary in @('true', 'false')) {
        $historical = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics?summary=$summary&student_id=$studentAId&item_id=$videoItemId&until=2000-01-03T00:00:00Z&timezone=Asia%2FShanghai" -Cookie $teacherCookie
        Assert-Status $historical 200 'teacher reads historical daily learning activity'
        Assert-True (@($historical.Json.daily).Count -eq 1 -and $historical.Json.daily[0].date -eq '2000-01-02' -and $historical.Json.daily[0].active_seconds -eq 12) 'end date includes older activity on the selected local day'
    }
    $lastMicrosecondEvent = [Guid]::NewGuid()
    $nextDayEvent = [Guid]::NewGuid()
    try {
        Invoke-DbSql -Sql @"
INSERT INTO learning_events(id,class_id,user_id,item_id,revision,payload,created_at)
SELECT '$lastMicrosecondEvent','$classId','$studentAId',id,revision,'{"active_seconds":7}','2000-01-02T15:59:59.999999Z'
FROM items WHERE id='$videoItemId';
INSERT INTO learning_events(id,class_id,user_id,item_id,revision,payload,created_at)
SELECT '$nextDayEvent','$classId','$studentAId',id,revision,'{"active_seconds":13}','2000-01-02T16:00:00Z'
FROM items WHERE id='$videoItemId';
"@ | Out-Null
        foreach ($summary in @('true', 'false')) {
            $dayStats = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics?summary=$summary&student_id=$studentAId&item_id=$videoItemId&from=2000-01-01T16:00:00.000Z&until=2000-01-02T15:59:59.999999Z&timezone=Asia%2FShanghai" -Cookie $teacherCookie
            Assert-Status $dayStats 200 'teacher reads a complete local calendar day'
            Assert-True (@($dayStats.Json.daily).Count -eq 1 -and $dayStats.Json.daily[0].date -eq '2000-01-02' -and $dayStats.Json.daily[0].active_seconds -eq 19) 'daily statistics include the last microsecond and exclude the next midnight'
        }
    } finally {
        Invoke-DbSql -Sql "DELETE FROM learning_events WHERE id IN ('$lastMicrosecondEvent','$nextDayEvent');" | Out-Null
    }
    $unknownZone = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics?timezone=Unknown%2FZone" -Cookie $teacherCookie
    Assert-Status $unknownZone 400 'learning statistics reject an unknown time zone'
    $outsiderLearningStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics" -Cookie $outsiderCookie
    Assert-Status $outsiderLearningStatistics 403 'student outside the class cannot read class learning statistics'

    $highestAssessmentId = Create-Assessment -Title "Highest score assessment $suffix" -ClassId $classId -Cookie $teacherCookie -ScorePolicy 'highest' -ReleaseScores $false
    $highestFirstAttempt = Start-And-Submit -AssessmentId $highestAssessmentId -Cookie $studentACookie -Correct $false -Label 'first highest-policy attempt'
    $highestSecondAttempt = Start-And-Submit -AssessmentId $highestAssessmentId -Cookie $studentACookie -Correct $true -Label 'second highest-policy attempt'
    $studentHiddenAttempts = Invoke-Api -Method GET -Path "/api/v1/assessments/$highestAssessmentId/attempts" -Cookie $studentACookie
    Assert-Status $studentHiddenAttempts 200 'student lists their assessment attempts'
    Assert-True (@($studentHiddenAttempts.Json.items).Count -eq 2 -and @($studentHiddenAttempts.Json.items | Where-Object { $null -ne $_.score }).Count -eq 0) 'unreleased assessment scores remain hidden from the student attempt list'
    $hiddenScoreDetail = Invoke-Api -Method GET -Path "/api/v1/attempts/$highestSecondAttempt" -Cookie $studentACookie
    Assert-Status $hiddenScoreDetail 200 'student reads an unreleased attempt'
    Assert-True ($null -eq $hiddenScoreDetail.Json.score) 'unreleased attempt score remains hidden'

    $latestAssessmentId = Create-Assessment -Title "Latest score assessment $suffix" -ClassId $classId -Cookie $teacherCookie -ScorePolicy 'latest' -ReleaseScores $true
    $latestFirstAttempt = Start-And-Submit -AssessmentId $latestAssessmentId -Cookie $studentBCookie -Correct $true -Label 'first latest-policy attempt'
    $latestSecondAttempt = Start-And-Submit -AssessmentId $latestAssessmentId -Cookie $studentBCookie -Correct $false -Label 'second latest-policy attempt'
    $releasedScoreDetail = Invoke-Api -Method GET -Path "/api/v1/attempts/$latestSecondAttempt" -Cookie $studentBCookie
    Assert-Status $releasedScoreDetail 200 'student reads an attempt with released scores'
    Assert-True ([double]$releasedScoreDetail.Json.score -eq 0 -and -not ($releasedScoreDetail.Json.questions[0].Keys -contains 'answer')) 'released score is visible while unreleased answer keys stay hidden'

    $studentAssessmentStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?assessment_id=$highestAssessmentId" -Cookie $studentACookie
    Assert-Status $studentAssessmentStatistics 403 'student cannot read teacher assessment statistics'
    $outsiderAssessmentStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics" -Cookie $outsiderCookie
    Assert-Status $outsiderAssessmentStatistics 403 'student outside the class cannot read assessment statistics'
    $highestStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?assessment_id=$highestAssessmentId&student_id=$studentAId" -Cookie $teacherCookie
    Assert-Status $highestStatistics 200 'teacher filters assessment statistics by student and assessment'
    $highestRows = @($highestStatistics.Json.attempts | Where-Object { $_.student_id -eq $studentAId -and $_.assessment_id -eq $highestAssessmentId })
    Assert-True ($highestRows.Count -eq 2 -and @($highestRows | Where-Object { $_.selected -eq $true }).Count -eq 1) 'highest-score policy selects exactly one attempt'
    $selectedHighest = @($highestRows | Where-Object { $_.selected -eq $true })[0]
    Assert-True ([double]$selectedHighest.score -eq 2) 'highest-score policy selects the larger score'
    Assert-True ($selectedHighest.grading.'score-policy-choice'.score -eq 2 -and $selectedHighest.questions[0].id -eq 'score-policy-choice' -and -not $selectedHighest.questions[0].ContainsKey('answer')) 'detailed statistics include question identity and awarded points'
    $highestAssessmentSummary = @($highestStatistics.Json.assessments | Where-Object { $_.id -eq $highestAssessmentId })[0]
    Assert-True ([int]$highestAssessmentSummary.expected_students -eq 1) 'assessment statistics expose expected enrollment after applying the student filter'
    $latestStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?assessment_id=$latestAssessmentId" -Cookie $teacherCookie
    Assert-Status $latestStatistics 200 'teacher reads latest-score assessment statistics'
    $latestRows = @($latestStatistics.Json.attempts | Where-Object { $_.student_id -eq $studentBId -and $_.assessment_id -eq $latestAssessmentId })
    Assert-True ($latestRows.Count -eq 2 -and @($latestRows | Where-Object { $_.selected -eq $true }).Count -eq 1) 'latest-score policy selects exactly one attempt'
    $selectedLatest = @($latestRows | Where-Object { $_.selected -eq $true })[0]
    Assert-True ([double]$selectedLatest.score -eq 0) 'latest-score policy selects the most recent submission'
    $filteredStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?assessment_id=$latestAssessmentId&student_id=$studentAId" -Cookie $teacherCookie
    Assert-Status $filteredStatistics 200 'teacher filters statistics for a student without submissions'
    Assert-True (@($filteredStatistics.Json.attempts).Count -eq 0) 'assessment statistics respect the student filter'
    $filteredAssessmentSummary = @($filteredStatistics.Json.assessments | Where-Object { $_.id -eq $latestAssessmentId })[0]
    Assert-True ([int]$filteredAssessmentSummary.expected_students -eq 1) 'statistics keep the expected student count even when the filtered student has no submission'

    $examSummary = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true" -Cookie $teacherCookie
    Assert-Status $examSummary 200 'teacher reads server-side assessment summary'
    Assert-True (@($examSummary.Json.attempts).Count -eq 2 -and $examSummary.Json.attempt_count -eq 2 -and $examSummary.Json.scores.average -eq 50) 'summary selects configured scores and computes exact aggregate'
    Assert-True (@($examSummary.Json.questions).Count -eq 2 -and @($examSummary.Json.questions | Where-Object { $_.id -eq 'score-policy-choice' }).Count -eq 2) 'same question identifiers in different assessments remain separate'
    Assert-True (@($examSummary.Json.attempts | Where-Object { $_.ContainsKey('grading') -or $_.ContainsKey('questions') }).Count -eq 0) 'compact attempt rows omit detailed grading and questions'
    $searchSummary = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&search=Student%20A" -Cookie $teacherCookie
    Assert-Status $searchSummary 200 'teacher filters all assessment aggregates by student name'
    Assert-True ($searchSummary.Json.attempt_count -eq 1 -and $searchSummary.Json.scores.average -eq 100 -and @($searchSummary.Json.assessments | Where-Object { $_.expected_students -ne 1 }).Count -eq 0) 'search filters counts scores and assessment denominators consistently'
    $examFiltered = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&assessment_id=$highestAssessmentId" -Cookie $teacherCookie
    Assert-Status $examFiltered 200 'teacher filters summary by assessment'
    Assert-True (@($examFiltered.Json.assessment_choices).Count -eq 2 -and @($examFiltered.Json.assessments).Count -eq 1 -and @($examFiltered.Json.student_choices).Count -eq 2) 'filtering preserves all authorized selector options'
    $allExamSummary = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&selected_only=false&limit=1" -Cookie $teacherCookie
    Assert-Status $allExamSummary 200 'teacher requests all attempts with one row per page'
    Assert-True ($allExamSummary.Json.attempt_count -eq 4 -and @($allExamSummary.Json.attempts).Count -eq 1) 'pagination is independent of total scored attempts'
    $nextExamPage = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&selected_only=false&view=attempts&offset=1&limit=1" -Cookie $teacherCookie
    Assert-Status $nextExamPage 200 'teacher reads next attempt page'
    Assert-True ($nextExamPage.Json.attempt_count -eq 4 -and $nextExamPage.Json.attempts[0].id -ne $allExamSummary.Json.attempts[0].id) 'attempt page does not repeat previous row'
    $examExport = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&selected_only=false&view=export&limit=1" -Cookie $teacherCookie
    Assert-Status $examExport 200 'teacher exports all matching compact attempts'
    Assert-True (@($examExport.Json.attempts).Count -eq 4) 'export includes all matching rows rather than only one page'
    $invalidExamDates = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&from=2026-01-02T00:00:00Z&until=2026-01-01T00:00:00Z" -Cookie $teacherCookie
    Assert-Status $invalidExamDates 400 'assessment statistics reject reversed dates'
    $studentCompactExam = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&view=export" -Cookie $studentACookie
    Assert-Status $studentCompactExam 403 'compact assessment export remains teacher-only'

    # Only assigned students are expected to submit while an enabled roster limits access.
    $rosterExamId = [guid]::NewGuid().ToString()
    $rosterPolicyId = [guid]::NewGuid().ToString()
    $rosterAttemptId = [guid]::NewGuid().ToString()
    try {
        Invoke-DbSql -Sql @"
BEGIN;
INSERT INTO assessments(id,class_id,title,mode,config,questions,published)
VALUES('$rosterExamId','$classId','Roster attendance fixture','exam','{}','[{"id":"roster-q","type":"single","prompt":"Roster question","points":1}]',true);
INSERT INTO secure_exams(id,assessment_id,starts_at,ends_at,created_by)
VALUES('$rosterPolicyId','$rosterExamId',now()-interval '2 days',now()-interval '1 day','$teacherId');
INSERT INTO secure_exam_participants(policy_id,user_id) VALUES('$rosterPolicyId','$studentAId');
COMMIT;
"@ | Out-Null
        $rosterStats = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&assessment_id=$rosterExamId" -Cookie $teacherCookie
        Assert-Status $rosterStats 200 'read attendance for a completed roster examination'
        Assert-True ($rosterStats.Json.assessments[0].expected_students -eq 1 -and $rosterStats.Json.assessments[0].submitted -eq 0) 'only assigned student is expected to submit'
        $unassignedStats = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&assessment_id=$rosterExamId&student_id=$studentBId" -Cookie $teacherCookie
        Assert-Status $unassignedStats 200 'filter roster examination by an unassigned student'
        Assert-True ($unassignedStats.Json.assessments[0].expected_students -eq 0) 'unassigned student is not counted as absent'
        $legacyRoster = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?assessment_id=$rosterExamId" -Cookie $teacherCookie
        Assert-Status $legacyRoster 200 'legacy assessment statistics retain correct roster attendance'
        Assert-True ($legacyRoster.Json.assessments[0].expected_students -eq 1) 'legacy and summary attendance agree'
        $rosterGrades = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/grade-calculation" -Cookie $teacherCookie
        Assert-Status $rosterGrades 200 'calculate comprehensive grades after the roster deadline'
        $assignedGrade = @($rosterGrades.Json.items | Where-Object { $_.id -eq $studentAId })[0]
        $unassignedGrade = @($rosterGrades.Json.items | Where-Object { $_.id -eq $studentBId })[0]
        $assignedExam = @($assignedGrade.categories | Where-Object { $_.mode -eq 'exam' })[0]
        $unassignedExam = @($unassignedGrade.categories | Where-Object { $_.mode -eq 'exam' })[0]
        Assert-True ($assignedExam.absent -eq 1 -and $assignedExam.pending -eq 0 -and $assignedExam.average -eq 0) 'roster end time determines missing examination grade'
        Assert-True ($unassignedExam.absent -eq 0 -and $unassignedExam.pending -eq 0 -and $null -eq $unassignedExam.average) 'unassigned student has no examination penalty'
        Invoke-DbSql -Sql "UPDATE secure_exams SET enabled=false WHERE id='$rosterPolicyId';" | Out-Null
        $openRoster = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&assessment_id=$rosterExamId" -Cookie $teacherCookie
        Assert-Status $openRoster 200 'read attendance after releasing the roster restriction'
        Assert-True ($openRoster.Json.assessments[0].expected_students -eq 2) 'released roster returns to class-wide participation'
        Invoke-DbSql -Sql @"
BEGIN;
UPDATE secure_exams SET enabled=true WHERE id='$rosterPolicyId';
INSERT INTO attempts(id,assessment_id,user_id,status,questions,grading,score,deadline,started_at,submitted_at,session_token)
VALUES('$rosterAttemptId','$rosterExamId','$studentBId','graded','[{"id":"roster-q","type":"single","prompt":"Roster question","points":1}]','{"roster-q":{"status":"graded","score":1,"max_score":1}}',1,now()-interval '3 days',now()-interval '4 days',now()-interval '3 days','fixture');
COMMIT;
"@ | Out-Null
        $historicalRoster = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/assessment-statistics?summary=true&assessment_id=$rosterExamId" -Cookie $teacherCookie
        Assert-Status $historicalRoster 200 'read attendance including an earlier submitted attempt'
        Assert-True ($historicalRoster.Json.assessments[0].expected_students -eq 2 -and $historicalRoster.Json.assessments[0].submitted -eq 1) 'earlier submissions remain represented after roster changes'
        $historicalGrades = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/grade-calculation" -Cookie $teacherCookie
        Assert-Status $historicalGrades 200 'read earlier examination grade outside current roster'
        $historicalStudent = @($historicalGrades.Json.items | Where-Object { $_.id -eq $studentBId })[0]
        $historicalExam = @($historicalStudent.categories | Where-Object { $_.mode -eq 'exam' })[0]
        Assert-True ($historicalExam.graded -eq 1 -and $historicalExam.average -eq 100 -and $historicalExam.absent -eq 0) 'earlier graded work remains included'
    }
    finally {
        Invoke-DbSql -Sql @"
BEGIN;
DELETE FROM attempts WHERE id='$rosterAttemptId';
DELETE FROM secure_exam_participants WHERE policy_id='$rosterPolicyId';
DELETE FROM secure_exams WHERE id='$rosterPolicyId';
DELETE FROM assessments WHERE id='$rosterExamId';
COMMIT;
"@ | Out-Null
    }

    Invoke-DbSql -Sql @"
INSERT INTO exam_events(id,attempt_id,kind) VALUES
(gen_random_uuid(),'$latestFirstAttempt','window_blur'),(gen_random_uuid(),'$highestFirstAttempt','window_blur');
"@ | Out-Null
    $statisticsPath = "/api/v1/classes/$classId/assessment-statistics"
    $memberChange = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/members" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $studentBName; role = 'student'; status = 'removed' }
    Assert-Status $memberChange 200 'teacher removes a student with past submissions'
    $currentStatistics = Invoke-Api -Method GET -Path $statisticsPath -Cookie $teacherCookie
    Assert-Status $currentStatistics 200 'teacher reads statistics after a roster change'
    Assert-True (@($currentStatistics.Json.attempts).Count -eq 2 -and @($currentStatistics.Json.attempts | Where-Object { $_.student_id -eq $studentAId }).Count -eq 2) 'assessment statistics retain the two submissions from the current student'
    $currentEvents = @($currentStatistics.Json.events | Where-Object { $_.kind -eq 'window_blur' })
    Assert-True ($currentEvents.Count -eq 1 -and $currentEvents[0].count -eq 1 -and $currentEvents[0].students -eq 1) 'event counts use the current student roster'
    $homeworkDetails = Invoke-Api -Method GET -Path "/api/v1/assessments/$highestAssessmentId" -Cookie $teacherCookie
    Assert-Status $homeworkDetails 200 'teacher reads homework settings'
    $homeworkDetails.Json.published = $false
    $withdrawal = Invoke-Api -Method PATCH -Path "/api/v1/assessments/$highestAssessmentId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $homeworkDetails.Json
    Assert-Status $withdrawal 200 'teacher withdraws published homework with past submissions'
    foreach ($query in @('', '?summary=true&selected_only=false')) {
        $currentStatistics = Invoke-Api -Method GET -Path ($statisticsPath + $query) -Cookie $teacherCookie
        Assert-Status $currentStatistics 200 'teacher reads current published assessment statistics'
        Assert-True (@($currentStatistics.Json.assessments).Count -eq 1 -and $currentStatistics.Json.assessments[0].id -eq $latestAssessmentId -and $currentStatistics.Json.assessments[0].expected_students -eq 1) 'published assessments use current enrollment'
        Assert-True (@($currentStatistics.Json.attempts).Count -eq 0 -and @($currentStatistics.Json.events).Count -eq 0) 'attempts and events cover the same students and assessments as participation counts'
    }
    foreach ($assessmentId in @($highestAssessmentId, $latestAssessmentId)) {
        $history = Invoke-Api -Method GET -Path "/api/v1/assessments/$assessmentId/attempts" -Cookie $teacherCookie
        Assert-Status $history 200 'teacher reads the submission history of an assessment'
        Assert-True (@($history.Json.items).Count -eq 2) 'both historical submissions remain accessible to the teacher'
    }

    $collaboratorAdd = Invoke-Api -Method POST -Path "/api/v1/collections/$collectionId/collaborators" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $collaboratorName }
    Assert-Status $collaboratorAdd 200 'collection owner adds a teacher collaborator'
    $collaboratorList = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/collaborators" -Cookie $collaboratorCookie
    Assert-Status $collaboratorList 200 'collaborator reads the collaborator list'
    Assert-True (@($collaboratorList.Json.items | Where-Object { $_.username -eq $collaboratorName }).Count -eq 1) 'collaborator appears in the collection collaborator list'
    $collaboratorCollections = Invoke-Api -Method GET -Path '/api/v1/collections' -Cookie $collaboratorCookie
    Assert-Status $collaboratorCollections 200 'collaborator lists shared collections'
    Assert-True (@($collaboratorCollections.Json.items | Where-Object { $_.id -eq $collectionId }).Count -eq 1) 'shared collection appears in collaborator collection list'
    $collaboratorItems = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/items" -Cookie $collaboratorCookie
    Assert-Status $collaboratorItems 200 'collaborator reads collection items'
    $revisionOne = @($collaboratorItems.Json.items | Where-Object { $_.id -eq $videoItemId })[0]
    Assert-True ($revisionOne.asset_id -eq $assetId -and $revisionOne.body_markdown.Contains("/api/v1/assets/$imageAId")) 'existing media item keeps its linked asset and original illustration'
    Assert-True ($revisionOne.Contains('blocks') -and $null -eq $revisionOne.blocks) 'legacy GET contains the explicit null returned by the API'
    Assert-Status (Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId/items/$videoItemId" -Cookie $collaboratorCookie -Origin $script:AllowedOrigin -Body @{title='Empty array is invalid';kind='video';asset_id=$assetId;blocks=@()}) 400 'legacy PATCH still rejects an explicit empty array'
    Assert-Status (Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId/items/$videoItemId" -Cookie $collaboratorCookie -Origin $script:AllowedOrigin -Body @{title='Wrong type is invalid';kind='video';asset_id=$assetId;blocks='invalid'}) 400 'legacy PATCH still rejects a non-array value'
    $itemEditBody = $revisionOne
    $itemEditBody['title'] = 'Video edited by collaborator'
    $itemEditBody['description'] = 'Existing video asset retained'
    $itemEditBody['body_markdown'] = "Updated notes from the collaborator.`n`n![Updated illustration](/api/v1/assets/$imageBId)"
    $itemEditBody['deleted'] = $false
    $collaboratorEdit = Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId/items/$videoItemId" -Cookie $collaboratorCookie -Origin $script:AllowedOrigin -Body $itemEditBody
    Assert-Status $collaboratorEdit 200 'collaborator updates a full media item object with deleted false'
    $collaboratorRevisions = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/items/$videoItemId/revisions" -Cookie $collaboratorCookie
    Assert-Status $collaboratorRevisions 200 'collaborator reads item revision history'
    Assert-True (@($collaboratorRevisions.Json.items).Count -eq 2) 'editing media creates a new revision snapshot'
    $oldRevision = @($collaboratorRevisions.Json.items | Where-Object { $_.revision -eq 1 })[0]
    $newRevision = @($collaboratorRevisions.Json.items | Where-Object { $_.revision -eq 2 })[0]
    Assert-True ($oldRevision.snapshot.body_markdown.Contains("/api/v1/assets/$imageAId") -and $oldRevision.snapshot.asset_id -eq $assetId) 'revision history preserves the original illustration reference and video asset'
    Assert-True ($newRevision.snapshot.body_markdown.Contains("/api/v1/assets/$imageBId") -and $newRevision.snapshot.asset_id -eq $assetId) 'revision history preserves the collaborator edit and its illustration'
    $collaboratorOldImage = Invoke-Api -Method GET -Path "/api/v1/assets/$imageAId/metadata" -Cookie $collaboratorCookie
    Assert-Status $collaboratorOldImage 200 'collaborator retains direct access to an illustration in an old revision'
    $collaboratorCurrentImage = Invoke-Api -Method GET -Path "/api/v1/assets/$imageBId/metadata" -Cookie $collaboratorCookie
    Assert-Status $collaboratorCurrentImage 200 'collaborator reads metadata for the current illustration'
    $studentOldImage = Invoke-Api -Method GET -Path "/api/v1/assets/$imageAId/metadata" -Cookie $studentACookie
    Assert-Status $studentOldImage 403 'student cannot directly fetch an illustration removed from the current item'
    $studentCurrentImage = Invoke-Api -Method GET -Path "/api/v1/assets/$imageBId/metadata" -Cookie $studentACookie
    Assert-Status $studentCurrentImage 200 'student can directly fetch the illustration used by the current item'
    $restoreRevisionBody = $oldRevision.snapshot
    $restoreRevisionBody['title'] = 'Video restored from revision one'
    $restoreRevisionBody['deleted'] = $false
    $restoreOldIllustration = Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId/items/$videoItemId" -Cookie $collaboratorCookie -Origin $script:AllowedOrigin -Body $restoreRevisionBody
    Assert-Status $restoreOldIllustration 200 'collaborator restores an item from its old illustration revision'
    $restoredItemList = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/items" -Cookie $collaboratorCookie
    Assert-Status $restoredItemList 200 'collaborator rereads the item after restoring its old revision'
    $restoredItem = @($restoredItemList.Json.items | Where-Object { $_.id -eq $videoItemId })[0]
    Assert-True ($restoredItem.body_markdown.Contains("/api/v1/assets/$imageAId") -and $restoredItem.title -eq 'Video restored from revision one') 'restored item points to its old illustration revision'
    Assert-True ([int]$restoredItem.revision -eq 1 -and [int]$restoredItem.content_revision -eq 3) 'video note and metadata edits create content history without replacing the learning revision'
    $studentRestoredImage = Invoke-Api -Method GET -Path "/api/v1/assets/$imageAId/metadata" -Cookie $studentACookie
    Assert-Status $studentRestoredImage 200 'student can directly access an illustration restored to the current item'
    $studentCannotReadRevisions = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/items/$videoItemId/revisions" -Cookie $studentACookie
    Assert-Status $studentCannotReadRevisions 403 'student cannot read editor-only revision history'

    $preservedVideoLearning = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$videoItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ event_id = [guid]::NewGuid().ToString(); revision = 1; active_seconds = 5; confirm = $true }
    Assert-Status $preservedVideoLearning 200 'video learning record remains valid after note and metadata edits'
    Assert-True ([double]$preservedVideoLearning.Json.last_position -eq 99) 'learning event without a position preserves the saved video position'
    $progressAfterVideoEdit = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/progress" -Cookie $studentACookie
    Assert-Status $progressAfterVideoEdit 200 'student rereads progress after a non-learning video edit'
    Assert-True (@($progressAfterVideoEdit.Json.items | Where-Object { $_.item_id -eq $videoItemId -and [int]$_.revision -eq 1 }).Count -eq 1) 'video progress remains current when the main media and completion conditions are unchanged'

    $readingBeforeRevision = @($restoredItemList.Json.items | Where-Object { $_.id -eq $readingItemId })[0]
    $readingBeforeRevision['body_markdown'] = 'Updated pure Markdown lesson body.'
    $readingBodyEdit = Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId/items/$readingItemId" -Cookie $collaboratorCookie -Origin $script:AllowedOrigin -Body $readingBeforeRevision
    Assert-Status $readingBodyEdit 200 'collaborator updates the body of a pure Markdown lesson'
    $readingAfterRevisionList = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/items" -Cookie $collaboratorCookie
    Assert-Status $readingAfterRevisionList 200 'collaborator rereads pure Markdown lesson after editing'
    $readingAfterRevision = @($readingAfterRevisionList.Json.items | Where-Object { $_.id -eq $readingItemId })[0]
    Assert-True ([int]$readingAfterRevision.revision -eq 2 -and [int]$readingAfterRevision.content_revision -eq 2) 'pure Markdown body edit creates both a learning revision and a content revision'
    $staleReading = Invoke-Api -Method POST -Path "/api/v1/classes/$classId/items/$readingItemId/learning" -Cookie $studentACookie -Origin $script:AllowedOrigin -Body @{ event_id = [guid]::NewGuid().ToString(); revision = 1; active_seconds = 5; confirm = $true }
    Assert-Status $staleReading 409 'learning record with a stale pure Markdown revision is rejected'
    $progressAfterReadingRevision = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/progress" -Cookie $studentACookie
    Assert-Status $progressAfterReadingRevision 200 'student rereads progress after a pure Markdown learning revision'
    Assert-True (@($progressAfterReadingRevision.Json.items | Where-Object { $_.item_id -eq $readingItemId }).Count -eq 0) 'progress from the old pure Markdown revision is no longer presented as current'

    $outsiderRevision = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/items/$videoItemId/revisions" -Cookie $outsiderCookie
    Assert-Status $outsiderRevision 403 'non-collaborating teacher cannot read collection history'
    $deleteCollection = Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ deleted = $true }
    Assert-Status $deleteCollection 200 'owner soft-deletes a collection'
    $deletedClassCollections = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/collections" -Cookie $studentACookie
    Assert-Status $deletedClassCollections 200 'student lists class collections after a soft delete'
    Assert-True (@($deletedClassCollections.Json.items | Where-Object { $_.id -eq $collectionId }).Count -eq 0) 'soft-deleted collection disappears from the student class list'
    $deletedItems = Invoke-Api -Method GET -Path "/api/v1/collections/$collectionId/items?class_id=$classId" -Cookie $studentACookie
    Assert-Status $deletedItems 403 'student cannot read items from a soft-deleted collection'
    $deletedAsset = Invoke-Api -Method GET -Path "/api/v1/assets/$assetId/metadata" -Cookie $studentACookie
    Assert-Status $deletedAsset 403 'student cannot access an asset directly after its collection is deleted'
    $deletedImage = Invoke-Api -Method GET -Path "/api/v1/assets/$imageAId/metadata" -Cookie $studentACookie
    Assert-Status $deletedImage 403 'student cannot directly access a current illustration while its collection is deleted'
    $deletedProgress = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/progress" -Cookie $studentACookie
    Assert-Status $deletedProgress 200 'student reads progress after collection deletion'
    Assert-True (@($deletedProgress.Json.items).Count -eq 0) 'deleted collection progress is excluded'
    $deletedCollectionStatistics = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/statistics" -Cookie $studentACookie
    Assert-Status $deletedCollectionStatistics 200 'student reads class statistics after collection deletion'
    Assert-True ([int]$deletedCollectionStatistics.Json.total_courses -eq 0 -and @($deletedCollectionStatistics.Json.courses).Count -eq 0) 'deleted collection items disappear from student learning statistics'
    $ownerCollections = Invoke-Api -Method GET -Path '/api/v1/collections' -Cookie $teacherCookie
    Assert-Status $ownerCollections 200 'owner lists active collections'
    Assert-True (@($ownerCollections.Json.items | Where-Object { $_.id -eq $collectionId }).Count -eq 0) 'soft-deleted collection is hidden from the active collection list'
    $ownerTrash = Invoke-Api -Method GET -Path '/api/v1/collections?include_deleted=true' -Cookie $teacherCookie
    Assert-Status $ownerTrash 200 'owner lists deleted collections'
    Assert-True (@($ownerTrash.Json.items | Where-Object { $_.id -eq $collectionId -and $_.deleted -eq $true }).Count -eq 1) 'soft-deleted collection remains available for restoration'
    $restoreCollection = Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ deleted = $false }
    Assert-Status $restoreCollection 200 'owner restores a collection'
    $restoredClassCollections = Invoke-Api -Method GET -Path "/api/v1/classes/$classId/collections" -Cookie $studentACookie
    Assert-Status $restoredClassCollections 200 'student lists class collections after restoration'
    Assert-True (@($restoredClassCollections.Json.items | Where-Object { $_.id -eq $collectionId }).Count -eq 1) 'restored collection returns to the student class list'
    $restoredAsset = Invoke-Api -Method GET -Path "/api/v1/assets/$assetId/metadata" -Cookie $studentACookie
    Assert-Status $restoredAsset 200 'student can access the linked asset after restoration'
    $restoredCollectionImage = Invoke-Api -Method GET -Path "/api/v1/assets/$imageAId/metadata" -Cookie $studentACookie
    Assert-Status $restoredCollectionImage 200 'student can directly access an illustration after collection restoration'
    # Only the collection's editors can read files which remain in its revision history.
    $historicSubtitle = [guid]::NewGuid().ToString()
    Invoke-DbSql -Sql "INSERT INTO assets(id,owner_id,name,path,media_type,size,state,metadata) VALUES('$historicSubtitle','$teacherId','historical.vtt','historical-$suffix.vtt','text/vtt',10,'ready','{}');" | Out-Null
    $historicalVideo = @{ title = 'Video with subtitle'; kind = 'video'; asset_id = $assetId; subtitle_asset_id = $historicSubtitle; position = 92 }
    $historicVideoCreate = Invoke-Api -Method POST -Path "/api/v1/collections/$collectionId/items" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $historicalVideo
    Assert-Status $historicVideoCreate 200 'teacher creates a video with a subtitle'
    $historicalVideo.subtitle_asset_id = $null
    Assert-Status (Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId/items/$($historicVideoCreate.Json.id)" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body $historicalVideo) 200 'teacher replaces the subtitle'
    $historicFileItem = [string]$downloadItem.Json.id
    Assert-Status (Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId/items/$historicFileItem" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ title = 'Text replacing a file'; kind = 'content'; body_markdown = 'Updated content'; position = 90 }) 200 'teacher replaces the original file'
    foreach ($historicalAsset in @($historicSubtitle, $downloadAssetId)) {
        Assert-Status (Invoke-Api -Method GET -Path "/api/v1/assets/$historicalAsset/metadata" -Cookie $collaboratorCookie) 200 'collaborator reads a historical file or subtitle'
        Assert-Status (Invoke-Api -Method GET -Path "/api/v1/assets/$historicalAsset/metadata" -Cookie $studentACookie) 403 'student cannot access historical attachments'
        Assert-Status (Invoke-Api -Method GET -Path "/api/v1/assets/$historicalAsset/metadata" -Cookie $outsiderCookie) 403 'unrelated account cannot access historical attachments'
    }
    $collaboratorRemove = Invoke-Api -Method POST -Path "/api/v1/collections/$collectionId/collaborators" -Cookie $teacherCookie -Origin $script:AllowedOrigin -Body @{ username = $collaboratorName; remove = $true }
    Assert-Status $collaboratorRemove 200 'owner removes a collaborator'
    $removedCollaboratorEdit = Invoke-Api -Method PATCH -Path "/api/v1/collections/$collectionId/items/$videoItemId" -Cookie $collaboratorCookie -Origin $script:AllowedOrigin -Body @{
        title = 'Rejected collaborator edit'
        kind = 'video'
        asset_id = $assetId
        body_markdown = 'No longer shared.'
        reading_seconds = 1
        completion_ratio = 0.2
    }
    Assert-Status $removedCollaboratorEdit 403 'removed collaborator cannot edit an existing media item'

    # Generate a realistic large class independently of the preceding functional fixtures.
    $scaleClass = [guid]::NewGuid().ToString()
    $scaleCollection = [guid]::NewGuid().ToString()
    try {
        Invoke-DbSql -Sql @"
BEGIN;
INSERT INTO classes(id,owner_id,name) VALUES('$scaleClass','$teacherId','Statistics scale test');
INSERT INTO members(class_id,user_id,role,status) VALUES('$scaleClass','$teacherId','teacher','active');
INSERT INTO users(id,username,display_name,student_no)
SELECT gen_random_uuid(),'it-scale-$suffix-'||n,'Scale Student '||n,n::text FROM generate_series(1,1000) n;
INSERT INTO members(class_id,user_id,role,status)
SELECT '$scaleClass',id,'student','active' FROM users WHERE username LIKE 'it-scale-$suffix-%';
INSERT INTO collections(id,owner_id,kind,name,published) VALUES('$scaleCollection','$teacherId','course','Scale collection',true);
INSERT INTO class_collections(class_id,collection_id) VALUES('$scaleClass','$scaleCollection');
INSERT INTO items(id,collection_id,title,kind,position,chapter)
SELECT gen_random_uuid(),'$scaleCollection','Scale course '||n,'content',n,CASE WHEN n<=50 THEN 'First' ELSE 'Second' END FROM generate_series(1,100) n;
INSERT INTO progress(class_id,user_id,item_id,revision,completed,active_seconds)
SELECT '$scaleClass',m.user_id,i.id,i.revision,i.position%2=0,120 FROM members m CROSS JOIN items i
WHERE m.class_id='$scaleClass' AND m.role='student' AND i.collection_id='$scaleCollection';
INSERT INTO learning_events(id,class_id,user_id,item_id,revision,payload,created_at)
SELECT gen_random_uuid(),p.class_id,p.user_id,p.item_id,p.revision,'{"active_seconds":30}'::jsonb,now()-n*interval '1 day'
FROM progress p CROSS JOIN generate_series(1,3) n WHERE p.class_id='$scaleClass';
COMMIT;
"@ | Out-Null
        $watch = [System.Diagnostics.Stopwatch]::StartNew()
        $large = Invoke-Api -Method GET -Path "/api/v1/classes/$scaleClass/statistics?summary=true" -Cookie $teacherCookie
        $watch.Stop()
        Assert-Status $large 200 'compact statistics for 1000 students and 100 courses'
        Assert-True (@($large.Json.students).Count -eq 1000 -and @($large.Json.courses).Count -eq 100) 'all selected students and courses are aggregated'
        Assert-True (@($large.Json.students | Where-Object { $_.completed -ne 50 -or $_.started -ne 100 -or $_.active_seconds -ne 9000 }).Count -eq 0) 'all student completion and activity totals match 300000 events'
        Assert-True (@($large.Json.courses | Where-Object { $_.started -ne 1000 -or $_.active_seconds -ne 90000 }).Count -eq 0) 'all course activity totals are exact'
        Assert-True (@($large.Json.daily).Count -eq 3 -and [double]$large.Json.daily[0].active_seconds -eq 3000000) 'daily aggregation counts each activity event once'
        $payloadBytes = [System.Text.Encoding]::UTF8.GetByteCount($large.Text)
        Write-Output ("Learning statistics scale: students=1000 courses=100 progress=100000 events=300000 latency_ms={0:N2} response_bytes={1}" -f $watch.Elapsed.TotalMilliseconds,$payloadBytes)
        Assert-True ($watch.Elapsed.TotalMilliseconds -lt 5000 -and $payloadBytes -lt 1048576) 'large statistics response stays below five seconds and one MiB'
        $scaleExamId = [guid]::NewGuid().ToString()
        Invoke-DbSql -Sql @"
BEGIN;
INSERT INTO assessments(id,class_id,title,mode,config,published)
VALUES('$scaleExamId','$scaleClass','Scale assessment','homework','{"score_policy":"latest"}'::jsonb,true);
INSERT INTO attempts(id,assessment_id,user_id,status,questions,grading,score,deadline,session_token,submitted_at)
SELECT gen_random_uuid(),'$scaleExamId',m.user_id,'graded',
    (SELECT jsonb_agg(jsonb_build_object('id','q'||q,'type','single','prompt','Question '||q,'points',1,'topics',jsonb_build_array('Topic '||q))) FROM generate_series(1,20) q),
    (SELECT jsonb_object_agg('q'||q,jsonb_build_object('status','graded','score',1,'max_score',1,'comment',repeat('x',300))) FROM generate_series(1,20) q),
    20,now()+interval '1 day',gen_random_uuid()::text,now()
FROM members m CROSS JOIN generate_series(1,5) n
WHERE m.class_id='$scaleClass' AND m.role='student';
COMMIT;
"@ | Out-Null
        $watch.Restart()
        $largeExam = Invoke-Api -Method GET -Path "/api/v1/classes/$scaleClass/assessment-statistics?summary=true&selected_only=false" -Cookie $teacherCookie
        $watch.Stop()
        Assert-Status $largeExam 200 'compact exam statistics for 5000 attempts and 100000 graded questions'
        Assert-True ($largeExam.Json.attempt_count -eq 5000 -and @($largeExam.Json.attempts).Count -eq 50 -and $largeExam.Json.scores.scored_count -eq 5000 -and $largeExam.Json.scores.average -eq 100) 'large assessment summary counts all attempts with correct scores'
        Assert-True (@($largeExam.Json.questions).Count -eq 20 -and @($largeExam.Json.questions | Where-Object { $_.count -ne 5000 -or $_.rate -ne 100 }).Count -eq 0) 'large question summary preserves exact counts'
        Assert-True (@($largeExam.Json.scatter).Count -le 2000 -and $largeExam.Json.assessments[0].submitted -eq 1000 -and $largeExam.Json.assessments[0].expected_students -eq 1000) 'scatter is bounded and participation counts distinct students'
        $examBytes = [System.Text.Encoding]::UTF8.GetByteCount($largeExam.Text)
        Write-Output ("Assessment statistics scale: students=1000 attempts=5000 grades=100000 latency_ms={0:N2} response_bytes={1}" -f $watch.Elapsed.TotalMilliseconds,$examBytes)
        Assert-True ($watch.Elapsed.TotalMilliseconds -lt 5000 -and $examBytes -lt 1048576) 'large assessment summary responds within five seconds and one MiB'
        $filtered = Invoke-Api -Method GET -Path "/api/v1/classes/$scaleClass/statistics?summary=true&chapter=First&search=Scale%20Student%201000" -Cookie $teacherCookie
        Assert-Status $filtered 200 'large statistics apply chapter and student search together'
        Assert-True (@($filtered.Json.students).Count -eq 1 -and @($filtered.Json.courses).Count -eq 50 -and $filtered.Json.students[0].active_seconds -eq 4500 -and $filtered.Json.students[0].completed -eq 25 -and $filtered.Json.daily[0].active_seconds -eq 1500) 'all summaries and daily activity honor the same filters'
    }
    finally {
        Invoke-DbSql -Sql @"
BEGIN;
DELETE FROM attempts WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id='$scaleClass');
DELETE FROM assessments WHERE class_id='$scaleClass';
DELETE FROM learning_events WHERE class_id='$scaleClass';
DELETE FROM progress WHERE class_id='$scaleClass';
DELETE FROM items WHERE collection_id='$scaleCollection';
DELETE FROM class_collections WHERE class_id='$scaleClass';
DELETE FROM collections WHERE id='$scaleCollection';
DELETE FROM members WHERE class_id='$scaleClass';
DELETE FROM classes WHERE id='$scaleClass';
DELETE FROM users WHERE username LIKE 'it-scale-$suffix-%';
COMMIT;
"@ | Out-Null
    }
    Write-Output 'Learning, content, and statistics HTTP integration checks completed.'
}
finally {
    if ($seeded) {
        $cleanupSql = @"
BEGIN;
DELETE FROM exam_events WHERE attempt_id IN (SELECT id FROM attempts WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id='$classId'));
DELETE FROM quality_reports WHERE attempt_id IN (SELECT id FROM attempts WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id='$classId'));
DELETE FROM jobs WHERE class_id='$classId' OR owner_id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId');
DELETE FROM attempts WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id='$classId');
DELETE FROM assessments WHERE class_id='$classId';
DELETE FROM learning_events WHERE class_id='$classId' OR user_id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId');
DELETE FROM progress WHERE class_id='$classId' OR user_id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId');
DELETE FROM comments WHERE class_id IN ('$classId','$discussionClassId');
DELETE FROM audit_log WHERE class_id='$classId' OR actor_id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId');
DELETE FROM question_bank WHERE class_id='$classId';
DELETE FROM item_images WHERE item_id IN (SELECT id FROM items WHERE collection_id IN (SELECT id FROM collections WHERE owner_id IN ('$teacherId','$collaboratorId')));
DELETE FROM item_revisions WHERE item_id IN (SELECT id FROM items WHERE collection_id IN (SELECT id FROM collections WHERE owner_id IN ('$teacherId','$collaboratorId')));
DELETE FROM items WHERE collection_id IN (SELECT id FROM collections WHERE owner_id IN ('$teacherId','$collaboratorId'));
DELETE FROM class_collections WHERE class_id IN ('$classId','$discussionClassId');
DELETE FROM collaborators WHERE user_id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId')
    OR collection_id IN (SELECT id FROM collections WHERE owner_id IN ('$teacherId','$collaboratorId'));
DELETE FROM collections WHERE owner_id IN ('$teacherId','$collaboratorId');
DELETE FROM assets WHERE id IN ('$assetId','$imageAId','$imageBId') OR owner_id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId');
DELETE FROM members WHERE class_id IN ('$classId','$discussionClassId') OR user_id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId');
DELETE FROM classes WHERE id IN ('$classId','$discussionClassId');
DELETE FROM sessions WHERE user_id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId');
DELETE FROM users WHERE id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId');
COMMIT;
SELECT concat_ws('|','remaining_test_users',count(*)::text) FROM users WHERE id IN ('$teacherId','$collaboratorId','$studentAId','$studentBId','$outsiderId');
SELECT concat_ws('|','remaining_test_classes',count(*)::text) FROM classes WHERE id IN ('$classId','$discussionClassId');
SELECT concat_ws('|','remaining_test_collections',count(*)::text) FROM collections WHERE owner_id IN ('$teacherId','$collaboratorId');
"@
        try {
            Write-Output 'Learning/content test cleanup:'
            Invoke-DbSql -Sql $cleanupSql
        }
        catch {
            Write-Error $_
        }
    }
    if (Test-Path -LiteralPath $downloadAssetPath) {
        Remove-Item -LiteralPath $downloadAssetPath -Force
    }
    if (Test-Path -LiteralPath $ordinaryFilePath) {
        Remove-Item -LiteralPath $ordinaryFilePath -Force
    }
    $script:HttpClient.Dispose()
}
