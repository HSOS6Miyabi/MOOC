"""Focused interaction test; submissions are parsed/types checked, not executed."""
import argparse
import re
import subprocess
import tempfile
from pathlib import Path

from test_java_static_diagnostics import HERE, diag, name, unit_version, utf16

SOURCE = """class Main {
    static class Gate { static final boolean OPEN = true; }
    void selectedNull() { synchronized ((Object)(true ? null/*monitor*/ : (Object)(1/0))) {int body=2/0;} int tail=3/0; }
    void untakenUnbox() { synchronized ((Object)(true ? null/*monitor*/ : (Object)(((Integer)null)/0))) {int body=2/0;} int tail=3/0; }
    void unboxWhenPickingLock() { synchronized ((Object)(true ? (Object)(((Integer)null/*unbox*/) / 0) : null)) {int body=2/0;} int tail=3/0; }
    void nullConditionWhenPickingLock() { synchronized (((Boolean)null/*unbox*/) ? new Object() : null) {int body=2/0;} int tail=3/0; }
    void reachableBody() { synchronized ((Object)(false ? null : new Object())) {int body=((Integer)null/*unbox*/) / 0;} }
    void canRecover() { try { synchronized ((Object)(((Integer)null/*unbox*/)/0)) {int body=2/0;} } catch (NullPointerException caught) {} int tail=3/0/*divide*/; }
    void nullThrow() { throw (RuntimeException)(true ? null/*throw*/ : new IllegalStateException()); }
    void unboxBeforeThrow() { throw (RuntimeException)(Object)(true ? (Object)(((Integer)null/*unbox*/) / 0) : null); }
    int primitiveFirst() { return (1/0/*divide*/) + ((Integer)null); }
    boolean unboxBeforeAnd() { return (Boolean)null/*unbox*/ && (1/0>0); }
    void negation() { if (!(Boolean)null/*unbox*/) {int body=2/0;} int tail=3/0; }
    boolean shortCircuit() { return false && (Boolean)null; }
    void unknown(boolean choose) { synchronized (choose ? null : (Object)(((Integer)null)/0)) {} }
    void sideEffectingQualifier(java.util.function.Supplier<Gate> gate) {
        synchronized (gate.get().OPEN ? null : (Object)(((Integer)null)/0)) {}
    }
}
"""

EXPECTED = {
    "monitor":"A known null monitor throws NullPointerException before the synchronized block.",
    "unbox":"Known null value is unboxed.",
    "throw":"Throwing a known null value throws NullPointerException.",
    "divide":"Integer division by zero.",
}

def test(jdk):
    java, javac = jdk/"bin"/name("java"), jdk/"bin"/name("javac")
    version = unit_version(java)
    assert version in ("21", "25"), version
    with tempfile.TemporaryDirectory(prefix="sc-joined-null-cases-") as classes:
        subprocess.run([javac, "--release", "21", "-proc:none", "-encoding", "UTF-8", "-d", classes,
                        HERE/"JdkHints.java"], check=True, timeout=50)
        rows=diag(java,Path(classes),"joined null advisory precedence",SOURCE)
        hard=diag(java,Path(classes),"invalid naked null monitor","class Main {void f(){synchronized(null){int never=1/0;}}}")
    expected=[]
    for mark in re.finditer(r"(null|0)/\*(monitor|unbox|throw|divide)\*/",SOURCE):
        token,key=mark.groups()
        start=utf16(SOURCE[:mark.start()])
        expected.append((2,start,start+utf16(token),EXPECTED[key]))
    extras=[(SOURCE.encode("utf-16-le")[:a*2].decode("utf-16-le").splitlines()[-1],m) for level,a,b,m in rows if (level,a,b,m) not in expected]
    missing=[row for row in expected if row not in rows]
    assert sorted(rows)==sorted(expected), (version,"unexpected or wrong-first",extras,"missing",missing)
    assert len(hard)==1 and hard[0][0]==1 and "unexpected type" in hard[0][3], (version,hard)
    print(f"JDK{version}: {len(expected)} exact first failures, 3 quiet controls, compiler error unchanged",flush=True)

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("jdks",type=Path,nargs="+")
    for jdk in p.parse_args().jdks:
        test(jdk)
