"""Conservative Python AST roles with no imports or execution of analyzed source.

Supports declarations and unique direct module bindings within this file only.
It intentionally does not infer attribute targets, operator dispatch, or runtime types.
"""
import ast
import io
import time
import tokenize
import unicodedata
from collections import Counter

_TYPES = ["class", "function", "method", "property", "parameter"]
_MODIFIERS = ["declaration", "static"]
_DECORATORS = {"property", "staticmethod"}
_DANGEROUS = {"exec", "eval", "globals", "locals", "vars", "setattr", "delattr", "__import__"}
_SCOPE = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda,
          ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
_DEFINITION = (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
_MAX_SOURCE = 40_000
_MAX_TOKENS = 6_000


def _bindings(module):
    count = Counter()
    dynamic = False
    for item in ast.walk(module):
        if isinstance(item, _DEFINITION):
            count[item.name] += 1
        elif isinstance(item, ast.Name) and isinstance(item.ctx, (ast.Store, ast.Del)):
            count[item.id] += 1
        elif isinstance(item, ast.arg):
            count[item.arg] += 1
        elif isinstance(item, ast.alias):
            if item.name == "*":
                dynamic = True
            else:
                count[item.asname or item.name.split(".", 1)[0]] += 1
        elif isinstance(item, (ast.Global, ast.Nonlocal)):
            count.update(item.names)
        elif isinstance(item, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar,
                               ast.TypeVar, ast.ParamSpec, ast.TypeVarTuple)) and item.name:
            count[item.name] += 1
        elif isinstance(item, ast.MatchMapping) and item.rest:
            count[item.rest] += 1
        elif isinstance(item, ast.Attribute) and item.attr in _DECORATORS and isinstance(item.ctx, (ast.Store, ast.Del)):
            count[item.attr] += 1
        elif isinstance(item, ast.Call):
            callee = item.func
            if ((isinstance(callee, ast.Name) and callee.id in _DANGEROUS)
                    or (isinstance(callee, ast.Attribute) and callee.attr in _DANGEROUS)):
                dynamic = True
    return count, dynamic


def tokens(text):
    if not isinstance(text, str) or len(text) > _MAX_SOURCE:
        return None
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    try:
        module = ast.parse(text, mode="exec", type_comments=True)
        lexical = list(tokenize.generate_tokens(io.StringIO(text).readline))
        bindings, dynamic = _bindings(module)
    except (SyntaxError, tokenize.TokenError, ValueError, UnicodeError, RecursionError):
        return None

    lines = text.split("\n")
    utf8 = [line.encode("utf8") for line in lines]
    meaningful = [entry for entry in lexical if entry.type not in (
        tokenize.ENCODING, tokenize.COMMENT, tokenize.NL, tokenize.INDENT, tokenize.DEDENT
    )]
    indices = {entry.start: i for i, entry in enumerate(meaningful) if entry.type == tokenize.NAME}
    found = {}

    def locate(node, name, keyword=None):
        if not hasattr(node, "lineno") or not (1 <= node.lineno <= len(lines)):
            return
        # AST columns use UTF-8 bytes; tokenize columns are Unicode code points.
        try:
            col = len(utf8[node.lineno - 1][:node.col_offset].decode("utf8"))
        except UnicodeError:
            return
        i = indices.get((node.lineno, col))
        if i is None:
            return
        if keyword:
            if meaningful[i].string == "async":
                i += 1
            if i + 1 >= len(meaningful) or meaningful[i].string != keyword:
                return
            i += 1
        entry = meaningful[i]
        if entry.type == tokenize.NAME and unicodedata.normalize("NFKC", entry.string) == name:
            return entry

    def add(entry, kind, flags=0):
        if entry is None or len(found) >= _MAX_TOKENS:
            return
        line, col = entry.start
        raw = lines[line - 1]
        lsp_col = len(raw[:col].encode("utf-16-le")) // 2
        lsp_len = len(entry.string.encode("utf-16-le")) // 2
        found.setdefault((line - 1, lsp_col), (lsp_len, _TYPES.index(kind), flags))

    stack = [(module, None)]
    while stack:
        node, parent_scope = stack.pop()
        if isinstance(node, ast.ClassDef):
            add(locate(node, node.name, "class"), "class", 1)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            nested_in_class = isinstance(parent_scope, ast.ClassDef)
            kind, flags = ("method" if nested_in_class else "function"), 1
            if (nested_in_class and not parent_scope.bases and not parent_scope.keywords
                    and not dynamic and len(node.decorator_list) == 1
                    and isinstance(node.decorator_list[0], ast.Name)):
                decorator = node.decorator_list[0].id
                if decorator in _DECORATORS and not bindings[decorator]:
                    if decorator == "property":
                        kind = "property"
                    else:
                        flags |= 2
            add(locate(node, node.name, "def"), kind, flags)
        elif isinstance(node, ast.arg):
            add(locate(node, node.arg), "parameter", 1)
        scope = node if isinstance(node, _SCOPE) else parent_scope
        stack.extend((child, scope) for child in ast.iter_child_nodes(node))

    # Limited name-resolution pass. Only direct, unique, undecorated module
    # definitions refer back to known declarations. Unknown/shadowed names
    # remain lexical; do not try to resolve class attribute lookup or dispatch.
    if not dynamic:
        prior = {}
        for stmt in module.body:
            if isinstance(stmt, _DEFINITION):
                if (bindings[stmt.name] == 1 and not stmt.decorator_list
                        and not (isinstance(stmt, ast.ClassDef) and (stmt.bases or stmt.keywords))):
                    prior[stmt.name] = "class" if isinstance(stmt, ast.ClassDef) else "function"
            elif isinstance(stmt, (ast.Expr, ast.Assign, ast.AnnAssign)):
                todo = [stmt]
                while todo:
                    node = todo.pop()
                    if isinstance(node, _SCOPE):
                        continue
                    if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load) and node.id in prior:
                        add(locate(node, node.id), prior[node.id])
                    todo.extend(ast.iter_child_nodes(node))

    data = []
    previous_line = previous_col = 0
    for (line, col), (length, kind, flags) in sorted(found.items()):
        data.extend((line - previous_line, col - previous_col if line == previous_line else col,
                     length, kind, flags))
        previous_line, previous_col = line, col
    return {"legend": {"tokenTypes": _TYPES, "tokenModifiers": _MODIFIERS}, "data": data}


class PythonSemantic:
    """One capped local parser result per authenticated lease, no shared source cache."""

    def __init__(self):
        self.last = -1.0
        self.cache = None

    def lookup(self, name, source):
        key = name, source
        if self.cache is not None and self.cache[0] == key:
            return self.cache[1]
        now = time.monotonic()
        if now - self.last < 0.45:
            return None
        self.last = now
        result = tokens(source)
        self.cache = key, result
        return result
