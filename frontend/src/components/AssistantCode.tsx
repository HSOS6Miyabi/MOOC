import {memo,useEffect,useMemo,useState,type ComponentPropsWithoutRef,type ReactNode} from 'react';

// Only explicit language fences need a parser. Never start an editor or load a remote grammar.
const names:ReadonlyMap<string,string>=new Map(Object.entries({
 c:'C',cpp:'C++','c++':'C++',cc:'C++',csharp:'C#',cs:'C#','c#':'C#',css:'CSS',go:'Go',html:'HTML',
 java:'Java',js:'JavaScript',javascript:'JavaScript',jsx:'JSX',json:'JSON',kotlin:'Kotlin',kt:'Kotlin',
 py:'Python',python:'Python',rs:'Rust',rust:'Rust',bash:'Shell',sh:'Shell',shell:'Shell',zsh:'Shell',
 sql:'SQL',ts:'TypeScript',typescript:'TypeScript',tsx:'TSX',xml:'XML',yaml:'YAML',yml:'YAML',
}));
type Token={from:number;to:number;style:string};
type Tokenize=(source:string)=>Token[];
const cache=new Map<string,Promise<Tokenize>>();
function load(language:string){
 let pending=cache.get(language);
 if(!pending){
  pending=Promise.all([import('@codemirror/language-data'),import('@lezer/highlight')]).then(async([{languages},{highlightTree,tagHighlighter,tags:t}])=>{
   const description=languages.find(d=>d.name===language);
   if(!description)throw Error('Unknown parser');
   const {language:{parser}}=await description.load();
   const style=tagHighlighter([
    {tag:t.keyword,class:'ai-code-keyword'},{tag:[t.string,t.special(t.string),t.character],class:'ai-code-string'},
    {tag:t.comment,class:'ai-code-comment'},{tag:t.number,class:'ai-code-number'},{tag:t.typeName,class:'ai-code-type'},
    {tag:[t.bool,t.null,t.atom],class:'ai-code-constant'},{tag:t.tagName,class:'ai-code-tag'},
    {tag:t.attributeName,class:'ai-code-attribute'},{tag:t.operator,class:'ai-code-operator'},
   ]);
   return (source:string)=>{const tokens:Token[]=[];highlightTree(parser.parse(source),style,(from,to,style)=>tokens.push({from,to,style}));return tokens;};
  }).catch(error=>{cache.delete(language);throw error;});
  cache.set(language,pending);
 }
 return pending;
}
export const AssistantCode=memo(function AssistantCode({children,className}:Pick<ComponentPropsWithoutRef<'code'>,'children'|'className'>){
 const tag=className?.match(/(?:^|\s)language-(\S+)/)?.[1].toLowerCase();
 const source=typeof children==='string'&&children.length<=30_000?children:undefined;
 const language=tag&&source?names.get(tag):undefined;
 const [ready,setReady]=useState<{language:string;tokenize:Tokenize}>();
 useEffect(()=>{
  if(!language)return;
  let active=true;
  void load(language).then(tokenize=>{if(active)setReady({language,tokenize});},()=>{/* Plain text if loading fails. */});
  return()=>{active=false;};
 },[language]);
 const highlighted=useMemo(()=>{
  if(!source||!ready||ready.language!==language)return undefined;
  try{
   const pieces:ReactNode[]=[];let cursor=0;
   for(const {from,to,style} of ready.tokenize(source)){
    if(from>cursor)pieces.push(source.slice(cursor,from));
    pieces.push(<span key={from} className={style}>{source.slice(from,to)}</span>);cursor=to;
   }
   pieces.push(source.slice(cursor));return pieces;
  }catch{return undefined;}
 },[source,language,ready]);
 return <code className={className}>{highlighted??children}</code>;
});
