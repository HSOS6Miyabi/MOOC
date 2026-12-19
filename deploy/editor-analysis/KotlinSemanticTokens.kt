@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class, org.jetbrains.kotlin.analysis.api.KaIdeApi::class)

import com.intellij.psi.PsiElement
import com.intellij.psi.PsiErrorElement
import com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.analysis.api.diagnostics.KaDiagnosticCheckerKind
import org.jetbrains.kotlin.analysis.api.diagnostics.KaSeverity
import org.jetbrains.kotlin.analysis.api.diagnostics.diagnostics
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.analyze
import org.jetbrains.kotlin.analysis.api.resolution.KaFunctionCall
import org.jetbrains.kotlin.analysis.api.resolution.KaSimpleCallResolutionSuccess
import org.jetbrains.kotlin.analysis.api.standalone.buildStandaloneAnalysisAPISession
import org.jetbrains.kotlin.analysis.api.symbols.*
import org.jetbrains.kotlin.analysis.api.types.KaErrorType
import org.jetbrains.kotlin.analysis.project.structure.builder.*
import org.jetbrains.kotlin.platform.jvm.JvmPlatforms
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.resolution.KtResolvableCall
import java.nio.file.Path
import java.util.ArrayDeque
import java.util.TreeMap
import kotlin.system.exitProcess

private val types = listOf(
    "namespace", "class", "interface", "enum", "annotation", "object", "type", "typeParameter",
    "parameter", "variable", "field", "constant", "enumMember", "method", "function", "constructor",
    "property", "operator"
)
private val modifiers = listOf("declaration", "static", "readonly", "abstract", "overloaded")
private val operatorForms = setOf(
    "+", "-", "*", "/", "%", "++", "--", "!", "<", ">", "<=", ">=", "..", "..<", "in", "!in",
    "+=", "-=", "*=", "/=", "%="
)
private const val maxTokens = 8000
private const val maxNodes = 80_000
private data class SymbolRole(val kind: String, val flags: Int)
private data class Span(val pos: Int, val end: Int, val kind: String, val flags: Int)

private fun KaSession.symbolRole(symbol: KaSymbol): SymbolRole? {
    if (symbol is KaCallableSymbol && symbol.returnType is KaErrorType) return null
    val kind = when (symbol) {
        is KaPackageSymbol -> "namespace"
        is KaClassSymbol -> when (symbol.classKind) {
            KaClassKind.INTERFACE -> "interface"
            KaClassKind.ENUM_CLASS -> "enum"
            KaClassKind.ANNOTATION_CLASS -> "annotation"
            KaClassKind.OBJECT, KaClassKind.COMPANION_OBJECT -> "object"
            KaClassKind.CLASS -> "class"
            else -> return null
        }
        is KaTypeAliasSymbol -> "type"
        is KaTypeParameterSymbol -> "typeParameter"
        is KaEnumEntrySymbol -> "enumMember"
        is KaValueParameterSymbol, is KaContextParameterSymbol -> "parameter"
        is KaLocalVariableSymbol -> "variable"
        is KaJavaFieldSymbol, is KaBackingFieldSymbol -> "field"
        is KaKotlinPropertySymbol -> if (symbol.isConst) "constant" else "property"
        is KaPropertySymbol -> "property"
        is KaConstructorSymbol -> {
            if ((symbol.containingSymbol as? KaClassSymbol)?.classKind == KaClassKind.ANNOTATION_CLASS)
                "annotation" else "constructor"
        }
        is KaSamConstructorSymbol -> "constructor"
        is KaNamedFunctionSymbol ->
            if (symbol.location == KaSymbolLocation.CLASS) "method" else "function"
        else -> return null
    }
    var flags = 0
    val static = when (symbol) {
        is KaNamedFunctionSymbol -> symbol.isStatic
        is KaPropertySymbol -> symbol.isStatic
        is KaJavaFieldSymbol -> symbol.isStatic
        else -> false
    } || ((symbol is KaNamedFunctionSymbol || symbol is KaPropertySymbol)
        && symbol.annotations.any { it.classId?.asSingleFqName()?.asString() == "kotlin.jvm.JvmStatic" })
    if (static) flags = flags or 2
    if (symbol is KaVariableSymbol && symbol.isVal) flags = flags or 4
    if (symbol is KaDeclarationSymbol && symbol.modality == KaSymbolModality.ABSTRACT) flags = flags or 8
    return SymbolRole(kind, flags)
}

private fun KaSession.operationRole(call: KtResolvableCall): SymbolRole? {
    // A successful K2 resolution is necessary. A lexical '+' or an error candidate is not evidence.
    val result = (call.tryResolveCall() as? KaSimpleCallResolutionSuccess)?.call as? KaFunctionCall<*>
        ?: return null
    val resolved = result.signature.symbol as? KaNamedFunctionSymbol ?: return null
    val owner = resolved.callableId?.packageName?.asString() ?: return null
    if (!resolved.isOperator || owner == "kotlin" || owner.startsWith("kotlin.")) return null
    return SymbolRole("operator", 16)
}

private fun encode(text: String, spans: Collection<Span>): String {
    val lines = mutableListOf(0)
    var i = 0
    while (i < text.length) {
        val ch = text[i++]
        if (ch == '\r' && i < text.length && text[i] == '\n') i++
        if (ch == '\r' || ch == '\n') lines.add(i)
    }
    var line = 0
    var prevLine = 0
    var prevCol = 0
    var previousEnd = 0
    var comma = false
    val data = StringBuilder()
    for (span in spans) {
        while (line + 1 < lines.size && lines[line + 1] <= span.pos) line++
        if ((line + 1 < lines.size && span.end >= lines[line + 1]) || span.pos < previousEnd) continue
        val col = span.pos - lines[line]
        if (comma) data.append(',')
        data.append(line - prevLine).append(',').append(if (line == prevLine) col - prevCol else col)
            .append(',').append(span.end - span.pos).append(',').append(types.indexOf(span.kind))
            .append(',').append(span.flags)
        prevLine = line
        prevCol = col
        previousEnd = span.end
        comma = true
    }
    fun names(values: List<String>) = values.joinToString(",") { "\"$it\"" }
    return "{\"legend\":{\"tokenTypes\":[${names(types)}],\"tokenModifiers\":[${names(modifiers)}]},\"data\":[$data]}"
}

private fun KaSession.describeUnresolvedCall(psi: PsiElement): String? {
    val callee = psi as? KtNameReferenceExpression ?: return null
    val call = callee.parent as? KtCallExpression ?: return null
    if (call.calleeExpression !== callee || (call.parent as? KtQualifiedExpression)?.selectorExpression === call)
        return null

    // FIR can report "unresolved reference" for a call on a local number even when its name
    // is in scope. Refine that existing error only when K2 unambiguously finds the local value;
    // never reinterpret an unknown identifier, member, overload or constructor by its spelling.
    val symbol = callee.resolveSymbol() ?: callee.containingKtFile.scopeContext(callee).scopes.asSequence()
        .map { it.scope.declarations(callee.getReferencedNameAsName()).take(2).toList() }
        .firstOrNull { it.isNotEmpty() }
        ?.singleOrNull()
    val local = when (symbol) {
        is KaLocalVariableSymbol -> symbol
        is KaValueParameterSymbol -> symbol
        else -> return null
    }
    if (local.returnType is KaErrorType) return null
    return "Value '${callee.getReferencedName()}' cannot be called: no matching operator 'invoke' for this call."
}

private fun staticDiagnostics(file: KtFile): String {
    val entries = linkedSetOf<String>()
    fun add(severity: Int, start: Int, end: Int, notice: String) {
        if (entries.size >= 120 || start < 0 || start > end || end > file.textLength) return
        val msg = notice.replace(Regex("\\s+"), " ").trim().take(600)
        if (msg.isNotEmpty()) entries.add("$severity\t$start\t$end\t$msg")
    }
    for (syntax in PsiTreeUtil.collectElementsOfType(file, PsiErrorElement::class.java)) {
        val range = syntax.textRange
        add(1, range.startOffset, range.endOffset, syntax.errorDescription)
        if (entries.size >= 120) break
    }
    analyze(file) {
        var callRefinements = 16
        for (issue in file.diagnostics().withCheckers(KaDiagnosticCheckerKind.COMMON)) {
            if (entries.size >= 120) break
            val range = issue.textRanges.firstOrNull() ?: continue
            val severity = when (issue.severity) {
                KaSeverity.ERROR -> 1
                KaSeverity.WARNING -> 2
                KaSeverity.INFO -> 3
            }
            val message = if (issue.factoryName == "UNRESOLVED_REFERENCE" && callRefinements > 0
                && issue.psi.parent is KtCallExpression) {
                callRefinements--
                describeUnresolvedCall(issue.psi) ?: issue.defaultMessage
            } else issue.defaultMessage
            add(severity, range.startOffset, range.endOffset, message)
        }
    }
    return entries.joinToString("\n")
}

private fun semanticTokens(root: Path, targetFile: Path, jdk: Path, stdlib: Path, diagnostic: Boolean): String {
    // One isolated process lives only for this snapshot; JVM exit reclaims the project.
    val session = buildStandaloneAnalysisAPISession {
        buildKtModuleProvider {
            val jvm = JvmPlatforms.defaultJvmPlatform
            platform = jvm
            val sdk = buildKtSdkModule {
                libraryName = "jdk"; platform = jvm; addBinaryRootsFromJdkHome(jdk, isJre = false)
            }
            val library = buildKtLibraryModule {
                libraryName = "stdlib"; platform = jvm; addBinaryRoot(stdlib)
            }
            val source = buildKtSourceModule {
                moduleName = "algorithm"; platform = jvm; addSourceRoot(root)
                addRegularDependency(sdk); addRegularDependency(library)
            }
            addModule(sdk); addModule(library); addModule(source)
        }
    }
    val file = session.modulesWithFiles.values.flatten().filterIsInstance<KtFile>()
        .singleOrNull { Path.of(it.virtualFilePath).normalize() == targetFile } ?: return "null"
    val text = file.text
    if (text.length > 80_000) return "null"
    if (diagnostic) return staticDiagnostics(file)
    val spans = TreeMap<Int, Span>()
    fun add(psi: PsiElement?, anchor: SymbolRole?, declaration: Boolean = false) {
        if (psi == null || anchor == null || spans.size >= maxTokens) return
        val range = psi.textRange ?: return
        if (range.startOffset < 0 || range.endOffset > text.length || range.startOffset >= range.endOffset) return
        spans.putIfAbsent(range.startOffset, Span(range.startOffset, range.endOffset, anchor.kind,
            anchor.flags or if (declaration) 1 else 0))
    }
    analyze(file) {
        val stack = ArrayDeque<PsiElement>()
        stack.add(file)
        var visited = 0
        while (stack.isNotEmpty() && visited++ < maxNodes && spans.size < maxTokens) {
            val element = stack.removeLast()
            when (element) {
                is KtNamedDeclaration -> {
                    if (element.nameIdentifier != null) {
                        val sym = when (element) {
                            is KtEnumEntry -> element.symbol
                            is KtClassOrObject -> element.namedClassSymbol
                            is KtParameter -> {
                                val param = element.symbol
                                if (param is KaValueParameterSymbol && element.hasValOrVar())
                                    param.primaryConstructorProperty ?: param else param
                            }
                            else -> element.symbol
                        }
                        add(element.nameIdentifier, sym?.let { symbolRole(it) }, declaration = true)
                    }
                }
                is KtCallExpression -> {
                    val callee = element.calleeExpression as? KtNameReferenceExpression
                    if (callee != null) {
                        val call = (element.tryResolveCall() as? KaSimpleCallResolutionSuccess)?.call as? KaFunctionCall<*>
                        val sym = call?.signature?.symbol
                        if (sym is KaConstructorSymbol || sym is KaSamConstructorSymbol)
                            add(callee.getReferencedNameElement(), symbolRole(sym))
                    }
                }
                is KtNameReferenceExpression -> {
                    val sym = element.resolveSymbol()
                    if (sym != null) add(element.getReferencedNameElement(), symbolRole(sym))
                }
                is KtBinaryExpression -> {
                    if (element.operationReference.text in operatorForms)
                        add(element.operationReference, operationRole(element))
                }
                is KtUnaryExpression -> {
                    if (element.operationReference.text in operatorForms)
                        add(element.operationReference, operationRole(element))
                }
            }
            var child = element.lastChild
            while (child != null) {
                stack.add(child)
                child = child.prevSibling
            }
        }
    }
    return encode(text, spans.values)
}

fun main(args: Array<String>) {
    try {
        val diagnostic = args.size == 5 && args[4] == "--diagnostics"
        if (args.size != 4 && !diagnostic) exitProcess(2)
        val root = Path.of(args[0]).toAbsolutePath().normalize()
        val target = root.resolve(args[1]).normalize()
        if (!target.startsWith(root) || !args[1].endsWith(".kt")) exitProcess(2)
        print(semanticTokens(root, target, Path.of(args[2]), Path.of(args[3]), diagnostic))
        exitProcess(0)
    } catch (_: Exception) {
        // No compiler exception strings can leak student text or scratch paths.
        exitProcess(1)
    } catch (_: StackOverflowError) {
        exitProcess(1)
    }
}
