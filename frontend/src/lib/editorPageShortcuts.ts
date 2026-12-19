import {editorKeyboardTarget} from './editorTextTarget.ts';

type Shortcut = 'save'|'signature'|'find'|'block';
type Key = Pick<KeyboardEvent,'key'|'code'|'ctrlKey'|'metaKey'|'altKey'|'shiftKey'|'isComposing'>;

// Chrome may handle reserved shortcuts before a page receives a keyboard event.
const browserKeys = new Set(['f1','f3','f5','f6','f7','f10','f11','f12',
 'browserback','browserforward','browserhome','browserrefresh','browsersearch','browserfavorites','browserstop']);
const browserPrimary = new Set(['d','g','h','j','k','l','n','o','r','t','u','w',
 '0','1','2','3','4','5','6','7','8','9','+','=','-','tab','pageup','pagedown','f4']);
const browserShift = new Set(['a','b','c','d','g','i','j','k','l','m','n','o','p','r','s','t','w','delete','tab','pageup','pagedown']);
export function classifyEditorBrowserShortcut(event:Key):Shortcut|undefined {
 if(event.isComposing)return;
 const key=(event.key||'').toLowerCase(), primary=event.ctrlKey||event.metaKey;
 if(browserKeys.has(key))return 'block';
 if(event.altKey&&event.metaKey&&!event.ctrlKey&&['i','j','c','u','arrowleft','arrowright'].includes(key))return 'block';
 if(event.altKey&&!primary&&['arrowleft','arrowright','home','f4'].includes(key))return 'block';
 if(!primary||event.altKey||event.ctrlKey&&event.metaKey)return;
 if(event.shiftKey)return browserShift.has(key)||key==='+'?'block':undefined;
 if(key==='s'||event.code==='KeyS')return 'save';
 if(key==='p')return 'signature';
 if(key==='f')return 'find';
 if(browserPrimary.has(key))return 'block';
}

type EditorEntry={root:HTMLElement;showSignature?:()=>boolean};
const editors=new Set<EditorEntry>();
const saveActions=new Set<()=>void>();
export function codeEditorPageHasMounted(){return editors.size>0;}
export function registerCodeEditorSave(action:()=>void){
 saveActions.add(action);
 return ()=>{saveActions.delete(action);};
}
function handle(event:KeyboardEvent){
 if(!editors.size||event.defaultPrevented)return;
 const action=classifyEditorBrowserShortcut(event);
 if(!action)return;
 const path=event.composedPath();
 const isEditorText=!!event.target&&editorKeyboardTarget({target:event.target,nativeEvent:event,keyCode:event.keyCode});
 if(action==='find'&&isEditorText)return; // preserve the editor's own find command
 event.preventDefault();
 event.stopImmediatePropagation();
 if(event.repeat)return;
 if(action==='save'){
  for(const save of Array.from(saveActions))save();
 }else if(action==='signature'&&isEditorText){
  const focused=Array.from(editors).find(editor=>path.includes(editor.root));
  focused?.showSignature?.();
 }
}
export function registerCodeEditorPage(entry:EditorEntry){
 if(!editors.size)window.addEventListener('keydown',handle,true);
 editors.add(entry);
 return ()=>{
  editors.delete(entry);
  if(!editors.size)window.removeEventListener('keydown',handle,true);
 };
}
