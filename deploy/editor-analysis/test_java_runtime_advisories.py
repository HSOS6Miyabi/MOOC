"""Exercise the exact javac AST advisories without compiling or executing the fixture."""
import argparse
import re
import subprocess
import tempfile
from pathlib import Path

from test_java_static_diagnostics import HERE, diag, name, unit_version, utf16

INVALID = """class Main {
    int div(int n) { String caption = "🐑"; return n / (0); } // div
    long mod(long n) { return n % 0L; } // mod
    double promotedReturn() { return 1 / 0; } // int-op-first
    void divideAssignment(byte n) { n /= 0; } // div-assign
    void moduloAssignment(int n) { n %= 0L; } // mod-assign
    int castZero(int n) { return n / (byte) 256; } // cast
    int fromInitializer() { return (new int[] {1,2})[2]; } // list-oob
    int negativeIndex() { return (new int[2])[-1]; } // low-oob
    int firstDimension() { return (new int[2][3])[2].length; } // outer-oob
    int zeroLength() { return (new int[0])[0]; } // empty-oob
    int[] negativeLength() { return new int[-1]; } // length
    int[][] negativeInner() { return new int[2][-1]; } // inner-length
    int[] wrappedLength() { return new int[-(-2147483648)]; } // wrap
}
"""

VALID_OR_UNKNOWN = """class Main {
    double a() { return 1.0 / 0 + 1 / 0.0; }
    float b() { return 1f % 0L; }
    void c(int n) { n /= 0.0; n %= 0.0; }
    int d(int arbitrary) { return 1 / arbitrary + 1 / 2; }
    int e(int idx, int size) { return (new int[size])[-1] + (new int[2])[idx]; }
    int f(int n) { return (new int[2][n])[2].length; }
    int g() { return (new int[2][3])[1][2] + (new int[] {1,2})[1]; }
    int[][] h(int dynamic) { return new int[dynamic][-1]; }
    int i() { return (new int[2][])[0][0]; }
    int[] j() { return new int[0]; }
    long k() { return 1L / (((long) -2147483648)); }
    boolean l() { return false && 1/0 > 0; }
    int m() { return false ? (new int[0])[1] : 0; }
    void n(boolean unknown) { if (unknown) { int[] xs = new int[-1]; } }
    void o() { if (true) return; int ignored = 1/0; }
    java.util.function.IntSupplier p() { return () -> 1/0; }
    int q(int choice) { switch(choice) { case 1: return 1/0; default: return 2; } }
    int r(Integer maybeNull) { return maybeNull / 0; } // not proven integral operand without unboxing
}
"""

EXPECTED = {
    "div": ("(0)", "Integer division by zero."),
    "mod": ("0L", "Integer remainder by zero."),
    "int-op-first": ("0", "Integer division by zero."),
    "div-assign": ("0", "Integer division by zero."),
    "mod-assign": ("0L", "Integer remainder by zero."),
    "cast": ("(byte) 256", "Integer division by zero."),
    "list-oob": ("2", "Array index 2 is outside the length 2 of this new array."),
    "low-oob": ("-1", "Array index -1 is outside the length 2 of this new array."),
    "outer-oob": ("2", "Array index 2 is outside the length 2 of this new array."),
    "empty-oob": ("0", "Array index 0 is outside the length 0 of this new array."),
    "length": ("-1", "Negative array length in this allocation."),
    "inner-length": ("-1", "Negative array length in this allocation."),
    "wrap": ("-(-2147483648)", "Negative array length in this allocation."),
}

ORDER = """class Main {
    int member;
    void compoundArray() { (new int[1])[2] /= 0; } // left
    void compoundNull() { ((Main) null).member /= 0; } // null
    void simpleArray() { (new int[0])[-1] = 1/0; } // right
    int nested() { return (1/0)/0; } // inner
    int initializer() { return (new int[]{1/0})[2]; } // element
    int dimension() { return (new int[1/0][-1]).length; } // dimension
    void simpleQuietRhs() { (new int[0])[3] = 7; } // still-bounds
    int parenthesizedWrite() { return ((new int[0])[-1]) = 1/0; } // wrapped-right
    int doubleWrappedWrite() { return (((new int[0])[3])) = 1/0; } // twice-wrapped-right
    int wrappedQuietRhs() { return (((new int[0])[3])) = 7; } // wrapped-bounds
    int wrappedCompound() { return (((new int[0])[3])) /= 0; } // wrapped-compound
    int wrappedReadOnRight() { return ((new int[1])[0]) = ((new int[0])[4]); } // wrapped-read
}
"""
ORDERED_WARNING = {
    "left": ("Array index 2 is outside the length 1", "[2]", 1, 1),
    "null": ("Known null receiver is used for an instance field.", "null)", 0, 4),
    "right": ("Integer division by zero.", "/0", 1, 1),
    "inner": ("Integer division by zero.", "/0", 1, 1),
    "element": ("Integer division by zero.", "/0", 1, 1),
    "dimension": ("Integer division by zero.", "/0", 1, 1),
    "still-bounds": ("Array index 3 is outside the length 0", "[3]", 1, 1),
    "wrapped-right": ("Integer division by zero.", "/0", 1, 1),
    "twice-wrapped-right": ("Integer division by zero.", "/0", 1, 1),
    "wrapped-bounds": ("Array index 3 is outside the length 0", "[3]", 1, 1),
    "wrapped-compound": ("Array index 3 is outside the length 0", "[3]", 1, 1),
    "wrapped-read": ("Array index 4 is outside the length 0", "[4]", 1, 1),
}


def verify_order(rows):
    offset = 0
    for line in ORDER.splitlines(keepends=True):
        m = re.search(r"// ([a-z-]+)\s*$", line)
        if m:
            message, token, leading, width = ORDERED_WARNING[m.group(1)]
            start = offset + utf16(line[:line.index(token)+leading])
            found = [el for el in rows if offset <= el[1] < offset + utf16(line)]
            assert len(found)==1 and found[0][:3]==(2,start,start+width) and found[0][3].startswith(message), (line, found)
        offset += utf16(line)
    assert len(rows)==len(ORDERED_WARNING)


def check(jdk, baseline):
    java, javac = jdk/"bin"/name("java"), jdk/"bin"/name("javac")
    version = unit_version(java)
    with tempfile.TemporaryDirectory(prefix="sc-jdk-advisories-helper-") as tool:
        subprocess.run([javac, "--release", "21", "-proc:none", "-encoding", "UTF-8", "-d", tool,
                        HERE/"JdkHints.java"], check=True, timeout=60)
        quiet = diag(java, Path(tool), "no-warning", VALID_OR_UNKNOWN)
        assert not quiet, quiet
        rows = diag(java, Path(tool), "advisories", INVALID)
        if baseline:
            assert not rows, rows
            print(f"JDK{version}: exact old helper has no advisories for the thirteen cases", flush=True)
            return
        wanted = []
        offset = 0
        for line in INVALID.splitlines(keepends=True):
            m = re.search(r"// ([a-z-]+)\s*$", line)
            if m:
                text, warning = EXPECTED[m.group(1)]
                # The index/denominator/dimension is the final occurrence before the comment.
                begin = offset + utf16(line[:line[:m.start()].rindex(text)])
                wanted.append((2, begin, begin + utf16(text), warning))
            offset += utf16(line)
        assert len(wanted) == len(EXPECTED)
        assert rows == wanted, (rows, wanted)
        native = diag(java, Path(tool), "incomplete attribution", 'class Main { int f() { return missing/0; } }')
        assert any(severity == 1 for severity, _, _, _ in native) and all(severity != 2 for severity, _, _, _ in native), native
        verify_order(diag(java, Path(tool), "eager evaluation ordering", ORDER))
        print(f"JDK{version}: {len(wanted)} exact warning spans/levels, {len(VALID_OR_UNKNOWN.splitlines())-2} negative controls, "
              f"{len(ORDERED_WARNING)} first-failure ordering cases, "
              "unresolved input left to javac", flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", action="store_true")
    parser.add_argument("jdks", type=Path, nargs="+")
    args = parser.parse_args()
    for jdk in args.jdks:
        check(jdk, args.baseline)