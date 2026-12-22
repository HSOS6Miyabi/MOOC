import {MAX_CODE_COLOR_CHARS,type CodeLanguage,type CodeToken} from './codeTokenRoles.ts';

const NONE:CodeToken[]=[];
type DocumentKey={text:string;language:CodeLanguage;documentKey:string;filename?:string};
type TokenSnapshot={key:DocumentKey;tokens:CodeToken[]};

export function carryCodeTokens(tokens:CodeToken[],previous:string,current:string):CodeToken[]{
 if(!tokens.length||previous.length>MAX_CODE_COLOR_CHARS||current.length>MAX_CODE_COLOR_CHARS)return NONE;
 if(previous===current)return tokens;
 let start=0,oldEnd=previous.length,newEnd=current.length;
 while(start<oldEnd&&start<newEnd&&previous.charCodeAt(start)===current.charCodeAt(start))start++;
 while(oldEnd>start&&newEnd>start&&previous.charCodeAt(oldEnd-1)===current.charCodeAt(newEnd-1)){oldEnd--;newEnd--;}
 const oldEdit=previous.slice(start,oldEnd),newEdit=current.slice(start,newEnd);
 const boundary=(text:string,end:number)=>text.slice(Math.max(0,start-1),Math.min(text.length,end+1));
 const comment=/(?:\/\/|\/\*|\*\/)/;
 const lineContext=(text:string,end:number)=>{
  const next=text.indexOf('\n',end);
  return text.slice(text.lastIndexOf('\n',start-1)+1,next<0?text.length:next);
 };
 // String/comment boundary edits can change the meaning of the unchanged suffix.
 // Leave that region to the engine tokenizer and then the fresh parser/LSP.
 const risky=/["'\\\x60#]/.test(oldEdit)||/["'\\\x60#]/.test(newEdit)||
  comment.test(boundary(previous,oldEnd))||comment.test(boundary(current,newEnd))||
  (/[\r\n]/.test(oldEdit+newEdit)&&
   (/\/\/|#/.test(lineContext(previous,oldEnd))||/\/\/|#/.test(lineContext(current,newEnd))));
 const delta=newEnd-oldEnd,result:CodeToken[]=[];
 const separated=(before:string,after:string)=>/^\s?$/.test(before)&&/^\s?$/.test(after);
 for(const t of tokens){
  // Separators outside the token can make var an identifier on the next
  // parse. Never carry a keyword whose classification depends on context.
  if(t.role==='contextual-keyword'||t.role==='keyword'||t.role==='escaped-identifier')continue;
  // A boundary token is still safe if whitespace (or document edge) keeps both spellings separate.
  if(t.to<start||(t.to===start&&separated(previous.charAt(start),current.charAt(start))))result.push(t);
  else if(!risky&&(t.from>oldEnd||(t.from===oldEnd&&separated(previous.charAt(oldEnd-1),current.charAt(newEnd-1)))))
   result.push(delta?{...t,from:t.from+delta,to:t.to+delta}:t);
 }
 return result.length?result:NONE;
}

export function codeTokensForDocument(snapshot:TokenSnapshot|undefined,key:DocumentKey):CodeToken[]{
 const old=snapshot?.key;
 if(key.language==='plaintext'||!snapshot||!old||old.documentKey!==key.documentKey||
  old.language!==key.language||old.filename!==key.filename)return NONE;
 return carryCodeTokens(snapshot.tokens,old.text,key.text);
}
