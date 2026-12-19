"""Exercise the exact Kotlin compiler-backed diagnostics without executing the fixtures.

Compile KotlinSemanticTokens.kt like the worker image, then run:
  python test_kotlin_static_diagnostics.py <java> <analysis classpath> <stdlib> <jdk21> [<jdk25>]
"""
import argparse
from pathlib import Path
import re
import subprocess
import tempfile
import time

SUPPORT = """package fixture.shared
class Dog(val name: String) { fun len() = name.length }
open class OpenBase { open fun score(): Int = 0 }
interface Scoring { fun grade(): Int }
class NeverExtend
class Slot { operator fun get(index: Int): Int = index }
fun pick(x: Int): Int = x
fun pick(x: Boolean): Int = if (x) 1 else 0
fun collide(x: Int, y: Any): Int = x + y.hashCode()
fun collide(x: Any, y: Int): Int = x.hashCode() + y
fun callback(f: (Int) -> Int): Int = f(1)
fun <T : Number> bounded(value: T): T = value
class Invokable { operator fun invoke(x: Int) = x }
class ExtensionTarget
@Deprecated("Synthetic deprecation warning")
fun oldCall(): Int = 0
"""

LEGAL = """package fixture
import fixture.shared.*
class CorrectOverride : OpenBase() { override fun score(): Int = 2 }
class CorrectInterface : Scoring { override fun grade(): Int = 3 }
fun correctOverload(): Int = pick(1) + pick(true)
fun correctConstructor(): Int = Dog("name").len()
fun correctCallback(): Int = callback { i -> i + 1 }
fun correctGeneric(): Int = bounded(1)
fun correctNullable(x: String?): Int = x?.length ?: 0
fun correctIndex(): Int = Slot()[1] + listOf(1, 2)[0]
fun initialized(): Int { var v: Int; v = 5; return v }
fun legalOperator(): String = "prefix" + 7
fun validInvokes(): Int {
    val value = Invokable()
    val fn: (Int) -> Int = { it }
    return value(1) + fn(2)
}
class ExtensionScope {
    operator fun ExtensionTarget.invoke(x: Int): Int = x
    fun correctExtension(): Int {
        val extension = ExtensionTarget()
        return extension(3)
    }
}
"""

INVALID = """package fixture
import fixture.shared.*
fun noMatchingOverload(): Int = pick("wrong") // no-match
fun ambiguousOverload(): Int = collide(1, 1) // ambiguous
fun notInvokable(): Int { val scalar = 5; return scalar() } // invoke
fun parameterNotInvokable(v: String): Int = v() // invoke-parameter
fun genuinelyUnresolved() = absentFunction() // unresolved-call
fun invokeWrongArgument(): Int { val invokable = Invokable(); return invokable("wrong") } // invoke-argument
class WrongExtensionScope {
    operator fun ExtensionTarget.invoke(x: Int): Int = x
    fun wrongReceiver(v: String): Int = v(1) // invoke-receiver
}
fun wrongAssignment(): Int { val x: Int = "wrong"; return x } // assignment
fun illegalOperator() = true - 1 // operator
fun illegalMember() = Dog("valid").missingMember() // member
fun badConstructor() = Dog(false) // constructor-type
fun missingArgument() = Dog() // constructor-arity
fun wrongCallback() = callback { x: String -> x.length } // callback
fun genericBound() = bounded("wrong") // generic
fun badNullability(x: String?): Int = x.length // nullable
fun invalidNullAssignment(): String = null // null-assignment
fun wrongIndex() = Slot()["wrong"] // index
fun uninitializedRead(): Int { var v: Int; return v } // uninitialized
fun assigningVal(): Int { val v = 1; v = 2; return v } // val
class ForbiddenInheritance : NeverExtend() // final
fun duplicate(x: Int) = x // duplicate-1
fun duplicate(x: Int) = x // duplicate-2
class InvalidOverride : OpenBase() { override fun score(): String = "" } // override-type
class MissingOverride : OpenBase() { override fun notExisting(): Int = 1 } // override-missing
fun wrongReturn(): Int = "wrong" // return
fun deprecatedUsage(): Int = oldCall() // deprecation
fun unicodeRange(): Int { val s = "🐑"; return s.reallyMissing() } // utf16
"""

CASES = {
    "no-match": (1, r"none of .*candidates|argument type mismatch|no applicable"),
    "ambiguous": (1, r"ambiguity|overload resolution ambiguous"),
    "invoke": (1, r"value 'scalar' cannot be called.*invoke"),
    "invoke-parameter": (1, r"value 'v' cannot be called.*invoke"),
    "unresolved-call": (1, r"unresolved reference.*absentfunction"),
    "invoke-argument": (1, r"argument type mismatch|none of .*candidates"),
    "invoke-receiver": (1, r"receiver type mismatch.*String"),
    "assignment": (1, r"type mismatch|initializer type|expected"),
    "operator": (1, r"unresolved reference.*minus|none of .*candidates|unresolved reference|operator"),
    "member": (1, r"unresolved reference.*missingmember"),
    "constructor-type": (1, r"argument type mismatch|none of .*candidates"),
    "constructor-arity": (1, r"no value passed|missing.*parameter|none of .*candidates"),
    "callback": (1, r"argument type mismatch|expected.*int|parameter.*type mismatch"),
    "generic": (1, r"argument type mismatch|upper bound|type inference"),
    "nullable": (1, r"safe call|nullable (receiver|type)"),
    "null-assignment": (1, r"null cannot|return type mismatch|null.*non-null"),
    "index": (1, r"argument type mismatch|no get method|none of .*candidates|argument type"),
    "uninitialized": (1, r"must be initialized|not initialized"),
    "val": (1, r"val'? cannot be reassigned|val.*reassignment"),
    "final": (1, r"final.*(inherited|extended|type|supertype)"),
    "duplicate-1": (1, r"conflicting overloads|redeclaration"),
    "duplicate-2": (1, r"conflicting overloads|redeclaration"),
    "override-type": (1, r"return type.*not a subtype|return type mismatch"),
    "override-missing": (1, r"overrides nothing|does not override"),
    "return": (1, r"return type mismatch|type mismatch"),
    "deprecation": (2, r"deprecated|synthetic deprecation warning"),
    "utf16": (1, r"unresolved reference.*reallymissing"),
}


def utf16(text):
    return len(text.encode("utf-16-le")) // 2


def analyzer(java, classpath, root, file, jdk, stdlib):
    start = time.monotonic()
    proc = subprocess.run(
        [java, "-Dfile.encoding=UTF-8", "-Xmx768m", "-cp", classpath, "KotlinSemanticTokensKt",
         str(root), file.name, str(jdk), str(stdlib), "--diagnostics"],
        check=True, capture_output=True, text=True, encoding="utf-8", errors="strict", timeout=45,
    )
    source = file.read_text(encoding="utf-8")
    result = []
    for line in proc.stdout.splitlines():
        sev, left, right, message = line.split("\t", 3)
        severity, begin, end = int(sev), int(left), int(right)
        assert severity in (1, 2, 3), line
        assert 0 <= begin <= end <= utf16(source), line
        result.append((severity, begin, end, message))
    assert len(result) <= 120 and len(result) == len(set(result))
    return result, round((time.monotonic() - start) * 1000)


def by_marker(source, issues):
    start = 0
    rows = {}
    for line in source.splitlines(keepends=True):
        match = re.search(r"// ([\w-]+)\s*$", line)
        if match:
            marker = match.group(1)
            end = start + utf16(line)
            rows[marker] = [issue for issue in issues if start <= issue[1] < end]
            if marker == "utf16":
                left = start + utf16(line[:line.index("reallyMissing")])
                assert any(sev == 1 and begin == left and stop == left + len("reallyMissing")
                           for sev, begin, stop, _ in rows[marker]), rows[marker]
        start += utf16(line)
    return rows


def verify(java, classpath, stdlib, jdk):
    with tempfile.TemporaryDirectory(prefix="sc-kotlin-diagnostic-probe-") as temporary:
        root = Path(temporary).resolve()
        (root / "Support.kt").write_text(SUPPORT, encoding="utf-8", newline="\n")
        legal = root / "Legal.kt"
        legal.write_text(LEGAL, encoding="utf-8", newline="\n")
        rows, legal_ms = analyzer(java, classpath, root, legal, jdk, stdlib)
        assert not [row for row in rows if row[0] == 1], rows
        invalid = root / "Invalid.kt"
        invalid.write_text(INVALID, encoding="utf-8", newline="\n")
        rows, invalid_ms = analyzer(java, classpath, root, invalid, jdk, stdlib)
        markers = by_marker(INVALID, rows)
        failed = []
        for marker, (severity, pattern) in CASES.items():
            matches = markers[marker]
            if not any(row[0] == severity and re.search(pattern, row[3], re.I) for row in matches):
                failed.append((marker, matches))
        assert not failed, failed
        print(f"{jdk.name}: {len(CASES)} exact error/warning positions, legal controls clean; "
              f"{len(rows)} rows, analysis {legal_ms}/{invalid_ms} ms (files not executed)")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("java")
    parser.add_argument("classpath")
    parser.add_argument("stdlib", type=Path)
    parser.add_argument("jdk", nargs="+", type=Path)
    args = parser.parse_args()
    for jdk in args.jdk:
        verify(args.java, args.classpath, args.stdlib, jdk)


if __name__ == "__main__":
    main()
