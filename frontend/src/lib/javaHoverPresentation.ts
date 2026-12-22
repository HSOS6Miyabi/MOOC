import {appendJavaDocumentation} from './javaDocumentation';
import type {StaticFinding,StaticSnapshot} from './staticCodeDiagnostics';

type JavaHoverEntry={signature:string;documentation:string};
export type JavaHoverDocumentation=JavaHoverEntry[];
export function javaHoverDocumentation(value:unknown):JavaHoverDocumentation|undefined{
 if(typeof value!=='string'||!value.trim())return;
 // Current Java workers return one line per signature and one line for its text.
 // Only known method-shaped lines are grouped; all other provider text is kept.
 const entries:JavaHoverEntry[]=[];
 for(const line of value.split('\n')){
  if(/^[\p{L}\p{N}_$]+ \([^\n]*\)\S[^\n]*$/u.test(line))entries.push({signature:line,documentation:''});
  else if(entries.length)entries[entries.length-1].documentation+=(entries[entries.length-1].documentation?'\n':'')+line;
  else return [{signature:'',documentation:value}];
 }
 return entries;
}

export function javacHoverSummary(item:Pick<StaticFinding,'source'|'message'>){
 if(item.source!=='javac')return;
 // The Java wire format has historically flattened diagnostic line breaks.
 // Collapse only this known diagnostic form, keeping every original byte below.
 const match=/^(no suitable method found for [^\r\n]+?)(?=\s+method\s+[^\r\n]+?\s+is not applicable\b)/.exec(item.message);
 return match?.[1];
}

export function verboseJavacAt(snapshot:StaticSnapshot|undefined,text:string,offset:number){
 if(snapshot?.text!==text)return [];
 return snapshot.findings.filter(item=>item.start.offset<=offset&&
  (offset<item.end.offset||item.start.offset===item.end.offset&&offset===item.start.offset)&&javacHoverSummary(item));
}

function block<K extends keyof HTMLElementTagNameMap>(tag:K,label?:string){
 const node=document.createElement(tag);
 if(label!==undefined)node.textContent=label;
 return node;
}
function disclosure(title:string,relayout:()=>void){
 const details=block('details');
 details.append(block('summary',title));
 details.addEventListener('toggle',relayout);
 return details;
}

export function javacHoverDetails(items:readonly StaticFinding[],relayout:()=>void,includeHeading:boolean,canCopy:()=>boolean){
 const section=block('section');
 section.className='sc-java-hover sc-java-hover-diagnostic';
 if(includeHeading)section.append(block('h3','编译诊断'));
 for(const item of items){
  if(includeHeading)section.append(block('p',javacHoverSummary(item)));
  const details=disclosure('展开完整诊断',relayout);
  const original=block('pre',item.message);
  const copy=block('button','复制完整诊断');
  copy.type='button';
  const select=()=>{
   const range=document.createRange();range.selectNodeContents(original);
   const selection=window.getSelection();
   if(selection){selection.removeAllRanges();selection.addRange(range);copy.textContent='已选中，可手动复制';}
  };
  copy.addEventListener('click',()=>{
   if(!canCopy())return;
   if(!navigator.clipboard?.writeText){select();return;}
   void navigator.clipboard.writeText(item.message).then(()=>{copy.textContent='已复制';},select);
  });
  details.append(original);if(canCopy())details.append(copy);section.append(details);
 }
 return section;
}

export function javaHoverDocs(info:JavaHoverDocumentation,relayout:()=>void){
 const section=block('section');
 section.className='sc-java-hover sc-java-hover-docs';
 section.append(block('h3',info[0].signature?'方法文档':'符号文档'));
 const entryDom=({signature,documentation}:JavaHoverEntry)=>{
  const entry=block('div');entry.className='sc-java-hover-entry';
  if(signature){const code=block('code',signature);code.className='sc-java-hover-signature';entry.append(code);}
  if(documentation){const body=block('p');appendJavaDocumentation(body,documentation);entry.append(body);}
  return entry;
 };
 // This is a symbol hover, not signature resolution. Preserve provider order,
 // and never call an arbitrary overload "active" (especially on invalid calls).
 section.append(entryDom(info[0]));
 if(info.length>1){
  const more=disclosure('其他重载（'+(info.length-1)+' 条）',relayout);
  more.className='sc-java-hover-overloads';
  more.append(...info.slice(1).map(entryDom));section.append(more);
 }
 return section;
}
