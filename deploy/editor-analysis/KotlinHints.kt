@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class,org.jetbrains.kotlin.analysis.api.KaIdeApi::class)
import org.jetbrains.kotlin.analysis.api.analyze
import org.jetbrains.kotlin.analysis.api.components.*
import org.jetbrains.kotlin.analysis.api.rendering.*
import org.jetbrains.kotlin.analysis.api.scopes.*
import org.jetbrains.kotlin.analysis.api.symbols.*
import org.jetbrains.kotlin.analysis.api.standalone.*
import org.jetbrains.kotlin.analysis.project.structure.builder.*
import org.jetbrains.kotlin.platform.jvm.JvmPlatforms
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.analysis.api.types.KaErrorType
import org.jetbrains.kotlin.name.FqName
import java.nio.file.Path
import kotlin.system.exitProcess

// Read only the server-owned source root, one shipped stdlib jar and the selected JDK.
fun hints(root:Path, fileName:String, cursor:Int, prefix:String, jdk:Path, lib:Path):Set<String>{
 val session=buildStandaloneAnalysisAPISession {
  buildKtModuleProvider {
   val target=JvmPlatforms.defaultJvmPlatform
   platform=target
   val sdk=buildKtSdkModule {libraryName="jdk";platform=target;addBinaryRootsFromJdkHome(jdk,isJre=false)}
   val stdlib=buildKtLibraryModule {libraryName="stdlib";platform=target;addBinaryRoot(lib)}
   val source=buildKtSourceModule {moduleName="algorithm";platform=target;addSourceRoot(root);addRegularDependency(sdk);addRegularDependency(stdlib)}
   addModule(sdk);addModule(stdlib);addModule(source)
  }
 }
 val f=session.modulesWithFiles.values.flatten().filterIsInstance<KtFile>().single{Path.of(it.virtualFilePath).normalize()==root.resolve(fileName).normalize()}
 val node=f.findElementAt(cursor)?:return emptySet()
 val selector=generateSequence(node){it.parent}.filterIsInstance<KtSimpleNameExpression>().firstOrNull()?:return emptySet()
 val dot=generateSequence(selector.parent){it.parent}.filterIsInstance<KtQualifiedExpression>().firstOrNull()?.takeIf { it.selectorExpression?.textRange?.contains(selector.textOffset)==true }
 val result=linkedSetOf<String>()
 analyze(f) {
  fun emit(s:KaCallableSymbol){
   val n=s.callableId?.callableName?.asString() ?: (s.psi as? KtNamedDeclaration)?.name?:return
   val sig=KaRenderer.default.renderToString(s).replace(Regex("\\s+")," ").take(600)
   val doc=(s.psi as? KtDeclaration)?.docComment?.getDefaultSection()?.getContent()?.replace(Regex("\\s+")," ")?.take(1600).orEmpty()
   result.add(n+"\t"+sig+"\t"+doc)
  }
  fun types(scope:KaScope){
   for(sym in scope.classifiers {it.asString().startsWith(prefix)}.take(100)){
    val n=sym.name?.asString()?:continue
    result.add(n+"\t"+KaRenderer.default.renderToString(sym).replace(Regex("\\s+")," ").take(600)+"\t")
   }
  }
  if(dot==null){
   types(f.scopeContext(selector).compositeScope())
   for(sym in f.scopeContext(selector).compositeScope().callables{it.asString().startsWith(prefix)}.take(140))emit(sym)
   return@analyze
  }
  val receiver=dot.receiverExpression
  val receiverName=when(receiver){is KtDotQualifiedExpression->receiver.selectorExpression as? KtNameReferenceExpression;is KtNameReferenceExpression->receiver;else->null}
  val actualPackage=receiverName?.resolveSymbol() as? KaPackageSymbol
  if(actualPackage!=null){val ps=actualPackage.packageScope;types(ps);for(sym in ps.callables{it.asString().startsWith(prefix)}.take(120))emit(sym);return@analyze}
  val type=receiver.expressionType
  if(type==null || type is KaErrorType){
   if(receiver.text.matches(Regex("[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)*"))){
    val ps=findPackage(FqName(receiver.text))?.packageScope
    if(ps!=null){types(ps);for(sym in ps.callables{it.asString().startsWith(prefix)}.take(120))emit(sym)}
   }
   return@analyze
  }
  type.scope?.getCallableSignatures {it.asString().startsWith(prefix)}?.take(120)?.forEach { emit(it.symbol) }
  val checker=createExtensionCandidateChecker(f,selector,receiver)
  val candidates=f.scopeContext(selector).compositeScope().callables { it.asString().startsWith(prefix) }
  for(sym in candidates){
   if(sym.receiverParameter!=null && (checker.computeApplicability(sym) as? KaExtensionApplicabilityResult.Applicable)?.receiverCastRequired==false){emit(sym);if(result.size>=150)break}
  }
 }
 return result
}
fun main(args:Array<String>){
 try{for(candidate in hints(Path.of(args[0]),args[1],args[2].toInt(),args[3],Path.of(args[4]),Path.of(args[5])))println(candidate);exitProcess(0)}
 catch(t:Throwable){System.err.println(t::class.qualifiedName+": "+t.message);exitProcess(1)}
}
