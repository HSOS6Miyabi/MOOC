// Monaco and CodeMirror text surfaces only. Their surrounding controls and
// search inputs are ordinary fields, not a place to acquire editor shortcuts.
const EDITOR_TEXT='.desktop-code-editor textarea.inputarea,.desktop-code-editor .native-edit-context,.cm-editor .cm-content';

export function editorKeyboardTarget(event:{target:EventTarget|null;nativeEvent:KeyboardEvent;keyCode:number}){
 return !event.nativeEvent.isComposing&&event.keyCode!==229&&event.target instanceof Element&&
  !!event.target.closest(EDITOR_TEXT);
}

export function editorPointerTextTarget(target:EventTarget|null){
 // Monaco renders its glyphs in view-lines separately from the focused input.
 return target instanceof Element&&!!target.closest(EDITOR_TEXT+',.desktop-code-editor .view-lines');
}
