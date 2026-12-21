import type {editor} from 'monaco-editor/esm/vs/editor/editor.api';

type Dimension={width:number;with:(width?:number,height?:number)=>Dimension};
type SuggestLayout={defaultSize:Dimension};
type SuggestDetails={
 widget?:{size:Dimension};
 _userSize?:Dimension;
 _placeAtAnchor?:(anchor:DOMRect,size:Dimension,preferAlignAtTop:boolean)=>void;
};
type SuggestCompletion={detail?:string;documentation?:unknown};
type SuggestItem={completion:SuggestCompletion};
type FocusedSuggestion={item:SuggestItem};
type SuggestEvent<T>=(listener:(value:T)=>void)=>{dispose:()=>void};
type SuggestView={
 onDidFocus?:SuggestEvent<FocusedSuggestion>;
 getFocusedItem?:()=>FocusedSuggestion|undefined;
 _isDetailsVisible?:()=>boolean;
 showDetails?:(loading:boolean)=>void;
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

// Monaco 0.52 waits for completionItem/resolve before showing the selected
// row's details (and renders its loading-only UI after 250ms). Display any
// real initial detail/doc immediately, then let Monaco's own cancelable
// resolution replace it with the selected provider's full documentation.
// Never issue a second resolve or move the focus/selection ourselves.
export function installImmediateSuggestionDetails(instance:editor.IStandaloneCodeEditor){
 const controller=instance.getContribution('editor.contrib.suggestController') as unknown as
  {widget?:{value?:SuggestView};model?:{onDidTrigger?:SuggestEvent<unknown>}}|null;
 if(!controller?.model?.onDidTrigger)return ()=>{};
 let dispose:(()=>void)|undefined;
 // The controller's existing trigger listener creates its idle widget first.
 // Attach only when suggestions are used, not during editor cold start.
 const trigger=controller.model.onDidTrigger(()=>{
  if(dispose)return;
  const widget=controller.widget?.value;
  if(!widget?.onDidFocus||!widget.getFocusedItem||!widget._isDetailsVisible||!widget.showDetails)return;
  const show=widget.showDetails;
  const hasDetail=(item:SuggestItem|undefined)=>!!(item?.completion.detail||item?.completion.documentation);
  const display=function(this:SuggestView,loading:boolean){
   // Keep the selected row's genuine information visible while resolving.
   // When there is no provider detail yet, retain Monaco's native loading UI.
   show.call(this,loading&&!hasDetail(this.getFocusedItem?.()?.item));
  };
  widget.showDetails=display;
  const focused=widget.onDidFocus(({item})=>{
   if(widget._isDetailsVisible?.()&&widget.getFocusedItem?.()?.item===item)
    widget.showDetails?.(!hasDetail(item));
  });
  dispose=()=>{focused.dispose();if(widget.showDetails===display)widget.showDetails=show;};
 });
 return ()=>{trigger.dispose();dispose?.();};
}
