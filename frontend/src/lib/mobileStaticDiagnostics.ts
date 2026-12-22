import {useLayoutEffect,useMemo,useRef,type RefObject} from 'react';
import {Decoration,ViewPlugin,WidgetType,type DecorationSet,type EditorView,type ViewUpdate} from '@codemirror/view';
import type {StaticFinding,StaticJump,StaticSnapshot} from './staticCodeDiagnostics';
import {staticDiagnosticTooltip} from './staticDiagnosticMessages';
import {javacHoverSummary} from './javaHoverPresentation';

class Boundary extends WidgetType {
 constructor(readonly item:StaticFinding){super();}
 eq(other:Boundary){return this.item.key===other.item.key;}
 toDOM(){
  const el=document.createElement('span');
  el.className='sc-static-diagnostic sc-static-diagnostic-point level-'+this.item.severity;
  el.title=staticDiagnosticTooltip(this.item.message,this.item.source);el.setAttribute('aria-hidden','true');return el;
 }
}

export function useMobileStaticDiagnostics(ref:RefObject<EditorView|null>,documentKey:string,snapshot?:StaticSnapshot,jump?:StaticJump,richJava=false){
 const latest=useRef(snapshot);latest.current=snapshot;
 const extension=useMemo(()=>ViewPlugin.fromClass(class {
  decorations:DecorationSet=Decoration.none;
  private previous?:StaticSnapshot;
  constructor(view:EditorView){this.refresh(view);}
  update(update:ViewUpdate){if(update.docChanged||this.previous!==latest.current)this.refresh(update.view);}
  private refresh(view:EditorView){
   const s=this.previous=latest.current;
   // A transaction can arrive before React publishes its next document props.
   if(!s||view.state.doc.toString()!==s.text){this.decorations=Decoration.none;return;}
   this.decorations=Decoration.set(s.findings.map(item=>{
    const {offset:from}=item.start,{offset:to}=item.end;
    return from===to?Decoration.widget({widget:new Boundary(item),side:1}).range(from):
     Decoration.mark({class:'sc-static-diagnostic level-'+item.severity,attributes:richJava&&javacHoverSummary(item)?{}:{title:staticDiagnosticTooltip(item.message,item.source)}}).range(from,to);
   }),true);
  }
 },{decorations:plugin=>plugin.decorations}),[richJava]);
 useLayoutEffect(()=>{ref.current?.dispatch({});},[ref,documentKey,snapshot]);
 useLayoutEffect(()=>{
  const view=ref.current;
  if(!view||!jump||jump.snapshot!==snapshot||view.state.doc.toString()!==snapshot.text)return;
  view.dispatch({selection:{anchor:jump.finding.start.offset,head:jump.finding.end.offset},scrollIntoView:true});
  view.focus();
 },[ref,documentKey,snapshot,jump]);
 return extension;
}
