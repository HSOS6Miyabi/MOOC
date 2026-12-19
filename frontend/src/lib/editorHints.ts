// The editor protocol carries plain, bounded text from three different analyzers.
export type EditorCompletion={label:string;detail?:string;documentation?:string;insertText?:string;kind?:number;token?:string;importTarget?:string};
export type EditorParameter={label:string|[number,number];documentation?:string};
export type EditorSignature={label:string;documentation?:string;parameters:EditorParameter[];activeParameter?:number};
export type EditorSignatureHelp={activeSignature:number;activeParameter:number;signatures:EditorSignature[]};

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
export function completionSelectionSettled(signal:AbortSignal):Promise<boolean>{
 if(signal.aborted)return Promise.resolve(false);
 return new Promise(resolve=>{
  const finish=(settled:boolean)=>{
   clearTimeout(timer);signal.removeEventListener('abort',abort);resolve(settled);
  };
  const abort=()=>finish(false);
  const timer=setTimeout(()=>finish(true),120);
  signal.addEventListener('abort',abort,{once:true});
 });
}
