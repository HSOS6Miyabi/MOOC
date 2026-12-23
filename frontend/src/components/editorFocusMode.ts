const TEXT_INPUT='.desktop-code-editor textarea.inputarea,.desktop-code-editor .native-edit-context,.cm-editor .cm-content';
const OPEN_POPUP='.suggest-widget.visible,.parameter-hints-widget.visible,.find-widget.visible,.cm-tooltip-autocomplete,.cm-tooltip-hover,.editor-signature-help [role=status],.editor-action-menu';

export function focusEditorText(workspace:HTMLElement|null){
 workspace?.querySelector<HTMLElement>(TEXT_INPUT)?.focus({preventScroll:true});
}

export function hasEditorPopup(workspace:HTMLElement|null){
 return Array.from(workspace?.querySelectorAll(OPEN_POPUP)??[]).some(popup=>{
  const style=getComputedStyle(popup),rect=popup.getBoundingClientRect();
  return style.display!=='none'&&style.visibility==='visible'&&Number(style.opacity)>0&&
   rect.width>0&&rect.height>0&&rect.right>0&&rect.bottom>0&&rect.left<window.innerWidth&&rect.top<window.innerHeight;
 });
}

// Keep the existing workspace in the same React/DOM structure; only its layout changes.
export function enterEditorFocus(workspace:HTMLElement,stage:HTMLElement,scroll:{x:number;y:number},onHeight:(value:number)=>void){
 const html=document.documentElement,body=document.body;
 const htmlOverflow=html.style.overflow,bodyOverflow=body.style.overflow;
 const inerted:HTMLElement[]=[];
 for(let branch:HTMLElement|null=workspace;branch&&branch!==body;branch=branch.parentElement){
  for(const sibling of Array.from(branch.parentElement?.children??[])){
   if(!(sibling instanceof HTMLElement)||sibling===branch||sibling.inert)continue;
   sibling.inert=true;
   inerted.push(sibling);
  }
 }
 html.style.overflow='hidden';
 body.style.overflow='hidden';
 const viewport=window.visualViewport;
 const metrics=['top','left','width','height'] as const;
 const syncViewport=()=>{
  if(!viewport)return;
  const values=[viewport.offsetTop,viewport.offsetLeft,viewport.width,viewport.height];
  metrics.forEach((name,index)=>workspace.style.setProperty('--java-focus-'+name,values[index]+'px'));
 };
 const syncHeight=()=>onHeight(Math.max(1,stage.clientHeight-2)); // outer editor has a 1px border on each edge
 syncViewport();
 syncHeight();
 const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(syncHeight);
 observer?.observe(stage);
 viewport?.addEventListener('resize',syncViewport);
 viewport?.addEventListener('scroll',syncViewport);
 window.addEventListener('resize',syncHeight);
 const frame=window.requestAnimationFrame(()=>{
  if(!workspace.contains(document.activeElement))focusEditorText(workspace);
 });
 return()=>{
  window.cancelAnimationFrame(frame);
  observer?.disconnect();
  window.removeEventListener('resize',syncHeight);
  viewport?.removeEventListener('resize',syncViewport);
  viewport?.removeEventListener('scroll',syncViewport);
  metrics.forEach(name=>workspace.style.removeProperty('--java-focus-'+name));
  html.style.overflow=htmlOverflow;
  body.style.overflow=bodyOverflow;
  for(const sibling of inerted)sibling.inert=false;
  window.requestAnimationFrame(()=>{
   if(workspace.isConnected&&!workspace.classList.contains('java-editor-focus-mode'))window.scrollTo(scroll.x,scroll.y);
  });
 };
}
