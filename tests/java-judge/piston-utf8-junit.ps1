param([string]$PistonRoot = 'http://127.0.0.1:18321')

$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$outDir=Join-Path $root 'tests/.local/java-async-e2e'
$null=New-Item -ItemType Directory -Force -Path $outDir
$utf8=[System.Text.UTF8Encoding]::new($false,$true)
$http=[System.Net.Http.HttpClient]::new(); $http.Timeout=[TimeSpan]::FromSeconds(40)
function Execute-Piston([object]$Body,[string]$Name) {
  $opts=[System.Text.Json.JsonSerializerOptions]::new(); $opts.Encoder=[System.Text.Encodings.Web.JavaScriptEncoder]::UnsafeRelaxedJsonEscaping
  $json=[System.Text.Json.JsonSerializer]::Serialize($Body,$opts); $bytes=$utf8.GetBytes($json)
  [IO.File]::WriteAllBytes((Join-Path $outDir "$Name-request.json"),$bytes)
  $req=[System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post,"$($PistonRoot.TrimEnd('/'))/api/v2/execute"); $req.Content=[System.Net.Http.ByteArrayContent]::new($bytes); $req.Content.Headers.ContentType=[System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('application/json; charset=utf-8')
  $resp=$http.SendAsync($req).GetAwaiter().GetResult(); $raw=$resp.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult(); [IO.File]::WriteAllBytes((Join-Path $outDir "$Name-response.raw"),$raw)
  [pscustomobject]@{Status=[int]$resp.StatusCode;Json=($utf8.GetString($raw)|ConvertFrom-Json -AsHashtable);RawText=$utf8.GetString($raw)}
}
$input='固定中文-UTF8-测试'
$body=@{language='java';version='21.0.0';files=@(@{name='student/Main.java';content='import java.io.*; public class Main { public static void main(String[] a) throws Exception { String s=new BufferedReader(new InputStreamReader(System.in)).readLine(); System.out.print("输出-"+s); System.err.print("错误-"+s); } }'});args=@('stdin','256','Main');stdin=$input;compile_timeout=60000;compile_cpu_time=30000;compile_memory_limit=1073741824;run_timeout=5000;run_cpu_time=3000;run_memory_limit=536870912}
$ordinary=Execute-Piston $body 'piston-ordinary-utf8'
if($ordinary.Status -ne 200){throw "ordinary HTTP $($ordinary.Status)"}
if($ordinary.Json.run.stdout -ne "输出-$input" -or $ordinary.Json.run.stderr -ne "错误-$input"){throw "ordinary UTF-8 mismatch: $($ordinary.RawText)"}
$student='public class Solution { static int answer(){return 42;} }'
$test='import org.junit.jupiter.api.Test; import static org.junit.jupiter.api.Assertions.*; public class HiddenUtf8 { @Test void pass(){ assertEquals(42,Solution.answer()); } }'
$jbody=@{language='java';version='21.0.0';files=@(@{name='student/Solution.java';content=$student},@{name='tests/HiddenUtf8.java';content=$test});args=@('junit','256','HiddenUtf8');stdin='';compile_timeout=60000;compile_cpu_time=30000;compile_memory_limit=1073741824;run_timeout=5000;run_cpu_time=3000;run_memory_limit=536870912}
$junit=Execute-Piston $jbody 'piston-junit'
if($junit.Status -ne 200){throw "junit HTTP $($junit.Status)"}
if(-not ([string]$junit.Json.run.stdout).Contains('SMARTCOURSE_JUNIT_RESULT {"found":1,"started":1,"passed":1,"failed":0')){throw "junit mismatch: $($junit.RawText)"}
$result=[ordered]@{ordinary_status=$ordinary.Status;ordinary_stdout=$ordinary.Json.run.stdout;ordinary_stderr=$ordinary.Json.run.stderr;junit_status=$junit.Status;junit_stdout=$junit.Json.run.stdout;checked=(Get-Date).ToUniversalTime().ToString('o')}
$result | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath (Join-Path $outDir 'piston-utf8-junit-report.json') -Encoding utf8NoBOM
$result | ConvertTo-Json -Depth 20
