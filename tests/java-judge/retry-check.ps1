param(
    [string]$ApiRoot = 'http://127.0.0.1:18308/api/v1',
    [string]$DatabaseUrl = $env:DATABASE_URL
)

$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$outDir=Join-Path $root 'tests/.local/java-async-e2e'
$null=New-Item -ItemType Directory -Force -Path $outDir
$api=$ApiRoot.TrimEnd('/')
$adminSession = $env:SMARTCOURSE_JAVA_ASYNC_ADMIN_SESSION
if ([string]::IsNullOrWhiteSpace($adminSession)) { throw 'Set SMARTCOURSE_JAVA_ASYNC_ADMIN_SESSION.' }
$cookie="smartcourse_session=$adminSession"
function Invoke-Api { param([string]$Method,[string]$Path,[AllowNull()][object]$Body=$null)
  $p=@{Method=$Method;Uri="$api$Path";Headers=@{Cookie=$cookie};SkipHttpErrorCheck=$true;TimeoutSec=20}
  if($null -ne $Body){$p.ContentType='application/json';$p.Body=ConvertTo-Json $Body -Depth 20 -Compress}
  $r=Invoke-WebRequest @p; $j=$null; if($r.Content){try{$j=ConvertFrom-Json $r.Content -AsHashtable}catch{}}
  [pscustomobject]@{Status=[int]$r.StatusCode;Json=$j;Text=$r.Content}
}
if([string]::IsNullOrWhiteSpace($DatabaseUrl)){throw 'Set DATABASE_URL or pass -DatabaseUrl.'}
$psql=Get-Command psql -ErrorAction Stop
$sql="SELECT id FROM jobs WHERE kind='judge' AND payload->>'question_id'='q-compile' ORDER BY created_at DESC LIMIT 1;"
$job=(($sql | & $psql.Source $DatabaseUrl -A -t -q) -join '').Trim()
if(-not $job){throw 'No q-compile judge job found'}
$sql=@"
BEGIN;
UPDATE attempts t SET grading=jsonb_set(t.grading,ARRAY[j.payload->>'question_id'],(t.grading->(j.payload->>'question_id'))||'{"status":"error","score":null}'::jsonb),status='submitted',score=NULL
FROM jobs j WHERE j.id='$job'::uuid AND t.id=(j.payload->>'attempt_id')::uuid;
UPDATE jobs SET status='failed',error='synthetic retry fixture',lease_id=NULL,locked_at=NULL,heartbeat_at=NULL WHERE id='$job'::uuid;
COMMIT;
"@
$sql | & $psql.Source $DatabaseUrl -v ON_ERROR_STOP=1 -A -t -q | Out-Null
if($LASTEXITCODE -ne 0){throw 'failed to prepare retry fixture'}
$retry=Invoke-Api POST "/jobs/$job/retry" @{}
if($retry.Status -ne 200){throw "retry endpoint HTTP $($retry.Status): $($retry.Text)"}
$until=(Get-Date).ToUniversalTime().AddSeconds(100)
do {$state=Invoke-Api GET "/jobs/$job"; if($state.Status -eq 200 -and $state.Json.status -eq 'completed'){break}; Start-Sleep -Milliseconds 400}while((Get-Date).ToUniversalTime() -lt $until)
if($state.Status -ne 200 -or $state.Json.status -ne 'completed'){throw "retry job did not complete: $($state.Text)"}
@{job_id=$job; status=$state.Json.status; tries=$state.Json.tries; result=$state.Json.result; checked=(Get-Date).ToUniversalTime().ToString('o')} | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath (Join-Path $outDir 'retry-report.json')
Write-Output (Get-Content -LiteralPath (Join-Path $outDir 'retry-report.json') -Raw)
