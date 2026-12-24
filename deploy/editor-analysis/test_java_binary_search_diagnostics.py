"""Check course-style var and Arrays.binarySearch calls with real javac attribution."""
import argparse
import subprocess
import tempfile
from pathlib import Path

from test_java_static_diagnostics import HERE, diag, name, unit_version, utf16

VALID = """import java.util.Arrays;
class Main {
    static int wholeArray(int[] values, int target) {
        var index = Arrays.binarySearch(values, target);
        return index;
    }
    static int range(int[] values, int target) {
        var index = Arrays.binarySearch(values, 0, values.length, target);
        return index;
    }
    static int words(String[] values, String target) {
        var index = Arrays.binarySearch(values, target);
        return index;
    }
}
"""

INVALID = """import java.util.Arrays;
class Main {
    static int missingKey(int[] values) {
        var index = Arrays.binarySearch(values, 0, values.length); // missing-key
        return index;
    }
    static int wrongRangeOrder(String[] values, String target) {
        var index = Arrays.binarySearch(values, target, 0, values.length); // wrong-range-order
        return index;
    }
}
"""

INVALID_CALLS = (
    "Arrays.binarySearch(values, 0, values.length)",
    "Arrays.binarySearch(values, target, 0, values.length)",
)


def check(jdk):
    java, javac = jdk / "bin" / name("java"), jdk / "bin" / name("javac")
    version = unit_version(java)
    with tempfile.TemporaryDirectory(prefix="sc-jdk-binary-search-tool-") as build:
        subprocess.run([javac, "--release", "21", "-proc:none", "-encoding", "UTF-8", "-d", build,
                        HERE / "JdkHints.java"], check=True, timeout=60)
        valid_rows = diag(java, Path(build), "course-style valid overloads", VALID)
        assert not valid_rows, valid_rows

        invalid_rows = diag(java, Path(build), "course-style invalid overloads", INVALID)
        assert len(invalid_rows) == len(INVALID_CALLS), invalid_rows
        assert all(level == 1 and "binarySearch" in message for level, _, _, message in invalid_rows), invalid_rows
        for call in INVALID_CALLS:
            begin = utf16(INVALID[:INVALID.index(call)])
            end = begin + utf16(call)
            assert any(start < end and finish > begin
                       for level, start, finish, _ in invalid_rows if level == 1), (call, invalid_rows)

    print(f"JDK{version}: valid var/binarySearch overloads are quiet; both invalid overload calls produce javac errors",
          flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("jdks", type=Path, nargs="+")
    args = parser.parse_args()
    for jdk in args.jdks:
        check(jdk)
