"""Fixed synthetic requests for candidate mixed-JVM qualification."""
import unittest


def _request(language, target, files, entry, *, junit=False):
    version = ("21.0.0" if target == 21 else "25.0.5.1+2") if language == "java" else "2.5.0"
    return {
        "language": language,
        "version": version,
        "jdk_target": target,
        "jvm_mixed": True,
        "files": files,
        "args": ["junit", "128", "AnswerTest"] if junit else ["stdin", "128", entry],
        "stdin": "",
        "compile_timeout": 20000,
        "run_timeout": 5000,
        "run_cpu_time": 3000,
        "run_memory_limit": 256 * 1024**2,
    }


def cases():
    """Yield (label, request, expected) triples for isolated runner.run_job calls."""
    java_main = "public class Main { public static void main(String[] args) { System.out.print(AnswerKt.answer()); } }"
    kotlin_helper = "fun answer(): Int = 42\n"
    java_helper = "public class Answer { public static int answer() { return 42; } }"
    kotlin_main = "fun main() { print(Answer.answer()) }\n"

    yield (
        "java-main-calls-kotlin-jdk21",
        _request("java", 21, [
            {"name": "student/Main.java", "content": java_main},
            {"name": "student/Answer.kt", "content": kotlin_helper},
        ], "Main"),
        "42",
    )
    yield (
        "java-main-calls-kotlin-jdk25",
        _request("java", 25, [
            {"name": "student/Main.java", "content": java_main},
            {"name": "student/Answer.kt", "content": kotlin_helper},
        ], "Main"),
        "42",
    )
    yield (
        "kotlin-main-calls-java-jdk21",
        _request("kotlin", 21, [
            {"name": "student/Main.kt", "content": kotlin_main},
            {"name": "student/Answer.java", "content": java_helper},
        ], "MainKt"),
        "42",
    )
    yield (
        "kotlin-main-calls-java-jdk25",
        _request("kotlin", 25, [
            {"name": "student/Main.kt", "content": kotlin_main},
            {"name": "student/Answer.java", "content": java_helper},
        ], "MainKt"),
        "42",
    )
    yield (
        "java-student-kotlin-junit-jdk21",
        _request("java", 21, [
            {"name": "student/Answer.java", "content": java_helper},
            {"name": "tests/AnswerTest.kt", "content": (
                "import org.junit.jupiter.api.Assertions.assertEquals\n"
                "import org.junit.jupiter.api.Test\n"
                "class AnswerTest {\n"
                "    @Test fun passingTest() { assertEquals(42, Answer.answer()) }\n"
                "    @Test fun failingTest() { assertEquals(41, Answer.answer()) }\n"
                "}\n"
            )},
        ], "AnswerTest", junit=True),
        "junit",
    )
    yield (
        "kotlin-student-java-junit-jdk21",
        _request("kotlin", 21, [
            {"name": "student/Answer.kt", "content": kotlin_helper},
            {"name": "tests/AnswerTest.java", "content": (
                "import org.junit.jupiter.api.Test;\n"
                "import static org.junit.jupiter.api.Assertions.assertEquals;\n"
                "public class AnswerTest {\n"
                "    @Test public void passingTest() { assertEquals(42, AnswerKt.answer()); }\n"
                "    @Test public void failingTest() { assertEquals(41, AnswerKt.answer()); }\n"
                "}\n"
            )},
        ], "AnswerTest", junit=True),
        "junit",
    )


class CandidateMixedCasesTests(unittest.TestCase):
    def test_case_matrix_and_expectations(self):
        items = list(cases())
        self.assertEqual(
            [label for label, _, _ in items],
            [
                "java-main-calls-kotlin-jdk21",
                "java-main-calls-kotlin-jdk25",
                "kotlin-main-calls-java-jdk21",
                "kotlin-main-calls-java-jdk25",
                "java-student-kotlin-junit-jdk21",
                "kotlin-student-java-junit-jdk21",
            ],
        )
        self.assertEqual([expected for _, _, expected in items], ["42"] * 4 + ["junit"] * 2)
        self.assertEqual([request["jdk_target"] for _, request, _ in items], [21, 25, 21, 25, 21, 21])

    def test_requests_use_only_fixed_student_and_teacher_sources(self):
        for label, request, _ in cases():
            with self.subTest(label=label):
                self.assertTrue(request["jvm_mixed"])
                self.assertIn(request["language"], ("java", "kotlin"))
                self.assertTrue(all(
                    source["name"].startswith(("student/", "tests/"))
                    and isinstance(source["content"], str)
                    and source["content"]
                    for source in request["files"]
                ))
                self.assertEqual(len({source["name"] for source in request["files"]}), len(request["files"]))

    def test_each_junit_case_has_one_pass_and_one_failure(self):
        junit_cases = [(label, request) for label, request, expected in cases() if expected == "junit"]
        self.assertEqual(len(junit_cases), 2)
        for label, request in junit_cases:
            test_source = next(source["content"] for source in request["files"] if source["name"].startswith("tests/"))
            with self.subTest(label=label):
                self.assertEqual(test_source.count("@Test"), 2)
                self.assertEqual(test_source.count("assertEquals(42,"), 1)
                self.assertEqual(test_source.count("assertEquals(41,"), 1)


if __name__ == "__main__":
    unittest.main()
