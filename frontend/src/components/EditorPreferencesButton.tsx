import {useId,useRef,useState} from 'react';
import {Settings} from 'lucide-react';
import {DEFAULT_EDITOR_PREFERENCES,EDITOR_FONTS,EDITOR_THEMES,FONT_MAX,FONT_MIN,
 saveEditorPreferences,useEditorPreferences,type EditorPreferences} from '../lib/editorPreferences';
import {setWorkspaceTheme,useWorkspaceTheme} from '../lib/workspaceTheme';
import './editor-preferences.css';

const sizes=Array.from({length:FONT_MAX-FONT_MIN+1},(_,i)=>FONT_MIN+i);

export default function EditorPreferencesButton(){
 const id=useId(),trigger=useRef<HTMLButtonElement>(null),dialog=useRef<HTMLDialogElement>(null);
 const settings=useEditorPreferences(),workspaceTheme=useWorkspaceTheme();
 const [open,setOpen]=useState(false),[message,setMessage]=useState('');
 function inform(change:Partial<EditorPreferences>,reset=false){
  const saved=saveEditorPreferences(change);
  setMessage(saved?(reset?'已恢复默认设置。':''):'当前浏览器无法本地保存，这次的设置仍会生效。');
 }
 return <div className="editor-preferences" data-editor-preferences>
  <button ref={trigger} className="secondary editor-preferences-trigger" type="button" title="编辑器设置"
   aria-label="编辑器设置" aria-haspopup="dialog" aria-controls={id} aria-expanded={open}
   onClick={()=>{if(dialog.current&&!dialog.current.open){setMessage('');dialog.current.showModal();setOpen(true);}}}>
   <Settings size={18} aria-hidden="true"/><span className="java-toolbar-button-text">设置</span>
  </button>
  <dialog id={id} ref={dialog} className="editor-preferences-dialog" aria-labelledby={id+'-title'}
   aria-describedby={id+'-note'} onClose={()=>{setOpen(false);trigger.current?.focus({preventScroll:true});}}>
   <h2 id={id+'-title'}>编辑器设置</h2>
   <p id={id+'-note'}>字体和配色风格只影响编辑器。全站主题也可以在站点菜单中更改；设置保存在当前浏览器。</p>
   <div className="editor-preferences-fields">
    <label>字体
     <select value={settings.fontFamily} onChange={e=>inform({fontFamily:e.currentTarget.value as EditorPreferences['fontFamily']})}>
      {Object.entries(EDITOR_FONTS).map(([key,font])=><option key={key} value={key}>{font.label}</option>)}
     </select>
    </label>
    <small>仅使用设备上已安装的字体，未安装时使用系统等宽。</small>
    <label>字体大小
     <select value={settings.fontSize} onChange={e=>inform({fontSize:Number(e.currentTarget.value)})}>
      {sizes.map(size=><option key={size} value={size}>{size} px</option>)}
     </select>
    </label>
    <label>配色风格
     <select value={settings.theme} onChange={e=>inform({theme:e.currentTarget.value as EditorPreferences['theme']})}>
      {Object.entries(EDITOR_THEMES).map(([key,name])=><option key={key} value={key}>{name}</option>)}
     </select>
    </label>
    <label>全站主题
     <select value={workspaceTheme.mode} onChange={e=>{
      const next=e.currentTarget.value;
      if(next==='system'||next==='light'||next==='dark')setWorkspaceTheme(next);
     }}>
      <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
     </select>
    </label>
    <small>编辑器选了「跟随全站」时才会随全站主题切换。</small>
   </div>
   {message&&<p className="editor-preferences-status" role="status">{message}</p>}
   <div className="editor-preferences-actions">
    <button type="button" className="secondary" onClick={()=>inform(DEFAULT_EDITOR_PREFERENCES,true)}>恢复默认</button>
    <button type="button" onClick={()=>dialog.current?.close()}>完成</button>
   </div>
  </dialog>
 </div>;
}
