"""Regression for the intersection of Java arithmetic and null advisories.

The source is passed to the project's javac analysis helper. Only the helper is
compiled/executed; these synthetic methods are never generated or run.
"""
import argparse
from collections import Counter
from pathlib import Path
import subprocess
import tempfile

from test_java_pure_integer_divisors import DIV, REM, expected
from test_java_static_diagnostics import diag, name, unit_version

HERE = Path(__file__).resolve().parent
UNBOX = "Known null value is unboxed."
MONITOR = "A known null monitor throws NullPointerException before the synchronized block."

SOURCE = """class Main {
    int leftBeforeFold() { return ((Integer)null/*unbox_div*/) / (4-4); }
    long leftBeforeRemainder() { return ((Long)null/*unbox_rem*/) % (3L*0L); }
    int foldBeforeNull() { return (7/(4-4)/*fold_before_null*/) + ((Integer)null); }
    int innerBeforeOuter() { return (7/(4-4)/*inner*/) / 0; }
    int rhsBeforeOuter() { return 7/((8/(4-4)/*rhs_inner*/)+0); }
    boolean leftBooleanBeforeFold() { return (Boolean)null/*unbox_boolean*/ && (7/(4-4)>0); }
    int nullSelectorBeforeBothArms() { return (Boolean)null/*unbox_ternary*/ ? 7/(4-4) : 8/(4-4); }
    boolean rightBooleanBeforeFold() { return true && (Boolean)null/*unbox_right*/ && (7/(4-4)>0); }
    boolean deadAnd() { return false && (7/(4-4) + ((Integer)null) > 0); }
    boolean deadOr() { return true || (7/(4-4) + ((Integer)null) > 0); }
    boolean unknownAnd(boolean flag) { return flag && (7/(4-4) + ((Integer)null) > 0); }
    int deadConditional() { return false ? 7/(4-4) + ((Integer)null) : 42; }
    int unknownConditional(boolean flag) { return flag ? 7/(4-4) : ((Integer)null)+1; }
    int statementDeadIf() { if (false) return 7/(4-4); return 1; }
    void deadLoop() { while (false && (7/(4-4) > 0)) { int result=8/(4-4); } }
    int selectedConditional() { return true ? 7/(4-4)/*selected*/ : ((Integer)null)+1; }
    double integerInADoubleReturn() { return 7/(4-4)/*integer_double_result*/; }
    long integralRemainder() { String text="🐑"; return 7L%(3L*0L)/*int_rem*/; }
    double floatingZero() { return 7.0/(4-4); }
    double floatingDenominator() { return 7/(4.0-4.0); }
    float floatingRemainder() { return 7f%(4-4); }
    int floatingCompound() { int x=7; x/=(4.0-4.0); return x; }
    void nullMonitorBeforeUnselectedFold() {
        synchronized ((Object) (true ? null/*null_monitor*/ : (Object)(7/(4-4)))) { int body=12/0; }
        int tail=14/0;
    }
    void foldedMonitorBeforeBodyAndTail() {
        synchronized ((Object) (7/(4-4)/*fold_monitor*/)) { int body=12/0; }
        int tail=14/0;
    }
    void selectedFoldedMonitor() {
        synchronized ((Object) (true ? (7/(4-4)/*selected_monitor*/) : new Object())) { int body=12/0; }
        int tail=14/0;
    }
    void nestedFoldedMonitor() {
        synchronized ((Object) ((7/(4-4)/*nested_monitor*/) + ((Integer)null))) { int body=12/0; }
        int tail=14/0;
    }
    void ordinaryStringMonitor() {
        synchronized ((Object) ("text"+(Integer)null)) { int body=7/(4-4)/*text_monitor_body*/; }
        int tail=14/0/*text_monitor_tail*/;
    }
    void caughtFoldedMonitor() {
        try { synchronized ((Object)(7/(4-4)/*caught_monitor*/)) { int body=12/0; } }
        catch (ArithmeticException handled) { }
        int tail=14/0/*catch_then_tail*/;
    }
    void unknownMonitor(boolean flag) {
        synchronized ((Object) (flag ? 7/(4-4) : new Object())) { int possible=12/0/*possible_monitor*/; }
    }
}
"""

EXPECTED = [
    ("null", "unbox_div", UNBOX),
    ("null", "unbox_rem", UNBOX),
    ("(4-4)", "fold_before_null", DIV),
    ("(4-4)", "inner", DIV),
    ("(4-4)", "rhs_inner", DIV),
    ("null", "unbox_boolean", UNBOX),
    ("null", "unbox_ternary", UNBOX),
    ("null", "unbox_right", UNBOX),
    ("(4-4)", "selected", DIV),
    ("(4-4)", "integer_double_result", DIV),
    ("(3L*0L)", "int_rem", REM),
    ("null", "null_monitor", MONITOR),
    ("(4-4)", "fold_monitor", DIV),
    ("(4-4)", "selected_monitor", DIV),
    ("(4-4)", "nested_monitor", DIV),
    ("(4-4)", "text_monitor_body", DIV),
    ("0", "text_monitor_tail", DIV),
    ("(4-4)", "caught_monitor", DIV),
    ("0", "catch_then_tail", DIV),
    ("0", "possible_monitor", DIV),
]


def run(jdk):
    java,javac=(jdk/"bin"/name(tool) for tool in ("java","javac"))
    version=unit_version(java)
    with tempfile.TemporaryDirectory(prefix="sc-joined-runtime-advisory-") as output:
        subprocess.run([javac,"--release","21","-proc:none","-encoding","UTF-8","-d",output,
                        HERE/"JdkHints.java"],check=True,timeout=60)
        actual=diag(java,Path(output),"joint arithmetic and null advisories",SOURCE)
    wanted=expected(SOURCE,EXPECTED)
    # The eager analyzer and its independent direct-null reporter emit
    # different methods in separate passes. Compare exact ranges and counts,
    # not wire order across unrelated methods.
    seen,required=Counter(actual),Counter(wanted)
    if seen!=required:
        extra=[(line_at(a[1]),a[-1]) for a in (seen-required).elements()]
        missing=[(line_at(a[1]),a[-1]) for a in (required-seen).elements()]
        print(f"JDK{version} unexpected={extra} missing={missing}; all={len(actual)}",flush=True)
        return False
    print(f"JDK{version} combined exact span checks: {len(wanted)} across 29 methods; no extras",flush=True)
    return True


def line_at(offset):
    # Offsets are UTF-16, including the supplementary-character control.
    prefix=SOURCE.encode("utf-16-le")[:offset*2].decode("utf-16-le")
    return len(prefix.splitlines())


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("jdk",type=Path,nargs="+")
    args=parser.parse_args()
    results=[run(jdk) for jdk in args.jdk]
    raise SystemExit(0 if all(results) else 1)
