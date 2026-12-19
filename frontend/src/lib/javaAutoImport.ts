import {javaLanguage} from '@codemirror/lang-java';

type Edit={at:number;text:string};
export type JavaImportPlan={insertText:string;edit?:Edit};
type Header={source:string;packageName:string;ordinary:Map<string,Set<string>>;wildcards:Set<string>;types:Set<string>;anchor:number;leading:boolean;valid:boolean};
const name=/^[\p{ID_Start}_$][\p{ID_Continue}$]*(?:\.[\p{ID_Start}_$][\p{ID_Continue}$]*)*$/u;
const platform=/^(?:java|javax)(?:\.[A-Za-z_$][\w$]*){2,}$/;
const declaration=new Set(['ClassDeclaration','InterfaceDeclaration','EnumDeclaration','RecordDeclaration','AnnotationTypeDeclaration']);
const trivia=(s:string)=>s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,'').replace(/\s/g,'');
const lineTail=/^(?:[ \t]*(?:\/\/[^\r\n]*|\/\*[\s\S]*?\*\/))*[ \t]*(?:\r\n|\r|\n)/;
const finalTail=/^(?:[ \t]*(?:\/\/[^\r\n]*|\/\*[\s\S]*?\*\/))*[ \t]*$/;
const afterFinalLine=(source:string,at:number)=>at===0||source[at-1]==='\n'||source[at-1]==='\r';

// The pinned Java parser distinguishes real header declarations from comments,
// annotations, literals and incomplete code. Parse only once per suggestion list.
export function readJavaImportHeader(source:string):Header{
 const bom=source.charCodeAt(0)===0xfeff?1:0;
 const parsed=source.slice(bom);
 const result:Header={source,packageName:'',ordinary:new Map(),wildcards:new Set(),types:new Set(),anchor:bom,leading:true,valid:source.length<=80000};
 if(!result.valid)return result;
 const tree=javaLanguage.parser.parse(parsed);
 let body=false;
 for(let n=tree.topNode.firstChild;n;n=n.nextSibling){
  const kind=n.name;
  if(kind==='LineComment'||kind==='BlockComment')continue;
  if(kind==='PackageDeclaration'||kind==='ImportDeclaration'){
   if(body||parsed[n.to-1]!==';'){result.valid=false;return result;}
   const tail=n.getChild('ScopedIdentifier')??n.getChild('Identifier');
   if(!tail){result.valid=false;return result;}
   const qualified=trivia(parsed.slice(tail.from,tail.to));
   if(!name.test(qualified)){result.valid=false;return result;}
   if(kind==='PackageDeclaration'){
    if(result.packageName||!result.leading){result.valid=false;return result;}
    result.packageName=qualified;
   }else if(n.getChild('Asterisk')){
    if(!n.getChild('static'))result.wildcards.add(qualified);
   }else{
    // A static single import can also introduce a nested type with this name.
    const simple=qualified.slice(qualified.lastIndexOf('.')+1);
    const known=result.ordinary.get(simple)??new Set<string>();
    known.add(qualified);result.ordinary.set(simple,known);
   }
   result.anchor=bom+n.to;result.leading=false;
  }else if(!body){
   if(kind==='ModuleDeclaration'||n.type.isError&&/^(?:package|import)\b/u.test(parsed.slice(n.from))){
    result.valid=false;return result;
   }
   if(result.leading){
    const at=bom+n.from,lastBreak=Math.max(source.lastIndexOf('\n',at-1),source.lastIndexOf('\r',at-1));
    const fresh=Math.max(bom,lastBreak+1);
    result.anchor=/^[ \t]*$/.test(source.slice(fresh,at))?fresh:at;
   }
   body=true;
  }
 }
 if(result.leading&&!body)result.anchor=source.length;
 if(/\\u+[\da-f]{4}/i.test(source.slice(0,result.anchor))){result.valid=false;return result;}
 tree.iterate({enter(n){
  if(declaration.has(n.name)){
   const definition=n.node.getChild('Definition');
   if(definition)result.types.add(parsed.slice(definition.from,definition.to));
  }
 }});
 return result;
}

export function javaImportCompletion(header:Header,qualified:string,label:string,from:number):JavaImportPlan{
 const {source}=header,sep=qualified.lastIndexOf('.');
 if(!platform.test(qualified)||qualified.slice(sep+1)!==label)return {insertText:label};
 const pkg=qualified.slice(0,sep),fallback={insertText:qualified};
 if(!header.valid||from<0||from>source.length)return fallback;
 // A qualified occurrence already names its package. Never edit the header.
 if(/\.\s*$/.test(source.slice(0,from)))return {insertText:label};
 const explicit=header.ordinary.get(label);
 if(header.types.has(label)||explicit&&[...explicit].some(item=>item!==qualified))return fallback;
 if(explicit?.has(qualified)||pkg===header.packageName||pkg==='java.lang')return {insertText:label};
 if(header.wildcards.has(pkg))return header.wildcards.size===1?{insertText:label}:fallback;
 const nl=source.includes('\r\n')?'\r\n':'\n',line='import '+qualified+';';
 let at=header.anchor,text:string;
 if(header.leading){
  text=(at===0||source[at-1]==='\ufeff'||afterFinalLine(source,at)?'':nl)+line+nl+nl;
 }else{
  const rest=source.slice(at),trailing=rest.match(lineTail);
  if(trailing){at+=trailing[0].length;text=line+nl;}
  else if(finalTail.test(rest)){at=source.length;text=nl+line+nl;}
  else{text=nl+line+nl;}
 }
 if(at>from)return fallback;
 // When completing the very first token, do not give the editor two overlapping edits.
 return at===from?{insertText:text+label}:{insertText:label,edit:{at,text}};
}

export function javaCompletionImportTarget(item:{label:string;kind?:number;detail?:string;insertText?:string;importTarget?:string}):string|undefined{
 // Older workers identify global types by their qualified insertion value.
 // Resolved members and nested types insert only the identifier.
 if(item.kind!==7)return;
 const target=item.importTarget??(item.insertText===item.detail?item.insertText:undefined);
 if(typeof target!=='string'||!platform.test(target)||target.slice(target.lastIndexOf('.')+1)!==item.label)return;
 return target;
}
