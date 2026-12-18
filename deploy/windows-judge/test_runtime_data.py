"""Built-in fixtures only. Real compiler/file reads on Windows; does not claim a KVM or guest ACL test."""
import base64,hashlib,os,subprocess,sys,tempfile
from pathlib import Path
from PIL import Image
from io import BytesIO
stage=Path(sys.argv[1]).resolve();jdk=next((stage/"jdk25").iterdir());os.environ.setdefault("JAVA_HOME",str(jdk))
from guest import install_public_data
buf=BytesIO();Image.new("RGB",(3,2),(15,180,77)).save(buf,"PNG")
raw={"课程 数据.txt":"甲\r\n乙\n".encode("utf8"),"样本.png":buf.getvalue()}
data=[dict(name=n,base64=base64.b64encode(v).decode(),sha256=hashlib.sha256(v).hexdigest()) for n,v in raw.items()]
java=r'''import java.nio.file.*;import java.security.*;import java.util.*;import javax.imageio.*;public class Main{public static void main(String[]args)throws Exception{for(String n:args)System.out.println(HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(Path.of(n)))));System.out.println(ImageIO.read(Path.of(args[1]).toFile()).getWidth());}}'''
kt=r'''import java.nio.file.*
import java.security.MessageDigest
import javax.imageio.ImageIO
fun main(args:Array<String>){for(n in args)println(java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(Path.of(n)))));println(ImageIO.read(Path.of(args[1]).toFile()).width)}'''
py="from pathlib import Path\nimport hashlib,sys\nfrom PIL import Image\nfor n in sys.argv[1:]: print(hashlib.sha256(Path(n).read_bytes()).hexdigest())\nprint(Image.open(sys.argv[2]).width)"
expected=[x["sha256"] for x in data]+["3"]
def run(cmd,cwd):
 p=subprocess.run(list(map(str,cmd)),cwd=cwd,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=55)
 assert not p.returncode,p.stderr.decode("utf8","replace")[-500:]
 return p.stdout.decode("utf8").splitlines()
for lang in ["java","kotlin","python"]:
 with tempfile.TemporaryDirectory() as d:
  root=Path(d);names=install_public_data(root,data);assert all((root/n).read_bytes()==b for n,b in raw.items())
  if lang=="java":
   (root/"Main.java").write_text(java,encoding="utf8");run([jdk/"bin/javac.exe","-encoding","UTF-8","Main.java"],root);res=run([jdk/"bin/java.exe","-cp",".","Main",*names],root)
  elif lang=="kotlin":
   (root/"Main.kt").write_text(kt,encoding="utf8");k=stage/"kotlin/kotlinc";run([jdk/"bin/java.exe","-cp",k/"lib/*","org.jetbrains.kotlin.cli.jvm.K2JVMCompiler","-kotlin-home",k,"-d","classes","Main.kt"],root);res=run([jdk/"bin/java.exe","-cp","classes;"+str(k/"lib/kotlin-stdlib.jar"),"MainKt",*names],root)
  else:
   (root/"main.py").write_text(py,encoding="utf8");res=run([stage/"python/python.exe","-I","main.py",*names],root)
  assert res==expected,res;print("PASS",lang,"UTF8 name, exact two SHA256 values and PNG width 3",flush=True)
with tempfile.TemporaryDirectory() as another:
 assert install_public_data(Path(another),[])==[] and not any(Path(another).iterdir())
 for bad in (dict(data[0],name="capture.png"),dict(data[0],sha256="0"*64),dict(data[0],name="dir/sample.txt")):
  try:install_public_data(Path(another),[bad])
  except ValueError:pass
  else:raise AssertionError("unexpected invalid fixture accepted")
 print("PASS fresh second materialization empty; reserved name, mismatch and nested name rejected")

# This supplements, not replaces, testing the Windows account/AppContainer ACLs in a VM.
jdk21=Path(os.getenv("TEST_JDK21",r"C:\Program Files\Zulu\zulu-21"))
if not (jdk21/"bin/java.exe").exists():raise AssertionError("Separate tested JDK21 required")
junit=stage/"junit.jar";kt=stage/"kotlin/kotlinc"
from runner import junit_receipt
import json
for lang in ("java","kotlin"):
 with tempfile.TemporaryDirectory() as d:
  root=Path(d);names=install_public_data(root,data);(root/"classes/student").mkdir(parents=True);(root/"classes/tests").mkdir(parents=True)
  if lang=="java":
   (root/"Main.java").write_text('import java.nio.file.*; class Main{static int fixture()throws Exception{return Files.readAllBytes(Path.of("课程 数据.txt")).length;}}',encoding="utf8")
   run([jdk21/"bin/javac.exe","-encoding","UTF-8","-d","classes/student","Main.java"],root);entry="Main.fixture()"
  else:
   (root/"Main.kt").write_text('fun fixture(): Int = java.nio.file.Files.readAllBytes(java.nio.file.Path.of("课程 数据.txt")).size',encoding="utf8")
   run([jdk21/"bin/java.exe","-cp",kt/"lib/*","org.jetbrains.kotlin.cli.jvm.K2JVMCompiler","-kotlin-home",kt,"-jvm-target","21","-d","classes/student","Main.kt"],root);entry="MainKt.fixture()"
  (root/"DataTest.java").write_text('import org.junit.jupiter.api.*;public class DataTest {@Test void reads()throws Exception{Assertions.assertNotNull(System.getSecurityManager());Assertions.assertEquals('+str(len(raw[names[0]]))+','+entry+');}}',encoding="utf8")
  cp=os.pathsep.join(map(str,[junit,kt/"lib/kotlin-stdlib.jar","classes/student"]))
  run([jdk21/"bin/javac.exe","-encoding","UTF-8","-cp",cp,"-d","classes/tests","DataTest.java"],root)
  run([jdk21/"bin/javac.exe","-encoding","UTF-8","-cp",junit,"-d",".",Path(__file__).with_name("WindowsJUnit.java").resolve()],root)
  res=run([jdk21/"bin/java.exe","-Djava.security.manager=allow","-Dsc.public.data.0="+names[0],"-cp",os.pathsep.join(map(str,[".",junit,kt/"lib/kotlin-stdlib.jar"])),"WindowsJUnit","DataTest"],root)
  receipt=json.loads(junit_receipt("\n".join(res)).split(" ",1)[1]);assert receipt["started"]==receipt["passed"]==1,receipt
  print("PASS",lang,"JDK21 real JUnit 1/1 and active SecurityManager exact-file read",flush=True)
