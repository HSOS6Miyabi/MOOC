"""Conservative Python built-in literal checks; parse only, never execute code."""
import ast
import re

_MAX_SOURCE = 20_000
_SOURCE = "SmartCourse Python"
_INDEX = "Literal sequence index is outside its exact bounds (raises IndexError if evaluated)."


def _integer(node):
    if isinstance(node, ast.Constant) and type(node.value) is int:
        return node.value
    if (isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub))
            and isinstance(node.operand, ast.Constant) and type(node.operand.value) is int):
        return node.operand.value * (-1 if isinstance(node.op, ast.USub) else 1)
    return None


def _inert_literal(node):
    # Never infer the contents of a name, call, f-string, starred argument,
    # comprehension, overloaded value, or custom __getitem__.
    return isinstance(node, ast.Constant) or _integer(node) is not None


def _length(node):
    if isinstance(node, ast.Constant) and type(node.value) in (str, bytes):
        return len(node.value)
    if isinstance(node, ast.List) and all(_inert_literal(x) for x in node.elts):
        return len(node.elts)
    return None


def _known_index(node):
    if not isinstance(node, ast.Subscript) or not isinstance(node.ctx, ast.Load):
        return None
    length = _length(node.value)
    if length is None:
        return None
    index = node.slice
    value = _integer(index)
    if value is not None and not -length <= value < length:
        return index, _INDEX
    return None


def _statement_value(stmt):
    if isinstance(stmt, ast.Expr):
        return stmt.value
    if isinstance(stmt, ast.Assign) and all(isinstance(target, ast.Name) for target in stmt.targets):
        return stmt.value
    return None


def _certain_candidate(stmts):
    # Only scan an unconditional top-level prefix. An unmodeled statement
    # may stop execution; no diagnostics in function bodies, nested
    # expressions, handlers, branch arms or unresolved control flow.
    for stmt in stmts:
        if isinstance(stmt, ast.Pass):
            continue
        value = _statement_value(stmt)
        if value is None:
            return
        problem = _known_index(value)
        if problem is not None:
            return problem  # this statement raises; later statements are not reached
        if not _inert_literal(value) and _length(value) is None:
            return


def _point(source_lines, line, utf8_column):
    prefix = source_lines[line - 1].encode("utf8")[:utf8_column].decode("utf8")
    return {"line": line - 1, "character": len(prefix.encode("utf-16-le")) // 2}


def _key(point):
    return point["line"], point["character"]


def supplement_python_literals(text, native):
    """Append at most one warning for a proven built-in literal index failure."""
    if (len(text) > _MAX_SOURCE or "[" not in text
            or re.search(r"#\s*(?:type|pyright)\s*:\s*ignore\b", text)):
        return native
    try:
        program = ast.parse(text, mode="exec")
        problem = _certain_candidate(program.body)
        if problem is None:
            return native
        token, notice = problem
        source_lines = re.split(r"\r\n|\r|\n", text)
        start = _point(source_lines, token.lineno, token.col_offset)
        end = _point(source_lines, token.end_lineno, token.end_col_offset)
        if any(_key(row["range"]["start"]) <= _key(end)
               and _key(start) <= _key(row["range"]["end"])
               for row in native):
            return native
        return native + [{"source": _SOURCE, "severity": 2, "message": notice,
                          "range": {"start": start, "end": end}}]
    except (SyntaxError, ValueError, UnicodeError, RecursionError):
        # Never replace a useful native result with a partial heuristic.
        return native
