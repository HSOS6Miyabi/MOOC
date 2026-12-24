import {memo,useCallback,useContext,useLayoutEffect,useMemo,useEffect,useRef,useState,type CSSProperties} from 'react';
import CodeMirror,{type EditorState,type EditorView} from '@uiw/react-codemirror';
import {java,javaLanguage} from '@codemirror/lang-java';
import type {EngineProps} from './CodeEditor';

import {python,pythonLanguage} from '@codemirror/lang-python';
import {StreamLanguage} from '@codemirror/language';
import {kotlin} from '@codemirror/legacy-modes/mode/clike';
import {autocompletion,insertCompletionText,pickedCompletion,type Completion,type CompletionContext} from '@codemirror/autocomplete';
import {EditorView as CodeMirrorView,hoverTooltip,type ViewUpdate} from '@codemirror/view';
import {sourceCompletions} from './javaCompletions';
import {javaCompletionImportTarget,javaImportCompletion,readJavaImportHeader} from '../lib/javaAutoImport';
import {completionDocumentation,completionSelectionSettled,javaCompletionRowSignature,parameterSpan,signatureActiveParameter,type EditorCompletion,type EditorSignatureHelp} from '../lib/editorHints';
import {editorLf} from '../lib/codeTokenRoles';
import {EDITOR_FONTS,useEditorPreferences} from '../lib/editorPreferences';
import {useCodeColorScheme,useCodeTokenColors} from '../lib/useCodeTokenColors';
import {codeMirrorSyntaxColor,mobileCodeColoring,type CodeColorSnapshot} from '../lib/mobileCodeColoring';
import {useMobileStaticDiagnostics} from '../lib/mobileStaticDiagnostics';
import {appendJavaDocumentation,javaDocumentation} from '../lib/javaDocumentation';
import {javaHoverDocumentation,javaHoverDocs,javacHoverDetails,verboseJavacAt} from '../lib/javaHoverPresentation';
import './javaHover.css';
import {EditorPolicy} from './EditorActions';

function Javadoc({value}:{value:string}){
 return <>{javaDocumentation(value).map(({text,code},index)=>code?<code key={index}>{text}</code>:text)}</>;
}

const completion=(lang:'java'|'python'|'kotlin')=>({
 autocomplete:({state,pos,explicit}:{state:EditorState;pos:number;explicit:boolean})=>{
  if(state.readOnly)return null;
  const line=state.doc.lineAt(pos);
  const result=sourceCompletions(lang,line.text,pos-line.from,explicit);
  if(!result)return null;
  return {from:line.from+result.from,to:line.from+result.to,options:result.options.map(({label,kind})=>({label,type:kind}))};
 }
});
const kt=StreamLanguage.define(kotlin);
const modes={java:[java(),javaLanguage.data.of(completion('java'))], python:[python(),pythonLanguage.data.of(completion('python'))],kotlin:[kt,kt.data.of(completion('kotlin'))],plaintext:[]};
// One persistent extension; font updates only change the editor-scoped CSS variables.
const TYPOGRAPHY=CodeMirrorView.theme({'.cm-scroller':{fontFamily:'var(--sc-editor-font)',fontSize:'var(--sc-editor-size)'}});
const SETUP={lineNumbers:true,foldGutter:true,bracketMatching:true,closeBrackets:true,indentOnInput:true,history:true,autocompletion:false};

export default memo(function MobileCodeEditor({positions,semantic,filename,commands,value,onChange,readOnly=false,height=400,label='Java 源代码编辑器',language='java',documentKey='source',fitHeight,diagnostics,diagnosticJump}:EngineProps){
 const {clipboardRestricted}=useContext(EditorPolicy);
 const copyAllowed=useRef(!clipboardRestricted);copyAllowed.current=!clipboardRestricted;
 const {fontFamily,fontSize,theme,autoCompletion,autoSignature,autoDocumentation}=useEditorPreferences();
 const canShowSignature=!!semantic&&semantic.role==='writer'&&!readOnly;
 const [signature,setSignature]=useState<EditorSignatureHelp|null>(null);
 const signatureRequest=useRef<AbortController|null>(null);
 const signatureTimer=useRef<number|undefined>(undefined);
 const trackingSignature=useRef(false);
 const cancelSignature=useCallback((close:boolean)=>{
  window.clearTimeout(signatureTimer.current);
  signatureTimer.current=undefined;
  signatureRequest.current?.abort();signatureRequest.current=null;
  if(close){trackingSignature.current=false;setSignature(null);}
 },[]);
 useEffect(()=>{cancelSignature(true);return()=>cancelSignature(false)},[documentKey,semantic,filename,language,canShowSignature,autoSignature,cancelSignature]);
 const active=canShowSignature?signature?.signatures[signature.activeSignature]:undefined;
 const parameter=active&&signature?(signatureActiveParameter(active)??signature.activeParameter):undefined;
 const param=active&&parameter!==undefined?parameterSpan(active,parameter):undefined;
 const paramDoc=active&&parameter!==undefined?active.parameters[parameter]?.documentation:undefined;
 const overloadCount=signature?.signatures.length??0;
 function cycleSignature(direction:number){
  setSignature(current=>{
   if(!current||current.signatures.length<2)return current;
   const count=current.signatures.length;
   return {...current,activeSignature:(current.activeSignature+direction+count)%count};
  });
 }
 const scheme=useCodeColorScheme(theme),tokens=useCodeTokenColors(language,value,documentKey,semantic,filename);
 const colorSnapshot=useMemo(()=>({text:editorLf(value),tokens}),[value,tokens]);
 const colorRef=useRef<CodeColorSnapshot>(colorSnapshot);
 colorRef.current=colorSnapshot;
 const colorPlugin=useMemo(()=>mobileCodeColoring(()=>colorRef.current),[]);
 const currentView=useRef<EditorView|null>(null);
 const lastDocumentationPage=useRef<{pane:HTMLElement;body:Element;row:HTMLElement;from:number;to:number}|null>(null);
 const diagnosticSnapshot=useRef(diagnostics);diagnosticSnapshot.current=diagnostics;
 const diagnosticExtension=useMobileStaticDiagnostics(currentView,documentKey,diagnostics,diagnosticJump,language==='java'&&!!semantic&&!!filename);
 const requestSignature=useRef<(view:EditorView)=>void>(()=>{});
 requestSignature.current=view=>{
  cancelSignature(false);
  if(!canShowSignature||!semantic||!filename||language==='plaintext'||view.state.readOnly||view.composing)return;
  trackingSignature.current=true;
  const doc=view.state.doc,pos=view.state.selection.main.head,control=new AbortController();
  signatureRequest.current=control;
  void semantic.ask(filename,doc.toString(),pos,'signature',undefined,control.signal).then(info=>{
   if(control.signal.aborted||currentView.current!==view||view.state.doc!==doc||view.state.selection.main.head!==pos)return;
   if(info?.signatures?.length)setSignature(info);
   else cancelSignature(true);
  }).catch(()=>{if(!control.signal.aborted)cancelSignature(true)});
 };
 const updateSignature=(update:ViewUpdate)=>{
  if(update.docChanged&&(!autoSignature||update.view.composing)){cancelSignature(true);return;}
  if(!update.docChanged){
   if(update.selectionSet&&update.startState.selection.main.head!==update.state.selection.main.head)cancelSignature(true);
   return;
  }
  const {state,startState}=update;
  if(!state.selection.main.empty||state.readOnly||!update.transactions.some(t=>t.isUserEvent('input.type')||t.isUserEvent('delete'))){
   cancelSignature(true);return;
  }
  const head=state.selection.main.head,oldHead=startState.selection.main.head;
  let changed=0,ordinary=true;
  update.changes.iterChanges((from,to,_fromB,_toB,inserted)=>{
   changed++;
   if(to!==oldHead||!startState.selection.main.empty||
      !/^[\p{L}\p{N}_$ \t]*$/u.test(inserted.toString())||
      !/^[\p{L}\p{N}_$ \t]*$/u.test(startState.sliceDoc(from,to)))ordinary=false;
  });
  const last=head?state.sliceDoc(head-1,head):'';
  if(changed===1&&['(',',',')'].includes(last)){
   // A new argument list can have a different callee or highlight.
   setSignature(null);requestSignature.current(update.view);return;
  }
  if(!trackingSignature.current||changed!==1||!ordinary){cancelSignature(true);return;}
  // Keep the current argument visible while ordinary typing advances the same caret.
  // Re-query the latest snapshot rather than clearing it or trusting an older response.
  cancelSignature(false);
  signatureTimer.current=window.setTimeout(()=>requestSignature.current(update.view),65);
 };
 useLayoutEffect(()=>{currentView.current?.dispatch({});},[colorSnapshot]);
 useLayoutEffect(()=>{currentView.current?.requestMeasure();},[fontSize,fontFamily]);
 const extensions=useMemo(()=>{
  const colors=[TYPOGRAPHY,diagnosticExtension,...modes[language],...(language==='plaintext'?[]:[codeMirrorSyntaxColor,colorPlugin])];
  if(language==='plaintext')return colors;
  const completionOptions={activateOnTyping:autoCompletion,activateOnTypingDelay:semantic&&language==='java'?160:55};
  if(!semantic||!filename)return [...colors,autocompletion(completionOptions)];
  return [...colors,autocompletion({
   ...completionOptions,
   positionInfo(_view,list,_option,_info,space){
    // A long API document usually cannot fit beside a completion list on a phone.
    // Keep it in the same widget, below or above the whole list, with independent scrolling.
    const gap=4,margin=6;
    const width=Math.min(360,Math.max(1,space.right-space.left-2*margin));
    const left=Math.max(space.left+margin,Math.min(list.left,space.right-margin-width));
    const below=space.bottom-list.bottom-2*gap,above=list.top-space.top-2*gap;
    const vertical=below>=above?'top':'bottom';
    const height=Math.max(0,Math.min(240,Math.max(below,above)));
    // This independent pane owns keyboard page markers. Browser scroll anchoring
    // must not move them when the hint or resolved provider content changes height.
    return {class:'cm-mobile-completion-doc',style:vertical+':calc(100% + '+gap+'px);left:'+
     (left-list.left)+'px;width:'+width+'px;max-width:'+width+'px;max-height:'+height+'px;overflow-anchor:none'};
   },
   override:[async (ctx:CompletionContext)=>{
   if(ctx.state.readOnly||ctx.view?.composing)return null;
   const line=ctx.state.doc.lineAt(ctx.pos),raw=ctx.state.doc.toString(),ac=new AbortController();ctx.addEventListener('abort',()=>ac.abort(),{onDocChange:true});
   const items:EditorCompletion[]|undefined=await semantic.ask(filename,raw,ctx.pos,'completion',undefined,ac.signal);
   if(ctx.aborted)return null;
   if(Array.isArray(items)){
    const word=ctx.matchBefore(/[\w$]*/);
    return {from:word?.from??ctx.pos,options:items.map((i):Completion=>{
     const target=language==='java'?javaCompletionImportTarget(i):undefined;
     const apply:Completion['apply']=target?(view,completion,from,to)=>{
      if(view.state.readOnly)return;
      if(view.state.selection.ranges.length!==1){
       view.dispatch({...insertCompletionText(view.state,i.insertText||i.label,from,to),annotations:pickedCompletion.of(completion)});return;
      }
      const plan=javaImportCompletion(readJavaImportHeader(view.state.doc.toString()),target,i.label,from);
      const replacement={from,to,insert:plan.insertText};
      if(!plan.edit){
       view.dispatch({...insertCompletionText(view.state,plan.insertText,from,to),annotations:pickedCompletion.of(completion)});return;
      }
      view.dispatch({changes:[{from:plan.edit.at,insert:plan.edit.text},replacement],
       selection:{anchor:from+plan.edit.text.length+plan.insertText.length},scrollIntoView:true,
       annotations:pickedCompletion.of(completion),userEvent:'input.complete'});
     }:(language==='java'&&(i.kind===2||i.kind===4)?i.label:(i.insertText||i.label));
     const signature=language==='java'?javaCompletionRowSignature(i):undefined;
     return {label:i.label,apply,detail:signature??i.detail??'',type:i.kind===2?'method':i.kind===4||i.kind===7?'class':'variable',info:()=>{
      const documentation=completionDocumentation(i.documentation);
      if(!documentation&&!i.detail&&!i.token)return null;
      const view=ctx.view, lifetime=new AbortController();
      const dom=document.createElement('div'),body=document.createElement('pre'),scrollHint=document.createElement('small');
      body.style.whiteSpace='pre-wrap';
      scrollHint.textContent='Alt + PageUp / PageDown 滚动文档';
      scrollHint.hidden=true;
      let hintFrame=0;
      const current=()=>!lifetime.signal.aborted&&!!view&&currentView.current===view&&ctx.state.doc.eq(view.state.doc)&&view.state.selection.main.head===ctx.pos;
      const showDocumentation=(text:string)=>{
       body.dataset.completionDocumentation='';
       body.setAttribute('role','region');
       body.setAttribute('aria-label','所选补全文档');
       body.setAttribute('aria-keyshortcuts','Alt+PageUp Alt+PageDown');
       if(language!=='java')body.textContent=text;
       else{body.replaceChildren();appendJavaDocumentation(body,text);}
       cancelAnimationFrame(hintFrame);
       // CodeMirror positions the detached details after mounting them.
       hintFrame=requestAnimationFrame(()=>{hintFrame=requestAnimationFrame(()=>{
        if(!current())return;
        const pane=dom.closest<HTMLElement>('.cm-mobile-completion-doc');
        if(pane)scrollHint.hidden=pane.scrollHeight<=pane.clientHeight+1;
       });});
      };
      const show=(userRequested:boolean)=>{
       if(!current())return;
       if(documentation)showDocumentation(documentation);else body.textContent=i.detail||i.label;
       dom.replaceChildren(scrollHint,body);view?.requestMeasure();
       if(documentation||!i.token)return;
       const token=i.token,cached=semantic.cachedResolution(filename,raw,ctx.pos,token);
       if(cached){showDocumentation(cached.documentation);return;}
       void completionSelectionSettled(lifetime.signal,userRequested?0:undefined).then(settled=>
        settled&&current()?semantic.ask(filename,raw,ctx.pos,'resolve',token,lifetime.signal):null
       ).then(result=>{
        const resolvedDocumentation=completionDocumentation(result?.documentation);
        if(current()&&(resolvedDocumentation||result?.detail)){
         if(resolvedDocumentation)showDocumentation(resolvedDocumentation);else body.textContent=result?.detail||'';
         view?.requestMeasure();
        }
       }).catch(()=>{/* Retain real detail when documentation is unavailable. */});
      };
      if(autoDocumentation)show(false);
      else {
       const reveal=document.createElement('button');
       reveal.type='button';reveal.textContent='显示文档';
       reveal.addEventListener('mousedown',event=>event.preventDefault(),{signal:lifetime.signal});
       reveal.addEventListener('click',()=>show(true),{once:true,signal:lifetime.signal});
       dom.append(reveal);
      }
      return {dom,destroy:()=>{cancelAnimationFrame(hintFrame);lifetime.abort();}};
    }};})};
   }
   const local=sourceCompletions(language,line.text,ctx.pos-line.from,ctx.explicit);return local?{from:line.from+local.from,to:line.from+local.to,options:local.options.map(i=>({label:i.label,type:i.kind}))}:null;
  }]}),hoverTooltip(async(view,pos)=>{
   const snapshot=view.state.doc,source=snapshot.toString();
   const response=await semantic.ask(filename,source,pos,'hover').catch(()=>undefined);
   if(snapshot!==view.state.doc||currentView.current!==view)return null;
   if(language!=='java')return typeof response==='string'&&response?{pos,create:()=>{
    const dom=document.createElement('div');dom.textContent=response;return {dom};
   }}:null;
   const docs=javaHoverDocumentation(response),findings=verboseJavacAt(diagnosticSnapshot.current,source,pos);
   if(!docs&&!findings.length)return null;
   return {pos,create:()=>{
    const dom=document.createElement('div'),relayout=()=>view.requestMeasure();
    if(findings.length)dom.append(javacHoverDetails(findings,relayout,true,()=>copyAllowed.current));
    if(docs)dom.append(javaHoverDocs(docs,relayout));
    return {dom};
   }};
  })]
 },[semantic,filename,language,colorPlugin,diagnosticExtension,autoCompletion,autoDocumentation]);
 useLayoutEffect(()=>()=>{commands.current=null;currentView.current=null;},[commands]);
 // UIW reconfigures CodeMirror when the listener identity changes, which
 // drops native features appended by commands (including the active Find
 // panel). Keep the subscription stable across controlled draft updates.
 const latestSignatureUpdate=useRef(updateSignature);
 latestSignatureUpdate.current=updateSignature;
 const handleEditorUpdate=useCallback((update:ViewUpdate)=>{
  if(update.selectionSet&&positions&&filename)positions.set(filename,update.state.selection.main.head);
  latestSignatureUpdate.current(update);
 },[positions,filename]);
 const bind=useCallback((view:EditorView)=>{
  currentView.current=view;
  if(positions&&filename&&positions.has(filename))view.dispatch({selection:{anchor:Math.min(view.state.doc.length,positions.get(filename)!)}});
  commands.current={
   focus:()=>view.focus(),
   showSignature:()=>requestSignature.current(view),
   selectAll:()=>view.dispatch({selection:{anchor:0,head:view.state.doc.length}}),
   selection:()=>{const {from,to}=view.state.selection.main;return view.state.sliceDoc(from,to);},
   location:()=>view.state,
   replace:text=>{if(!view.state.readOnly)view.dispatch({...view.state.replaceSelection(text),userEvent:'input.paste',scrollIntoView:true});}
  };
 },[commands,positions,filename]);
 return <div className={fitHeight===undefined?'sc-code-palette mobile-code-editor-frame':'sc-code-palette mobile-code-editor-frame is-fit'} data-code-scheme={scheme} data-code-language={language}
  style={{height:fitHeight,'--sc-editor-font':EDITOR_FONTS[fontFamily].css,'--sc-editor-size':fontSize+'px'} as CSSProperties} onKeyDownCapture={e=>{
   if(!e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.defaultPrevented||e.nativeEvent.isComposing||
      (e.key!=='PageUp'&&e.key!=='PageDown'))return;
   const content=currentView.current?.contentDOM;
   if(!content||e.target!==content)return;
   const doc=content.ownerDocument,active=content.getAttribute('aria-activedescendant');
   const row=active?doc.getElementById(active):null;
    const info=row?.getAttribute('aria-describedby');
   const pane=info?doc.getElementById(info):null;
   const body=pane?.querySelector('[data-completion-documentation]');
    if(!row||!pane?.classList.contains('cm-mobile-completion-doc')||!body||
      pane.clientHeight<=0||pane.scrollHeight<=pane.clientHeight+1)return;
   // Keep native row navigation, focus, acceptance and Escape with the editor.
   e.preventDefault();e.stopPropagation();
   const before=pane.scrollTop,step=Math.max(24,pane.clientHeight-24);
   const previous=lastDocumentationPage.current;
   if(e.key==='PageDown'){
    pane.scrollTop=before+step;
    if(pane.scrollTop!==before)lastDocumentationPage.current={pane,body,row,from:before,to:pane.scrollTop};
   }else{
    // A remeasured viewport can change the page step between the two keys.
    // Return to the last marker only for this pane, if it has not been scrolled elsewhere.
    const max=Math.max(0,pane.scrollHeight-pane.clientHeight);
    const samePage=previous?.pane===pane&&previous.body===body&&previous.row===row&&
     Math.abs(Math.min(previous.to,max)-before)<=1;
    pane.scrollTop=samePage?previous.from:before-step;
    lastDocumentationPage.current=null;
   }
  }} onKeyDown={e=>{
   if(e.key!=='Escape'||e.defaultPrevented||e.nativeEvent.isComposing||e.keyCode===229||!(e.target instanceof Element))return;
   const inOverloads=!!e.target.closest('.editor-signature-overloads');
   if(!inOverloads&&!e.target.closest('.cm-content'))return;
   cancelSignature(true);
   if(active){e.preventDefault();e.stopPropagation();if(inOverloads)currentView.current?.focus();}
  }}><CodeMirror theme={scheme} className="mobile-code-editor-source" onUpdate={handleEditorUpdate} onCreateEditor={bind} key={documentKey} value={value} height={fitHeight===undefined?height+'px':'100%'} extensions={extensions} editable={!readOnly} readOnly={readOnly} onChange={onChange} basicSetup={SETUP} aria-label={label}/>
 {active&&signature&&<div className="editor-signature-help">
  {overloadCount>1&&<div className="editor-signature-overloads" role="group" aria-label="切换重载">
   <button type="button" aria-label="上一个重载" title="上一个重载" onMouseDown={event=>event.preventDefault()} onClick={()=>cycleSignature(-1)}>‹</button>
   <span aria-hidden="true">重载 {signature.activeSignature+1} / {overloadCount}</span>
   <button type="button" aria-label="下一个重载" title="下一个重载" onMouseDown={event=>event.preventDefault()} onClick={()=>cycleSignature(1)}>›</button>
  </div>}
  <div role="status" aria-label={overloadCount>1?'重载 '+(signature.activeSignature+1)+' / '+overloadCount:undefined}>
  <code style={{display:"block",marginBottom:4}}>{param?<>{active.label.slice(0,param[0])}<strong>{active.label.slice(param[0],param[1])}</strong>{active.label.slice(param[1])}</>:active.label}</code>
  {paramDoc&&<small style={{display:"block"}}>{language==='java'?<Javadoc value={paramDoc}/>:paramDoc}</small>}{active.documentation&&<small style={{display:"block"}}>{language==='java'?<Javadoc value={active.documentation}/>:active.documentation}</small>}
  </div>
 </div>}</div>;
});
