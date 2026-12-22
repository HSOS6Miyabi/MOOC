// The editor protocol carries plain, bounded text from three different analyzers.
export type EditorCompletion={label:string;detail?:string;documentation?:string;insertText?:string;kind?:number;token?:string;importTarget?:string};
export type EditorParameter={label:string|[number,number];documentation?:string};
export type EditorSignature={label:string;documentation?:string;parameters:EditorParameter[];activeParameter?:number};
export type EditorSignatureHelp={activeSignature:number;activeParameter:number;signatures:EditorSignature[]};

// A valid provider index belongs to this overload and overrides the help-level fallback.
export function signatureActiveParameter(signature:EditorSignature):number|undefined{
 const index=signature.activeParameter;
 return typeof index==='number'&&Number.isInteger(index)&&index>=0&&index<signature.parameters.length?index:undefined;
}

// Blank placeholders must not suppress the selected completion's real documentation request.
export function completionDocumentation(value:unknown):string|undefined{
 return typeof value==='string'&&value.trim()?value:undefined;
}

export function parameterSpan(signature:EditorSignature,index:number):[number,number]|undefined{
 const param=signature.parameters[index]?.label;
 if(Array.isArray(param)&&Number.isInteger(param[0])&&Number.isInteger(param[1])&&param[0]>=0&&param[1]>param[0]&&param[1]<=signature.label.length)return param;
 if(typeof param!=='string'||!param)return;
 let from=signature.label.indexOf('(')+1;
 for(const value of signature.parameters.slice(0,index+1)){
  if(typeof value.label!=='string'||!value.label)return;
  const at=signature.label.indexOf(value.label,from);
  if(at<0)return;
  from=at+value.label.length;
  if(value===signature.parameters[index])return [at,from];
 }
}

// A highlighted completion may move through many overloads in one key repeat.
export function completionSelectionSettled(signal:AbortSignal,delayMs=55):Promise<boolean>{
 if(signal.aborted)return Promise.resolve(false);
 return new Promise(resolve=>{
  const finish=(settled:boolean)=>{
   clearTimeout(timer);signal.removeEventListener('abort',abort);resolve(settled);
  };
  const abort=()=>finish(false);
  const timer=setTimeout(()=>finish(true),delayMs);
  signal.addEventListener('abort',abort,{once:true});
 });
}

// Java's worker returns javac's ExecutableType text, e.g. "(int[],int)int".
// Keep the actual types, type parameters and return type on each overload row.
export function javaCompletionRowSignature(item:EditorCompletion):string|undefined{
 if((item.kind!==2&&item.kind!==4)||!item.detail)return;
 const detail=item.detail.trim().replace(/\s+/g,' '),open=detail.indexOf('('),close=detail.lastIndexOf(')');
 if(open<0||close<open||!detail.startsWith(item.label))return;
 const generics=detail.slice(item.label.length,open).trim();
 if(generics&&(!generics.startsWith('<')||!generics.endsWith('>')))return;
 const parameters=detail.slice(open,close+1).replace(/,\s*/g,', ');
 const returns=detail.slice(close+1).trim().replace(/^:\s*/,'');
 return (generics?generics.replace(/,\s*/g,', ')+' ':'')+parameters+(returns?' : '+returns:'');
}
