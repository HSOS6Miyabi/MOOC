import {useLayoutEffect,type RefObject} from 'react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import type {StaticFinding,StaticJump,StaticSnapshot} from './staticCodeDiagnostics';
import {staticDiagnosticTooltip} from './staticDiagnosticMessages';
const OWNER='smartcourse-static-diagnostics';
const severity={
 1:monaco.MarkerSeverity.Error,2:monaco.MarkerSeverity.Warning,
 3:monaco.MarkerSeverity.Info,4:monaco.MarkerSeverity.Hint,
};
function range(item:StaticFinding){
 return new monaco.Range(item.start.line+1,item.start.character+1,item.end.line+1,item.end.character+1);
}
export function useMonacoStaticDiagnostics(ref:RefObject<monaco.editor.IStandaloneCodeEditor|null>,documentKey:string,snapshot?:StaticSnapshot,jump?:StaticJump){
 useLayoutEffect(()=>{
  const model=ref.current?.getModel();
  if(!model)return;
  const clear=()=>{if(!model.isDisposed())monaco.editor.setModelMarkers(model,OWNER,[]);};
  if(!snapshot||model.getValue(monaco.editor.EndOfLinePreference.LF)!==snapshot.text){clear();return;}
  monaco.editor.setModelMarkers(model,OWNER,snapshot.findings.map(item=>({
   ...range(item),severity:severity[item.severity],message:staticDiagnosticTooltip(item.message),source:item.source,
  })));
  // Clear immediately on a model transaction, before React acknowledges the text.
  const edit=model.onDidChangeContent(clear);
  return()=>{edit.dispose();clear();};
 },[ref,documentKey,snapshot]);
 useLayoutEffect(()=>{
  const editor=ref.current,model=editor?.getModel();
  if(!editor||!model||!jump||jump.snapshot!==snapshot||model.getValue(monaco.editor.EndOfLinePreference.LF)!==snapshot.text)return;
  const r=range(jump.finding);
  editor.setSelection(r);editor.revealRangeInCenterIfOutsideViewport(r);editor.focus();
 },[ref,documentKey,snapshot,jump]);
}
