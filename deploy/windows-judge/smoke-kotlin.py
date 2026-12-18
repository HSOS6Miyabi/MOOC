"""Run ONLY the built-in, trusted synthetic fixtures, never submitted code, outside a guest."""
import argparse,json,os,subprocess,tempfile
from pathlib import Path
from runner import junit_receipt
ap=argparse.ArgumentParser()
for k in ("jdk","kotlin","junit","work"):ap.add_argument("--"+k,required=True,type=Path)
ap.add_argument("--json",action="store_true")
a=ap.parse_args()
jdk,kt,junit,work=(p.resolve() for p in (a.jdk,a.kotlin,a.junit,a.work))
root=Path(tempfile.mkdtemp(dir=work))
def run(args,stdin=""):
    r=subprocess.run(list(map(str,args)),input=stdin,text=True,capture_output=True,cwd=root,timeout=45)
    if r.returncode: raise RuntimeError(r.stderr)
    return r.stdout
java=jdk/"bin/java.exe"; lib=kt/"lib/kotlin-stdlib.jar"
def cp(*paths):return os.pathsep.join(map(str,paths))
k2=[java,"-Xmx384m","-cp",kt/"lib/*","org.jetbrains.kotlin.cli.jvm.K2JVMCompiler","-kotlin-home",kt,"-jvm-target","21","-no-reflect"]
(root/"classes/student").mkdir(parents=True)
(root/"classes/tests").mkdir(parents=True)
(root/"Main.kt").write_text("fun twice(x:Int)=x*2\nfun main(){println(twice(readln().toInt()))}",encoding="utf8")
(root/"KeyTest.kt").write_text("import org.junit.jupiter.api.Test\nimport org.junit.jupiter.api.Assertions.assertEquals\nclass KeyTest {@Test fun yes(){assertEquals(14,twice(7))}; @Test fun no(){assertEquals(15,twice(7))}}",encoding="utf8")
run([*k2,"-cp",cp(junit,lib),"-d","classes/student","Main.kt"])
stdout=run([java,"-cp",cp("classes/student",junit,lib),"MainKt"],"7\n")
assert stdout.strip()=="14"
run([*k2,"-cp",cp("classes/student",junit,lib),"-d","classes/tests","KeyTest.kt"])
launcher=Path(__file__).resolve().with_name("WindowsJUnit.java")
run([jdk/"bin/javac.exe","-cp",junit,"-encoding","UTF-8","-d",".",launcher])
events=run([java,"-Djava.security.manager=allow","-cp",cp(".",junit,lib),"WindowsJUnit","KeyTest"])
result=json.loads(junit_receipt(events).split(" ",1)[1])
assert result["started"]==2 and result["passed"]==1 and result["failed"]==1,result
if a.json: print(json.dumps(dict(stdout=stdout,report=junit_receipt(events))))
else: print("Kotlin stdio 7 -> 14; JUnit",result)
