// Presentation only. Keep the Java provider's wording; inline tags are never links or HTML.
export type JavaDocumentationPart={text:string;code:boolean};
export function javaDocumentation(value:string):JavaDocumentationPart[]{
 const parts:JavaDocumentationPart[]=[];
 let start=0,search=0;
 while((search=value.indexOf('{@',search))!==-1){
  const at=search;
  const head=/^\{@([a-z]+)(?:[ \t]+|(?=\}))/.exec(value.slice(at));
  if(!head){search=at+2;continue;}
  let end=at+head[0].length,depth=1;
  for(;end<value.length;end++){
   if(value[end]==='{')depth++;
   else if(value[end]==='}'&&!--depth)break;
  }
  if(depth)break;
  search=end+1;
  if(head[1]!=='code'&&head[1]!=='link'&&head[1]!=='linkplain')continue;
  const body=value.slice(at+head[0].length,end);
  if(!body.trim())continue;
  let label=body;
  if(head[1]!=='code'){
   // Link references can contain whitespace inside a parameter list, e.g. #sort(byte[], int).
   let parens=0,split=0;
   for(;split<body.length;split++){
    const c=body[split];
    if(c==='(')parens++;
    else if(c===')')parens--;
    else if(!parens&&/\s/.test(c))break;
    if(parens<0)break;
   }
   const target=body.slice(0,split);
   if(parens||!target||/^[a-z][\w+.-]*:/i.test(target)||/[{}<>]/.test(target))continue;
   label=body.slice(split).trim()||target;
  }
  if(at>start)parts.push({text:value.slice(start,at),code:false});
  parts.push({text:label,code:head[1]!=='linkplain'});
  start=end+1;
 }
 if(start<value.length)parts.push({text:value.slice(start),code:false});
 return parts;
}

export function javaDocumentationMarkdown(value:string,escape:(text:string)=>string):string{
 return javaDocumentation(value).map(({text,code})=>{
  // Neutralize automatic http/https/www linkification as well as explicit Markdown.
  if(!code||/[\r\n]/.test(text))return escape(text).replace(/([:.])/g,'\\$1');
  const fence='`'.repeat(1+Math.max(0,...Array.from(text.matchAll(/`+/g),m=>m[0].length)));
  // CommonMark removes a single surrounding space from non-whitespace code.
  return fence+' '+text+' '+fence;
 }).join('');
}

export function appendJavaDocumentation(target:HTMLElement,value:string){
 for(const {text,code} of javaDocumentation(value)){
  if(!code)target.append(document.createTextNode(text));
  else{
   const node=document.createElement('code');node.textContent=text;target.append(node);
  }
 }
}
