import {javaLanguage} from '@codemirror/lang-java';
import {pythonLanguage} from '@codemirror/lang-python';
import {kotlinLanguage} from '@codincod/codemirror-lang-kotlin';

export type CodeLanguage='java'|'kotlin'|'python'|'plaintext';
export const codeRoles=[
 'class','interface','enum','record','type','primitive','type-parameter','annotation','namespace',
 'function','method','static-method','constructor','variable','parameter','field',
 'property','constant','overloaded-operator',
] as const;
export type CodeRole=typeof codeRoles[number];
export type CodeToken={from:number;to:number;role:CodeRole;source:'syntax'|'resolved'};
type SyntaxNode=ReturnType<typeof javaLanguage.parser.parse>['topNode'];

const MAX_TOKENS=8000;
export const MAX_CODE_COLOR_CHARS=32_768;
const parsers={java:javaLanguage.parser,python:pythonLanguage.parser,kotlin:kotlinLanguage.parser};
export const editorLf=(source:string)=>source.replace(/\r\n?/g,'\n');
const declarationKind:Record<string,CodeRole>={
 ClassDeclaration:'class',RecordDeclaration:'record',InterfaceDeclaration:'interface',
 EnumDeclaration:'enum',AnnotationTypeDeclaration:'annotation',EnumConstant:'constant',
 ConstructorDeclaration:'constructor',CompactConstructorDeclaration:'constructor',
 FormalParameter:'parameter',SpreadParameter:'parameter',CatchFormalParameter:'parameter',
 VariableArityParameter:'parameter',TypeName:'type',
};
const pythonOperators=new Set([
 '__add__','__sub__','__mul__','__matmul__','__truediv__','__floordiv__','__mod__','__divmod__','__pow__','__lshift__','__rshift__','__and__','__xor__','__or__',
 '__radd__','__rsub__','__rmul__','__rmatmul__','__rtruediv__','__rfloordiv__','__rmod__','__rdivmod__','__rpow__','__rlshift__','__rrshift__','__rand__','__rxor__','__ror__',
 '__iadd__','__isub__','__imul__','__imatmul__','__itruediv__','__ifloordiv__','__imod__','__ipow__','__ilshift__','__irshift__','__iand__','__ixor__','__ior__',
 '__neg__','__pos__','__invert__','__lt__','__le__','__eq__','__ne__','__gt__','__ge__','__getitem__','__setitem__','__delitem__','__contains__',
]);
const javaLiteral=new Set(['IntegerLiteral','FloatingPointLiteral','BooleanLiteral','CharacterLiteral']);
const textAt=(source:string,n:SyntaxNode|null|undefined)=>n?source.slice(n.from,n.to):'';
function modifiers(n:SyntaxNode,key:string){
 const m=n.getChild('Modifiers');
 return !!(m?.getChild(key)||m?.getChildren('Modifier').some(x=>x.getChild(key)));
}
function kthScope(n:SyntaxNode):'property'|'local'|'top'{
 for(let p=n.parent;p;p=p.parent){
  if(p.name==='ClassMember'||p.name==='ClassBody')return 'property';
  if(p.name==='Block'||p.name==='FunctionDeclaration')return 'local';
  if(p.name==='SourceFile')return 'top';
 }
 return 'local';
}
function javaRole(n:SyntaxNode,emit:(node:SyntaxNode|null,role:CodeRole)=>void){
 if(n.name==='PrimitiveType'||(n.name==='void'&&n.parent?.name==='MethodDeclaration')){
  // A Java array still has separate element-type, bracket and name nodes.
  emit(n,'primitive');
 }else if(n.name==='TypeParameter'){
  emit(n.getChild('Definition'),'type-parameter');
 }else if(n.name==='MethodDeclaration'){
  emit(n.getChild('Definition'),modifiers(n,'static')?'static-method':'method');
 }else if(n.name==='VariableDeclarator'){
  const owner=n.parent;
  if(!owner)return;
  if(owner.name==='FieldDeclaration'||owner.name==='LocalVariableDeclaration'||owner.name==='ConstantDeclaration'){
   // A plain final reference does not establish a Java compile-time constant.
   const init=n.lastChild;
   const proven=!!(init&&javaLiteral.has(init.name)&&owner.getChild('PrimitiveType')&&
    (owner.name==='ConstantDeclaration'||modifiers(owner,'final')));
   emit(n.getChild('Definition'),proven?'constant':owner.name==='LocalVariableDeclaration'?'variable':'field');
  }
 }else if(n.name==='TypeName'){
  emit(n,'type');
 }else if(declarationKind[n.name]){
  emit(n.getChild('Definition')??(n.name==='AnnotationTypeDeclaration'?n.getChild('Identifier'):null),declarationKind[n.name]);
 }
}
function pythonRole(n:SyntaxNode,source:string,finalImportEnd:number,emit:(node:SyntaxNode|null,role:CodeRole)=>void){
 if(n.name==='ClassDefinition'){
  emit(n.getChild('VariableName'),'class');
 }else if(n.name==='FunctionDefinition'){
  const decor=n.parent?.name==='DecoratedStatement'?n.parent:null;
  const body=decor?decor.parent:n.parent;
  const isMethod=body?.name==='Body'&&body.parent?.name==='ClassDefinition';
  const flags=decor?.getChildren('Decorator').map(d=>d.lastChild?.name==='VariableName'?textAt(source,d.lastChild):'')??[];
  const f=n.getChild('VariableName');
  let role:CodeRole=isMethod?'method':'function';
  if(isMethod&&flags.includes('property'))role='property';
  else if(isMethod&&flags.includes('staticmethod'))role='static-method';
  // Explicit special methods in a class body are operator declarations; an
  // arbitrary call or a + expression cannot be resolved by a grammar alone.
  else if(isMethod&&pythonOperators.has(textAt(source,f)))role='overloaded-operator';
  emit(f,role);
  let atStart=false;
  const params=n.getChild('ParamList');
  for(let child=params?.firstChild;child;child=child.nextSibling){
   if(child.name==='('||child.name===','){atStart=true;continue;}
   if(atStart&&child.name==='VariableName'){emit(child,'parameter');atStart=false;}
  }
 }else if(n.name==='AssignStatement'&&n.firstChild?.name==='VariableName'){
  const annotation=n.getChild('TypeDef');
  const base=annotation?.getChild('VariableName')??annotation?.getChild('MemberExpression')?.firstChild;
  const explicitFinal=finalImportEnd>=0&&finalImportEnd<n.from&&textAt(source,base)==='Final';
  const classField=n.parent?.name==='Body'&&n.parent.parent?.name==='ClassDefinition';
  emit(n.firstChild,explicitFinal?'constant':classField?'field':'variable');
 }
}
function kotlinRole(n:SyntaxNode,source:string,emit:(node:SyntaxNode|null,role:CodeRole)=>void){
 if(n.name==='ClassDeclaration'){
  emit(n.getChild('Definition'),n.getChild('interface')?'interface':modifiers(n,'enum')?'enum':modifiers(n,'annotation')?'annotation':'class');
 }else if(n.name==='ObjectDeclaration'){
  emit(n.getChild('Definition'),'class');
 }else if(n.name==='TypeAlias'||n.name==='TypeAliasDeclaration'){
  emit(n.getChild('Definition'),'type');
 }else if(n.name==='Annotation'){
  emit(n.getChild('AnnotationName'),'annotation');
 }else if(n.name==='FunctionDeclaration'){
  const scope=kthScope(n);
  const directObject=n.parent?.name==='ClassBody'&&n.parent.parent?.name==='ObjectDeclaration';
  const jvmStatic=directObject&&n.getChild('Modifiers')?.getChildren('Annotation').some(d=>{
   const name=textAt(source,d.getChild('AnnotationName'));
   return name==='JvmStatic'||name==='kotlin.jvm.JvmStatic';
  });
  emit(n.getChild('Definition'),modifiers(n,'operator')?'overloaded-operator':jvmStatic?'static-method':scope==='property'?'method':'function');
 }else if(n.name==='PropertyDeclaration'){
  const scope=kthScope(n);
  emit(n.getChild('Definition'),modifiers(n,'const')&&scope!=='local'?'constant':scope==='local'?'variable':'property');
 }else if(n.name==='FunctionParameter'||n.name==='ClassParameter'){
  emit(n.getChild('Definition'),n.name==='ClassParameter'&&(n.getChild('val')||n.getChild('var'))?'property':'parameter');
 }else if(n.name==='EnumEntry'){
  const parent=n.parent?.parent?.parent;
  if(parent?.name==='ClassDeclaration'&&modifiers(parent,'enum'))emit(n.getChild('Definition'),'constant');
 }
}
export function syntaxCodeTokens(language:CodeLanguage,text:string):CodeToken[]{
 if(language==='plaintext'||text.length>MAX_CODE_COLOR_CHARS)return [];
 const root=parsers[language].parse(text).topNode;
 const tokens:CodeToken[]=[];
 const emit=(n:SyntaxNode|null,role:CodeRole)=>{
  if(!n||n.type.isError||n.from>=n.to||tokens.length>=MAX_TOKENS||text.slice(n.from,n.to).includes('\n'))return;
  tokens.push({from:n.from,to:n.to,role,source:'syntax'});
 };
 // Import structure, not capitalization, enables the narrow Final annotation fallback.
 const finalImport=language==='python'?root.getChildren('ImportStatement').find(n=>{
  const c=n.cursor(),parts:string[]=[];
  if(c.firstChild())do{parts.push(text.slice(c.from,c.to))}while(c.nextSibling());
  return parts.join(' ')==='from typing import Final';
 }):null;
 root.cursor().iterate(c=>{
  if(c.type.isError||tokens.length>=MAX_TOKENS)return false;
  if(language==='java')javaRole(c.node,emit);
  else if(language==='python')pythonRole(c.node,text,finalImport?.to??-1,emit);
  else kotlinRole(c.node,text,emit);
  return;
 });
 return disjoint(tokens);
}
function disjoint(tokens:CodeToken[]):CodeToken[]{
 let end=-1;
 return tokens.sort((a,b)=>a.from-b.from||(b.to-b.from)-(a.to-a.from)).filter(t=>{
  if(t.from<end)return false;
  end=t.to;return true;
 });
}
const wireRoles:Record<string,CodeRole|undefined>={
 class:'class',interface:'interface',enum:'enum',record:'record',type:'type',struct:'type',
 primitive:'primitive',typeParameter:'type-parameter',annotation:'annotation',decorator:'annotation',namespace:'namespace',
 function:'function',method:'method',staticMethod:'static-method',constructor:'constructor' as const,
 variable:'variable',parameter:'parameter',field:'field',property:'property',enumMember:'constant',
 constant:'constant',overloadedOperator:'overloaded-operator',
};
function wireRole(type:string,flags:Set<string>):CodeRole|undefined{
 if(type==='operator')return flags.has('overloaded')?'overloaded-operator':undefined;
 if(type==='method'&&flags.has('static'))return 'static-method';
 if(type==='variable'&&flags.has('constant'))return 'constant';
 if(type==='property'&&flags.has('field'))return 'field';
 return Object.hasOwn(wireRoles,type)?wireRoles[type]:undefined;
}
export function codeLineStarts(source:string){
 const starts=[0];
 for(let i=0;i<source.length;i++)if(source.charCodeAt(i)===10)starts.push(i+1);
 return starts;
}
const whole=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
function stringArray(x:unknown,max:number):x is string[]{
 return Array.isArray(x)&&x.length<=max&&x.every(v=>typeof v==='string'&&v.length>0&&v.length<=64)&&new Set(x).size===x.length;
}
export function decodeSemanticCodeTokens(wire:unknown,text:string):CodeToken[]|null{
 if(!wire||typeof wire!=='object'||text.length>MAX_CODE_COLOR_CHARS)return null;
 const value=wire as {legend?:{tokenTypes?:unknown;tokenModifiers?:unknown};data?:unknown};
 const {data}=value,types=value.legend?.tokenTypes,mods=value.legend?.tokenModifiers;
 if(!Array.isArray(data)||data.length%5!==0||data.length>MAX_TOKENS*5||!stringArray(types,64)||!stringArray(mods,30))return null;
 const tokens:CodeToken[]=[],starts=codeLineStarts(text);
 let line=0,col=0,end=-1;
 for(let i=0;i<data.length;i+=5){
  const [dl,ds,len,idx,bits]=data.slice(i,i+5);
  if(!whole(dl)||!whole(ds)||!whole(len)||len===0||!whole(idx)||idx>=types.length||!whole(bits)||bits>=2**mods.length)return null;
  line+=dl;
  col=dl?ds:col+ds;
  if(line>=starts.length)return null;
  const from=starts[line]+col,to=from+len;
  if(to>(line+1===starts.length?text.length:starts[line+1]-1)||from<end)return null;
  end=to;
  const role=wireRole(types[idx],new Set(mods.filter((_,j)=>(bits&(1<<j))!==0)));
  if(role)tokens.push({from,to,role,source:'resolved'});
 }
 return tokens;
}
export function mergeCodeTokens(syntax:CodeToken[],resolved:CodeToken[]):CodeToken[]{
 if(!resolved.length)return syntax;
 let i=0;
 const remainder=syntax.filter(t=>{
  while(i<resolved.length&&resolved[i].to<=t.from)i++;
  return i===resolved.length||resolved[i].from>=t.to;
 });
 return disjoint([...resolved,...remainder]);
}
export function codeTokenClass(t:CodeToken){return 'sc-code-token sc-code-'+t.role+' sc-code-'+t.source}
