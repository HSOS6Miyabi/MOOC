import type {editor} from 'monaco-editor/esm/vs/editor/editor.api';

type Dimension={width:number;with:(width?:number,height?:number)=>Dimension};
type SuggestLayout={defaultSize:Dimension};
type SuggestDetails={
 widget?:{size:Dimension};
 _userSize?:Dimension;
 _placeAtAnchor?:(anchor:DOMRect,size:Dimension,preferAlignAtTop:boolean)=>void;
};
type SuggestView={
 getLayoutInfo?:()=>SuggestLayout;
 _details?:SuggestDetails;
};

// Monaco 0.52 has no public width options for these two views. Change
// preferred sizes (not CSS pixels after anchoring) so its native placement,
// scrolling, viewport clamps and user-set resize behavior stay in control.
export function installWideSuggestions(instance:editor.IStandaloneCodeEditor,host:HTMLElement){
 const view=host.ownerDocument.defaultView;
 if(!view)return ()=>{};
 const sizes=()=>{
  const space=instance.getLayoutInfo().width;
  if(view.innerWidth<1600||space<960)return;
  return {
   list:Math.min(620,Math.max(430,Math.round(space*.44))),
   details:Math.min(660,Math.round(space*.46)),
  };
 };
 let restore:(()=>void)|undefined,idle:number|undefined;
 const install=()=>{
  idle=undefined;
  if(restore||!sizes())return;
  // The lazy UI contribution is already queued for Monaco's own idle work.
  const controller=instance.getContribution('editor.contrib.suggestController') as unknown as
   {widget?:{value?:SuggestView}}|null;
  const widget=controller?.widget?.value,overlay=widget?._details;
  const layout=widget?.getLayoutInfo,position=overlay?._placeAtAnchor;
  if(!widget||!overlay||!layout||!position||typeof overlay.widget?.size.with!=='function')return;
  let widenedDetails=false;
  const layoutWithWidth=function(this:SuggestView){
   const result=layout.call(this),width=sizes()?.list;
   return width&&typeof result.defaultSize.with==='function'
    ?{...result,defaultSize:result.defaultSize.with(width)}
    :result;
  };
  const positionWithWidth=function(this:SuggestDetails,anchor:DOMRect,size:Dimension,preferAlignAtTop:boolean){
   if(!this._userSize&&typeof size.with==='function'){
    const width=sizes()?.details;
    if(width){
     size=size.with(width);
     widenedDetails=true;
    }else if(widenedDetails){
     size=size.with(330); // Pinned Monaco's ordinary initial details width.
     widenedDetails=false;
    }
   }
   position.call(this,anchor,size,preferAlignAtTop);
  };
  widget.getLayoutInfo=layoutWithWidth;
  overlay._placeAtAnchor=positionWithWidth;
  restore=()=>{
   if(widget.getLayoutInfo===layoutWithWidth)widget.getLayoutInfo=layout;
   if(overlay._placeAtAnchor===positionWithWidth)overlay._placeAtAnchor=position;
  };
 };
 const schedule=()=>{
  if(!restore&&idle===undefined&&sizes()){
   if(typeof view.requestIdleCallback==='function')idle=view.requestIdleCallback(install,{timeout:500});
   else install();
  }
 };
 const layout=instance.onDidLayoutChange(schedule);
 schedule();
 return ()=>{
  layout.dispose();
  if(idle!==undefined)view.cancelIdleCallback(idle);
  restore?.();
 };
}
