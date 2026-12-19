import {classifyEditorBrowserShortcut,codeEditorPageHasMounted} from './editorPageShortcuts';

export type ExamControls = { clipboard: boolean; browser: boolean };
type Report = (kind: string, details?: Record<string, string>) => void;

// The browser controls deter ordinary actions; the server independently authorizes requests.
export function installExamControls(controls: ExamControls, report: Report): () => void {
 const recent = new Map<string, number>();
 const emit: Report = (kind, details = {}) => {
  const key = kind + ':' + (details.action || '');
  const now = performance.now();
  if (now - (recent.get(key) ?? -Infinity) < 1000) return;
  recent.set(key, now);
  report(kind, details);
 };
 const block = (event: Event, kind: string, details: Record<string, string> = {}) => {
  event.preventDefault();
  event.stopImmediatePropagation();
  emit(kind, details);
 };
 const clipboard = (event: Event) => {
  if (controls.clipboard) block(event, event.type === 'paste' ? 'paste_blocked' : 'copy_blocked');
 };
 const beforeInput = (event: Event) => {
  if (!controls.clipboard) return;
  const input = (event as InputEvent).inputType;
  if (input === 'insertFromPaste' || input === 'insertFromPasteAsQuotation' || input === 'insertFromDrop') {
   block(event, input === 'insertFromDrop' ? 'drag_blocked' : 'paste_blocked');
  }
 };
 const keydown = (event: KeyboardEvent) => {
  const key = (event.key || '').toLowerCase(), primary = event.ctrlKey || event.metaKey;
  if (controls.clipboard && (
      (primary && !event.altKey && ['c','x','v'].includes(key)) ||
      (event.ctrlKey && key === 'insert') ||
      (event.shiftKey && ['insert','delete'].includes(key)))) {
   block(event, key === 'v' || (event.shiftKey && key === 'insert') ? 'paste_blocked' : 'copy_blocked');
   return;
  }
  if (!controls.browser) return;
  if (codeEditorPageHasMounted()) {
   const appShortcut=classifyEditorBrowserShortcut(event);
   if (appShortcut==='save'||appShortcut==='signature') return;
  }
  let action = '';
  if (key === 'f12' || (primary && event.shiftKey && ['i','j','c','k','m'].includes(key)) ||
      (event.metaKey && event.altKey && ['i','j','c','u'].includes(key))) action = 'developer_tools';
  else if (primary && !event.shiftKey && ['u','s','p'].includes(key)) {
   action = ({u:'view_source',s:'save_page',p:'print'} as Record<string,string>)[key];
  }
  if (action) block(event, 'shortcut_blocked', {action});
 };
 const context = (event: Event) => { if (controls.browser) block(event, 'context_menu_blocked'); };
 const drag = (event: Event) => { if (controls.clipboard) block(event, 'drag_blocked'); };
 const blur = () => { if (controls.browser) emit('window_blur'); };
 const print = () => { if (controls.browser) emit('print_requested'); };
 const listeners: [string, EventListener][] = [
  ['copy',clipboard],['cut',clipboard],['paste',clipboard],['beforeinput',beforeInput],
  ['keydown',keydown as EventListener],['contextmenu',context],
  ['dragstart',drag],['dragover',drag],['drop',drag],
 ];
 for (const [kind, listener] of listeners) window.addEventListener(kind, listener, true);
 window.addEventListener('blur', blur);
 window.addEventListener('beforeprint', print);
 if (controls.browser) document.documentElement.classList.add('exam-print-protected');
 return () => {
  for (const [kind, listener] of listeners) window.removeEventListener(kind, listener, true);
  window.removeEventListener('blur', blur);
  window.removeEventListener('beforeprint', print);
  document.documentElement.classList.remove('exam-print-protected');
 };
}
