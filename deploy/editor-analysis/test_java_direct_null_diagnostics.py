"""Direct null conversion checks. Only JdkHints, not a fixture, is compiled/run."""
import argparse
import concurrent.futures
import re
import subprocess
import tempfile
from pathlib import Path

from test_java_static_diagnostics import diag, name, unit_version, utf16

HERE = Path(__file__).resolve().parent
UNBOX = "Known null value is unboxed."
BOUND = "Known null receiver is bound to an instance method reference."
CASES = {
    "primitive-return": ("int f(){return (Integer)null/*warn*/;}", [UNBOX]),
    "widen-after-unboxing": ("long f(){return (Byte)(Object)null/*warn*/;}", [UNBOX]),
    "primitive-local-and-unicode": ('void f(){String s="😀中𠀀"; int i=((Integer)null/*warn*/);}', [UNBOX]),
    "local-assignment": ("void f(){int i; i=(Integer)null/*warn*/;}", [UNBOX]),
    "parameter-assignment": ("void f(int x){x=(Integer)null/*warn*/;}", [UNBOX]),
    "boolean-condition": ("int f(){if((Boolean)null/*warn*/)return 1;return 0;}", [UNBOX]),
    "literal-boolean-live-branch": ("int f(){if(!false){return (Integer)null/*warn*/;}return 0;}", [UNBOX]),
    "literal-dead-prefix": ("int f(){if(false)danger();return (Integer)null/*warn*/;}", [UNBOX]),
    "first-failure-only": ("void f(){int i=(Integer)null/*warn*/;boolean b=(Boolean)null;}", [UNBOX]),
    "bound-reference-return": ("IntSupplier f(){return ((String)null/*warn*/)::length;}", [BOUND]),
    "bound-reference-local": ('void f(){String s="😀"; IntSupplier r=(((String)(Object)null/*warn*/)::length);}', [BOUND]),
    "bound-reference-assignment": ("void f(){IntSupplier r;r=((String)null/*warn*/)::length;}", [BOUND]),
    "boxed-return": ("Integer f(){return (Integer)null;}", []),
    "object-return": ("Object f(){return (Integer)null;}", []),
    "reference-local": ("void f(){Integer n=(Integer)null;Object o=(Integer)null;}", []),
    "inferred-reference-local": ("void f(){var n=(Integer)null;}", []),
    "unknown-unbox": ("int f(Integer n){return n;}", []),
    "nullable-field": ("Integer n; int f(){return n;}", []),
    "reference-compared-not-unboxed": ("boolean f(){return (Integer)null==null;}", []),
    "unboxing-later-expression": ("int f(){return danger()+(Integer)null;}", []),
    "unknown-call-result": ("int f(){return (Integer)(Object)value();}", []),
    "overload-object-wins": ("void f(){pick((Integer)null);} void pick(int x){} void pick(Integer x){}", []),
    "direct-call-is-out-of-scope": ("void f(){pick((Integer)null);} void pick(int x){}", []),
    "earlier-throwing-statement": ("int f(){danger();return (Integer)null;}", []),
    "earlier-throwing-declarator": ("void f(){int a=danger(),b=(Integer)null;}", []),
    "earlier-branch-can-throw": ("int f(boolean p){if(p)danger();return (Integer)null;}", []),
    "condition-constant-through-dynamic-receiver": (
        "static final boolean YES=true; Main instance(){danger();return this;}"
        "int f(){if(instance().YES)return (Integer)null;return 0;}", []),
    "uncertain-branch": ("int f(boolean b){if(b)return (Integer)null;return 0;}", []),
    "literal-dead-branch": ("int f(){if(false)return (Integer)null;return 0;}", []),
    "short-circuit": ("boolean f(){return false&&(Boolean)null;}", []),
    "ternary-dead-arm": ("int f(){return false?(Integer)null:1;}", []),
    "inside-lambda": ("IntSupplier f(){return ()->(Integer)null;}", []),
    "unbound-reference": ("ToIntFunction<String> f(){return String::length;}", []),
    "safe-instance-reference": ('IntSupplier f(){return "abc"::length;}', []),
    "dynamic-receiver-reference": ("IntSupplier f(){return ((String)value())::length;}", []),
    "bound-reference-in-lambda": ("Supplier<IntSupplier> f(){return ()->((String)null)::length;}", []),
    "earlier-throw-before-bound-inline": (
        "IntSupplier f(){return choose(danger(),((String)null)::length);}"
        "IntSupplier choose(int n,IntSupplier s){return s;}", []),
    "earlier-throw-before-bound-statement": ("IntSupplier f(){danger();return ((String)null)::length;}", []),
    "bound-reference-in-dead-branch": ("IntSupplier f(){if(false)return ((String)null)::length;return ()->0;}", []),
    "constructor-not-entered": ("Main(){int n=(Integer)null;}", []),
    "non-local-initializers": ("int n=(Integer)null; IntSupplier r=((String)null)::length;", []),
    "assignment-receiver-first": ("int x; void f(Main m){m.x=(Integer)null;}", []),
    "array-rhs-outside-direct-policy": ("void f(int[] a){a[danger()]=(Integer)null;}", []),
}

def fixture(body):
    return ("import java.util.function.*;\nclass Main {"
            "int danger(){throw new IllegalStateException();}"
            "Object value(){return null;}\n" + body + "\n}")

def check(jdk, tool_source, baseline):
    java, javac = jdk / "bin" / name("java"), jdk / "bin" / name("javac")
    version = unit_version(java)
    assert version in ("21", "25"), version
    with tempfile.TemporaryDirectory(prefix="sc-direct-null-classes-") as build:
        subprocess.run([javac, "--release", "21", "-proc:none", "-encoding", "UTF-8",
                        "-d", build, tool_source], check=True, timeout=35)
        sources = {label: fixture(body) for label, (body, _) in CASES.items()}
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            futures = {label: pool.submit(diag, java, Path(build), label, source)
                       for label, source in sources.items()}
            for label, future in futures.items():
                text = sources[label]
                messages = CASES[label][1]
                spans = [(utf16(text[:m.start()]), utf16(text[:m.start()+4]))
                         for m in re.finditer(r"null(?=/\*warn\*/)", text)]
                assert len(spans) == len(messages), label
                expected = [] if baseline else [(2, start, end, message)
                                                for (start, end), message in zip(spans, messages)]
                actual = future.result()
                assert actual == expected, (label, actual, expected)
    positives = sum(bool(messages) for _, messages in CASES.values())
    mode = "r3 baseline: no warnings" if baseline else "exact severity and UTF-16 spans"
    print(f"JDK{version}: {positives} positive and {len(CASES)-positives} quiet controls | {mode}", flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--tool-source", type=Path, default=HERE / "JdkHints.java")
    parser.add_argument("--baseline", action="store_true")
    parser.add_argument("jdk", type=Path, nargs="+")
    args = parser.parse_args()
    for jdk in args.jdk:
        check(jdk, args.tool_source.resolve(), args.baseline)
