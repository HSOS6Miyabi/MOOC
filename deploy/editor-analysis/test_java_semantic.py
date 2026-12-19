"""Run against real JDK 21 and/or 25: python test_java_semantic.py /path/to/jdk [...]"""
import asyncio
from pathlib import Path
import sys
import tempfile
import subprocess

from java_semantic import JavaSemantic, _GAP

HERE = Path(__file__).resolve().parent
SOURCE = """// misleading: class Fake, interface Fake, final int SECRET, should not color
package lab;
import java.util.List;
import java.util.ArrayList;
@interface Tag {}
interface Work {}
enum State { READY, WAIT }
record Pair(int number) {}
@Tag class Demo<T> implements Work {
 static final int LIMIT = 7;
 static final Object NOT_CONSTANT = new Object();
 private int value;
 Demo() {}
 static int solve(int input) {
    String text = "class Work /* value */ 😀"; var item = new Demo<String>(); item.value = input;
    List<Pair> pairs = new ArrayList<>();
    State state = State.READY;
    Sibling helper = new Sibling();
    final int localConstant = 3;
    int variable = localConstant + item.value;
    return Demo.solve(LIMIT) + helper.bump(variable);
 }
 MissingType unresolved(MissingType x) { return foo.bar(x); }
}
""".replace("\n", "\r\n")
SIBLING = "package lab; class Sibling { int bump(int x) { return x + 1; } }"


def executable(jdk, name):
    suffix = ".exe" if sys.platform == "win32" else ""
    return str(Path(jdk) / "bin" / (name + suffix))


def decode(tokens, text):
    assert tokens and len(tokens["data"]) % 5 == 0, tokens
    labels = tokens["legend"]
    lines = text.splitlines()
    decoded = []
    line = column = 0
    data = tokens["data"]
    for at in range(0, len(data), 5):
        dl, dc, length, type_no, bits = data[at:at + 5]
        assert dl >= 0 and dc >= 0 and length > 0
        line += dl
        column = dc if dl else column + dc
        raw = lines[line].encode("utf-16-le")
        word = raw[2 * column:2 * (column + length)].decode("utf-16-le")
        assert 0 <= column < len(raw) // 2 and 2 * (column + length) <= len(raw) and word
        if decoded and decoded[-1][0] == line:
            assert column >= decoded[-1][1] + decoded[-1][2], "overlapping tokens"
        decoded.append((line, column, length, word, labels["tokenTypes"][type_no],
                        [label for i, label in enumerate(labels["tokenModifiers"]) if (bits >> i) & 1]))
    return decoded


async def run_real(jdk):
    with tempfile.TemporaryDirectory(prefix="sc-java-sem-test-") as out:
        subprocess.run([executable(jdk, "javac"), "--release", "21", "-encoding", "UTF-8", "-d", out,
                        str(HERE / "JdkHints.java"), str(HERE / "JavaSemanticTokens.java")], check=True)
        service = JavaSemantic(executable(jdk, "java"), out)
        try:
            docs = [("lab/Demo.java", SOURCE), ("lab/Sibling.java", SIBLING)]
            result = await service.tokens(docs)
            tokens = decode(result, SOURCE)
            pid = service.process.pid
            assert await service.tokens(docs) is result, "same document/context should hit per-lease cache"
            assert service.process.pid == pid
            expectations = [
                ("interface Work", "Work", "interface", ["declaration"]),
                ("implements Work", "Work", "interface", []),
                ("@interface Tag", "Tag", "annotation", ["declaration"]),
                ("@Tag class Demo", "Tag", "annotation", []),
                ("@Tag class Demo", "Demo", "class", ["declaration"]),
                ("@Tag class Demo", "T", "typeParameter", ["declaration"]),
                ("enum State", "State", "enum", ["declaration"]),
                ("enum State", "READY", "enumMember", ["declaration"]),
                ("record Pair", "Pair", "record", ["declaration"]),
                ("private int value", "value", "field", ["declaration"]),
                ("int LIMIT", "LIMIT", "constant", ["declaration", "static", "readonly"]),
                ("Object NOT_CONSTANT", "NOT_CONSTANT", "field", ["declaration", "static", "readonly"]),
                (" Demo() {}", "Demo", "constructor", ["declaration"]),
                ("static int solve", "solve", "method", ["declaration", "static"]),
                ("static int solve", "input", "parameter", ["declaration"]),
                ("item.value = input", "item", "variable", ["declaration"]),
                ("item.value = input", "value", "field", []),
                ("List<Pair> pairs", "List", "interface", []),
                ("List<Pair> pairs", "Pair", "record", []),
                ("List<Pair> pairs", "ArrayList", "constructor", []),
                ("State state =", "READY", "enumMember", []),
                ("Sibling helper", "Sibling", "class", []),
                ("return Demo.solve", "solve", "method", ["static"]),
                ("return Demo.solve", "bump", "method", []),
                ("return Demo.solve", "LIMIT", "constant", ["static", "readonly"]),
                ("int variable", "localConstant", "constant", ["readonly"]),
            ]
            source_lines = SOURCE.splitlines()
            for line_fragment, word, expected_kind, mods in expectations:
                line = next(i for i, text in enumerate(source_lines) if line_fragment in text)
                exact = [v for v in tokens if v[0] == line and v[3] == word and v[4] == expected_kind
                         and set(mods).issubset(v[5])]
                assert exact, (line_fragment, word, expected_kind, mods, [t for t in tokens if t[0] == line])
            hidden = {"Fake", "SECRET", "MissingType", "foo", "+"}
            assert not hidden & {a[3] for a in tokens}, [a for a in tokens if a[3] in hidden]
            emoji_line = next(i for i, t in enumerate(source_lines) if "😀" in t)
            after_emoji = source_lines[emoji_line].index("item")
            item = next(t for t in tokens if t[0] == emoji_line and t[3] == "item")
            assert item[1] == len(source_lines[emoji_line][:after_emoji].encode("utf-16-le")) // 2
            assert [t for t in tokens if t[0] == emoji_line and t[3] == "Work"] == [], "string colored by syntax guess"

            await asyncio.sleep(_GAP + 0.08)
            changed = SOURCE.replace("int value;", "int another;").replace("item.value", "item.another")
            fresh = await service.tokens([("lab/Demo.java", changed), ("lab/Sibling.java", SIBLING)])
            assert fresh is not None and fresh is not result and service.process.pid == pid
            assert any(t[3] == "another" and t[4] == "field" for t in decode(fresh, changed))
            service.last_used -= 31
            proc = service.process
            await service.reap()
            assert service.process is None and proc.returncode is not None
            assert await service.tokens([("lab/Demo.java", changed), ("lab/Sibling.java", SIBLING)]) is fresh
            await service.close()
            assert service.cached is None and await service.tokens(docs) is None
            print(f"PASS real javac semantic categories/UTF16/multi-file/cache/idle: {jdk} ({len(tokens)} tokens)")
        finally:
            await service.close()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    for home in sys.argv[1:]:
        asyncio.run(run_real(home))