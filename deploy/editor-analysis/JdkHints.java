// JDK 21 source model only. No bytecode generation, reflection on students, plugins or annotation processors.
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.io.*;
import java.net.URI;
import java.nio.file.*;
import java.util.zip.*;
import com.sun.source.doctree.DocCommentTree;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.lang.model.element.*;
import javax.lang.model.type.*;
import javax.lang.model.util.*;
import javax.tools.*;

public final class JdkHints {
 static final String MARK="__ScCompletionReceiver";
 static final class Source extends SimpleJavaFileObject {
   final String content;
   Source(String name,String text){super(URI.create("mem:///"+name),Kind.SOURCE);content=text;}
   public CharSequence getCharContent(boolean ignore){return content;}
 }
 record Hint(String name,String signature,String kind,String doc,String params,int match) implements Comparable<Hint>{
   Hint(String name,String signature,String kind,String doc,String params){this(name,signature,kind,doc,params,0);}
   public int compareTo(Hint h){
     int rank=Integer.compare(h.match,match);
     if(rank!=0)return rank;
     int d=name.compareTo(h.name);return d!=0?d:signature.compareTo(h.signature);
   }
 }
 record SourceNote(String doc,List<String> names){}
 static final SourceNote NO_SOURCE=new SourceNote("",List.of());
 record DocKey(String name,List<String> types){}
 // Source archives come only from the selected trusted JDK. Match the declaring type, method and precise parameter types.
 static SourceNote sourceDoc(JavaCompiler compiler,Element elem,Map<String,Map<DocKey,SourceNote>> cache){
   if(!(elem instanceof ExecutableElement method)||!(method.getEnclosingElement() instanceof TypeElement owner))return NO_SOURCE;
   return cache.computeIfAbsent(owner.getQualifiedName().toString(),ignore->sourceDocs(compiler,owner)).getOrDefault(
      new DocKey(method.getSimpleName().toString(),method.getParameters().stream().map(p->simpleType(p.asType().toString())).toList()),NO_SOURCE);
 }
 static Map<DocKey,SourceNote> sourceDocs(JavaCompiler compiler,TypeElement owner){
   try{
    Element top=owner;while(top.getEnclosingElement() instanceof TypeElement)top=top.getEnclosingElement();
    TypeElement outer=(TypeElement)top;
    Path z=Path.of(System.getProperty("java.home"),"lib","src.zip");if(!Files.isRegularFile(z))return Map.of();
    String path=outer.getQualifiedName().toString().replace('.','/')+".java";
    try(ZipFile zip=new ZipFile(z.toFile())){
      var entry=zip.stream().filter(x->x.getName().endsWith("/"+path)).findFirst().orElse(null);if(entry==null||entry.getSize()>4000000)return Map.of();
      String body;try(var in=zip.getInputStream(entry)){body=new String(in.readAllBytes(),StandardCharsets.UTF_8);}
      JavacTask t=(JavacTask)compiler.getTask(null,null,d->{},List.of("-proc:none"),null,List.of(new Source(outer.getSimpleName()+".java",body)));
      DocTrees trees=DocTrees.instance(t);Map<DocKey,SourceNote> found=new HashMap<>();Set<DocKey> ambiguous=new HashSet<>();
      for(var u:t.parse())new TreePathScanner<Void,Void>(){
       public Void visitMethod(MethodTree m,Void x){
        TreePath p=getCurrentPath();var owners=new ArrayDeque<String>();
        for(TreePath q=p.getParentPath();q!=null&&q.getLeaf() instanceof ClassTree ct;q=q.getParentPath())owners.addFirst(ct.getSimpleName().toString());
        String pkg=u.getPackageName()==null?"":u.getPackageName()+".";
        if(!owner.getQualifiedName().contentEquals(pkg+String.join(".",owners)))return null;
        var key=new DocKey(m.getName().toString(),m.getParameters().stream().map(a->simpleType(a.getType().toString())).toList());
        var doc=trees.getDocCommentTree(p);
        String text=doc==null?"":doc.getFullBody().stream().map(Object::toString).collect(java.util.stream.Collectors.joining()).replaceAll("<[^>]{1,80}>","").replaceAll("\\s+"," ").strip();
        var note=new SourceNote(text.substring(0,Math.min(1600,text.length())),m.getParameters().stream().map(a->a.getName().toString()).toList());
        if(found.putIfAbsent(key,note)!=null)ambiguous.add(key);
        return null;
       }
      }.scan(u,null);
      ambiguous.forEach(found::remove);
      return found;
    }
   }catch(Exception ignored){return Map.of();}
 }
 // Only successfully attributed arguments influence the order; an incomplete
 // expression or a mismatch does not remove alternative overloads.
 static int overloadMatch(Types types,Trees trees,TreePath parent,ExecutableType fn){
   if(parent==null||!(parent.getLeaf() instanceof MethodInvocationTree call))return 0;
   var args=call.getArguments();var params=fn.getParameterTypes();int rank=0;
   for(int i=0;i<Math.min(args.size(),params.size());i++){
     var arg=trees.getTypeMirror(new TreePath(parent,args.get(i)));
     var param=params.get(i);
     if(arg==null||arg.getKind()==TypeKind.ERROR||arg.getKind()==TypeKind.NONE)continue;
     if(types.isSameType(arg,param))rank+=3;
     else if(types.isAssignable(arg,param))rank++;
     else rank-=3;
   }
   return rank;
 }
 static String simpleType(String s){return s.replaceAll("@[\\w.]+(?:\\([^)]*\\))?\\s*","").replaceAll("(?:[a-z_$][\\w$]*\\.)+","").replaceAll("\\s+","").replace("...","[]");}
 // Build-time immutable index for each actual JDK. No guessed class names and no unrelated filesystem scan.
 static void index(Path out)throws Exception{
  var compiler=ToolProvider.getSystemJavaCompiler();var known=new TreeSet<String>();
  try(var fm=compiler.getStandardFileManager(null,Locale.ROOT,StandardCharsets.UTF_8)){
   JavacTask t=(JavacTask)compiler.getTask(null,fm,d->{},List.of("--release",String.valueOf(Runtime.version().feature()),"--add-modules","ALL-SYSTEM","-proc:none"),null,List.of(new Source("Probe.java","class Probe{}")));
   for(Module m:ModuleLayer.boot().modules()){
    var loc=fm.getLocationForModule(StandardLocation.SYSTEM_MODULES,m.getName());if(loc==null)continue;
    for(var ex:m.getDescriptor().exports()){
     if(ex.isQualified())continue;String pkg=ex.source();known.add("P\t"+pkg);
     for(var c:fm.list(loc,pkg,Set.of(JavaFileObject.Kind.CLASS),false)){
      String binary=fm.inferBinaryName(loc,c);if(binary.contains("$")||binary.endsWith("package-info"))continue;
      TypeElement el=t.getElements().getTypeElement(binary);if(el!=null&&el.getModifiers().contains(Modifier.PUBLIC))known.add("T\t"+el.getQualifiedName());
     }
    }
   }
  }
  Files.write(out,known,StandardCharsets.UTF_8);
 }
 static List<String> indices(){
  try{Path here=Paths.get(JdkHints.class.getProtectionDomain().getCodeSource().getLocation().toURI());return Files.readAllLines((Files.isDirectory(here)?here:here.getParent()).resolve("jdk"+Runtime.version().feature()+"-symbols.tsv"));}catch(Exception absent){return List.of();}
 }
 static void packages(Set<Hint> hits,String pkg,String prefix){
  String begin=pkg.isEmpty()?"":pkg+".";
  for(Module m:ModuleLayer.boot().modules())for(var e:m.getDescriptor().exports()){
   if(e.isQualified()||!e.source().startsWith(begin)||e.source().length()<=begin.length())continue;
   String next=e.source().substring(begin.length()).split("\\.",2)[0];if(next.startsWith(prefix))hits.add(new Hint(next,begin+next,"package","",""));
  }
 }
 static SortedSet<Hint> analyze(String source,int offset,String op,String file,String[] siblings) throws Exception {
   if(source.length()>80000||offset<0||offset>source.length())throw new IllegalArgumentException();
   int start=offset;while(start>0&&Character.isJavaIdentifierPart(source.charAt(start-1)))start--;
   final String prefix=source.substring(start,offset);
   int end=offset;while(end<source.length()&&Character.isJavaIdentifierPart(source.charAt(end)))end++;
   TreeSet<Hint> hits=new TreeSet<>();
   Map<String,Map<DocKey,SourceNote>> docs=new HashMap<>();
   boolean rich=op.equals("detail")||op.equals("signature");
   JavaCompiler compiler=ToolProvider.getSystemJavaCompiler();
   try(StandardJavaFileManager fm=compiler.getStandardFileManager(null,Locale.ROOT,StandardCharsets.UTF_8)){
     fm.setLocationFromPaths(StandardLocation.CLASS_PATH,List.of()); fm.setLocationFromPaths(StandardLocation.SOURCE_PATH,List.of());
     boolean importing=source.substring(Math.max(source.lastIndexOf('\n',Math.max(0,start-1)),source.lastIndexOf(';',Math.max(0,start-1)))+1,start).stripLeading().startsWith("import ");
     if(importing){
       // Read names solely from the running JDK's system modules, respecting unqualified exported packages.
       String left=source.substring(0,start);int at=left.lastIndexOf("import ");String pkg=left.substring(at+7).trim().replaceFirst("\\.$","");
       boolean stat=pkg.startsWith("static ");String targetPkg=stat?pkg.substring(7).strip():pkg;
       if(!stat)packages(hits,targetPkg,prefix);
       if(targetPkg.isEmpty()||!targetPkg.matches("[\\p{javaJavaIdentifierPart}.]+"))return hits;
       JavacTask t=(JavacTask)compiler.getTask(null,fm,d->{},List.of("--release",String.valueOf(Runtime.version().feature()),"--add-modules","ALL-SYSTEM","-proc:none"),null,List.of(new Source("Probe.java","class Probe{}")));
       if(stat){
        var type=t.getElements().getTypeElement(targetPkg);if(type==null)return hits;
        for(var e:t.getElements().getAllMembers(type))if(e.getModifiers().containsAll(Set.of(Modifier.PUBLIC,Modifier.STATIC))&&e.getSimpleName().toString().startsWith(prefix))hits.add(new Hint(e.getSimpleName().toString(),e.toString(),e.getKind()==ElementKind.METHOD?"method":"field","",""));
        return hits;
       }
       for(Module m: ModuleLayer.boot().modules()){
         if(!m.getDescriptor().exports().stream().anyMatch(e->!e.isQualified()&&e.source().equals(pkg)))continue;
         var loc=fm.getLocationForModule(StandardLocation.SYSTEM_MODULES,m.getName());
         if(loc==null)continue;
         for(var c:fm.list(loc,pkg,Set.of(JavaFileObject.Kind.CLASS),false)){
           String full=fm.inferBinaryName(loc,c);String n=full.substring(pkg.length()+1);
           if(!n.contains("$")&&n.startsWith(prefix)&&!n.equals("package-info")){
             // Elements below filter public declarations; a package-private type is not an import suggestion.
             var el=t.getElements().getTypeElement(full); if(el!=null&&el.getModifiers().contains(Modifier.PUBLIC))hits.add(new Hint(n,full,"type","",""));
           }
         }
       }
       return hits;
     }
     boolean constructor=source.substring(0,start).matches("(?s).*\\bnew\\s+(?:[\\w$]+\\.)*");
     if(!constructor && (start==0||source.charAt(start-1)!='.')){
      if(prefix.length()>=2&&Character.isUpperCase(prefix.charAt(0)))for(String line:indices()){
       if(!line.startsWith("T\t"))continue;String full=line.substring(2),n=full.substring(full.lastIndexOf('.')+1);
       if(n.startsWith(prefix))hits.add(new Hint(n,full,"global-type","",""));
      }
      return hits;
     }
     String edited=constructor?source:source.substring(0,start)+MARK+(source.substring(end).stripLeading().startsWith("(")?"":"()")+source.substring(end);
     List<JavaFileObject> project=new ArrayList<>();project.add(new Source(file,edited));
     if(siblings.length>19)throw new IllegalArgumentException();
     for(String sibling:siblings)project.add(new Source(sibling,Files.readString(Path.of(sibling))));
     JavacTask task=(JavacTask)compiler.getTask(null,fm,d->{},List.of("--release",String.valueOf(Runtime.version().feature()),"--add-modules","ALL-SYSTEM","-proc:none","-implicit:none"),null,project);
     var units=task.parse();task.analyze(); Trees trees=Trees.instance(task);
     for(var unit:units)new TreePathScanner<Void,Void>(){
       public Void visitNewClass(NewClassTree m,Void ignore){
        if(constructor){
         long beg=trees.getSourcePositions().getStartPosition(unit,m.getIdentifier()),end=trees.getSourcePositions().getEndPosition(unit,m.getIdentifier());
         if(beg<=offset&&offset<=end){
          TreePath rp=new TreePath(getCurrentPath(),m.getIdentifier());var tm=trees.getTypeMirror(rp);
          if(tm instanceof DeclaredType dt&&dt.asElement() instanceof TypeElement type){
           var scope=trees.getScope(getCurrentPath());
           for(var e:type.getEnclosedElements())if(e instanceof ExecutableElement c&&c.getKind()==ElementKind.CONSTRUCTOR&&trees.isAccessible(scope,e,dt)){
            var note=rich?sourceDoc(compiler,c,docs):NO_SOURCE;
            var params=java.util.stream.IntStream.range(0,c.getParameters().size()).mapToObj(i->{
              var v=c.getParameters().get(i);return v.asType()+" "+(op.equals("signature")&&i<note.names().size()?note.names().get(i):v.getSimpleName());
            }).toList();String n=type.getSimpleName().toString();
            hits.add(new Hint(n,n+"("+String.join(", ",params)+")","constructor",note.doc(),String.join("|",params)));
           }
          }
         }
        }
        return super.visitNewClass(m,ignore);
       }
       public Void visitMemberSelect(MemberSelectTree m,Void ignore){
         if(m.getIdentifier().contentEquals(MARK)){
           TreePath rp=new TreePath(getCurrentPath(),m.getExpression());
           TypeMirror tm=trees.getTypeMirror(rp);
           var recv=trees.getElement(rp);
           if(tm instanceof DeclaredType dt && dt.getKind()!=TypeKind.ERROR && dt.asElement() instanceof TypeElement type){
             var scope=trees.getScope(getCurrentPath());var types=task.getTypes();
             for(Element e:task.getElements().getAllMembers(type)){
               String n=e.getSimpleName().toString();
               if(!n.startsWith(prefix)||!trees.isAccessible(scope,e,dt)||(recv instanceof TypeElement&&!e.getModifiers().contains(Modifier.STATIC)))continue;
               if(e instanceof TypeElement nested&&nested.getModifiers().contains(Modifier.PUBLIC)){hits.add(new Hint(n,nested.getQualifiedName().toString(),"type","",""));continue;}
               if(e.getKind()!=ElementKind.METHOD&&!e.getKind().isField())continue;
               TypeMirror sig=types.asMemberOf(dt,e);
               if(!op.equals("completion")&&!n.equals(prefix))continue;
               var note=rich?sourceDoc(compiler,e,docs):NO_SOURCE;
               var labels=e instanceof ExecutableElement fn&&sig instanceof ExecutableType et?java.util.stream.IntStream.range(0,fn.getParameters().size()).mapToObj(i->et.getParameterTypes().get(i)+" "+(i<note.names().size()?note.names().get(i):fn.getParameters().get(i).getSimpleName())).toList():List.<String>of();
               int rank=op.equals("signature")&&sig instanceof ExecutableType et?overloadMatch(types,trees,getCurrentPath().getParentPath(),et):0;
               hits.add(new Hint(n,n+" "+sig,e.getKind()==ElementKind.METHOD?"method":"field",note.doc(),String.join("|",labels),rank));
             }
           }
         }
         return super.visitMemberSelect(m,ignore);
       }
     }.scan(unit,null);
   }
   return hits;
 }

 // Supplemental advisories, not a general data-flow or control-flow analysis.
 // Use only attributed types and bounded literal expressions, and do not inspect
 // optional conditional arms unless the controlling boolean is statically known.
 static final class RuntimeAdvisories extends TreePathScanner<Void,Void> {
   private final Trees trees;
   private final CompilationUnitTree unit;
   private final int length;
   private final Types types;
   private int remaining;
   private boolean certifyUnboxing=true;
   private int divisorFoldNodes=4096;
   private final Set<Tree> reportedIntegralZeroOperations=Collections.newSetFromMap(new IdentityHashMap<>());

   RuntimeAdvisories(Trees trees,Types types,CompilationUnitTree unit,int length,int limit) {
     this.trees=trees;this.types=types;this.unit=unit;this.length=length;this.remaining=limit;
   }

   private static TreePath child(TreePath parent,Tree tree) {
     return tree==null?null:new TreePath(parent,tree);
   }

   private Boolean knownBoolean(TreePath path,int depth) {
     return knownBoolean(path,depth,false);
   }

   private Boolean knownBoolean(TreePath path,int depth,boolean safeQualifier) {
     if(path==null||depth<=0)return null;
     Tree tree=path.getLeaf();
     if(tree instanceof ParenthesizedTree par)
       return knownBoolean(child(path,par.getExpression()),depth-1,safeQualifier);
     if(tree instanceof LiteralTree literal&&literal.getValue() instanceof Boolean value)return value;
     if(tree.getKind()==Tree.Kind.IDENTIFIER||tree.getKind()==Tree.Kind.MEMBER_SELECT){
       if(!(trees.getElement(path) instanceof VariableElement variable)||!(variable.getConstantValue() instanceof Boolean value))return null;
       // An expression-qualified static constant can evaluate its primary first.
       if(safeQualifier&&tree instanceof MemberSelectTree member
           &&(!variable.getModifiers().contains(Modifier.STATIC)
               ||!(trees.getElement(child(path,member.getExpression())) instanceof TypeElement)))return null;
       return value;
     }
     if(tree instanceof UnaryTree unary&&tree.getKind()==Tree.Kind.LOGICAL_COMPLEMENT){
       Boolean operand=knownBoolean(child(path,unary.getExpression()),depth-1,safeQualifier);
       return operand==null?null:!operand;
     }
     if(tree instanceof BinaryTree binary&&(tree.getKind()==Tree.Kind.CONDITIONAL_AND||tree.getKind()==Tree.Kind.CONDITIONAL_OR)){
       Boolean left=knownBoolean(child(path,binary.getLeftOperand()),depth-1,safeQualifier);
       if(left==null)return null;
       if(tree.getKind()==Tree.Kind.CONDITIONAL_AND&&!left)return false;
       if(tree.getKind()==Tree.Kind.CONDITIONAL_OR&&left)return true;
       return knownBoolean(child(path,binary.getRightOperand()),depth-1,safeQualifier);
     }
     return null;
   }

   private Tree literalNull(TreePath path){
     while(path!=null){
       Tree tree=path.getLeaf();
       if(tree instanceof ParenthesizedTree par){
         path=child(path,par.getExpression());
       }else if(tree instanceof TypeCastTree cast){
         var type=trees.getTypeMirror(child(path,cast.getType()));
         if(type==null||!EnumSet.of(TypeKind.DECLARED,TypeKind.ARRAY,TypeKind.TYPEVAR,TypeKind.INTERSECTION).contains(type.getKind()))return null;
         path=child(path,cast.getExpression());
       }else return tree.getKind()==Tree.Kind.NULL_LITERAL?tree:null;
     }
     return null;
   }

   private TypeKind typeKind(TreePath path) {
     var type=path==null?null:trees.getTypeMirror(path);
     return type==null?TypeKind.NONE:type.getKind();
   }

   // Only prove a throw/monitor operand null through pure, selected reference
   // branches. In particular a numeric ternary can unbox a null before an
   // outer Object cast, which is not a null monitor/throw operand.
   private Tree terminalNullOperand(TreePath path,int depth) {
     if(path==null||depth<=0)return null;
     switch(typeKind(path)) {
       case NULL,DECLARED,ARRAY,TYPEVAR,INTERSECTION -> {}
       default -> {return null;}
     }
     var tree=path.getLeaf();
     if(tree instanceof ParenthesizedTree par)return terminalNullOperand(child(path,par.getExpression()),depth-1);
     if(tree instanceof TypeCastTree cast)return terminalNullOperand(child(path,cast.getExpression()),depth-1);
     if(tree instanceof ConditionalExpressionTree conditional) {
       Boolean test=knownBoolean(child(path,conditional.getCondition()),32,true);
       if(test==null)return null;
       return terminalNullOperand(child(path,test?conditional.getTrueExpression():conditional.getFalseExpression()),depth-1);
     }
     return tree.getKind()==Tree.Kind.NULL_LITERAL?tree:null;
   }

   private boolean integral(TreePath path) {
     return switch(typeKind(path)) {
       case BYTE,SHORT,CHAR,INT,LONG -> true;
       default -> false;
     };
   }

   private TypeKind primitiveOperand(TreePath path) {
     var type=path==null?null:trees.getTypeMirror(path);
     if(type==null)return TypeKind.NONE;
     if(type.getKind().isPrimitive())return type.getKind();
     if(type.getKind()==TypeKind.DECLARED)try {
       return types.unboxedType(type).getKind();
     } catch(IllegalArgumentException notAWrapper) { /* Attribution did not identify a wrapper. */ }
     return TypeKind.NONE;
   }

   private boolean integralOperand(TreePath path) {
     return switch(primitiveOperand(path)) {
       case BYTE,SHORT,CHAR,INT,LONG -> true;
       default -> false;
     };
   }

   // Called only from a context that performs this primitive conversion.
   // Reference equality, String concatenation and values of unknown aliases
   // must not become unboxing diagnostics.
   private Tree nullUnboxing(TreePath path,boolean condition) {
     if(!certifyUnboxing||typeKind(path)!=TypeKind.DECLARED)return null;
     if(condition?primitiveOperand(path)!=TypeKind.BOOLEAN:!integralOperand(path))return null;
     return literalNull(path);
   }

   private boolean reportNullUnboxing(TreePath path,boolean condition) {
     Tree literal=nullUnboxing(path,condition);
     if(literal==null)return false;
     warn(literal,"Known null value is unboxed.");
     return true;
   }

   private boolean readsPrimitiveWithoutCall(TreePath path) {
     if(integralLiteral(path,12)!=null)return true;
     while(path!=null&&path.getLeaf() instanceof ParenthesizedTree par)path=child(path,par.getExpression());
     return integral(path)&&path.getLeaf() instanceof IdentifierTree
         &&trees.getElement(path) instanceof VariableElement value
         &&(value.getKind()==ElementKind.LOCAL_VARIABLE||value.getKind()==ElementKind.PARAMETER);
   }

   // The old reachability hint may recognize a type constant referenced via
   // a value expression. Proving earlier evaluation safe for a new unboxing
   // advisory is stricter: never cross an evaluated qualifier or call.
   private Boolean safeBooleanChoice(TreePath path,int depth) {
     if(path==null||depth<=0)return null;
     Tree node=path.getLeaf();
     if(node instanceof ParenthesizedTree par)return safeBooleanChoice(child(path,par.getExpression()),depth-1);
     if(node instanceof LiteralTree||node instanceof IdentifierTree
         ||node instanceof MemberSelectTree member&&trees.getElement(child(path,member.getExpression())) instanceof TypeElement)
       return knownBoolean(path,depth);
     if(node instanceof UnaryTree unary&&node.getKind()==Tree.Kind.LOGICAL_COMPLEMENT) {
       Boolean value=safeBooleanChoice(child(path,unary.getExpression()),depth-1);
       return value==null?null:!value;
     }
     if(node instanceof BinaryTree binary&&(node.getKind()==Tree.Kind.CONDITIONAL_AND||node.getKind()==Tree.Kind.CONDITIONAL_OR)) {
       Boolean left=safeBooleanChoice(child(path,binary.getLeftOperand()),depth-1);
       if(left==null)return null;
       if(left!=(node.getKind()==Tree.Kind.CONDITIONAL_AND))return left;
       return safeBooleanChoice(child(path,binary.getRightOperand()),depth-1);
     }
     return null;
   }

   private boolean conditionStopsAtUnboxing(TreePath path,int depth) {
     if(path==null||depth<=0||!certifyUnboxing)return false;
     if(nullUnboxing(path,true)!=null)return true;
     Tree node=path.getLeaf();
     if(node instanceof ParenthesizedTree par)return conditionStopsAtUnboxing(child(path,par.getExpression()),depth-1);
     if(node instanceof UnaryTree unary&&node.getKind()==Tree.Kind.LOGICAL_COMPLEMENT)
       return conditionStopsAtUnboxing(child(path,unary.getExpression()),depth-1);
     if(node instanceof BinaryTree binary&&(node.getKind()==Tree.Kind.CONDITIONAL_AND||node.getKind()==Tree.Kind.CONDITIONAL_OR)) {
       TreePath left=child(path,binary.getLeftOperand());
       if(conditionStopsAtUnboxing(left,depth-1))return true;
       Boolean flag=safeBooleanChoice(left,depth-1);
       return flag!=null&&flag==(node.getKind()==Tree.Kind.CONDITIONAL_AND)
           &&conditionStopsAtUnboxing(child(path,binary.getRightOperand()),depth-1);
     }
     return false;
   }

   private boolean conditionStopsStatement(TreePath path) {
     Tree statement=path.getLeaf();
     if(statement instanceof IfTree branch)return conditionStopsAtUnboxing(child(path,branch.getCondition()),16);
     if(statement instanceof WhileLoopTree loop)return conditionStopsAtUnboxing(child(path,loop.getCondition()),16);
     if(statement instanceof ForLoopTree loop&&loop.getInitializer().isEmpty())
       return conditionStopsAtUnboxing(child(path,loop.getCondition()),16);
     return false;
   }

   private Void scanWithUnboxingGate(Tree tree,Void unused,boolean canProve) {
     boolean previous=certifyUnboxing;
     certifyUnboxing=previous&&canProve;
     try{return scan(tree,unused);}
     finally{certifyUnboxing=previous;}
   }

   private boolean scanBooleanOperand(ExpressionTree value,Void unused,boolean canProve) {
     int before=remaining;
     scanWithUnboxingGate(value,unused,canProve);
     return remaining!=before||canProve&&reportNullUnboxing(child(getCurrentPath(),value),true);
   }

   // Parentheses, signs and primitive integral casts only. No names or inferred
   // dataflow. Preserve Java's narrowing and int/long wraparound.
   private Long integralLiteral(TreePath path,int limit) {
     if(limit<=0||!integral(path))return null;
     Tree tree=path.getLeaf();
     if(tree instanceof LiteralTree literal) {
       Object value=literal.getValue();
       if(value instanceof Character c)return (long)c.charValue();
       if(value instanceof Number n)return n.longValue();
     }
     if(tree instanceof ParenthesizedTree par)
       return integralLiteral(child(path,par.getExpression()),limit-1);
     if(tree instanceof UnaryTree unary&&(tree.getKind()==Tree.Kind.UNARY_PLUS||tree.getKind()==Tree.Kind.UNARY_MINUS)) {
       Long value=integralLiteral(child(path,unary.getExpression()),limit-1);
       if(value==null||tree.getKind()==Tree.Kind.UNARY_PLUS)return value;
       if(typeKind(path)==TypeKind.LONG)return -value.longValue();
       int negated=-value.intValue();
       return (long)negated;
     }
     if(tree instanceof TypeCastTree cast) {
       Long value=integralLiteral(child(path,cast.getExpression()),limit-1);
       if(value==null)return null;
       return switch(typeKind(path)) {
         case BYTE -> (long)(byte)value.longValue();
         case SHORT -> (long)(short)value.longValue();
         case CHAR -> (long)(char)value.longValue();
         case INT -> (long)value.intValue();
         case LONG -> value;
         default -> null;
       };
     }
     return null;
   }

   private static Long intoIntegralWidth(long value,TypeKind type) {
     return switch(type) {
       case BYTE -> (long)(byte)value;
       case SHORT -> (long)(short)value;
       case CHAR -> (long)(char)value;
       case INT -> (long)(int)value;
       case LONG -> value;
       default -> null;
     };
   }

   // A narrow fold for divisor proofs only. Every evaluated operand must be
   // pure and integral. Do not algebraically drop a call, unboxing, or a
   // failing subexpression. Bound work per proof and per source snapshot.
   private Long foldIntegralDivisor(TreePath path,int depth,int[] proofNodes) {
     if(path==null||depth<=0||proofNodes[0]<=0||divisorFoldNodes<=0||!integral(path))return null;
     proofNodes[0]--;divisorFoldNodes--;
     Tree tree=path.getLeaf();
     TypeKind width=typeKind(path);
     if(tree instanceof LiteralTree)return integralLiteral(path,1);
     if(tree instanceof ParenthesizedTree par)
       return foldIntegralDivisor(child(path,par.getExpression()),depth-1,proofNodes);
     if(tree instanceof TypeCastTree cast) {
       Long operand=foldIntegralDivisor(child(path,cast.getExpression()),depth-1,proofNodes);
       return operand==null?null:intoIntegralWidth(operand,width);
     }
     if(tree instanceof IdentifierTree||tree instanceof MemberSelectTree) {
       if(!(trees.getElement(path) instanceof VariableElement variable))return null;
       // A qualifying expression can be evaluated even for a static constant.
       if(tree instanceof MemberSelectTree member
           &&(!variable.getModifiers().contains(Modifier.STATIC)
               ||!(trees.getElement(child(path,member.getExpression())) instanceof TypeElement)))return null;
       Object value=variable.getConstantValue();
       if(value instanceof Number n)return intoIntegralWidth(n.longValue(),width);
       if(value instanceof Character c)return intoIntegralWidth(c.charValue(),width);
       return null;
     }
     if(tree instanceof UnaryTree unary) {
       Long operand=foldIntegralDivisor(child(path,unary.getExpression()),depth-1,proofNodes);
       if(operand==null)return null;
       return switch(tree.getKind()) {
         case UNARY_PLUS -> intoIntegralWidth(operand,width);
         case UNARY_MINUS -> intoIntegralWidth(-operand,width);
         case BITWISE_COMPLEMENT -> intoIntegralWidth(~operand,width);
         default -> null;
       };
     }
     if(!(tree instanceof BinaryTree binary)||(width!=TypeKind.INT&&width!=TypeKind.LONG))return null;
     Long left=foldIntegralDivisor(child(path,binary.getLeftOperand()),depth-1,proofNodes);
     if(left==null)return null;
     Long right=foldIntegralDivisor(child(path,binary.getRightOperand()),depth-1,proofNodes);
     if(right==null)return null;
     long a=left,b=right;
     boolean wide=width==TypeKind.LONG;
     return switch(tree.getKind()) {
       case PLUS -> intoIntegralWidth(a+b,width);
       case MINUS -> intoIntegralWidth(a-b,width);
       case MULTIPLY -> intoIntegralWidth(a*b,width);
       case DIVIDE -> b==0?null:intoIntegralWidth(a/b,width);
       case REMAINDER -> b==0?null:intoIntegralWidth(a%b,width);
       case AND -> intoIntegralWidth(a&b,width);
       case OR -> intoIntegralWidth(a|b,width);
       case XOR -> intoIntegralWidth(a^b,width);
       case LEFT_SHIFT -> wide?a<<(int)b:(long)((int)a<<(int)b);
       case RIGHT_SHIFT -> wide?a>>(int)b:(long)((int)a>>(int)b);
       case UNSIGNED_RIGHT_SHIFT -> wide?a>>>(int)b:(long)((int)a>>>(int)b);
       default -> null;
     };
   }

   private void checkZeroDivisor(ExpressionTree left,ExpressionTree right,boolean remainder) {
     TreePath path=getCurrentPath();
     // Compound assignment has the LHS result type even when its arithmetic
     // promotes to double (e.g. int n; n /= 0.0). Check both operands instead.
     if(!integral(child(path,left)))return;
     TreePath divisor=child(path,right);
     Long value=integralLiteral(divisor,12);
     if(value==null)value=foldIntegralDivisor(divisor,16,new int[]{96});
     if(Long.valueOf(0).equals(value)) {
       int before=remaining;
       warn(right,remainder?"Integer remainder by zero.":"Integer division by zero.");
       if(remaining<before)reportedIntegralZeroOperations.add(path.getLeaf());
     }
   }

   private Long freshArrayLength(TreePath path) {
     while(path!=null&&path.getLeaf() instanceof ParenthesizedTree par)
       path=child(path,par.getExpression());
     if(path==null||typeKind(path)!=TypeKind.ARRAY||!(path.getLeaf() instanceof NewArrayTree array))return null;
     if(array.getInitializers()!=null)return (long)array.getInitializers().size();
     Long first=null;
     // A later dimension can prevent any allocation. Require every supplied one
     // to be a nonnegative literal; the outermost dimension is the indexed size.
     for(var dimension:array.getDimensions()) {
       Long value=integralLiteral(child(path,dimension),12);
       if(value==null||value<0)return null;
       if(first==null)first=value;
     }
     return first;
   }

   private void warn(Tree literal,String message){
     if(remaining<=0||literal==null)return;
     SourcePositions positions=trees.getSourcePositions();
     long start=positions.getStartPosition(unit,literal),end=positions.getEndPosition(unit,literal);
     if(start>=0&&start<end&&end<=length){
       System.out.println("2\t"+start+"\t"+end+"\t"+message);
       remaining--;
     }
   }

   private boolean returnsOrThrows(TreePath path,int depth){
     if(path==null||depth<=0)return false;
     Tree tree=path.getLeaf();
     if(tree.getKind()==Tree.Kind.RETURN||tree.getKind()==Tree.Kind.THROW)return true;
     if(tree instanceof SynchronizedTree sync) {
       TreePath lock=child(path,sync.getExpression());
       return terminalNullOperand(lock,12)!=null||lockOperandStopsAtUnboxing(lock,12)
           ||provenLockArithmeticFailure(lock,12);
     }
     if(tree instanceof BlockTree block){
       for(var stmt:block.getStatements()){
         if(returnsOrThrows(child(path,stmt),depth-1))return true;
         if(directTransfer(stmt))return false;
       }
     }
     if(tree instanceof IfTree branch){
       Boolean test=knownBoolean(child(path,branch.getCondition()),32);
       if(test!=null)return returnsOrThrows(child(path,test?branch.getThenStatement():branch.getElseStatement()),depth-1);
       return returnsOrThrows(child(path,branch.getThenStatement()),depth-1)
           &&returnsOrThrows(child(path,branch.getElseStatement()),depth-1);
     }
     return false;
   }

   private static boolean directTransfer(Tree tree){
     return tree.getKind()==Tree.Kind.BREAK||tree.getKind()==Tree.Kind.CONTINUE||tree.getKind()==Tree.Kind.YIELD;
   }

   @Override public Void scan(Tree tree,Void unused){
     return remaining>0?super.scan(tree,unused):null;
   }

   @Override public Void visitMethodInvocation(MethodInvocationTree node,Void unused){
     if(node.getMethodSelect() instanceof MemberSelectTree member){
       TreePath selector=child(getCurrentPath(),member);
       Tree literal=literalNull(child(selector,member.getExpression()));
       if(literal!=null){
         Element resolved=trees.getElement(selector);
         if(resolved!=null&&resolved.getKind()==ElementKind.METHOD&&!resolved.getModifiers().contains(Modifier.STATIC))
           warn(literal,"Known null receiver is used for an instance method.");
       }
     }
     return super.visitMethodInvocation(node,unused);
   }

   @Override public Void visitMemberSelect(MemberSelectTree node,Void unused){
     TreePath path=getCurrentPath(),receiver=child(path,node.getExpression());
     Tree literal=literalNull(receiver);
     if(literal!=null){
       Element resolved=trees.getElement(path);
       var type=trees.getTypeMirror(receiver);
       if(type!=null&&type.getKind()==TypeKind.ARRAY&&node.getIdentifier().contentEquals("length"))
         warn(literal,"Known null array is used to read its length.");
       else if(resolved!=null&&resolved.getKind()==ElementKind.FIELD&&!resolved.getModifiers().contains(Modifier.STATIC))
         warn(literal,"Known null receiver is used for an instance field.");
     }
     return super.visitMemberSelect(node,unused);
   }

   private void checkArrayAccess(TreePath path,ArrayAccessTree node) {
     TreePath receiver=child(path,node.getExpression());
     Tree literal=literalNull(receiver);
     if(literal!=null){
       var type=trees.getTypeMirror(receiver);
       if(type!=null&&type.getKind()==TypeKind.ARRAY)warn(literal,"Known null array is indexed.");
     }else{
       Long index=integralLiteral(child(path,node.getIndex()),12),size=freshArrayLength(receiver);
       if(index!=null&&size!=null&&(index<0||index>=size))
         warn(node.getIndex(),"Array index "+index+" is outside the length "+size+" of this new array.");
     }
   }

   // For these eager expression operands only, do not add a later advisory after
   // an earlier one. This is conservative, not general exception/data-flow analysis.
   private boolean earlierAdvisory(Tree expression,Void unused) {
     int before=remaining;
     scan(expression,unused);
     return remaining!=before;
   }

   @Override public Void visitArrayAccess(ArrayAccessTree node,Void unused){
     if(earlierAdvisory(node.getExpression(),unused)||earlierAdvisory(node.getIndex(),unused))return null;
     TreePath path=getCurrentPath(),variable=path,parent=path.getParentPath();
     // Parentheses around a simple assignment's array variable do not change when it is checked.
     while(parent!=null&&parent.getLeaf() instanceof ParenthesizedTree wrapped&&wrapped.getExpression()==variable.getLeaf()) {
       variable=parent;
       parent=parent.getParentPath();
     }
     // A plain array assignment tests this access only after evaluating the RHS;
     // compound assignment instead reads the element before its RHS.
     if(parent==null||!(parent.getLeaf() instanceof AssignmentTree simple)||simple.getVariable()!=variable.getLeaf())
       checkArrayAccess(path,node);
     return null;
   }

   @Override public Void visitAssignment(AssignmentTree node,Void unused) {
     TreePath target=child(getCurrentPath(),node.getVariable());
     while(target.getLeaf() instanceof ParenthesizedTree wrapped)
       target=child(target,wrapped.getExpression());
     if(target.getLeaf() instanceof ArrayAccessTree array) {
       if(!earlierAdvisory(node.getVariable(),unused)&&!earlierAdvisory(node.getExpression(),unused))
         checkArrayAccess(target,array);
       return null;
     }
     return super.visitAssignment(node,unused);
   }

   @Override public Void visitNewArray(NewArrayTree node,Void unused) {
     ExpressionTree negative=null;
     boolean known=typeKind(getCurrentPath())==TypeKind.ARRAY;
     for(var dimension:node.getDimensions()) {
       if(earlierAdvisory(dimension,unused))return null;
       Long value=integralLiteral(child(getCurrentPath(),dimension),12);
       if(value==null)known=false;
       else if(value<0&&negative==null)negative=dimension;
     }
     if(known&&negative!=null)warn(negative,"Negative array length in this allocation.");
     else if(node.getInitializers()!=null)
       for(var item:node.getInitializers())if(earlierAdvisory(item,unused))break;
     return null;
   }

   @Override public Void visitCompoundAssignment(CompoundAssignmentTree node,Void unused) {
     if(node.getKind()==Tree.Kind.DIVIDE_ASSIGNMENT||node.getKind()==Tree.Kind.REMAINDER_ASSIGNMENT) {
       if(!earlierAdvisory(node.getVariable(),unused)&&!earlierAdvisory(node.getExpression(),unused))
         checkZeroDivisor(node.getVariable(),node.getExpression(),node.getKind()==Tree.Kind.REMAINDER_ASSIGNMENT);
       return null;
     }
     return super.visitCompoundAssignment(node,unused);
   }

   @Override public Void visitBlock(BlockTree node,Void unused){
     for(var statement:node.getStatements()){
       scan(statement,unused);
       TreePath statementPath=child(getCurrentPath(),statement);
       if(remaining<=0||directTransfer(statement)||conditionStopsStatement(statementPath)||returnsOrThrows(statementPath,32))break;
     }
     return null;
   }

   @Override public Void visitIf(IfTree node,Void unused){
     if(scanBooleanOperand(node.getCondition(),unused,true))return null;
     TreePath condition=child(getCurrentPath(),node.getCondition());
     Boolean test=knownBoolean(condition,32);
     if(test!=null)scanWithUnboxingGate(test?node.getThenStatement():node.getElseStatement(),unused,
                                      safeBooleanChoice(condition,16)!=null);
     return null;
   }

   @Override public Void visitConditionalExpression(ConditionalExpressionTree node,Void unused){
     if(scanBooleanOperand(node.getCondition(),unused,true))return null;
     TreePath condition=child(getCurrentPath(),node.getCondition());
     Boolean test=knownBoolean(condition,32,true);
     if(test!=null)scanWithUnboxingGate(test?node.getTrueExpression():node.getFalseExpression(),unused,
                                      safeBooleanChoice(condition,16)!=null);
     return null;
   }

   @Override public Void visitUnary(UnaryTree node,Void unused){
     if(node.getKind()!=Tree.Kind.LOGICAL_COMPLEMENT)return super.visitUnary(node,unused);
     scanBooleanOperand(node.getExpression(),unused,true);
     return null;
   }

   private boolean integerArithmetic(TreePath binary,TreePath left,TreePath right) {
     return switch(binary.getLeaf().getKind()) {
       case PLUS,MINUS,MULTIPLY,DIVIDE,REMAINDER -> integral(binary)&&integralOperand(left)&&integralOperand(right);
       default -> false;
     };
   }

   @Override public Void visitBinary(BinaryTree node,Void unused){
     TreePath parent=getCurrentPath(),leftPath=child(parent,node.getLeftOperand()),rightPath=child(parent,node.getRightOperand());
     if(integerArithmetic(parent,leftPath,rightPath)) {
       if(earlierAdvisory(node.getLeftOperand(),unused)||reportNullUnboxing(leftPath,false))return null;
       boolean safePrior=readsPrimitiveWithoutCall(leftPath);
       int before=remaining;
       scanWithUnboxingGate(node.getRightOperand(),unused,safePrior);
       if(remaining!=before||safePrior&&reportNullUnboxing(rightPath,false))return null;
       if(node.getKind()==Tree.Kind.DIVIDE||node.getKind()==Tree.Kind.REMAINDER)
         checkZeroDivisor(node.getLeftOperand(),node.getRightOperand(),node.getKind()==Tree.Kind.REMAINDER);
       return null;
     }
     if(node.getKind()==Tree.Kind.DIVIDE||node.getKind()==Tree.Kind.REMAINDER) {
       if(!earlierAdvisory(node.getLeftOperand(),unused)&&!earlierAdvisory(node.getRightOperand(),unused))
         checkZeroDivisor(node.getLeftOperand(),node.getRightOperand(),node.getKind()==Tree.Kind.REMAINDER);
       return null;
     }
     if(node.getKind()!=Tree.Kind.CONDITIONAL_AND&&node.getKind()!=Tree.Kind.CONDITIONAL_OR)
       return super.visitBinary(node,unused);
     if(scanBooleanOperand(node.getLeftOperand(),unused,true))return null;
     Boolean left=knownBoolean(leftPath,32);
     if(left!=null&&left==(node.getKind()==Tree.Kind.CONDITIONAL_AND))
       scanBooleanOperand(node.getRightOperand(),unused,safeBooleanChoice(leftPath,16)!=null);
     return null;
   }

   // Only a structurally certified failure while evaluating the lock can
   // stop the block and its following statements, not an arbitrary advisory.
   private boolean lockOperandStopsAtUnboxing(TreePath path,int depth) {
     if(path==null||depth<=0||!certifyUnboxing)return false;
     Tree tree=path.getLeaf();
     if(tree instanceof ParenthesizedTree par)return lockOperandStopsAtUnboxing(child(path,par.getExpression()),depth-1);
     if(tree instanceof TypeCastTree cast)return lockOperandStopsAtUnboxing(child(path,cast.getExpression()),depth-1);
     if(tree instanceof ConditionalExpressionTree branch) {
       TreePath condition=child(path,branch.getCondition());
       if(conditionStopsAtUnboxing(condition,depth-1))return true;
       Boolean selected=safeBooleanChoice(condition,depth-1);
       return selected!=null&&lockOperandStopsAtUnboxing(
           child(path,selected?branch.getTrueExpression():branch.getFalseExpression()),depth-1);
     }
     if(tree instanceof BinaryTree binary) {
       TreePath left=child(path,binary.getLeftOperand()),right=child(path,binary.getRightOperand());
       if(integerArithmetic(path,left,right)) {
         if(nullUnboxing(left,false)!=null||lockOperandStopsAtUnboxing(left,depth-1))return true;
         return readsPrimitiveWithoutCall(left)
             &&(nullUnboxing(right,false)!=null||lockOperandStopsAtUnboxing(right,depth-1));
       }
     }
     // A bare boxed-null reference is a value until conversion. Only these
     // already-typed Boolean operators require conversion by themselves.
     return (tree.getKind()==Tree.Kind.CONDITIONAL_AND||tree.getKind()==Tree.Kind.CONDITIONAL_OR
         ||tree.getKind()==Tree.Kind.LOGICAL_COMPLEMENT)&&conditionStopsAtUnboxing(path,depth-1);
   }

   // Reuse an already emitted, attributed integral zero warning. Rewalk only
   // certainly evaluated lock shapes; do not infer execution of an unknown
   // branch, a call target, or an arbitrary nested expression.
   private boolean provenLockArithmeticFailure(TreePath path,int depth) {
     if(path==null||depth<=0||reportedIntegralZeroOperations.isEmpty())return false;
     Tree expression=path.getLeaf();
     if(reportedIntegralZeroOperations.contains(expression))return true;
     if(expression instanceof ParenthesizedTree par)
       return provenLockArithmeticFailure(child(path,par.getExpression()),depth-1);
     if(expression instanceof TypeCastTree cast)
       return provenLockArithmeticFailure(child(path,cast.getExpression()),depth-1);
     if(expression instanceof ConditionalExpressionTree branch) {
       Boolean choice=safeBooleanChoice(child(path,branch.getCondition()),depth-1);
       return choice!=null&&provenLockArithmeticFailure(
           child(path,choice?branch.getTrueExpression():branch.getFalseExpression()),depth-1);
     }
     if(expression instanceof BinaryTree binary) {
       TreePath left=child(path,binary.getLeftOperand()),right=child(path,binary.getRightOperand());
       return integerArithmetic(path,left,right)
           &&(provenLockArithmeticFailure(left,depth-1)||provenLockArithmeticFailure(right,depth-1));
     }
     return false;
   }

   // Certify only these direct lock expressions. An advisory in a nested
   // method body does not imply that evaluating the enclosing lock must fail.
   private boolean monitorCannotEnter(TreePath path,int depth) {
     if(path==null||depth<=0)return false;
     if(literalNull(path)!=null)return true;
     Tree expression=path.getLeaf();
     if(expression instanceof ParenthesizedTree par)return monitorCannotEnter(child(path,par.getExpression()),depth-1);
     if(expression instanceof TypeCastTree cast)return monitorCannotEnter(child(path,cast.getExpression()),depth-1);
     if(expression instanceof ArrayAccessTree array) {
       TreePath receiver=child(path,array.getExpression());
       if(monitorCannotEnter(receiver,depth-1))return true;
       Long size=freshArrayLength(receiver),index=integralLiteral(child(path,array.getIndex()),12);
       return size!=null&&index!=null&&(index<0||index>=size);
     }
     if(expression instanceof NewArrayTree array) {
       boolean negative=false;
       for(var dimension:array.getDimensions()) {
         Long length=integralLiteral(child(path,dimension),12);
         if(length==null)return false;
         if(length<0)negative=true;
       }
       return negative;
     }
     if(expression instanceof MemberSelectTree member) {
       TreePath receiver=child(path,member.getExpression());
       if(literalNull(receiver)==null)return false;
       if(typeKind(receiver)==TypeKind.ARRAY&&member.getIdentifier().contentEquals("length"))return true;
       Element field=trees.getElement(path);
       return field!=null&&field.getKind()==ElementKind.FIELD&&!field.getModifiers().contains(Modifier.STATIC);
     }
     if(expression instanceof MethodInvocationTree call&&call.getMethodSelect() instanceof MemberSelectTree member) {
       TreePath selector=child(path,member);
       Element method=trees.getElement(selector);
       return method!=null&&method.getKind()==ElementKind.METHOD&&!method.getModifiers().contains(Modifier.STATIC)
           &&literalNull(child(selector,member.getExpression()))!=null;
     }
     if(expression instanceof BinaryTree binary&&(expression.getKind()==Tree.Kind.DIVIDE||expression.getKind()==Tree.Kind.REMAINDER))
       return integral(child(path,binary.getLeftOperand()))
           &&Long.valueOf(0).equals(integralLiteral(child(path,binary.getRightOperand()),12));
     return false;
   }

   @Override public Void visitSynchronized(SynchronizedTree node,Void unused) {
     scan(node.getExpression(),unused);
     TreePath lock=child(getCurrentPath(),node.getExpression());
     if(terminalNullOperand(lock,12)==null&&!lockOperandStopsAtUnboxing(lock,12)
         &&!provenLockArithmeticFailure(lock,12)&&!monitorCannotEnter(lock,12))
       scan(node.getBlock(),unused);
     return null;
   }

   @Override public Void visitWhileLoop(WhileLoopTree node,Void unused){
     if(scanBooleanOperand(node.getCondition(),unused,true))return null;
     TreePath condition=child(getCurrentPath(),node.getCondition());
     if(Boolean.TRUE.equals(knownBoolean(condition,32)))scanWithUnboxingGate(node.getStatement(),unused,
                                                                          safeBooleanChoice(condition,16)!=null);
     return null;
   }

   @Override public Void visitForLoop(ForLoopTree node,Void unused){
     scan(node.getInitializer(),unused);
     TreePath condition=child(getCurrentPath(),node.getCondition());
     if(scanBooleanOperand(node.getCondition(),unused,node.getInitializer().isEmpty()))return null;
     if(condition==null||Boolean.TRUE.equals(knownBoolean(condition,32)))scanWithUnboxingGate(node.getStatement(),unused,
         condition==null||safeBooleanChoice(condition,16)!=null);
     return null; // Updates may not run after the body.
   }

   @Override public Void visitEnhancedForLoop(EnhancedForLoopTree node,Void unused){
     return scan(node.getExpression(),unused); // Empty iteration does not evaluate the body.
   }

   @Override public Void visitDoWhileLoop(DoWhileLoopTree node,Void unused){
     return scan(node.getStatement(),unused); // The test itself may not run after the body.
   }

   @Override public Void visitSwitch(SwitchTree node,Void unused){return scan(node.getExpression(),unused);}
   @Override public Void visitSwitchExpression(SwitchExpressionTree node,Void unused){return scan(node.getExpression(),unused);}
   @Override public Void visitAssert(AssertTree node,Void unused){return null;}
   @Override public Void visitLambdaExpression(LambdaExpressionTree node,Void unused){return null;}
   @Override public Void visitCatch(CatchTree node,Void unused){return null;}
 }


 // These checks only enter a method's definitely evaluated, side-effect-free
 // prefix, not a reference's target body or a call's operands. They share the
 // existing warning limit without feeding the eager-expression advisory pass.
 static final class DirectNullAdvisories extends TreePathScanner<Void,Void> {
   private final RuntimeAdvisories output;
   private final Types types;

   DirectNullAdvisories(RuntimeAdvisories output,Types types) {
     this.output=output;this.types=types;
   }

   private static TreePath child(TreePath path,Tree tree) {
     return RuntimeAdvisories.child(path,tree);
   }

   private static TreePath unparen(TreePath path) {
     while(path!=null&&path.getLeaf() instanceof ParenthesizedTree par)path=child(path,par.getExpression());
     return path;
   }

   private Boolean literalBoolean(TreePath path,int depth) {
     path=unparen(path);
     if(path==null||depth<=0)return null;
     if(path.getLeaf() instanceof LiteralTree literal&&literal.getValue() instanceof Boolean flag)return flag;
     if(path.getLeaf() instanceof UnaryTree unary&&unary.getKind()==Tree.Kind.LOGICAL_COMPLEMENT) {
       Boolean operand=literalBoolean(child(path,unary.getExpression()),depth-1);
       return operand==null?null:!operand;
     }
     return null;
   }

   private void checkValue(TreePath path,TypeMirror target) {
     path=unparen(path);
     if(path==null)return;
     if(path.getLeaf() instanceof MemberReferenceTree reference) {
       if(reference.getMode()==MemberReferenceTree.ReferenceMode.INVOKE
           &&output.trees.getElement(path) instanceof ExecutableElement method
           &&method.getKind()==ElementKind.METHOD&&!method.getModifiers().contains(Modifier.STATIC))
         output.warn(output.literalNull(child(path,reference.getQualifierExpression())),
                     "Known null receiver is bound to an instance method reference.");
       return;
     }
     if(target==null||!target.getKind().isPrimitive())return;
     Tree literal=output.literalNull(path);
     TypeMirror source=output.trees.getTypeMirror(path);
     if(literal==null||source==null||source.getKind()!=TypeKind.DECLARED)return;
     try {
       if(types.unboxedType(source).getKind().isPrimitive())
         output.warn(literal,"Known null value is unboxed.");
     } catch(IllegalArgumentException notAWrapper) { /* Not a Java boxing conversion. */ }
   }

   private boolean walk(TreePath path,TypeMirror returned,int depth) {
     if(path==null)return true;
     if(depth<=0||output.remaining<=0)return false;
     Tree node=path.getLeaf();
     if(node instanceof BlockTree block) {
       for(var statement:block.getStatements())
         if(!walk(child(path,statement),returned,depth-1))return false;
       return true;
     }
     if(node instanceof ThrowTree throwing) {
       output.warn(output.terminalNullOperand(child(path,throwing.getExpression()),12),
                   "Throwing a known null value throws NullPointerException.");
       return false;
     }
     if(node instanceof SynchronizedTree sync) {
       output.warn(output.terminalNullOperand(child(path,sync.getExpression()),12),
                   "A known null monitor throws NullPointerException before the synchronized block.");
       return false;
     }
     if(node instanceof ReturnTree ret) {
       checkValue(child(path,ret.getExpression()),returned);
       return false;
     }
     if(node instanceof VariableTree local&&output.trees.getElement(path) instanceof VariableElement variable
         &&variable.getKind()==ElementKind.LOCAL_VARIABLE) {
       TreePath value=unparen(child(path,local.getInitializer()));
       checkValue(value,variable.asType());
       // A raw primitive/String/null literal has no user evaluation. Do not
       // advance past boxing, an allocation, an invocation, or a conversion.
       return value==null||value.getLeaf() instanceof LiteralTree literal
           &&(variable.asType().getKind().isPrimitive()||literal.getValue()==null
              ||literal.getValue() instanceof String);
     }
     if(node instanceof IfTree branch) {
       TreePath test=child(path,branch.getCondition());
       // The eager condition walk reports a proven Boolean unboxing once.
       Boolean flag=literalBoolean(test,16);
       return flag!=null&&walk(child(path,flag?branch.getThenStatement():branch.getElseStatement()),returned,depth-1);
     }
     if(node instanceof ExpressionStatementTree statement
         &&statement.getExpression() instanceof AssignmentTree assignment
         &&assignment.getVariable() instanceof IdentifierTree) {
       TreePath operation=child(path,assignment);
       if(output.trees.getElement(child(operation,assignment.getVariable())) instanceof VariableElement variable
           &&(variable.getKind()==ElementKind.LOCAL_VARIABLE||variable.getKind()==ElementKind.PARAMETER))
         checkValue(child(operation,assignment.getExpression()),variable.asType());
     }
     return node.getKind()==Tree.Kind.EMPTY_STATEMENT;
   }

   @Override public Void scan(Tree tree,Void unused) {
     return output.remaining>0?super.scan(tree,unused):null;
   }

   @Override public Void visitMethod(MethodTree node,Void unused) {
     TreePath path=getCurrentPath();
     if(output.trees.getElement(path) instanceof ExecutableElement method&&method.getKind()==ElementKind.METHOD)
       walk(child(path,node.getBody()),method.getReturnType(),32);
     return null;
   }
 }


 // Report the selected source only, using compiler UTF-16 positions. This
 // analyzes trees and types; it never generates, loads or executes student classes.
 static void staticDiagnostics(String text,String file,String[] siblings)throws Exception{
   if(text.length()>80000||siblings.length>19)throw new IllegalArgumentException();
   JavaCompiler compiler=ToolProvider.getSystemJavaCompiler();
   var input=new Source(file,text);
   var docs=new ArrayList<JavaFileObject>();docs.add(input);
   for(String sibling:siblings)docs.add(new Source(sibling,Files.readString(Path.of(sibling))));
   var diagnostics=new DiagnosticCollector<JavaFileObject>();
   try(var fm=compiler.getStandardFileManager(diagnostics,Locale.ROOT,StandardCharsets.UTF_8)){
     fm.setLocationFromPaths(StandardLocation.CLASS_PATH,List.of());
     fm.setLocationFromPaths(StandardLocation.SOURCE_PATH,List.of());
     var task=(JavacTask)compiler.getTask(new StringWriter(),fm,diagnostics,List.of(
       "--release",String.valueOf(Runtime.version().feature()),"-proc:none","-implicit:none",
       "-Xmaxerrs","120","-Xmaxwarns","120"),null,docs);
     var units=task.parse();task.analyze();
     int count=0;
     for(var d:diagnostics.getDiagnostics()){
       if(d.getSource()==null||!input.toUri().equals(d.getSource().toUri()))continue;
       int severity=switch(d.getKind()){
         case ERROR -> 1;
         case WARNING,MANDATORY_WARNING -> 2;
         case NOTE -> 3;
         default -> 0;
       };
       long start=d.getStartPosition(),end=d.getEndPosition();
       if(start<0)start=d.getPosition();
       if(end<start)end=start;
       if(severity==0||start<0||end>text.length())continue;
       String message=d.getMessage(Locale.ROOT).replaceAll("\\s+"," ").strip();
       if(message.isEmpty())continue;
       System.out.println(severity+"\t"+start+"\t"+end+"\t"+message.substring(0,Math.min(600,message.length())));
       if(++count>=120)break;
     }
     // Leave partially attributed (or compiler-unreachable) code to javac.
     if(count<120&&diagnostics.getDiagnostics().stream().noneMatch(row->row.getKind()==Diagnostic.Kind.ERROR)){
       Trees trees=Trees.instance(task);
       for(var unit:units)if(unit.getSourceFile()!=null&&input.toUri().equals(unit.getSourceFile().toUri())) {
         var advisories=new RuntimeAdvisories(trees,task.getTypes(),unit,text.length(),Math.min(32,120-count));
         advisories.scan(unit,null);
         new DirectNullAdvisories(advisories,task.getTypes()).scan(unit,null);
       }
     }
   }
 }


 // Experimental local worker protocol. One process belongs to a single lease
 // and working directory; each request still creates a fresh compiler context.
 static final int INTERACTIVE_MAGIC=0x53434a31, REQUEST_MAX=330_000, REPLY_MAX=1_000_000;
 static String frameString(DataInputStream in,int max)throws Exception{
   int n=in.readInt();
   if(n<0||n>max||n>in.available())throw new IOException("invalid field length");
   return StandardCharsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(in.readNBytes(n))).toString();
 }
 static String sourceName(DataInputStream in)throws Exception{
   String name=frameString(in,880);
   if(name.length()>220||!name.endsWith(".java"))throw new IOException("invalid source name");
   for(String part:name.split("/",-1))
     if(part.equals(".")||part.equals("..")||!part.matches("[\\p{L}\\p{N}_.$-]+"))
       throw new IOException("invalid source path");
   return name;
 }
 static String hintLine(Hint h) {
   return h.name()+"\t"+h.kind()+"\t"+h.signature()+"\t"+h.doc().replace("\t"," ").replace("\n"," ")+"\t"+h.params();
 }
 static void serveInteractive()throws Exception{
   var wire=new DataInputStream(new BufferedInputStream(System.in));
   var output=new DataOutputStream(new BufferedOutputStream(System.out));
   var modes=List.of("completion","detail","signature");
   for(int expected=1;expected<=64;expected++){
     int length;
     try{length=wire.readInt();}catch(EOFException done){return;}
     if(length<28||length>REQUEST_MAX)throw new IOException("invalid request frame");
     byte[] bytes=wire.readNBytes(length);
     if(bytes.length!=length)throw new EOFException("partial request body");
     var in=new DataInputStream(new ByteArrayInputStream(bytes));
     if(in.readInt()!=INTERACTIVE_MAGIC||in.readInt()!=expected)throw new IOException("invalid request version or sequence");
     int cursor=in.readInt(), mode=in.readInt();
     if(mode<0||mode>=modes.size())throw new IOException("invalid request mode");
     String file=sourceName(in);
     int count=in.readInt();
     if(count<0||count>19)throw new IOException("invalid sibling count");
     var siblings=new String[count];
     var names=new HashSet<String>();
     names.add(file);
     for(int i=0;i<count;i++){
       siblings[i]=sourceName(in);
       if(!names.add(siblings[i]))throw new IOException("duplicate source path");
     }
     String source=frameString(in,320_000);
     if(in.available()!=0)throw new IOException("unexpected request data");
     var payload=new ByteArrayOutputStream();
     for(Hint hint:analyze(source,cursor,modes.get(mode),file,siblings).stream().limit(180).toList()){
       byte[] row=(hintLine(hint)+"\n").getBytes(StandardCharsets.UTF_8);
       if(payload.size()+row.length>REPLY_MAX-8)throw new IOException("interactive result too large");
       payload.write(row);
     }
     output.writeInt(payload.size()+8);
     output.writeInt(INTERACTIVE_MAGIC);
     output.writeInt(expected);
     payload.writeTo(output);
     output.flush();
   }
 }

 public static void main(String[] args)throws Exception {
   if(Runtime.version().feature()!=21 && Runtime.version().feature()!=25)throw new IllegalStateException("Requires JDK 21");
   if(args.length==1&&args[0].equals("--serve-interactive-v1")){serveInteractive();return;}
   if(args.length==2&&args[0].equals("--index")){index(Path.of(args[1]));return;}
   String text=new String(System.in.readNBytes(320001),StandardCharsets.UTF_8);
   if(args.length>=3&&args[1].equals("diagnostics")){staticDiagnostics(text,args[2],Arrays.copyOfRange(args,3,args.length));return;}
   for(Hint h:analyze(text,Integer.parseInt(args[0]),args.length>1?args[1]:"completion",args.length>2?args[2]:"Main.java",args.length>3?Arrays.copyOfRange(args,3,args.length):new String[0]).stream().limit(180).toList())
     System.out.println(hintLine(h));
 }
}
