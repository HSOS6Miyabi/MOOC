"""Static-only proof of the first, definitely evaluated null unboxing.

Compile the maintained diagnostic helper, not the synthetic submissions.
"""
import argparse
import re
import subprocess
import tempfile
from pathlib import Path

from test_java_static_diagnostics import HERE, diag, name, unit_version, utf16


CHECKS = """class Main {
    int left() { return ((Integer)null/*warn*/) + 1; }
    int right() { return 1 + ((Integer)null/*warn*/); }
    int noDivideAfterNull() { return ((Integer)null/*warn*/) / 0; }
    int noRightAfterNull() { return ((Integer)null/*warn*/) + (3 / 0); }
    int leftFailureBeforeNull() { return (3 / 0/*div*/) + ((Integer)null); }
    int conditional() { return (Boolean)null/*warn*/ ? 1 : (3 / 0); }
    void ifWithTail() { if ((Boolean)null/*warn*/) { int body = 3/0; } int tail=4/0; }
    boolean shortCircuitLive() { return true && (Boolean)null/*warn*/; }
    boolean shortCircuitLiveOr() { return false || (Boolean)null/*warn*/; }
    boolean leftBooleanFails() { return (Boolean)null/*warn*/ && (3/0>0); }
    int widenedOperand() { int n=10; return n % ((Integer)null/*warn*/); }
    int selectedBranch() { return true ? ((Integer)null/*warn*/)+1 : 0; }
    long utf16Range() { String tag = "\\U0001F411\\U00020000"; return ((Long)null/*warn*/) - 1; }
    void whileWithTail() { while ((Boolean)null/*warn*/) { int body=3/0; } int tail=4/0; }
    void booleanReachedIf() { if (true && (Boolean)null/*warn*/) { int body=3/0; } int tail=4/0; }
    int nestedFirstUnboxing() { return (((Integer)null/*warn*/) + 1) * (3 / 0); }
    int safeNumericLeft() { return (-1) * ((Short)null/*warn*/); }
    void negatedBoolean() { if (!(Boolean)null/*warn*/) { int body=3/0; } int tail=4/0; }
    void forWithTail() { for (;(Boolean)null/*warn*/;) { int body=3/0; } int tail=4/0; }
    static class Gate { static final boolean OPEN=true; }
    boolean runtimeQualifier(java.util.function.Supplier<Gate> gate) {
        return gate.get().OPEN && (Boolean)null;
    }
    int runtimeTernary(java.util.function.Supplier<Gate> gate) {
        return gate.get().OPEN ? ((Integer)null)+1 : 42;
    }
    int boundNonLiteralLeftFails(Integer value) { return value + ((Integer)null); }
    int unknownBox(Integer value) { return value + 1; }
    Boolean unknownBoolean(Boolean value) { return value && true; }
    boolean referenceEquality(Integer value) { return value == (Integer)null; }
    String stringConversion() { return "literal " + (Integer)null; }
    boolean deadAnd() { return false && (Boolean)null; }
    boolean deadOr() { return true || (Boolean)null; }
    boolean unknownAnd(boolean test) { return test && (Boolean)null; }
    int unknownBranch(boolean test) { return test ? ((Integer)null)+1 : 42; }
    int deadBranch() { return false ? ((Integer)null)+1 : 42; }
    int hiddenInDeadBranch() { if (false) return ((Integer)null)+1; return 0; }
    int unknownPriorCall() { return unknownBox(1) + ((Integer)null); }
    Integer stillBoxed() { return (Integer)null; }
    void disabledAssert() { assert (Boolean)null; }
}
""".replace("\\U0001F411", "\U0001F411").replace("\\U00020000", "\U00020000")

EXPECTED = {"warn": "Known null value is unboxed.", "div": "Integer division by zero."}


def test(jdk):
    java, javac = jdk/"bin"/name("java"), jdk/"bin"/name("javac")
    version = unit_version(java)
    assert version in ("21", "25"), version
    with tempfile.TemporaryDirectory(prefix="sc-confirmed-unboxing-tool-") as build:
        subprocess.run([javac, "--release", "21", "-proc:none", "-encoding", "UTF-8", "-d", build,
                        HERE/"JdkHints.java"], check=True, timeout=50)
        rows = diag(java, Path(build), "definitely evaluated unboxing", CHECKS)
    expected = []
    for mark in re.finditer(r"(null|0)/\*(warn|div)\*/", CHECKS):
        token, label = mark.groups()
        start = utf16(CHECKS[:mark.start()])
        expected.append((2,start,start+utf16(token),EXPECTED[label]))
    assert rows == expected, f"JDK{version}: got {rows!r}; expected {expected!r}"
    print(f"JDK{version}: {len(expected)} exact first-failure ranges; 16 no-novel-advisory controls", flush=True)


if __name__=="__main__":
    p = argparse.ArgumentParser()
    p.add_argument("jdks", type=Path, nargs="+")
    for jdk in p.parse_args().jdks:
        test(jdk)
