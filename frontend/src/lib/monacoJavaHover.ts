import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
// The pinned Monaco already owns hover positioning, focus, Escape and scrollbar.
// Its participant API allows DOM content without enabling Markdown HTML.
// @ts-expect-error Monaco's pinned internal hover API has no declarations.
import {HoverParticipantRegistry,RenderedHoverParts} from 'monaco-editor/esm/vs/editor/contrib/hover/browser/hoverTypes';
// @ts-expect-error Monaco's pinned native async hover protocol has no declarations.
import {AsyncIterableObject} from 'monaco-editor/esm/vs/base/common/async';
import {javaHoverDocumentation,javaHoverDocs,javacHoverDetails,verboseJavacAt,type JavaHoverDocumentation} from './javaHoverPresentation';
import type {StaticFinding,StaticSnapshot} from './staticCodeDiagnostics';

type SnapshotReader=(model:monaco.editor.ITextModel,pos:monaco.IPosition,cancel:monaco.CancellationToken)=>Promise<unknown>;
type Anchor={type:number;range:monaco.Range};
type Part={owner:object;range:monaco.Range;docs?:JavaHoverDocumentation;diagnostics?:readonly StaticFinding[];isValidForHoverAnchor:(anchor:Anchor)=>boolean};
type Context={fragment:DocumentFragment;onContentsChanged:()=>void};
export const javaHoverClipboard=new WeakMap<monaco.editor.ICodeEditor,()=>boolean>();
export const javaHoverSnapshots=new WeakMap<monaco.editor.ITextModel,{snapshot:StaticSnapshot;version:number}>();

function sameAnchor(range:monaco.Range,anchor:Anchor){
 return anchor.type===1&&range.startLineNumber===anchor.range.startLineNumber&&
  range.startColumn<=anchor.range.startColumn&&range.endColumn>=anchor.range.endColumn;
}

export function registerMonacoJavaHover(read:SnapshotReader){
 class JavaHover {
  readonly hoverOrdinal=2;
  constructor(private readonly editor:monaco.editor.ICodeEditor){}
  private part(range:monaco.Range,content:Pick<Part,'docs'|'diagnostics'>):Part{
   return {owner:this,range,...content,isValidForHoverAnchor:anchor=>sameAnchor(range,anchor)};
  }
  computeSync(anchor:Anchor){
   const model=this.editor.getModel(),data=model&&javaHoverSnapshots.get(model);
   if(anchor.type!==1||!model||!data||model.getVersionId()!==data.version||model.getLanguageId()!=='java')return [];
   const at=model.getOffsetAt(anchor.range.getStartPosition());
   // The map is cleared synchronously on every edit, before React acknowledges it.
   const items=verboseJavacAt(data.snapshot,data.snapshot.text,at);
   return items.length?[this.part(anchor.range,{diagnostics:items})]:[];
  }
  computeAsync(anchor:Anchor,_decorations:unknown,token:monaco.CancellationToken){
   const model=this.editor.getModel();
   if(anchor.type!==1||!model||model.getLanguageId()!=='java')return AsyncIterableObject.EMPTY;
   const version=model.getVersionId(),pos=anchor.range.getStartPosition(),word=model.getWordAtPosition(pos);
   if(!word)return AsyncIterableObject.EMPTY;
   const range=new monaco.Range(pos.lineNumber,word.startColumn,pos.lineNumber,word.endColumn);
   return AsyncIterableObject.fromPromise(read(model,pos,token).then(result=>{
    if(token.isCancellationRequested||model.isDisposed()||this.editor.getModel()!==model||model.getVersionId()!==version)return [];
    const docs=javaHoverDocumentation(result);
    return docs?[this.part(range,{docs})]:[];
   },()=>[]));
  }
  renderHoverParts(context:Context,parts:Part[]){
   return new RenderedHoverParts(parts.map(part=>{
    const hoverElement=document.createElement('div');
    hoverElement.className='hover-row sc-java-hover-row';
    if(part.diagnostics)hoverElement.append(javacHoverDetails(part.diagnostics,context.onContentsChanged,false,()=>javaHoverClipboard.get(this.editor)?.()??false));
    if(part.docs)hoverElement.append(javaHoverDocs(part.docs,context.onContentsChanged));
    context.fragment.append(hoverElement);
    return {hoverPart:part,hoverElement,dispose(){}};
   }));
  }
 }
 HoverParticipantRegistry.register(JavaHover);
}
