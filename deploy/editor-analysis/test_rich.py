"""Stand-alone static analyzers and syllabus fixtures; no submitted source is executed."""
import asyncio,os,sys
from pathlib import Path
from worker import Slot
stage=Path(sys.argv[1]).resolve();jdk=next((stage/"jdk25").iterdir())
os.environ.update(ANALYSIS_JAVA=str(jdk/"bin/java.exe"),JDK25_HOME=str(jdk),JDK25_JAVA=str(jdk/"bin/java.exe"),JDK_HINTS_CLASSES=str(stage),KOTLIN_ANALYSIS_CP=os.pathsep.join(map(str,[stage/"ka-hints.jar",stage/"ka-libs/*"])),KOTLIN_STDLIB=str(stage/"kotlin/kotlinc/lib/kotlin-stdlib.jar"))
async def main():
 for lang in ("java","kotlin"):
  w=Slot();await w.start("teacher-canary",lang,25)
  async def ask(text,op,token=None,context=None):
    left,right=text.split("|");return await w.analyze(dict(name="Main."+("kt" if lang=="kotlin" else "java"),text=left+right,offset=len(left.encode("utf-16-le"))//2,op=op,token=token,context=context or []))
  try:
   if lang=="java":
    src="import javax.swing.*; class Main { void f(JButton b){b.addAct|;} }"
    item=next(i for i in await ask(src,"completion") if i["label"]=="addActionListener")
    detail=await ask(src,"resolve",item["token"]);assert detail and "ActionListener" in detail["detail"] and detail["documentation"],detail
    print("PASS actual selected Swing JDK source docs:",detail["documentation"][:140],flush=True)
    hover=await ask("import javax.swing.*; class Main { void f(JButton b){b.addActionLis|tener(null);} }","hover");assert "ActionListener" in hover;print("PASS Swing hover",flush=True)
    ct=await ask("import javax.swing.*; class Main { void f(){new JTable(|);} }","signature");assert ct and len(ct["signatures"])>2 and any("TableModel" in i["label"] for i in ct["signatures"]),ct
    print("PASS JTable constructors",len(ct["signatures"]),flush=True)
    sibling=[dict(name="CourseType.java",content="class CourseType { public String sideSymbol(){return null;} }")]
    hits=await ask("class Main {void f(CourseType t){t.side|;}}","completion",context=sibling);assert any(i["label"]=="sideSymbol" for i in hits),hits
    hits=await ask("class Main {void f(CourseType t){t.side|;}}","completion");assert not any(i["label"]=="sideSymbol" for i in hits),hits
    print("PASS Java same-question sibling source; removal clears symbols",flush=True)
   else:
    src="/** Label for a short string. */\nfun String.sparkCustom(count: Int): String = repeat(count)\nfun probe(){ \"a\".spark| }"
    i=next(i for i in await ask(src,"completion") if i["label"]=="sparkCustom")
    detail=await ask(src,"resolve",i["token"]);assert "Label for a short string." in detail["documentation"] and "count: Int" in detail["detail"],detail
    hover=await ask(src.replace("spark| }","sparkCus|tom(1) }"),"hover");assert "Label for a short string." in hover,hover
    sig=await ask(src.replace("spark| }","sparkCustom(|) }"),"signature");assert sig and any("count: Int" in i["label"] for i in sig["signatures"]),sig
    print("PASS Kotlin user extension signature, hover and selected source KDoc",flush=True)
    sibling=[dict(name="extra/Util.kt",content="fun String.fromOtherFile(): Int = length")]
    src='fun f(){ "abc".fromOt| }'
    assert any(i["label"]=="fromOtherFile" for i in await ask(src,"completion",context=sibling));assert not any(i["label"]=="fromOtherFile" for i in await ask(src,"completion"))
    print("PASS Kotlin same-question sibling extension; removal clears symbols",flush=True)
    names={i["label"] for i in await ask("fun f(){ ArrayLis| }","completion")};assert "ArrayList" in names,names
    names={i["label"] for i in await ask("fun f(){ kotlin.collections.ArrayLis| }","completion")};assert "ArrayList" in names,names
    print("PASS Kotlin visible and package-qualified stdlib classes",flush=True)
  finally:await w.reset()
asyncio.run(main())
