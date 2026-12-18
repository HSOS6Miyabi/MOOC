"""Trusted static fixtures. A vertical bar marks the editor cursor, not a javac option."""
import os,subprocess,sys,tempfile
from pathlib import Path
jdk=Path(sys.argv[1]); src=Path(__file__).with_name("JdkHints.java")
cases=[
 ("import java.ut|;class Main{}","util"),
 ("import static java.util.Collections.sor|; class Main{}","sort"),
 ("import javax.sound.sampled.AudioInp|;class Main{}","AudioInputStream"),
 ("import javax.xml.xpath.XPathFac|;class Main{}","XPathFactory"),
 ("import org.w3c.dom.Elem|;class Main{}","Element"),
 ("class Main { ArrayLi| items; }","java.util.ArrayList"),
 ("import javax.swing.JBu|;\nclass Main {}","JButton"),
 ("import java.awt.BorderL|;\nclass Main {}","BorderLayout"),
 ("import javax.swing.*; class Main { void f(JFrame f){f.setDef|;} }","setDefaultCloseOperation (int)void"),
 ("import javax.swing.*; class Main { void f(JButton b){b.addAct|;} }","java.awt.event.ActionListener"),
 ("import javax.swing.*; class Main { void f(JTable t){t.getMo|;} }","javax.swing.table.TableModel"),
 ("import java.awt.*; class Main { void f(Container c){c.setLay|;} }","java.awt.LayoutManager"),
 ("import java.util.*; class Main {void f(){Collections.sort|;}}","java.util.Comparator"),
 ("import java.util.stream.*; class Main {void f(){Stream.of(1,2).map(x->x.toString()).findFirst().get().sub|;}}","substring"),
 ("import java.nio.file.*; class Main {void f(){Files.readAll|;}}","java.nio.file.Path"),
]
with tempfile.TemporaryDirectory() as d:
 subprocess.run([jdk/"bin/javac.exe","-encoding","UTF-8","-d",d,src],check=True)
 major=subprocess.run([jdk/"bin/java.exe","-XshowSettings:properties","-version"],capture_output=True,text=True).stderr
 version=next(l.split("=")[1].strip() for l in major.splitlines() if "java.specification.version =" in l)
 subprocess.run([jdk/"bin/java.exe","--add-modules","ALL-SYSTEM","-cp",d,"JdkHints","--index",str(Path(d)/("jdk"+version+"-symbols.tsv"))],check=True)
 for text,expected in cases:
    cur=text.index("|");p=subprocess.run([jdk/"bin/java.exe","--add-modules","ALL-SYSTEM","-Xmx256m","-cp",d,"JdkHints",str(cur)],input=text.replace("|",""),text=True,capture_output=True,timeout=20)
    assert p.returncode==0 and expected in p.stdout,(text,expected,p.stdout,p.stderr)
    print("PASS",expected)
