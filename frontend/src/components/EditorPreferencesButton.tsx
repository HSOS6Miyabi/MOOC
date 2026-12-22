import {createContext,useContext,useId,useRef,useState} from 'react';
import {Settings} from 'lucide-react';
import {DEFAULT_EDITOR_PREFERENCES,EDITOR_FONTS,EDITOR_THEMES,FONT_MAX,FONT_MIN,
 saveEditorPreferences,useEditorPreferences,type EditorPreferences} from '../lib/editorPreferences';
import './editor-preferences.css';

// The host supplies this display hint only where its existing draft shortcut is active.
export const EditorDraftSaveHint=createContext<'answer'|'course'|null>(null);

export default function EditorPreferencesButton({codeLanguage,canEdit,canRename}:{codeLanguage:boolean;canEdit:boolean;canRename:boolean}){
 const id=useId(),trigger=useRef<HTMLButtonElement>(null),dialog=useRef<HTMLDialogElement>(null);
 const settings=useEditorPreferences(),draftSaveHint=useContext(EditorDraftSaveHint);
 const [open,setOpen]=useState(false),[message,setMessage]=useState('');
 const [sizeDraft,setSizeDraft]=useState<string|null>(null);
 const sizeDraftRef=useRef<string|null>(null);
 function changeSizeDraft(value:string|null){
  sizeDraftRef.current=value;
  setSizeDraft(value);
 }
 function inform(change:Partial<EditorPreferences>,success=''){
  const saved=saveEditorPreferences(change);
  setMessage(saved?success:'当前浏览器无法本地保存，本次调整仍会生效。');
 }
 function commitSize(){
  const draft=sizeDraftRef.current;
  if(draft===null)return;
  changeSizeDraft(null);
  const requested=Number(draft);
  if(!draft.trim()||!Number.isInteger(requested)){
   setMessage('请输入 '+FONT_MIN+'–'+FONT_MAX+' 之间的整数。');
   return;
  }
  const size=Math.min(FONT_MAX,Math.max(FONT_MIN,requested));
  inform({fontSize:size},size===requested?'':'字号已调整为 '+size+' px。');
 }
 return <div className="editor-preferences" data-editor-preferences>
  <button ref={trigger} className="secondary editor-preferences-trigger" type="button" title="编辑器设置"
   aria-label="编辑器设置" aria-haspopup="dialog" aria-controls={id} aria-expanded={open}
   onClick={()=>{if(dialog.current&&!dialog.current.open){setMessage('');dialog.current.showModal();setOpen(true);}}}>
   <Settings size={18} aria-hidden="true"/><span className="java-toolbar-button-text">设置</span>
  </button>
  <dialog id={id} ref={dialog} className="editor-preferences-dialog" aria-labelledby={id+'-title'}
   aria-describedby={id+'-note'} onClose={()=>{changeSizeDraft(null);setOpen(false);trigger.current?.focus({preventScroll:true});}}>
   <h2 id={id+'-title'}>编辑器设置</h2>
   <div className="editor-preferences-body">
   <p id={id+'-note'}>显示和提示设置只影响编辑器，保存在当前浏览器。</p>
   <div className="editor-preferences-fields">
    <label>字体
     <select value={settings.fontFamily} onChange={e=>inform({fontFamily:e.currentTarget.value as EditorPreferences['fontFamily']})}>
      {Object.entries(EDITOR_FONTS).map(([key,font])=><option key={key} value={key}>{font.label}</option>)}
     </select>
    </label>
    <small>仅使用设备上已安装的字体，未安装时使用系统等宽。</small>
    <fieldset className="editor-font-size">
     <legend>字体大小</legend>
     <div className="editor-font-size-inputs">
      <input type="range" aria-label="字体大小滑块" aria-valuetext={settings.fontSize+' 像素'}
       min={FONT_MIN} max={FONT_MAX} value={settings.fontSize}
       onPointerDown={()=>changeSizeDraft(null)} onChange={e=>{
        changeSizeDraft(null);inform({fontSize:Number(e.currentTarget.value)});
       }}/>
      <label><input type="number" aria-label="字体大小（像素）" aria-describedby={id+'-size-range'}
       min={FONT_MIN} max={FONT_MAX} step={1} inputMode="numeric"
       value={sizeDraft??settings.fontSize} onChange={e=>changeSizeDraft(e.currentTarget.value)}
       onBlur={commitSize} onKeyDown={e=>{
        if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();commitSize();}
       }}/> <span aria-hidden="true">px</span></label>
     </div>
     <small id={id+'-size-range'}>{FONT_MIN}–{FONT_MAX} px。按 Enter 或离开输入框应用。</small>
    </fieldset>
    <label>编辑器配色
     <select value={settings.theme} onChange={e=>inform({theme:e.currentTarget.value as EditorPreferences['theme']})}>
      {Object.entries(EDITOR_THEMES).map(([key,name])=><option key={key} value={key}>{name}</option>)}
     </select>
    </label>
    <small>选「跟随全站」时，编辑器会随着站点主题一起切换。</small>
   </div>
   {codeLanguage&&<fieldset className="editor-auto-hints">
    <legend>自动提示</legend>
    <label><input type="checkbox" checked={settings.autoCompletion} onChange={e=>inform({autoCompletion:e.currentTarget.checked})}/> 键入时显示补全</label>
    <label><input type="checkbox" checked={settings.autoSignature} onChange={e=>inform({autoSignature:e.currentTarget.checked})}/> 键入时显示参数与重载</label>
    <label><input type="checkbox" checked={settings.autoDocumentation} onChange={e=>inform({autoDocumentation:e.currentTarget.checked})}/> 自动展开补全文档</label>
    <small>关闭自动提示后仍可手动打开。桌面选中候选后再按 Ctrl + 空格展开文档，移动端用「显示文档」。</small>
   </fieldset>}
   <details className="editor-shortcuts">
    <summary>快捷键提示</summary>
    <p>使用实体键盘。系统或浏览器保留的按键可能无法传给编辑器。</p>
    <dl>
     {codeLanguage&&canEdit&&<>
      <dt>打开代码补全</dt><dd><kbd>Ctrl</kbd> + <kbd>Space</kbd></dd>
      <dt>选择 / 接受候选</dt><dd><kbd>↑</kbd> / <kbd>↓</kbd>，<kbd>Enter</kbd> 接受</dd>
     </>}
     {codeLanguage&&<>
      <dt>查看参数与重载</dt><dd><kbd>Ctrl</kbd> + <kbd>P</kbd>（macOS 也可用 <kbd>⌘</kbd> + <kbd>P</kbd>）</dd>
      <dt>参数提示备用键</dt>
      <dd><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd><br/>
       <small>Windows / Linux 的 Monaco，以及 CodeMirror。</small><br/>
       <kbd>⌘</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd><br/><small>macOS 的 Monaco。</small></dd>
     </>}
     {canRename&&<><dt>重命名文件</dt><dd><kbd>F2</kbd>（焦点在文件标签上）</dd></>}
     <dt>关闭提示或退出全屏</dt><dd><kbd>Esc</kbd>（先关闭当前弹层）</dd>
    </dl>
    {codeLanguage&&<p>参数提示只在 Java、Kotlin 或 Python 的语言服务可用、光标位于函数调用内时显示。</p>}
    {codeLanguage&&canEdit&&draftSaveHint&&<p>Ctrl + S 或 Command + S 会保存{draftSaveHint==='answer'?'作答草稿，不会提交':'本机课程草稿，不会发布'}。</p>}
   </details>
   <p className="editor-preferences-status" role="status">{message}</p>
   </div>
   <div className="editor-preferences-actions">
    <button type="button" className="secondary" onClick={()=>inform(DEFAULT_EDITOR_PREFERENCES,'已恢复默认设置。')}>恢复默认</button>
    <button type="button" onClick={()=>dialog.current?.close()}>完成</button>
   </div>
  </dialog>
 </div>;
}
