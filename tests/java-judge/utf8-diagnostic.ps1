param(
    [string]$ApiRoot = 'http://127.0.0.1:18308/api/v1',
    [string]$PistonRoot = 'http://127.0.0.1:18321',
    [string]$DatabaseUrl = $env:DATABASE_URL
)

$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$outDir=Join-Path $root 'tests/.local/java-async-e2e'
$null=New-Item -ItemType Directory -Force -Path $outDir
$api=$ApiRoot.TrimEnd('/')
$studentSession = $env:SMARTCOURSE_JAVA_ASYNC_STUDENT_SESSION
if ([string]::IsNullOrWhiteSpace($studentSession)) { throw 'Set SMARTCOURSE_JAVA_ASYNC_STUDENT_SESSION.' }
$studentCookie=$studentSession
$utf8=[System.Text.UTF8Encoding]::new($false,$true)
$http=[System.Net.Http.HttpClient]::new()
$http.Timeout=[TimeSpan]::FromSeconds(30)
function Send-JsonBytes {
  param([string]$Method,[string]$Url,[string]$Cookie,[object]$Body)
  $opts=[System.Text.Json.JsonSerializerOptions]::new()
  $opts.Encoder=[System.Text.Encodings.Web.JavaScriptEncoder]::UnsafeRelaxedJsonEscaping
  $json=[System.Text.Json.JsonSerializer]::Serialize($Body,$opts)
  $bytes=$utf8.GetBytes($json)
  [IO.File]::WriteAllBytes((Join-Path $outDir 'request-last.json'),$bytes)
  $req=[System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::new($Method),$Url)
  if($Cookie){$null=$req.Headers.TryAddWithoutValidation('Cookie',"smartcourse_session=$Cookie")}
  $req.Content=[System.Net.Http.ByteArrayContent]::new($bytes)
  $req.Content.Headers.ContentType=[System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('application/json; charset=utf-8')
  $resp=$http.SendAsync($req).GetAwaiter().GetResult()
  $raw=$resp.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
  $text=$utf8.GetString($raw)
  [pscustomobject]@{Status=[int]$resp.StatusCode;Bytes=$raw;Text=$text;Json=($text|ConvertFrom-Json -AsHashtable)}
}
function Get-JsonBytes {
  param([string]$Url,[string]$Cookie)
  $req=[System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get,$Url)
  if($Cookie){$null=$req.Headers.TryAddWithoutValidation('Cookie',"smartcourse_session=$Cookie")}
  $resp=$http.SendAsync($req).GetAwaiter().GetResult(); $raw=$resp.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
  $text=$utf8.GetString($raw)
  [pscustomobject]@{Status=[int]$resp.StatusCode;Bytes=$raw;Text=$text;Json=($text|ConvertFrom-Json -AsHashtable)}
}
function Describe([string]$Label,[string]$Text) {
  $codes=@($Text.ToCharArray() | ForEach-Object {[int][char]$_})
  [ordered]@{label=$Label;text=$Text;code_units=$codes;contains_question=$Text.Contains('?');length=$Text.Length}
}
function Query-Hex([string]$Sql) {
  if([string]::IsNullOrWhiteSpace($DatabaseUrl)){throw 'Set DATABASE_URL or pass -DatabaseUrl.'}
  $psql=Get-Command psql -ErrorAction Stop
  $line=(($Sql | & $psql.Source $DatabaseUrl -A -t -q) -join '').Trim()
  if($LASTEXITCODE -ne 0){throw 'psql query failed'}
  if($line){return $utf8.GetString([Convert]::FromHexString($line))}
  return ''
}

$assessment='33333333-3333-4333-8333-333333333333'
$start=Send-JsonBytes POST "$api/assessments/$assessment/start" $studentCookie @{}
if($start.Status -ne 200){throw "start HTTP $($start.Status) $($start.Text)"}
$attempt=[string]$start.Json.attempt_id
$source='import java.io.*; public class Solution { public static void main(String[] x) throws Exception { System.out.print(new BufferedReader(new InputStreamReader(System.in)).readLine()); } }'
$fixed='固定中文-UTF8-测试'
$body=@{question_id='q-pass';files=@(@{name='Solution.java';content=$source});stdin=$fixed}
$run=Send-JsonBytes POST "$api/attempts/$attempt/run" $studentCookie $body
if($run.Status -ne 200){throw "run HTTP $($run.Status) $($run.Text)"}
$job=[string]$run.Json.job_id
$until=(Get-Date).ToUniversalTime().AddSeconds(90)
do {$jobApi=Get-JsonBytes "$api/attempts/$attempt/jobs/$job" $studentCookie; if($jobApi.Status -eq 200 -and $jobApi.Json.status -in @('completed','failed','cancelled')){break}; Start-Sleep -Milliseconds 300}while((Get-Date).ToUniversalTime() -lt $until)
if($jobApi.Status -ne 200 -or $jobApi.Json.status -ne 'completed'){throw "job not completed $($jobApi.Text)"}

$payloadText=Query-Hex "SELECT encode(convert_to(payload::text,'UTF8'),'hex') FROM jobs WHERE id='$job'::uuid;"
$resultText=Query-Hex "SELECT encode(convert_to(result::text,'UTF8'),'hex') FROM jobs WHERE id='$job'::uuid;"
[IO.File]::WriteAllText((Join-Path $outDir 'payload-db.utf8.json'),$payloadText,$utf8)
[IO.File]::WriteAllText((Join-Path $outDir 'result-db.utf8.json'),$resultText,$utf8)
[IO.File]::WriteAllBytes((Join-Path $outDir 'api-job-response.raw'),$jobApi.Bytes)

$pistonSource='import java.io.*; public class Solution { public static void main(String[] x) throws Exception { System.out.print(new BufferedReader(new InputStreamReader(System.in)).readLine()); } }'
$pistonBody=@{language='java';version='21.0.0';files=@(@{name='student/Solution.java';content=$pistonSource});args=@('stdin','256','Solution');stdin=$fixed;compile_timeout=60000;compile_cpu_time=30000;compile_memory_limit=1073741824;run_timeout=5000;run_cpu_time=3000;run_memory_limit=536870912}
$piston=Send-JsonBytes POST "$($PistonRoot.TrimEnd('/'))/api/v2/execute" '' $pistonBody
[IO.File]::WriteAllBytes((Join-Path $outDir 'piston-response.raw'),$piston.Bytes)

$encodingSource='public class Solution { public static void main(String[] a){ System.out.println("file.encoding="+System.getProperty("file.encoding")); System.out.println("native.encoding="+System.getProperty("native.encoding")); System.out.println("stdout.encoding="+System.getProperty("stdout.encoding")); } }'
$encodingBody=@{language='java';version='21.0.0';files=@(@{name='student/Solution.java';content=$encodingSource});args=@('stdin','256','Solution');stdin='';compile_timeout=60000;compile_cpu_time=30000;compile_memory_limit=1073741824;run_timeout=5000;run_cpu_time=3000;run_memory_limit=536870912}
$encoding=Send-JsonBytes POST "$($PistonRoot.TrimEnd('/'))/api/v2/execute" '' $encodingBody
[IO.File]::WriteAllBytes((Join-Path $outDir 'piston-encoding-response.raw'),$encoding.Bytes)

$summary=[ordered]@{
  request_raw_utf8=(Describe 'request.stdin' $fixed)
  db_payload_stdin=(Describe 'db.jobs.payload.stdin' ([string]$payloadText | ConvertFrom-Json).stdin)
  piston_direct_stdout=(Describe 'piston.direct.run.stdout' $piston.Json.run.stdout)
  db_result_stdout=(Describe 'db.jobs.result.stdout' ([string]$resultText | ConvertFrom-Json).stdout)
  api_final_stdout=(Describe 'api.final.job.result.stdout' $jobApi.Json.result.stdout)
  piston_encoding_stdout=$encoding.Json.run.stdout
  files=@('request-last.json','payload-db.utf8.json','result-db.utf8.json','api-job-response.raw','piston-response.raw','piston-encoding-response.raw')
}
$summary | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath (Join-Path $outDir 'utf8-diagnostic-report.json') -Encoding utf8NoBOM
$summary | ConvertTo-Json -Depth 30
