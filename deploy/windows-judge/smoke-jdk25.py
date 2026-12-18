"""Only trusted smoke sources: verify final (non-preview) ScopedValue on the pinned JDK."""
import os,subprocess,sys,tempfile
from pathlib import Path
jdk21,jdk25,kotlin=(Path(p).resolve() for p in sys.argv[1:])
with tempfile.TemporaryDirectory() as dst:
 d=Path(dst)
 def run(args,data=None):
    return subprocess.run(list(map(str,args)),cwd=d,text=True,capture_output=True,input=data,timeout=50)
 src='public class Main {static final ScopedValue<String> V=ScopedValue.newInstance(); public static void main(String[] a) throws Exception { System.out.print(ScopedValue.where(V,"25").call(V::get)); }}'
 (d/"Main.java").write_text(src)
 assert run([jdk21/"bin/javac.exe","Main.java"]).returncode!=0
 p=run([jdk25/"bin/javac.exe","Main.java"]);assert p.returncode==0,p.stderr
 assert run([jdk25/"bin/java.exe","Main"]).stdout=="25"
 kt='fun main(){val v=ScopedValue.newInstance<String>(); ScopedValue.where(v,readln()).run { println(v.get()) }}'
 (d/"Hello.kt").write_text(kt)
 p=run([jdk25/"bin/java.exe","-cp",kotlin/"lib/*","org.jetbrains.kotlin.cli.jvm.K2JVMCompiler","-kotlin-home",kotlin,"-jvm-target","25","-no-reflect","-d",".","Hello.kt"]);assert p.returncode==0,p.stderr
 p=run([jdk25/"bin/java.exe","-cp","."+os.pathsep+str(kotlin/"lib/kotlin-stdlib.jar"),"HelloKt"],"25\n");assert p.returncode==0 and p.stdout.strip()=="25",p.stderr
 fail=run([jdk25/"bin/java.exe","-Djava.security.manager=allow","-version"])
 assert fail.returncode!=0
 print("Java 25 + Kotlin 2.5.0 stdio on JDK 25 OK; Java 21 rejects 25-only API; old JUnit VM option rejected on JDK 25")
