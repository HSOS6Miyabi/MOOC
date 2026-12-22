use crate::assessment::Language;
use serde_json::{Value, json};

const MAX_DIAGNOSTICS: usize = 4;

fn number(text: &str) -> Option<(u32, &str)> {
    let text = text.trim_start();
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    let value = text[..digits].parse().ok()?;
    (1..=1_000_000)
        .contains(&value)
        .then_some((value, &text[digits..]))
}

/// Maps runner paths to names from the submitted source list; never emits the
/// runner's path. A relative short name is accepted only if unambiguous.
fn submitted_name<'a>(
    path: &str,
    names: &'a Value,
    staged: &'a [Value],
    teacher_preview: bool,
) -> Option<&'a str> {
    let path = path
        .trim()
        .trim_matches('"')
        .trim_start_matches("file://")
        .replace('\\', "/");
    let path = path.strip_prefix("./").unwrap_or(&path);
    if path.split('/').any(|p| p == "..") {
        return None;
    }
    let manifest: Vec<_> = staged
        .iter()
        .filter_map(|file| file["name"].as_str())
        .collect();
    let absolute = path.starts_with('/') || path.as_bytes().get(1) == Some(&b':');
    let best_qualified = manifest
        .iter()
        .copied()
        .filter(|name| path == *name || path.ends_with(&format!("/{name}")))
        .max_by_key(|name| name.len());
    let matches = |qualified: &str, short: &str| {
        // A nested teacher path like tests/student/Main.java must win over
        // the shorter student/Main.java suffix. A relative path that might
        // be abbreviated from two staged files is not evidence.
        let unique = manifest.iter().filter(|name| **name == qualified).count() == 1;
        let qualified_match = best_qualified == Some(qualified)
            && (absolute
                || !manifest
                    .iter()
                    .any(|name| *name != qualified && name.ends_with(&format!("/{path}"))));
        let short_match = !absolute
            && path == short
            && manifest
                .iter()
                .filter(|name| name.ends_with(&format!("/{short}")))
                .count()
                == 1;
        unique && (qualified_match || short_match)
    };
    let owned = names.as_array()?.iter().find_map(|source| {
        let name = source["name"].as_str()?;
        if name.len() > 220
            || !name
                .chars()
                .all(|c| c.is_alphanumeric() || "/._-$".contains(c))
        {
            return None;
        }
        let qualified = format!("student/{name}");
        if let Some(prefix) = path.strip_suffix(&qualified) {
            if prefix
                .split('/')
                .any(|part| matches!(part, "tests" | "__smartcourse_dependencies"))
            {
                return None;
            }
        }
        matches(&qualified, name).then_some(name)
    });
    owned.or_else(|| {
        if !teacher_preview {
            return None;
        }
        // Management-only preview; never display the runner's actual paths.
        manifest.iter().copied().find_map(|staged_name| {
            let short = staged_name
                .strip_prefix("tests/")
                .or_else(|| staged_name.strip_prefix("student/__smartcourse_dependencies/"))?;
            matches(staged_name, short).then_some(staged_name)
        })
    })
}

fn compile_reason(message: &str) -> (&'static str, &'static str) {
    let message = message.to_ascii_lowercase();
    if message.contains("';' expected")
        || message.contains("compiler.err.expected: ';'")
        || message.contains("需要';'")
        || message.contains("缺少分号")
    {
        ("missing_semicolon", "此处缺少分号。")
    } else if message.contains("not a statement") || message.contains("compiler.err.not.stmt") {
        (
            "not_a_statement",
            "此处不是有效的语句。请检查表达式、赋值或方法调用。",
        )
    } else if message.contains("cannot find symbol")
        || message.contains("unresolved reference")
        || message.contains("unresolved_reference")
        || message.contains("cant.resolve")
        || message.contains("找不到符号")
        || message.contains("找不到符號")
    {
        (
            "unknown_symbol",
            "找不到此处引用的名称。请检查声明、拼写和导入。",
        )
    } else if message.contains("incompatible types")
        || message.contains("type mismatch")
        || message.contains("argument type mismatch")
        || message.contains("initializer type mismatch")
        || message.contains("不兼容的类型")
        || message.contains("不相容的類型")
        || message.contains("类型不匹配")
    {
        (
            "type_mismatch",
            "此处的类型不匹配。请检查赋值、参数或返回类型。",
        )
    } else if message.contains("indentationerror")
        || message.contains("taberror")
        || message.contains("unexpected indent")
        || message.contains("expected an indented block")
    {
        ("indentation", "此处缩进有误。请检查代码块的缩进。")
    } else if message.contains("expected ':'") || message.contains("expecting ':'") {
        ("missing_colon", "此处缺少冒号。")
    } else if message.contains("unclosed string")
        || message.contains("unterminated string")
        || message.contains("unterminated triple-quoted")
        || message.contains("unclosed character")
    {
        ("unclosed_literal", "此处的字符串或字符没有闭合。")
    } else if message.contains("reached end of file while parsing")
        || message.contains("was never closed")
        || message.contains("unmatched")
        || message.contains("expecting '}'")
    {
        ("unclosed_block", "括号或代码块没有闭合。")
    } else if message.contains("expected")
        || message.contains("expecting")
        || message.contains("syntaxerror")
        || message.contains("illegal start")
    {
        ("syntax", "此处语法有误。请检查符号与代码结构。")
    } else {
        (
            "compiler_rejected",
            "编译器指出此处有错误；未返回可公开的详细原因。",
        )
    }
}

fn entry(file: &str, line: u32, column: Option<u32>, message: &str) -> Value {
    let (code, message) = compile_reason(message);
    json!({"code":code,"message":message,"file":file,"line":line,"column":column})
}

pub(super) fn compile(lang: Language, text: &str, student: &Value, staged: &[Value]) -> Vec<Value> {
    compile_for(lang, text, student, staged, false)
}

pub(super) fn compile_teacher(
    lang: Language,
    text: &str,
    student: &Value,
    staged: &[Value],
) -> Vec<Value> {
    compile_for(lang, text, student, staged, true)
}

fn compile_for(
    lang: Language,
    text: &str,
    student: &Value,
    staged: &[Value],
    teacher_preview: bool,
) -> Vec<Value> {
    // Never emit compiler text, source excerpts, candidates, classpaths or
    // hidden-test paths. Only fixed reasons and submitted-file locations.
    let end = text
        .char_indices()
        .nth(32_768)
        .map_or(text.len(), |(offset, _)| offset);
    let lines: Vec<_> = text[..end].lines().take(160).collect();
    let mut found = Vec::new();
    if lang == Language::Python {
        let mut context = None;
        for (index, line) in lines.iter().enumerate() {
            let diagnostic = line.trim();
            if let Some(file) = diagnostic.strip_prefix("File \"") {
                context = file.split_once("\", line ").and_then(|(file, rest)| {
                    let name = submitted_name(file, student, staged, teacher_preview)?;
                    let (line, _) = number(rest)?;
                    Some((name, line, index))
                });
            } else if ["SyntaxError:", "IndentationError:", "TabError:"]
                .iter()
                .any(|start| diagnostic.starts_with(start))
            {
                if let Some((file, line, _)) =
                    context.take().filter(|(_, _, header)| index - header <= 4)
                {
                    // Python uses a four-space display prefix for source and caret.
                    let column = lines.get(index.wrapping_sub(1)).and_then(|s| caret(s, 4));
                    found.push(entry(file, line, column, diagnostic));
                }
            }
            if found.len() == MAX_DIAGNOSTICS {
                break;
            }
        }
        return found;
    }
    let marker = match lang {
        Language::Java => ".java:",
        Language::Kotlin => ".kt:",
        Language::Python => unreachable!(),
    };
    for (index, line) in lines.iter().enumerate() {
        let line = line.trim_start();
        let line = line.strip_prefix("e: ").unwrap_or(line);
        let Some(end) = line.find(marker).map(|index| index + marker.len() - 1) else {
            continue;
        };
        let Some(name) = submitted_name(&line[..end], student, staged, teacher_preview) else {
            continue;
        };
        let tail = line[end + 1..].trim_start();
        let (row, column, message) = if let Some(tuple) = tail.strip_prefix('(') {
            let Some((position, message)) = tuple.split_once("):") else {
                continue;
            };
            let Some((row, column)) = position.split_once(',') else {
                continue;
            };
            let Some((row, _)) = number(row) else {
                continue;
            };
            (row, number(column).map(|(column, _)| column), message)
        } else {
            let Some((row, remainder)) = number(tail) else {
                continue;
            };
            let Some(remainder) = remainder.strip_prefix(':') else {
                continue;
            };
            if let Some((column, message)) = number(remainder) {
                (row, Some(column), message.trim_start_matches(':'))
            } else {
                let column = (lang == Language::Java)
                    .then(|| lines.get(index + 2).and_then(|s| caret(s, 0)))
                    .flatten();
                (row, column, remainder)
            }
        };
        if lang == Language::Java
            && !message.trim_start().starts_with("error:")
            && !message.contains("compiler.err.")
            && !message.trim_start().starts_with("错误:")
            && !message.trim_start().starts_with("錯誤:")
            && !message.trim_start().starts_with("エラー:")
            && !message.contains('\u{fffd}')
        {
            continue;
        }
        found.push(entry(name, row, column, message));
        if found.len() == MAX_DIAGNOSTICS {
            break;
        }
    }
    found
}

fn caret(line: &str, prefix: usize) -> Option<u32> {
    let spaces = line.bytes().take_while(|b| *b == b' ').count();
    line.as_bytes().get(spaces).filter(|b| **b == b'^')?;
    let column = u32::try_from(spaces.checked_sub(prefix)? + 1).ok()?;
    (column <= 1_000_000).then_some(column)
}

pub(super) fn fallback(status: &str, junit: bool) -> Vec<Value> {
    let message = match status {
        "compile_error" => {
            "未能定位到可公开的源码错误。请检查编译错误，或请教师检查题目依赖与判题配置。"
        }
        "runtime_error" => "程序运行时异常退出。请先用公开样例或自己的调试输入复现。",
        "time_or_memory_limit" => "程序达到时间或内存限制。请检查循环、递归及内存使用。",
        "wrong_answer" if junit => "有测试样例未通过。",
        "wrong_answer" => "有测试的输出不符合要求。隐藏测试的输入和期望输出不会显示。",
        _ => return Vec::new(),
    };
    vec![json!({"code":status,"message":message})]
}

pub(super) fn public_output(text: &str, limit: usize) -> String {
    // Only callers running with public assets and no private teacher source use
    // this. Sensitive-looking lines are omitted, never partially exposed.
    let mut output = String::new();
    let mut remaining = limit;
    for line in text.split_inclusive('\n').take(100) {
        let mut visible: String = line.trim_end_matches(['\r', '\n'])
            .chars()
            .filter(|ch| {
                (!ch.is_control() || *ch == '\t')
                    && !matches!(ch, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
            })
            .take(640)
            .collect();
        let lower = visible.to_ascii_lowercase();
        let absolute_unix_path = visible.char_indices().any(|(offset, ch)| {
            ch == '/'
                && visible[..offset]
                    .chars()
                    .next_back()
                    .is_none_or(|before| before.is_whitespace() || "\"'=,:([{<>|;".contains(before))
                && visible[offset + 1..]
                    .chars()
                    .next()
                    .is_some_and(|after| after.is_alphanumeric() || "/-._~".contains(after))
        });
        let absolute_path = absolute_unix_path
            || visible.as_bytes().windows(3).any(|bytes| {
                bytes[0].is_ascii_alphabetic()
                    && bytes[1] == b':'
                    && matches!(bytes[2], b'\\' | b'/')
            })
            || visible.contains("\\\\");
        let sensitive = [
            "password",
            "passwd",
            "secret",
            "api_key",
            "api-key",
            "authorization",
            "bearer ",
            "token=",
            "token =",
            "token:",
            "access_token",
            "refresh_token",
            "credential",
            "session=",
            "set-cookie",
            "private key",
            "postgres://",
            "mysql://",
            "jdbc:",
        ]
        .iter()
        .any(|marker| lower.contains(marker));
        if absolute_path || sensitive {
            visible = "（此行含内部路径或可能敏感的信息，已隐藏）".into();
        }
        let count = visible.chars().count();
        output.extend(visible.chars().take(remaining));
        remaining = remaining.saturating_sub(count);
        if line.ends_with('\n') && remaining > 0 {
            output.push('\n');
            remaining -= 1;
        }
        if remaining == 0 {
            break;
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn junit_wrong_answer_fallback_is_neutral() {
        assert_eq!(
            fallback("wrong_answer", true),
            vec![json!({"code": "wrong_answer", "message": "有测试样例未通过。"})]
        );
        assert_eq!(
            fallback("wrong_answer", false),
            vec![
                json!({"code": "wrong_answer", "message": "有测试的输出不符合要求。隐藏测试的输入和期望输出不会显示。"})
            ]
        );
        for status in ["compile_error", "runtime_error", "time_or_memory_limit"] {
            assert_eq!(fallback(status, true), fallback(status, false));
        }
    }

    #[test]
    fn extracts_java_position_and_fixed_reason_without_private_lines() {
        let raw = concat!(
            "C:\\sandbox\\tests\\HiddenTest.java:1: error: answer=SECRET_EXPECTED\n",
            "C:\\sandbox\\student\\Main.java:5: error: cannot find symbol API_TOKEN=SECRET\n",
            "     return unavailable;\n",
            "            ^\n",
            " symbol: a-private-declaration\n",
        );
        let student = json!([{"name":"Main.java"}]);
        let staged = vec![
            json!({"name":"student/Main.java"}),
            json!({"name":"tests/HiddenTest.java"}),
        ];
        let out = compile(Language::Java, raw, &student, &staged);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0]["file"], "Main.java");
        assert_eq!(out[0]["line"], 5);
        assert_eq!(out[0]["column"], 13);
        assert_eq!(out[0]["code"], "unknown_symbol");
        let public = serde_json::to_string(&out).unwrap();
        for segment in [
            "sandbox",
            "HiddenTest",
            "SECRET",
            "unavailable",
            "private-declaration",
        ] {
            assert!(!public.contains(segment));
        }
    }

    #[test]
    fn javac_not_a_statement_and_semicolon_keep_public_locations_and_fixed_reasons() {
        let files = json!([{"name":"Solution.java"}]);
        let staged = vec![
            json!({"name":"student/Solution.java"}),
            json!({"name":"tests/Hidden.java"}),
        ];
        let text = concat!(
            "C:/fixture/student/Solution.java:4:9: compiler.err.not.stmt\n",
            "C:/fixture/student/Solution.java:4:15: compiler.err.expected: ';'\n",
            "C:/fixture/tests/Hidden.java:1:9: compiler.err.not.stmt\n",
            "C:/fixture/student/Solution.java:5:9: error: not a statement PRIVATE_FIXTURE_MARKER\n",
        );
        let out = compile(Language::Java, text, &files, &staged);
        assert_eq!(out.len(), 3);
        assert_eq!(
            out[0],
            json!({"file":"Solution.java","line":4,"column":9,"code":"not_a_statement","message":"此处不是有效的语句。请检查表达式、赋值或方法调用。"})
        );
        assert_eq!(
            out[1],
            json!({"file":"Solution.java","line":4,"column":15,"code":"missing_semicolon","message":"此处缺少分号。"})
        );
        assert_eq!(out[2]["code"], "not_a_statement");
        let public = serde_json::to_string(&out).unwrap();
        for hidden in ["C:/fixture", "Hidden.java", "PRIVATE_FIXTURE_MARKER"] {
            assert!(!public.contains(hidden));
        }
    }

    #[test]
    fn kotlin_and_python_positions_dont_include_runner_paths_or_source_text() {
        let out = compile(
            Language::Kotlin,
            "e: file:///judge/student/Main.kt:7:11 Unresolved reference: secret\n",
            &json!([{"name":"Main.kt"}]),
            &[json!({"name":"student/Main.kt"})],
        );
        assert_eq!(out[0]["line"], 7);
        assert_eq!(out[0]["column"], 11);
        assert_eq!(out[0]["code"], "unknown_symbol");
        let out = compile(
            Language::Python,
            "  File \"C:\\internal\\student\\main.py\", line 2\n    if 1\n        ^\nSyntaxError: expected ':'\n",
            &json!([{"name":"main.py"}]),
            &[json!({"name":"student/main.py"})],
        );
        assert_eq!(out[0]["file"], "main.py");
        assert_eq!(out[0]["line"], 2);
        assert_eq!(out[0]["column"], 5);
        assert_eq!(out[0]["code"], "missing_colon");
        assert!(!serde_json::to_string(&out).unwrap().contains("internal"));
    }

    #[test]
    fn only_authorized_teacher_compilation_can_show_own_fixture_location() {
        let files = json!([{"name":"Main.java","staged_path":"tests/PrivateTest.java"}]);
        let staged = vec![
            json!({"name":"student/Main.java"}),
            json!({"name":"tests/PrivateTest.java"}),
        ];
        let raw =
            "C:/runner/jobs/tests/PrivateTest.java:5: error: cannot find symbol PRIVATE_TOKEN";
        assert!(compile(Language::Java, raw, &files, &staged).is_empty());
        let teacher = compile_teacher(Language::Java, raw, &files, &staged);
        assert_eq!(teacher[0]["file"], "tests/PrivateTest.java");
        assert_eq!(teacher[0]["line"], 5);
        assert!(!teacher[0].to_string().contains("PRIVATE_TOKEN"));
        assert!(!teacher[0].to_string().contains("C:/runner"));
    }

    #[test]
    fn rejects_ambiguous_short_names_and_caps_length() {
        let files = json!([{"name":"Main.java"}]);
        let staged = vec![
            json!({"name":"student/Main.java"}),
            json!({"name":"tests/Main.java"}),
        ];
        let raw = "Main.java:3: error: ';' expected";
        assert!(compile(Language::Java, raw, &files, &staged).is_empty());
        let raw = "student/Main.java:3: error: ';' expected\n".repeat(30);
        assert_eq!(
            compile(Language::Java, &raw, &files, &staged).len(),
            MAX_DIAGNOSTICS
        );
    }

    #[test]
    fn nested_hidden_path_cannot_impostor_match_a_student_suffix() {
        let files = json!([{"name":"Main.java"}]);
        let staged = vec![
            json!({"name":"student/Main.java"}),
            json!({"name":"tests/student/Main.java"}),
        ];
        let text = "C:/sandbox/tests/student/Main.java:2: error: cannot find symbol";
        assert!(compile(Language::Java, text, &files, &staged).is_empty());
        assert!(
            compile(
                Language::Java,
                "student/Main.java:2: error: cannot find symbol",
                &files,
                &staged
            )
            .is_empty()
        );
        assert_eq!(
            compile(
                Language::Java,
                "C:/sandbox/student/Main.java:2: error: cannot find symbol",
                &files,
                &staged
            )[0]["file"],
            "Main.java"
        );
        assert_eq!(
            compile_teacher(Language::Java, text, &files, &staged)[0]["file"],
            "tests/student/Main.java"
        );
    }

    #[test]
    fn public_output_never_repeats_an_embedded_internal_path() {
        let raw = "job root=/var/lib/private-jobs/program\n(open:'/opt/vm/session')\nratio=1/2 and fraction 1 / 2\n";
        let out = public_output(raw, 300);
        assert!(!out.contains("/var/lib/private-jobs"));
        assert!(!out.contains("/opt/vm"));
        assert!(out.contains("ratio=1/2 and fraction 1 / 2"));
    }

    #[test]
    fn public_output_keeps_normal_text_and_omits_paths_controls_and_secrets() {
        let raw = "line 1\nAssertionError: expected: 4\ninternal directory: /opt/judge/data\nAuthorization: Bearer a-long-credential\nC:\\internal\\cache\nnormal\u{202e}\u{1b}\n";
        let out = public_output(raw, 300);
        assert!(out.starts_with("line 1\nAssertionError: expected: 4\n"));
        assert!(!out.contains("opt/judge"));
        assert!(!out.contains("internal\\cache"));
        assert!(!out.contains("a-long-credential"));
        assert!(!out.contains(['\u{202e}', '\u{1b}']));
        assert!(public_output(&"a".repeat(600), 20).chars().count() <= 20);
    }
}
