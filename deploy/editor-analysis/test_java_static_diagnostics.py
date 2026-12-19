"""Static-only Java diagnostics fixtures; only the maintained tool is compiled or run."""
import argparse
import concurrent.futures
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
MARK = "Known null"
CASES = {
    "overload": ('class Main { void use(int x) {} void f() { use("str"); } }', ("incompatible types", "cannot be applied")),
    "not-callable": ("class Main { void f() { int value = 1; value(); } }", ("cannot find symbol",)),
    "assignment": ('class Main { int x = "value"; }', ("incompatible types",)),
    "operator": ("class Main { Object x = new Object(); int f() { return x - 2; } }", ("bad operand",)),
    "member": ("class Other { private int n; } class Main { int f() { return new Other().n; } }", ("private access",)),
    "constructor": ('class Main { Main(int x) {} void f() { new Main("str"); } }', ("incompatible types", "cannot be applied")),
    "callback": ("class Main { Runnable callback = ignored -> {}; }", ("incompatible parameter types",)),
    "generic": ("import java.util.List; class Main { List<String> x = List.of(4); }", ("incompatible bounds", "incompatible types")),
    "literal-null": ("class Main { int f() { return null.hashCode(); } }", ("cannot be dereferenced",)),
    "index-type": ('class Main { int f(int[] a) { return a["0"]; } }', ("incompatible types",)),
    "uninitialized": ("class Main { int f() { int v; return v; } }", ("might not have been initialized",)),
    "final": ("class Main { int f() { final int v=1; v=2; return v; } }", ("cannot assign a value to final",)),
    "duplicate": ("class Main { void f() { int repeated = 1; int repeated = 2; } }", ("already defined",)),
    "override": ("class Main { @Override void missing() {} }", ("does not override",)),
}

# Distinct expressions, all syntactically legal; an emoji checks javac's UTF-16 offsets.
WARN_SOURCE = """class Main {
    static class Box {
        int field;
        static int staticField;
        static int staticMethod() { return 1; }
    }
    void method() {
        String caption = "\\U0001F600"; int n = ((String) null /* method */).length();
        int f = ((Box) null /* field */).field;
        int a = ((int[]) null /* index */)[0];
        int l = ((long[]) null /* length */).length;
        int c = true ? ((String) null /* selected ternary */).hashCode() : 0;
        if (true) { int f2 = ((Box) (Object) null /* nested cast */).field; }
        boolean t = true && ((String) null /* live right-hand operand */).isEmpty();
    }
}
""".replace("\\U0001F600", "\U0001F600")

# A warning in any of these fixtures would be misleading, or require dataflow.
LEGAL = {
    "static/null values": """class Main {
      static class Box { static int field; static int method() { return 1; } }
      int f() { Box value = (Box) null; return ((Box) null).field + ((Box) null).method(); }
      boolean n() { return ((String) null) == null; }
    }""",
    "array/type": "class Main { int f(int[] xs) { return xs[0] + new int[2].length; } int g(){return String.class.getName().length();} }",
    "short-circuit": """class Main {
      static final boolean NEVER = false;
      boolean f() { return NEVER && ((String) null).isEmpty(); }
      boolean g() { return true || ((String) null).isEmpty(); }
      boolean h(boolean input) { return input && ((String) null).isEmpty(); }
      int q() { return false ? ((String) null).length() : 0; }
    }""",
    "dead conditional": """class Main {
      static final boolean NEVER = false;
      void f() { if (NEVER) { int n=((String) null).length(); } }
      void g() { if (!NEVER) return; int n=((String) null).length(); }
      void h(boolean unknown) { if (unknown) { int n=((String) null).length(); } }
    }""",
    "optional dispatch": """class Main {
      int f(int choice) {
        assert ((String) null).isEmpty();
        java.util.function.IntSupplier r = () -> ((String) null).hashCode();
        switch (choice) { case 0: return ((String) null).length(); default: return 0; }
      }
    }""",
    "flow not inferred": """class Main {
      String g(boolean open) { return open ? null : "ok"; }
      int f(boolean open) { String variable = g(open); return variable.length(); }
    }""",
}

def name(exe):
    return exe + (".exe" if __import__("os").name == "nt" else "")

def unit_version(binary):
    result = subprocess.run([binary, "-XshowSettings:properties", "-version"],
                            text=True, capture_output=True, timeout=20, check=True)
    return next(line.split("=")[1].strip() for line in result.stderr.splitlines()
                if "java.specification.version =" in line)

def diag(java, classes, fixture, text):
    with tempfile.TemporaryDirectory(prefix="sc-jdk-static-input-") as folder:
        child = subprocess.run([java, "-Xmx256m", "-cp", str(classes), "JdkHints", "0", "diagnostics", "Main.java"],
                               input=text.encode("utf-8"), capture_output=True, timeout=25, cwd=folder, check=True)
        result = []
        width = utf16(text)
        for line in child.stdout.decode("utf-8").splitlines():
            level, start, end, message = line.split("\t", 3)
            item = int(level), int(start), int(end), message
            assert item[0] in (1, 2, 3) and 0 <= item[1] <= item[2] <= width, (fixture, item)
            result.append(item)
        assert not list(Path(folder).rglob("*.class")), "the fixture was compiled to bytecode"
        return result

def utf16(text):
    return len(text.encode("utf-16-le")) // 2

def check(jdk, baseline):
    java, javac = jdk/"bin"/name("java"), jdk/"bin"/name("javac")
    version = unit_version(java)
    with tempfile.TemporaryDirectory(prefix="sc-jdk-static-tool-") as build:
        subprocess.run([javac, "--release", "21", "-proc:none", "-encoding", "UTF-8", "-d", build,
                        HERE/"JdkHints.java"], check=True, timeout=35)
        fixtures = [(label,source) for label,(source,_) in CASES.items()]
        fixtures += [("typed null",WARN_SOURCE),*LEGAL.items()]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            futures={label:pool.submit(diag,java,Path(build),label,text) for label,text in fixtures}
            all_rows={label:f.result() for label,f in futures.items()}
        for label,(_,hints) in CASES.items():
            rows=all_rows[label]
            assert any(row[0]==1 and any(h in row[3].lower() for h in hints) for row in rows), (label, rows)
            assert not any(row[3].startswith(MARK) for row in rows), (label, rows)
        print(f"JDK{version}: {len(CASES)} existing javac errors verified",flush=True)
        for label in LEGAL:
            assert not all_rows[label], (label, all_rows[label])
        print(f"JDK{version}: {len(LEGAL)} valid/deferred/static examples are quiet",flush=True)
        rows=all_rows["typed null"]
        if baseline:
            assert not rows,rows
            print(f"JDK{version}: javac baseline emits no typed-null warnings",flush=True)
        else:
            import re
            expected=[(utf16(WARN_SOURCE[:m.start()]),utf16(WARN_SOURCE[:m.end()])) for m in re.finditer(r"\bnull\b",WARN_SOURCE)]
            assert [(start,end) for _,start,end,_ in rows]==expected,(rows,expected)
            assert all(level==2 and message.startswith(MARK) for level,_,_,message in rows),rows
            print(f"JDK{version}: {len(expected)} advisory typed-null warnings at exact UTF-16 spans",flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--baseline",action="store_true")
    parser.add_argument("jdk",type=Path,nargs="+")
    args=parser.parse_args()
    for jdk in args.jdk:
        check(jdk,args.baseline)
