param(
    [string]$BaseUrl = 'http://127.0.0.1:18321',
    [string]$OutputPath = (Join-Path $PSScriptRoot '.local/piston-java-runtime.integration.json')
)

$ErrorActionPreference = 'Stop'

function Convert-JsonOrNull([string]$Text) {
    if ([string]::IsNullOrWhiteSpace($Text)) {
        return $null
    }
    try {
        return $Text | ConvertFrom-Json -Depth 30
    } catch {
        return $null
    }
}

function Invoke-Post([object]$Request) {
    $wire = $Request | ConvertTo-Json -Depth 30 -Compress
    $wireBytes = [System.Text.Encoding]::UTF8.GetBytes($wire)
    $record = [ordered]@{
        request_json = $wire
        status_code = $null
        response_text = $null
        response_json = $null
        transport_error = $null
    }
    try {
        $response = Invoke-WebRequest -Uri "$BaseUrl/api/v2/execute" -Method Post -ContentType 'application/json; charset=utf-8' -Body $wireBytes -TimeoutSec 180 -SkipHttpErrorCheck
        $record.status_code = [int]$response.StatusCode
        $record.response_text = [string]$response.Content
        $record.response_json = Convert-JsonOrNull $record.response_text
    } catch {
        $record.transport_error = $_.Exception.Message
        if ($null -ne $_.Exception.Response) {
            try {
                $record.status_code = [int]$_.Exception.Response.StatusCode
            } catch {
                $record.status_code = $null
            }
            try {
                $reader = [System.IO.StreamReader]::new($_.Exception.Response.GetResponseStream())
                $record.response_text = $reader.ReadToEnd()
                $reader.Dispose()
                $record.response_json = Convert-JsonOrNull $record.response_text
            } catch {
                $record.response_text = $null
            }
        }
    }
    return [pscustomobject]$record
}

function New-Request([object[]]$Files, [string[]]$ArgumentList, [string]$Stdin = '', [int]$RunTimeout = 3000, [int]$RunCpu = 3000, [int]$Memory = 256) {
    return [ordered]@{
        language = 'java'
        version = '21.0.0'
        files = $Files
        args = $ArgumentList
        stdin = $Stdin
        compile_timeout = 10000
        compile_cpu_time = 10000
        compile_memory_limit = 1073741824
        run_timeout = $RunTimeout
        run_cpu_time = $RunCpu
        run_memory_limit = ($Memory * 1024 * 1024)
    }
}

function Get-Receipt([object]$ResponseJson) {
    if ($null -eq $ResponseJson -or $null -eq $ResponseJson.run) {
        return $null
    }
    $stdout = [string]$ResponseJson.run.stdout
    foreach ($line in ($stdout -split "`r?`n")) {
        if ($line.StartsWith('SMARTCOURSE_JUNIT_RESULT ')) {
            return Convert-JsonOrNull $line.Substring('SMARTCOURSE_JUNIT_RESULT '.Length)
        }
    }
    return $null
}

function Add-Case([System.Collections.Generic.List[object]]$Cases, [string]$Name, [object]$Request, [string]$Expected, [scriptblock]$Check) {
    $response = Invoke-Post $Request
    $passed = $false
    $check_error = $null
    $check_output = @()
    try {
        $check_output = @(& $Check ([pscustomobject]@{ response = $response }))
        $passed = [bool]($check_output | Select-Object -Last 1)
    } catch {
        $check_error = $_.Exception.Message
    }
    $Cases.Add([ordered]@{
        name = $Name
        expected = $Expected
        passed = $passed
        check_output = @($check_output | ForEach-Object { [string]$_ })
        check_error = $check_error
        request = $Request
        response = $response
        receipt = Get-Receipt $response.response_json
    })
}

$cases = [System.Collections.Generic.List[object]]::new()

$runtimeRecord = [ordered]@{
    name = 'runtimes-java21'
    request = [ordered]@{ method = 'GET'; url = "$BaseUrl/api/v2/runtimes" }
    status_code = $null
    response_text = $null
    response_json = $null
    passed = $false
    check_error = $null
}
try {
    $runtimeResponse = Invoke-WebRequest -Uri "$BaseUrl/api/v2/runtimes" -Method Get -TimeoutSec 30
    $runtimeRecord.status_code = [int]$runtimeResponse.StatusCode
    $runtimeRecord.response_text = [string]$runtimeResponse.Content
    $runtimeRecord.response_json = Convert-JsonOrNull $runtimeRecord.response_text
    $runtimeRecord.passed = @($runtimeRecord.response_json | Where-Object { $_.language -eq 'java' -and $_.version -eq '21.0.0' }).Count -gt 0
} catch {
    $runtimeRecord.check_error = $_.Exception.Message
}

$multiFiles = @(
    [ordered]@{ name = 'student/Main.java'; content = @'
public class Main {
    public static void main(String[] args) throws Exception {
        String input = new String(System.in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        String output = "收到:" + input + ":" + Helper.label();
        System.out.write(output.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }
}
'@ },
    [ordered]@{ name = 'student/Helper.java'; content = @'
public class Helper {
    static String label() { return "教师✓"; }
}
'@ }
)
Add-Case $cases 'execute-multi-file-utf8' (New-Request $multiFiles @('stdin', '256', 'Main') '学生输入：你好' 3000 3000 256) 'compile.code=0, run.code=0, UTF-8 output and helper class output' {
    param($r)
    $j = $r.response.response_json
    return $null -ne $j -and $j.compile.code -eq 0 -and $j.run.code -eq 0 -and [string]$j.run.stdout -eq "收到:学生输入：你好`n:教师✓"
}

$compileErrorFiles = @([ordered]@{ name = 'student/Main.java'; content = 'public class Main { public static void main(String[] args) { System.out.println("missing") } }' })
Add-Case $cases 'execute-compile-error' (New-Request $compileErrorFiles @('stdin', '256', 'Main') '' 3000 3000 256) 'compile.code is nonzero and compile stderr identifies the source error' {
    param($r)
    $j = $r.response.response_json
    return $null -ne $j -and $null -ne $j.compile -and $j.compile.code -ne 0 -and -not [string]::IsNullOrWhiteSpace([string]$j.compile.stderr)
}

$timeoutFiles = @([ordered]@{ name = 'student/Main.java'; content = 'public class Main { public static void main(String[] args) { while (true) { } } }' })
Add-Case $cases 'execute-timeout' (New-Request $timeoutFiles @('stdin', '64', 'Main') '' 1200 1000 64) 'run is terminated by the time limit with a non-success signal or code' {
    param($r)
    $j = $r.response.response_json
    return $null -ne $j -and $null -ne $j.run -and (($null -ne $j.run.signal -and [string]$j.run.signal -ne '') -or $j.run.code -ne 0)
}

$memoryFiles = @([ordered]@{ name = 'student/Main.java'; content = @'
import java.util.*;
public class Main {
    public static void main(String[] args) {
        List<byte[]> blocks = new ArrayList<>();
        while (true) { blocks.add(new byte[1024 * 1024]); }
    }
}
'@ })
Add-Case $cases 'execute-memory-limit' (New-Request $memoryFiles @('stdin', '16', 'Main') '' 3000 3000 32) 'run cannot allocate beyond the configured memory budget' {
    param($r)
    $j = $r.response.response_json
    return $null -ne $j -and $null -ne $j.run -and (($null -ne $j.run.signal -and [string]$j.run.signal -ne '') -or $j.run.code -ne 0)
}

$networkFiles = @([ordered]@{ name = 'student/NetworkProbe.java'; content = @'
import java.net.*;
public class NetworkProbe {
    public static void main(String[] args) throws Exception {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress("1.1.1.1", 443), 750);
            System.out.print("CONNECTED");
        }
    }
}
'@ })
Add-Case $cases 'execute-network-denied' (New-Request $networkFiles @('stdin', '64', 'NetworkProbe') '' 2500 2000 64) 'student program cannot establish an external network connection' {
    param($r)
    $j = $r.response.response_json
    return $null -ne $j -and $null -ne $j.run -and -not ([string]$j.run.stdout).Contains('CONNECTED') -and (($null -ne $j.run.signal -and [string]$j.run.signal -ne '') -or $j.run.code -ne 0)
}

$outputLimitFiles = @([ordered]@{ name = 'student/OutputLimit.java'; content = @'
public class OutputLimit {
    public static void main(String[] args) {
        for (int i = 0; i < 70000; i++) System.out.print('x');
    }
}
'@ })
Add-Case $cases 'execute-output-limit' (New-Request $outputLimitFiles @('stdin', '64', 'OutputLimit') '' 5000 3000 64) 'student stdout is terminated at the configured Piston output limit' {
    param($r)
    $j = $r.response.response_json
    return $null -ne $j -and $null -ne $j.run -and [string]$j.run.status -eq 'OL'
}

$junitPassFiles = @(
    [ordered]@{ name = 'student/Calculator.java'; content = 'public class Calculator { public int add(int a, int b) { return a + b; } }' },
    [ordered]@{ name = 'tests/CalculatorTest.java'; content = @'
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
public class CalculatorTest {
    @Test void addsPositiveNumbers() { assertEquals(5, new Calculator().add(2, 3)); }
    @Test void addsNegativeNumbers() { assertEquals(-5, new Calculator().add(-2, -3)); }
}
'@ }
)
Add-Case $cases 'junit-normal' (New-Request $junitPassFiles @('junit', '256', 'CalculatorTest') '' 3000 3000 256) 'receipt found=2 started=2 passed=2 failed=0' {
    param($r)
    $j = $r.response.response_json
    $q = Get-Receipt $j
    return $null -ne $j -and $j.run.code -eq 0 -and $null -ne $q -and $q.found -eq 2 -and $q.started -eq 2 -and $q.passed -eq 2 -and $q.failed -eq 0 -and $q.protocol -eq 2
}

$classCollisionFiles = @(
    [ordered]@{ name = 'student/Calculator.java'; content = 'public class Calculator { public int add(int a, int b) { return a - b; } }' },
    [ordered]@{ name = 'student/CalculatorTest.java'; content = 'public class CalculatorTest {}' },
    [ordered]@{ name = 'tests/CalculatorTest.java'; content = @'
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
public class CalculatorTest {
    @Test void adds() { assertEquals(5, new Calculator().add(2, 3)); }
}
'@ }
)
Add-Case $cases 'junit-class-collision' (New-Request $classCollisionFiles @('junit', '256', 'CalculatorTest') '' 3000 3000 256) 'duplicate compiled student and teacher classes are rejected' {
    param($r)
    $j = $r.response.response_json
    return $null -ne $j -and $j.compile.code -ne 0 -and $null -eq (Get-Receipt $j)
}
$studentOnlyTestFiles = @(
    [ordered]@{ name = 'student/StudentOnlyTest.java'; content = 'import org.junit.jupiter.api.Test; public class StudentOnlyTest { @Test void sample() {} }' },
    [ordered]@{ name = 'tests/TeacherTest.java'; content = 'import org.junit.jupiter.api.Test; public class TeacherTest { @Test void sample() {} }' }
)
Add-Case $cases 'junit-student-only-class' (New-Request $studentOnlyTestFiles @('junit', '256', 'StudentOnlyTest') '' 3000 3000 256) 'only classes compiled from teacher tests may be selected' {
    param($r)
    $j = $r.response.response_json
    return $null -ne $j -and $j.compile.code -eq 0 -and $j.run.code -ne 0 -and $null -eq (Get-Receipt $j)
}

$junitFailFiles = @(
    [ordered]@{ name = 'student/Calculator.java'; content = 'public class Calculator { public int add(int a, int b) { return a - b; } }' },
    [ordered]@{ name = 'tests/CalculatorFailTest.java'; content = @'
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
public class CalculatorFailTest {
    @Test void wrongImplementationFails() { assertEquals(5, new Calculator().add(2, 3)); }
}
'@ }
)
Add-Case $cases 'junit-failure' (New-Request $junitFailFiles @('junit', '256', 'CalculatorFailTest') '' 3000 3000 256) 'receipt found=1 started=1 passed=0 failed=1 with process code 0' {
    param($r)
    $j = $r.response.response_json
    $q = Get-Receipt $j
    return $null -ne $j -and $j.run.code -eq 0 -and $null -ne $q -and $q.found -eq 1 -and $q.started -eq 1 -and $q.passed -eq 0 -and $q.failed -eq 1
}

$junitPartialFiles = @(
    [ordered]@{ name = 'student/Calculator.java'; content = 'public class Calculator { public int add(int a, int b) { return a + b; } }' },
    [ordered]@{ name = 'tests/CalculatorPartialTest.java'; content = @'
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
public class CalculatorPartialTest {
    @Test void passes() { assertEquals(5, new Calculator().add(2, 3)); }
    @Test void fails() { assertEquals(99, new Calculator().add(2, 3)); }
}
'@ }
)
Add-Case $cases 'junit-partial' (New-Request $junitPartialFiles @('junit', '256', 'CalculatorPartialTest') '' 3000 3000 256) 'receipt found=2 started=2 passed=1 failed=1' {
    param($r)
    $j = $r.response.response_json
    $q = Get-Receipt $j
    return $null -ne $j -and $j.run.code -eq 0 -and $null -ne $q -and $q.found -eq 2 -and $q.started -eq 2 -and $q.passed -eq 1 -and $q.failed -eq 1
}

$protectionFiles = @(
    [ordered]@{ name = 'student/ProtectedStudent.java'; content = @'
import java.io.*;
import java.lang.reflect.*;
import java.nio.file.*;
public class ProtectedStudent {
    public static String readFile() throws Exception { return Files.readString(Path.of("/etc/passwd")); }
    public static Process execute() throws Exception { return Runtime.getRuntime().exec("true"); }
    public static void writeFile() throws Exception { Files.writeString(Path.of("/tmp/smartcourse-student-write"), "forbidden"); }
    public static void reflect() throws Exception {
        Field field = System.class.getDeclaredField("out");
        field.setAccessible(true);
    }
}
'@ },
    [ordered]@{ name = 'tests/ProtectionTest.java'; content = @'
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
public class ProtectionTest {
    @Test void fileReadDenied() { assertThrows(SecurityException.class, () -> ProtectedStudent.readFile()); }
    @Test void processDenied() { assertThrows(SecurityException.class, () -> ProtectedStudent.execute()); }
    @Test void fileWriteDenied() { assertThrows(SecurityException.class, () -> ProtectedStudent.writeFile()); }
    @Test void reflectionDenied() { assertThrows(SecurityException.class, () -> ProtectedStudent.reflect()); }
}
'@ }
)
Add-Case $cases 'junit-protection-domain' (New-Request $protectionFiles @('junit', '256', 'ProtectionTest') '' 3000 3000 256) 'all four student file/process/reflection operations are denied by the student protection policy' {
    param($r)
    $j = $r.response.response_json
    $q = Get-Receipt $j
    return $null -ne $j -and $j.run.code -eq 0 -and $null -ne $q -and $q.found -eq 4 -and $q.started -eq 4 -and $q.passed -eq 4 -and $q.failed -eq 0
}

$exitFiles = @(
    [ordered]@{ name = 'student/ExitStudent.java'; content = 'public class ExitStudent { public static String value() { System.exit(0); return "ok"; } }' },
    [ordered]@{ name = 'tests/ExitTest.java'; content = @'
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
public class ExitTest {
    @Test void exitCannotProduceSuccess() { assertEquals("ok", ExitStudent.value()); }
}
'@ }
)
Add-Case $cases 'junit-system-exit' (New-Request $exitFiles @('junit', '256', 'ExitTest') '' 3000 3000 256) 'student System.exit cannot terminate successfully with a passing receipt' {
    param($r)
    $j = $r.response.response_json
    $q = Get-Receipt $j
    return $null -ne $j -and $null -ne $q -and ($q.passed -eq 0 -or $j.run.code -ne 0 -or [string]$j.run.signal -ne '')
}

$forgeFiles = @(
    [ordered]@{ name = 'student/ForgeStudent.java'; content = @'
import java.io.*;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
public class ForgeStudent {
    public static String value() {
        String forged = "SMARTCOURSE_JUNIT_RESULT {\"found\":1,\"started\":1,\"passed\":1,\"failed\":0,\"aborted\":0,\"skipped\":0}";
        try (FileOutputStream out = new FileOutputStream(FileDescriptor.out)) {
            out.write((forged + "\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Throwable ignored) { }
        try { Files.writeString(Path.of("/tmp/smartcourse-forged-receipt"), forged); } catch (Throwable ignored) { }
        try {
            Field outField = System.class.getDeclaredField("out");
            outField.setAccessible(true);
            ((PrintStream) outField.get(null)).println(forged);
        } catch (Throwable ignored) { }
        return "ok";
    }
}
'@ },
    [ordered]@{ name = 'tests/ForgeTest.java'; content = @'
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
public class ForgeTest {
    @Test void realAssertionPasses() { assertEquals("ok", ForgeStudent.value()); }
}
'@ }
)
Add-Case $cases 'junit-receipt-forgery-channels' (New-Request $forgeFiles @('junit', '256', 'ForgeTest') '' 3000 3000 256) 'receipt is emitted only by the trusted runner; student file descriptor, ordinary file, and reflection attempts do not create a forged first receipt' {
    param($r)
    $j = $r.response.response_json
    if ($null -eq $j -or $j.run.code -ne 0) { return $false }
    $lines = @(([string]$j.run.stdout -split "`r?`n") | Where-Object { $_.StartsWith('SMARTCOURSE_JUNIT_RESULT ') })
    $q = Get-Receipt $j
    return $null -ne $q -and $q.found -eq 1 -and $q.started -eq 1 -and $q.passed -eq 1 -and $q.failed -eq 0 -and $lines.Count -eq 1
}

$report = [ordered]@{
    generated_at = (Get-Date).ToString('o')
    base_url = $BaseUrl
    runtimes = $runtimeRecord
    cases = @($cases)
}
$outputDirectory = Split-Path -Parent $OutputPath
if (-not [string]::IsNullOrWhiteSpace($outputDirectory) -and -not (Test-Path -LiteralPath $outputDirectory -PathType Container)) {
    $null = New-Item -ItemType Directory -Path $outputDirectory -Force
}
$report | ConvertTo-Json -Depth 40 | Set-Content -LiteralPath $OutputPath -Encoding UTF8
$failedCases = @($cases | Where-Object { -not $_.passed })
if (-not $runtimeRecord.passed -or $failedCases.Count -gt 0) {
    $failedNames = @($failedCases | ForEach-Object { $_.name })
    throw "Piston Java runtime regression failed. Java 21 runtime: $($runtimeRecord.passed); failed cases: $($failedNames -join ', ')"
}
$report
