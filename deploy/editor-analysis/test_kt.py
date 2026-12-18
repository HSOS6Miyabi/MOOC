import json,os,sys,tempfile,subprocess,time
from pathlib import Path
stage=Path(sys.argv[1]).resolve();jdk=next((stage/"jdk25").iterdir())
lib=stage/"kotlin/kotlinc/lib/kotlin-stdlib.jar"
classes=os.pathsep.join(map(str,[stage/"ka-hints.jar",stage/"ka-libs/*"]))
with tempfile.TemporaryDirectory() as root:
 for recv,prefix,expected,forbidden in [("listOf(1,2)","ma","map","sparkCustom"),('"abc"',"spark","sparkCustom","map"),("123","spark",None,"sparkCustom")]:
    src="fun String.sparkCustom(): Int = length\nfun probe(){ "+recv+"."+prefix+" }\n"
    (Path(root)/"Main.kt").write_text(src,encoding="utf8")
    cur=src.rindex("."+prefix)+1;t=time.monotonic()
    r=subprocess.run([jdk/"bin/java.exe","-Xmx768m","-cp",classes,"KotlinHintsKt",root,"Main.kt",str(cur),prefix,jdk,lib],capture_output=True,text=True,encoding="utf8",timeout=45)
    items={l.partition("\t")[0]:l.partition("\t")[2] for l in r.stdout.splitlines() if "\t" in l}
    assert r.returncode==0 and (not expected or expected in items) and forbidden not in items,(recv,items,r.stderr[-450:])
    print("PASS",recv,prefix,items.get(expected,"correct rejection"),"cold_seconds",round(time.monotonic()-t,2))
