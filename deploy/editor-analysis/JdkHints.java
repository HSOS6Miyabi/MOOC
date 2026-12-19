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
     task.parse();task.analyze();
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
   }
 }

 public static void main(String[] args)throws Exception {
   if(Runtime.version().feature()!=21 && Runtime.version().feature()!=25)throw new IllegalStateException("Requires JDK 21");
   if(args.length==2&&args[0].equals("--index")){index(Path.of(args[1]));return;}
   String text=new String(System.in.readNBytes(320001),StandardCharsets.UTF_8);
   if(args.length>=3&&args[1].equals("diagnostics")){staticDiagnostics(text,args[2],Arrays.copyOfRange(args,3,args.length));return;}
   for(Hint h:analyze(text,Integer.parseInt(args[0]),args.length>1?args[1]:"completion",args.length>2?args[2]:"Main.java",args.length>3?Arrays.copyOfRange(args,3,args.length):new String[0]).stream().limit(180).toList())
     System.out.println(h.name()+"\t"+h.kind()+"\t"+h.signature()+"\t"+h.doc().replace("\t"," ").replace("\n"," ")+"\t"+h.params());
 }
}
