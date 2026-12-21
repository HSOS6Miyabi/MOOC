import {useRef,useState} from 'react';
import {EmbeddedHeightGrip,useEmbeddedViewportHeight} from './EmbeddedViewportResize';
import Modal from './Modal';

type Sheet={name:string;rows:unknown[][]};

export default function CourseWorksheetPreview({previews}:{previews:unknown}){
 const viewport=useRef<HTMLDivElement>(null),height=useEmbeddedViewportHeight();
 const [worksheet,setWorksheet]=useState<string|null>(null),[wrapCells,setWrapCells]=useState(false);
 const [detail,setDetail]=useState<{label:string;value:string}|null>(null);
 const sheets:Sheet[]=[];
 if(Array.isArray(previews))for(const preview of previews){
  if(preview&&typeof preview.name==='string'&&!sheets.some(sheet=>sheet.name===preview.name)){
   sheets.push({name:preview.name,rows:Array.isArray(preview.rows)?preview.rows.filter(Array.isArray):[]});
  }
 }
 const active=sheets.find(sheet=>sheet.name===worksheet)??sheets[0];
 if(!active)return null;
 return <>
  <section className={'worksheet-preview'+(wrapCells?' worksheet-wrap':'')}>
   <nav className="worksheet-links" aria-label="工作表预览入口">
    <strong>工作表预览</strong>{sheets.map(sheet=><button type="button"
     className={active.name===sheet.name?'text-button active':'text-button'} aria-pressed={active.name===sheet.name}
     key={sheet.name} onClick={()=>setWorksheet(sheet.name)}>{sheet.name}</button>)}
   </nav>
   <div className="section-actions worksheet-options">
    <span className="muted">横向滚动查看其他列，点击长文本查看完整内容。</span>
    <label className="checkbox"><input type="checkbox" checked={wrapCells} onChange={event=>setWrapCells(event.target.checked)}/>自动换行</label>
   </div>
   <div className="table-scroll" ref={viewport} style={height.style} role="region" tabIndex={0} key={active.name} aria-label={active.name+'工作表预览'}>
    <table><tbody>{active.rows.map((row,rowIndex)=><tr key={rowIndex}>{row.map((cell,columnIndex)=>{
     const value=String(cell??'');
     const label='第 '+(rowIndex+1)+' 行，第 '+(columnIndex+1)+' 列';
     return <td key={columnIndex}>{value.length>24||value.includes('\n')?
      <button type="button" className="worksheet-cell-value" title={value} onClick={()=>setDetail({label,value})}>{value}</button>:value}</td>;
    })}</tr>)}</tbody></table>
    {active.rows.length===0&&<p className="muted">此工作表在预览范围内没有可显示的单元格。</p>}
   </div>
   <EmbeddedHeightGrip target={viewport} state={height} label={active.name+'工作表预览高度'} observeKey={active.name}/>
  </section>
  {detail&&<Modal title={detail.label} onDismiss={()=>setDetail(null)}><div className="dialog">
   <h2>{detail.label}</h2><p className="preserve-lines worksheet-cell-detail">{detail.value}</p>
   <button type="button" className="secondary" onClick={()=>setDetail(null)}>关闭</button>
  </div></Modal>}
 </>;
}
