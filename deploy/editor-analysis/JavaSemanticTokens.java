import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.lang.model.element.*;
import javax.lang.model.type.TypeKind;
import javax.tools.*;

/** Javac attribution for symbols only. This never executes or generates student code. */
public final class JavaSemanticTokens {
    private static final List<String> TYPES = List.of(
        "namespace", "class", "interface", "enum", "annotation", "record", "typeParameter",
        "parameter", "variable", "field", "constant", "enumMember", "method", "constructor", "property");
    private static final List<String> MODIFIERS = List.of("declaration", "static", "readonly", "abstract");
    private static final int REQUEST_MAX = 1_000_000;
    private static final int RESPONSE_MAX = 256_000;
    private static final int TOKEN_MAX = 8_000;

    private record Lexeme(String text, int start, int end) {}
    private record Token(int start, int end, String kind, int modifiers, int rank) {}

    // The lexer is used ONLY to locate declaration name spans in the attributed tree.
    // It never guesses a symbol category from spelling or surrounding source text.
    private static List<Lexeme> nameSpans(String input) {
        var spans = new ArrayList<Lexeme>();
        for (int i = 0, n = input.length(); i < n;) {
            int start = i;
            int cp = input.codePointAt(i);
            i += Character.charCount(cp);
            if (Character.isWhitespace(cp)) continue;
            if (cp == '/' && i < n && input.charAt(i) == '/') {
                while (i < n && input.charAt(i) != '\r' && input.charAt(i) != '\n') i++;
                continue;
            }
            if (cp == '/' && i < n && input.charAt(i) == '*') {
                int close = input.indexOf("*/", i + 1);
                i = close < 0 ? n : close + 2;
                continue;
            }
            if (cp == '"' || cp == '\'') {
                boolean block = cp == '"' && input.startsWith("\"\"", i);
                if (block) i += 2;
                while (i < n) {
                    char c = input.charAt(i++);
                    if (c == '\\' && i < n) i++;
                    else if (c == cp && (!block || input.startsWith("\"\"", i))) {
                        if (block) i += 2;
                        break;
                    }
                }
                continue;
            }
            if (Character.isJavaIdentifierStart(cp)) {
                while (i < n && Character.isJavaIdentifierPart(input.codePointAt(i)))
                    i += Character.charCount(input.codePointAt(i));
            }
            spans.add(new Lexeme(input.substring(start, i), start, i));
        }
        return spans;
    }

    private static String kind(Element e) {
        if (e == null || e.asType().getKind() == TypeKind.ERROR) return null;
        return switch (e.getKind()) {
            case PACKAGE, MODULE -> "namespace";
            case CLASS -> "class";
            case INTERFACE -> "interface";
            case ENUM -> "enum";
            case ANNOTATION_TYPE -> "annotation";
            case RECORD -> "record";
            case TYPE_PARAMETER -> "typeParameter";
            case ENUM_CONSTANT -> "enumMember";
            case FIELD -> ((VariableElement)e).getConstantValue() != null ? "constant" : "field";
            case RECORD_COMPONENT -> "property";
            case PARAMETER, EXCEPTION_PARAMETER -> "parameter";
            case LOCAL_VARIABLE, RESOURCE_VARIABLE, BINDING_VARIABLE ->
                ((VariableElement)e).getConstantValue() != null ? "constant" : "variable";
            case METHOD -> "method";
            case CONSTRUCTOR -> "constructor";
            default -> null;
        };
    }

    private static final class Scanner extends TreePathScanner<Void, Void> {
        private final Trees trees;
        private final CompilationUnitTree unit;
        private final String input;
        private final List<Lexeme> spans;
        private final List<Integer> unicodeEscapes = new ArrayList<>();
        private final NavigableMap<Integer, Token> tokens = new TreeMap<>();
        private final List<Diagnostic<? extends JavaFileObject>> errors;

        Scanner(Trees trees, CompilationUnitTree unit, String input,
                List<Diagnostic<? extends JavaFileObject>> diagnostics) {
            this.trees = trees;
            this.unit = unit;
            this.input = input;
            spans = nameSpans(input);
            for (int i = input.indexOf("\\u"); i >= 0; i = input.indexOf("\\u", i + 2)) unicodeEscapes.add(i);
            errors = diagnostics.stream()
                .filter(d -> d.getKind() == Diagnostic.Kind.ERROR
                    && d.getSource() != null && unit.getSourceFile() != null
                    && d.getSource().toUri().equals(unit.getSourceFile().toUri()))
                .limit(100).toList();
        }

        private int start(Tree t) { return (int)trees.getSourcePositions().getStartPosition(unit, t); }
        private int end(Tree t) { return (int)trees.getSourcePositions().getEndPosition(unit, t); }
        private Element element() { return trees.getElement(getCurrentPath()); }

        private void add(int from, int to, String name, Element e, boolean declaration, int rank) {
            if (from < 0 || to > input.length() || from >= to || name.length() != to - from
                || !input.regionMatches(from, name, 0, name.length()) || name.isEmpty()
                || !Character.isJavaIdentifierStart(name.codePointAt(0)) || name.equals("this")
                || name.equals("super") || name.equals("class")
                || (from > 0 && Character.isJavaIdentifierPart(input.codePointBefore(from)))
                || (to < input.length() && Character.isJavaIdentifierPart(input.codePointAt(to)))) return;
            String k = kind(e);
            if (k == null) return;
            for (var error : errors) {
                long p = error.getPosition();
                if (from <= p && p < to) return;
            }
            var modifiers = e.getModifiers();
            int bits = (declaration ? 1 : 0) | (modifiers.contains(Modifier.STATIC) ? 2 : 0)
                | (modifiers.contains(Modifier.FINAL) ? 4 : 0) | (modifiers.contains(Modifier.ABSTRACT) ? 8 : 0);

            Token prev = tokens.get(from);
            if (prev != null && (prev.rank() >= rank || prev.end() != to)) return;
            if (prev == null && tokens.size() >= TOKEN_MAX) return;
            var floor = tokens.lowerEntry(from);
            var ceil = tokens.higherEntry(from);
            if ((floor != null && floor.getValue().end() > from) || (ceil != null && ceil.getKey() < to)) return;
            tokens.put(from, new Token(from, to, k, bits, rank));
        }

        private void exact(Tree tree, String name, Element e, int rank) {
            if (tree instanceof ParameterizedTypeTree parameterized) tree = parameterized.getType();
            if (!(tree instanceof MemberSelectTree) && !(tree instanceof IdentifierTree)
                && !(tree instanceof MemberReferenceTree)) return;
            int to = end(tree);
            int from = to - name.length();
            if (from < start(tree) || (tree instanceof IdentifierTree && from != start(tree))) return;
            add(from, to, name, e, false, rank);
        }

        private int firstAt(int loc) {
            int lo = 0, hi = spans.size();
            while (lo < hi) {
                int mid = (lo + hi) >>> 1;
                if (spans.get(mid).start() < loc) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        }

        private Lexeme declarationName(int from, int to, String name, String rule) {
            if (from < 0 || to <= from || to > input.length() || name.isEmpty()) return null;
            // Early javac Unicode-escape translation may change apparent source delimiters.
            // In such a declaration leave the span to the lexical fallback.
            int escape = Collections.binarySearch(unicodeEscapes, from);
            if (escape < 0) escape = -escape - 1;
            if (escape < unicodeEscapes.size()) to = Math.min(to, unicodeEscapes.get(escape));
            int parens = 0;
            Lexeme hit = null;
            for (int i = firstAt(from); i < spans.size(); i++) {
                Lexeme s = spans.get(i);
                if (s.start() >= to) break;
                String v = s.text();
                String prev = i > 0 ? spans.get(i - 1).text() : "";
                Lexeme next = i + 1 < spans.size() && spans.get(i + 1).start() < to ? spans.get(i+1) : null;
                if (parens == 0 && v.equals(name) && s.end() <= to) {
                    if (rule.equals("type") && Set.of("class","interface","enum","record").contains(prev)) return s;
                    if (rule.equals("method") && next != null && next.text().equals("(")
                        && !prev.equals("@") && !prev.equals(".")) return s;
                    if (rule.equals("compact") && next == null && !prev.equals("@") && !prev.equals(".")) return s;
                    if (rule.equals("variable") && !prev.equals("@") && !prev.equals(".")
                        && (next == null || Set.of("[",",",";","=",":",")","@","(").contains(next.text()))) hit = s;
                    if (rule.equals("typeParameter") && !prev.equals("@") && !prev.equals(".")
                        && (next == null || next.text().equals("extends"))) return s;
                }
                if (v.equals("(")) parens++;
                if (v.equals(")")) parens--;
                if (parens < 0) break;
                if (parens == 0 && (rule.equals("type") || rule.equals("method")) && v.equals("{")) break;
            }
            return hit;
        }

        private void declare(Tree tree, Element e, String name, String rule, int from, int to) {
            if (e == null || kind(e) == null) return;
            Lexeme s = declarationName(Math.max(start(tree), from), to, name, rule);
            if (s != null) add(s.start(), s.end(), name, e, true, 3);
        }

        @Override public Void visitClass(ClassTree tree, Void unused) {
            // Stop searching at the first class body opening, not throughout members.
            int from = start(tree);
            if (from >= 0) {
                int to = end(tree);
                if (to >= 0) declare(tree, element(), tree.getSimpleName().toString(), "type", from,
                    Math.min(to, from + 8_192));
            }
            return super.visitClass(tree, unused);
        }

        @Override public Void visitMethod(MethodTree tree, Void unused) {
            Element e = element();
            if (e != null) {
                boolean constructor = e.getKind() == ElementKind.CONSTRUCTOR;
                String name = (constructor ? e.getEnclosingElement().getSimpleName() : tree.getName()).toString();
                int from = tree.getReturnType() == null ? start(tree) : end(tree.getReturnType());
                int to = tree.getBody() == null ? end(tree) : start(tree.getBody());
                if (tree.getDefaultValue() != null) to = Math.min(to, start(tree.getDefaultValue()));
                declare(tree, e, name, "method", from, to);
                if (constructor && e.getEnclosingElement().getKind() == ElementKind.RECORD)
                    declare(tree, e, name, "compact", from, to);
            }
            return super.visitMethod(tree, unused);
        }

        @Override public Void visitVariable(VariableTree tree, Void unused) {
            Element e = element();
            int to = tree.getInitializer() == null ? end(tree) : start(tree.getInitializer());
            // An enum constant's javac synthetic initializer may start at its name.
            if (e != null && e.getKind() == ElementKind.ENUM_CONSTANT && to <= start(tree)) to = end(tree);
            if (to > start(tree)) declare(tree, e, tree.getName().toString(), "variable", start(tree), to);
            return super.visitVariable(tree, unused);
        }

        @Override public Void visitTypeParameter(TypeParameterTree tree, Void unused) {
            declare(tree, element(), tree.getName().toString(), "typeParameter", start(tree), end(tree));
            return super.visitTypeParameter(tree, unused);
        }
        @Override public Void visitIdentifier(IdentifierTree tree, Void unused) {
            exact(tree, tree.getName().toString(), element(), 1);
            return super.visitIdentifier(tree, unused);
        }
        @Override public Void visitMemberSelect(MemberSelectTree tree, Void unused) {
            exact(tree, tree.getIdentifier().toString(), element(), 1);
            return super.visitMemberSelect(tree, unused);
        }
        @Override public Void visitMemberReference(MemberReferenceTree tree, Void unused) {
            exact(tree, tree.getName().toString(), element(), 1);
            return super.visitMemberReference(tree, unused);
        }
        @Override public Void visitNewClass(NewClassTree tree, Void unused) {
            Element e = element();
            if (e != null && e.getKind() == ElementKind.CONSTRUCTOR)
                exact(tree.getIdentifier(), e.getEnclosingElement().getSimpleName().toString(), e, 2);
            return super.visitNewClass(tree, unused);
        }

        String result() {
            var lineStarts = new ArrayList<Integer>();
            lineStarts.add(0);
            for (int k = 0; k < input.length(); k++) {
                char ch = input.charAt(k);
                if (ch == '\r' && k + 1 < input.length() && input.charAt(k + 1) == '\n') k++;
                if (ch == '\r' || ch == '\n') lineStarts.add(k + 1);
            }
            StringBuilder out = new StringBuilder("{\"legend\":{\"tokenTypes\":[");
            appendNames(out, TYPES);
            out.append("],\"tokenModifiers\":[");
            appendNames(out, MODIFIERS);
            out.append("]},\"data\":[");
            int prevLine = 0, prevStart = 0, currentLine = 0;
            boolean comma = false;
            for (Token token : tokens.values()) {
                while (currentLine + 1 < lineStarts.size() && lineStarts.get(currentLine + 1) <= token.start())
                    currentLine++;
                if (currentLine + 1 < lineStarts.size() && token.end() >= lineStarts.get(currentLine + 1)) continue;
                int col = token.start() - lineStarts.get(currentLine);
                if (comma) out.append(',');
                out.append(currentLine - prevLine).append(',').append(currentLine == prevLine ? col - prevStart : col)
                    .append(',').append(token.end() - token.start()).append(',').append(TYPES.indexOf(token.kind()))
                    .append(',').append(token.modifiers());
                prevLine = currentLine;
                prevStart = col;
                comma = true;
            }
            return out.append("]}").toString();
        }
    }

    private static void appendNames(StringBuilder out, List<String> names) {
        for (int i = 0; i < names.size(); i++) {
            if (i > 0) out.append(',');
            out.append('"').append(names.get(i)).append('"');
        }
    }

    static String analyze(LinkedHashMap<String, String> documents) throws IOException {
        var first = documents.entrySet().iterator().next();
        var focus = new JdkHints.Source(first.getKey(), first.getValue());
        var project = new ArrayList<JavaFileObject>();
        project.add(focus);
        documents.entrySet().stream().skip(1).forEach(d -> project.add(new JdkHints.Source(d.getKey(), d.getValue())));
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        try (var fm = compiler.getStandardFileManager(null, Locale.ROOT, StandardCharsets.UTF_8)) {
            fm.setLocationFromPaths(StandardLocation.CLASS_PATH, List.of());
            fm.setLocationFromPaths(StandardLocation.SOURCE_PATH, List.of());
            JavacTask t = (JavacTask)compiler.getTask(null, fm, diagnostics,
                List.of("--release", String.valueOf(Runtime.version().feature()), "--add-modules", "ALL-SYSTEM",
                    "-proc:none", "-implicit:none", "-Xmaxerrs", "100"), null, project);
            var units = t.parse();
            t.analyze();
            var trees = Trees.instance(t);
            for (var unit : units) {
                if (!unit.getSourceFile().toUri().equals(focus.toUri())) continue;
                var scan = new Scanner(trees, unit, first.getValue(), diagnostics.getDiagnostics());
                scan.scan(unit, null);
                return scan.result();
            }
        }
        return "null";
    }

    private static String readText(DataInputStream stream, int cap) throws IOException {
        int len = stream.readInt();
        if (len < 0 || len > cap || len > stream.available()) throw new IOException("invalid frame");
        return new String(stream.readNBytes(len), StandardCharsets.UTF_8);
    }

    public static void main(String[] args) throws IOException {
        int runtime = Runtime.version().feature();
        if (runtime != 21 && runtime != 25) throw new IllegalStateException("Requires JDK 21 or 25");
        var in = new DataInputStream(new BufferedInputStream(System.in));
        var out = new DataOutputStream(new BufferedOutputStream(System.out));
        for (;;) {
            int len;
            try { len = in.readInt(); }
            catch (EOFException end) { return; }
            if (len <= 0 || len > REQUEST_MAX) throw new IOException("invalid frame");
            byte[] raw = in.readNBytes(len);
            if (raw.length != len) throw new EOFException();
            String response = "null";
            try (var payload = new DataInputStream(new ByteArrayInputStream(raw))) {
                int count = payload.readInt();
                if (count < 1 || count > 20) throw new IOException("invalid document count");
                var docs = new LinkedHashMap<String, String>();
                int chars = 0;
                for (int i = 0; i < count; i++) {
                    String name = readText(payload, 880);
                    String text = readText(payload, 320_000);
                    chars += text.length();
                    if (!name.matches("[\\p{javaJavaIdentifierPart}.$-]+(?:/[\\p{javaJavaIdentifierPart}.$-]+)*\\.java")
                        || name.contains("../") || name.length() > 220 || text.length() > 80_000 || chars > 240_000
                        || docs.putIfAbsent(name, text) != null) throw new IOException("invalid document");
                }
                if (payload.available() != 0) throw new IOException("trailing frame data");
                response = analyze(docs);
            } catch (IOException | RuntimeException | StackOverflowError recoverable) {
                // Do not emit source or compiler messages to the protocol/logs.
            }
            byte[] encoded = response.getBytes(StandardCharsets.UTF_8);
            if (encoded.length > RESPONSE_MAX) encoded = "null".getBytes(StandardCharsets.UTF_8);
            out.writeInt(encoded.length);
            out.write(encoded);
            out.flush();
        }
    }
}