"""Compile only the Java diagnostic tool; submitted fixtures are only analysed."""
import argparse
import concurrent.futures
import subprocess
import tempfile
from pathlib import Path

from test_java_static_diagnostics import diag, name, unit_version, utf16

HERE = Path(__file__).resolve().parent
THROW = "Throwing a known null value throws NullPointerException."
MONITOR = "A known null monitor throws NullPointerException before the synchronized block."
DIV = "Integer division by zero."
ARRAY_NULL = "Known null array is indexed."
FIELD_NULL = "Known null receiver is used for an instance field."
CALL_NULL = "Known null receiver is used for an instance method."
NEGATIVE = "Negative array length in this allocation."
BOUNDS = "Array index 0 is outside the length 0 of this new array."

# (exact span token, following marker, warning text). Marker comments are not
# part of the diagnostic. The emoji catches non-UTF-16 offset arithmetic.
CASES = {
    "throw-literal": ("void f(){throw null/*npe*/;}", [("null","npe",THROW)]),
    "throw-typed-literal": ("void f(){throw (RuntimeException)null/*npe*/;}", [("null","npe",THROW)]),
    "throw-checked-allowed": ("void f() throws Exception {throw (Exception)null/*npe*/;}", [("null","npe",THROW)]),
    "throw-only-casts-and-emoji": (
        'void f(){String caption="😀中𠀀";throw ((RuntimeException)(Object)null/*npe*/);}',
        [("null","npe",THROW)]),
    "throw-literal-live-branch": ("void f(){if(true){throw (RuntimeException)null/*npe*/;}}", [("null","npe",THROW)]),
    "monitor-typed-literal": ("void f(){synchronized ((Object)null/*npe*/) {}}", [("null","npe",MONITOR)]),
    "monitor-typed-array-live": (
        'void f(){String caption="😀";if(!false)synchronized ((Object[])null/*npe*/) {}}',
        [("null","npe",MONITOR)]),
    "monitor-casts-and-unreachable-body": (
        "void f(){synchronized (((Object)(String)null/*npe*/)) {int body=1/0/*old*/;}}",
        [("null","npe",MONITOR)]),
    "monitor-first-null-array": (
        "void f(){synchronized (((Object[])null/*prior*/)[0]) {int body=1/0/*old*/;}}",
        [("null","prior",ARRAY_NULL)]),
    "monitor-first-index": (
        "void f(){synchronized (((Object[])null)[1/0/*prior*/]) {int body=1/0/*old*/;}}",
        [("0","prior",DIV)]),
    "monitor-first-negative-length": (
        "void f(){synchronized (new Object[-1/*prior*/]) {int body=1/0/*old*/;}}",
        [("-1","prior",NEGATIVE)]),
    "monitor-first-fixed-array-bounds": (
        "void f(){synchronized ((new Object[0])[0/*prior*/]) {int body=1/0/*old*/;}}",
        [("0","prior",BOUNDS)]),
    "monitor-first-null-field": (
        "void f(){synchronized (((Box)null/*prior*/).instance) {int body=1/0/*old*/;}}",
        [("null","prior",FIELD_NULL)]),
    "monitor-first-null-method": (
        "void f(){synchronized (((Box)null/*prior*/).value()) {int body=1/0/*old*/;}}",
        [("null","prior",CALL_NULL)]),
    "monitor-first-integer-zero-then-boxing": (
        "void f(){synchronized ((Object)(1/0/*prior*/)) {int body=1/0/*old*/;}}",
        [("0","prior",DIV)]),
    "monitor-conditional-selected-null": (
        "static void f(){synchronized ((Object)(true ? null/*npe*/ : new Object())) {int n=10/0;}}",
        [("null","npe",MONITOR)]),
    "monitor-conditional-selected-null-before-block-and-tail": (
        "static void f(){synchronized ((Object)(true ? null/*npe*/ : (Object)(10/0))) {int n=12/0;} int tail=14/0;}",
        [("null","npe",MONITOR)]),
    "monitor-conditional-non-null-branch": (
        "static void f(){synchronized ((Object)(false ? null : new Object())) {int n=10/0/*body*/;} int t=14/0/*tail*/;}",
        [("0","body",DIV),("0","tail",DIV)]),
    "monitor-conditional-static-type-constant-and-nesting": (
        "static void f(){synchronized ((Object)(Box.KNOWN ? (false ? new Object() : null/*npe*/) : new Object())) {int n=12/0;} int t=14/0;}",
        [("null","npe",MONITOR)]),
    "monitor-conditional-unknown-branch-stays-unknown": (
        "static void f(boolean p){synchronized ((Object)(p ? null : new Object())) {int n=10/0/*body*/;}}",
        [("0","body",DIV)]),
    "monitor-conditional-expression-qualified-constant": (
        "Box choose(){throw new IllegalStateException();} void f(){synchronized ((Object)(choose().KNOWN ? null : new Object())) {}}",
        []),
    "monitor-conditional-can-unbox-before-outer-cast": (
        "static void f(){synchronized ((Object)(true ? (Integer)null : 1)) {}}",
        []),
    "monitor-conditional-checks-earlier-condition-failure": (
        "static void f(){synchronized ((Object)((1/0/*prior*/)>0 ? null : new Object())) {}}",
        [("0","prior",DIV)]),
    "throw-conditional-selected-null": (
        "static void f(){throw (RuntimeException)(true ? null/*npe*/ : new RuntimeException());}",
        [("null","npe",THROW)]),
    "throw-dead-branch": ("void f(){if(false)throw (RuntimeException)null;}", []),
    "throw-unknown-branch": ("void f(boolean p){if(p)throw (RuntimeException)null;}", []),
    "throw-unknown-value": ("void f(RuntimeException e){throw e;}", []),
    "throw-no-alias-inference": ("void f(){RuntimeException e=null;throw e;}", []),
    "throw-dynamic": ("RuntimeException make(){return null;} void f(){throw make();}", []),
    "throw-previous-call": ("void f(){danger();throw (RuntimeException)null;}", []),
    "throw-valid-exception": ("void f(){throw new IllegalStateException();}", []),
    "monitor-dead-branch": ("void f(){if(false)synchronized ((Object)null) {int n=1/0;}}", []),
    "monitor-unknown-branch": ("void f(boolean p){if(p)synchronized ((Object)null) {}}", []),
    "monitor-unknown-value": ("void f(Object lock){synchronized (lock) {}}", []),
    "monitor-no-alias-inference": ("void f(){Object lock=null;synchronized (lock) {}}", []),
    "monitor-dynamic": ("Object make(){return null;} void f(){synchronized (make()) {}}", []),
    "monitor-previous-call": ("void f(){danger();synchronized ((Object)null) {}}", []),
    "monitor-non-null": ("void f(){synchronized (new Object()) {}}", []),
    "monitor-ordinary-body-still-analysed": (
        "void f(Object unknown){synchronized (unknown) {int n=1/0/*body*/;}}", [("0","body",DIV)]),
    "monitor-static-qualification-is-not-null-receiver": (
        "void f(){synchronized (((Box)null).staticValue()) {int n=1/0/*body*/;}}", [("0","body",DIV)]),
    "monitor-nested-method-does-not-fail-allocation": (
        "void f(){synchronized (new Object(){int later(){return 1/0/*method*/;}}) {int n=1/0/*body*/;}}",
        [("0","method",DIV),("0","body",DIV)]),
}
ERRORS = {
    "monitor-bare-null": ("void f(){synchronized (null) {int body=1/0;}}", "unexpected type"),
    "throw-incompatible-object": ("void f(){throw (Object)null;}", "cannot be converted to java.lang.Throwable"),
}
def fixture(body):
    return ("class Main { void danger(){throw new IllegalStateException();}"
            "static class Box {Object instance; Object value(){return this;}"
            "static final boolean KNOWN=true;"
            "static Object staticValue(){return new Object();}}\n"+body+"\n}")

def test(jdk):
    java, javac = jdk/"bin"/name("java"), jdk/"bin"/name("javac")
    version=unit_version(java)
    assert version in ("21","25"), version
    with tempfile.TemporaryDirectory(prefix="sc-throw-monitor-tool-") as build:
        subprocess.run([javac,"--release","21","-proc:none","-encoding","UTF-8","-d",build,
                        HERE/"JdkHints.java"],check=True,timeout=35)
        sources={k:fixture(v) for k,(v,_) in {**CASES,**ERRORS}.items()}
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            futures={k:pool.submit(diag,java,Path(build),k,source) for k,source in sources.items()}
            for key,future in futures.items():
                rows=future.result()
                if key in ERRORS:
                    assert len(rows)==1 and rows[0][0]==1 and ERRORS[key][1] in rows[0][3], (key,rows)
                    continue
                text=sources[key]
                expected=[]
                for token,marker,message in CASES[key][1]:
                    needle=token+"/*"+marker+"*/"
                    assert text.count(needle)==1,(key,needle)
                    index=text.index(needle)
                    expected.append((2,utf16(text[:index]),utf16(text[:index+len(token)]),message))
                assert rows==expected,(key,rows,expected)
    positive=sum(bool(expected) for _,expected in CASES.values())
    print(f"JDK{version}: {positive} centered warnings/order controls, "
          f"{len(CASES)-positive} quiet controls, {len(ERRORS)} unchanged compiler errors",flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("jdk",type=Path,nargs="+")
    for jdk in parser.parse_args().jdk:
        test(jdk)
