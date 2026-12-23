import { forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Download, Ellipsis, Maximize2, Minimize2, Search, Text, X } from 'lucide-react';
import './document-toolbar.css';

type Panel = 'tools' | 'search' | 'text';
const titles: Record<Panel,string> = { tools: '更多文档工具', search: '全文搜索', text: '查看本页文本' };
export type DocumentToolbarHandle = { finishSearch: () => boolean };
type Props = {
 navigation: ReactNode; zoom: ReactNode; search: ReactNode; pageText: ReactNode;
 presentationAction?: ReactNode; downloadUrl?: string | null; disabled?: boolean;
 fullscreen: boolean; fullscreenAvailable: boolean; onFullscreen: () => void;
};

const DocumentToolbar = forwardRef<DocumentToolbarHandle,Props>(function DocumentToolbar({
 navigation, zoom, search, pageText, presentationAction, downloadUrl, disabled, fullscreen, fullscreenAvailable, onFullscreen,
}, ref) {
 const toolbar = useRef<HTMLDivElement>(null), dialog = useRef<HTMLDialogElement>(null), opener = useRef<HTMLElement | null>(null);
 const [wide, setWide] = useState(false), [panel, setPanel] = useState<Panel | null>(null);
 const openerPanel = useRef<Panel | null>(null);
 const committedWide = useRef(wide), layoutFocus = useRef<HTMLElement | null>(null);
 const id = useId();
 useLayoutEffect(() => {
  const bar = toolbar.current;
  if (!bar) return;
  const update = () => {
   const next = bar.clientWidth >= 760;
   if (next === committedWide.current) {
    layoutFocus.current = null;
   } else {
    const active = bar.ownerDocument.activeElement;
    const actions = bar.querySelector('.document-toolbar-actions');
    // Pagination, slideshow, and any open dialog survive the breakpoint.
    layoutFocus.current = active instanceof HTMLElement && actions?.contains(active) &&
     !active.closest('.document-toolbar-presentation') ? active : null;
   }
   setWide(next);
  };
  update();
  if (typeof ResizeObserver === 'undefined') {
   window.addEventListener('resize', update);
   return () => window.removeEventListener('resize', update);
  }
  const observer = new ResizeObserver(update);
  observer.observe(bar);
  return () => observer.disconnect();
 }, []);
 useLayoutEffect(() => {
  committedWide.current = wide;
  const former = layoutFocus.current;
  layoutFocus.current = null;
  const bar = toolbar.current;
  if (!former || former.isConnected || !bar || bar.ownerDocument.activeElement !== bar.ownerDocument.body) return;
  const replacement = bar.querySelector<HTMLElement>('[data-document-panel-trigger]:not(:disabled)') ??
   bar.querySelector<HTMLElement>('.document-toolbar-actions a[href]');
  replacement?.focus({ preventScroll: true });
 }, [wide]);
 function open(next: Panel, target: HTMLElement) {
  if (!dialog.current?.open) { opener.current = target; openerPanel.current = next; }
  setPanel(next);
 }
 function close() {
  dialog.current?.close();
  setPanel(null);
  const bar = toolbar.current, original = opener.current;
  // Breakpoint changes may recreate a toolbar button while its dialog stays open.
  // Prefer the same logical action; otherwise return to the available compact/wide trigger.
  const restored = openerPanel.current && bar?.querySelector<HTMLElement>('[data-document-return-action="'+openerPanel.current+'"]:not(:disabled)');
  const target = original?.isConnected && !original.matches(':disabled') ? original : restored || bar?.querySelector<HTMLElement>('[data-document-panel-trigger]:not(:disabled)');
  target?.focus({ preventScroll: true });
  opener.current = null; openerPanel.current = null;
 }
 useImperativeHandle(ref, () => ({
  finishSearch() {
   if (panel !== 'search') return false;
   close();
   return true;
  },
 }));
 useLayoutEffect(() => {
  const layer = dialog.current;
  if (!panel || !layer) return;
  if (!layer.open) layer.showModal();
  const focus = panel === 'search' ? layer.querySelector<HTMLElement>('input[type=search]') : layer.querySelector<HTMLElement>('.document-tool-close');
  focus?.focus({ preventScroll: true });
 }, [panel]);

 function actions() {
  const fullscreenLabel = fullscreen ? '退出全屏' : '全屏阅读';
  return <>
   <button type="button" className="document-tool-button" aria-label={titles.search} title={titles.search} aria-haspopup="dialog" aria-controls={id}
    data-document-panel-trigger data-document-return-action="search" disabled={disabled} onClick={event => open('search', event.currentTarget)}>
    <Search size={18} aria-hidden="true"/><span className="document-tool-label">搜索</span>
   </button>
   <button type="button" className="document-tool-button" aria-label={titles.text} title={titles.text} aria-haspopup="dialog" aria-controls={id}
    data-document-return-action="text" disabled={disabled} onClick={event => open('text', event.currentTarget)}>
    <Text size={18} aria-hidden="true"/><span className="document-tool-label">本页文本</span>
   </button>
   {downloadUrl && <a className="document-tool-button" aria-label="打开原文件" title="打开原文件" href={downloadUrl} target="_blank" rel="noopener noreferrer">
    <Download size={18} aria-hidden="true"/><span className="document-tool-label">原文件</span>
   </a>}
   {fullscreenAvailable && <button type="button" className="document-tool-button" aria-label={fullscreenLabel} title={fullscreenLabel}
    aria-pressed={fullscreen} disabled={disabled} onClick={() => { if (panel === 'tools') close(); onFullscreen(); }}>
    {fullscreen ? <Minimize2 size={18} aria-hidden="true"/> : <Maximize2 size={18} aria-hidden="true"/>}
    <span className="document-tool-label">{fullscreen ? '退出全屏' : '全屏'}</span>
   </button>}
  </>;
 }
 return <>
  <div ref={toolbar} className="document-toolbar" role="group" aria-label="文档阅读工具">
   {navigation}
   <div className="document-toolbar-actions">
    {wide&&<>{zoom}{actions()}</>}
    {presentationAction&&<div className="document-toolbar-presentation">{presentationAction}</div>}
    {!wide&&<button type="button" className="document-tool-button" title={titles.tools} aria-label={titles.tools} aria-haspopup="dialog" aria-controls={id}
     aria-expanded={panel!==null} data-document-panel-trigger data-document-return-action="tools" onClick={event => open('tools', event.currentTarget)}>
     <Ellipsis size={20} aria-hidden="true"/>
    </button>}
   </div>
  </div>
  <dialog ref={dialog} id={id} className="document-tool-dialog" aria-labelledby={id+'-title'}
   onCancel={event => { event.preventDefault(); close(); }}
   onKeyDown={event => {
    if (panel !== 'search' || event.key !== 'Escape' || event.nativeEvent.isComposing ||
     !(event.target instanceof HTMLInputElement) || event.target.type !== 'search') return;
    // Native search inputs consume Escape to clear their value before dialog cancellation.
    event.preventDefault();
    event.stopPropagation();
    close();
   }}
   onClick={event => {
    if (event.target !== event.currentTarget) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
   }}>
   <header><strong id={id+'-title'}>{panel ? titles[panel] : ''}</strong>
    <button type="button" className="document-tool-button document-tool-close" aria-label="关闭文档工具" title="关闭" onClick={close}><X size={18} aria-hidden="true"/></button>
   </header>
   {panel==='tools' && <div className="document-tool-more">
    {zoom}
    <div className="document-tool-more-actions">{actions()}</div>
   </div>}
   <div hidden={panel!=='search'}>{search}</div>
   <div hidden={panel!=='text'} className="document-tool-page-text">{panel==='text'&&pageText}</div>
  </dialog>
 </>;
});
export default DocumentToolbar;
