import {useId,useLayoutEffect,useRef,useState,type DragEvent,type ReactNode,type RefObject} from 'react';
import {Upload} from 'lucide-react';
import './upload-picker.css';

type Props={
 label:string;
 accept?:string;
 multiple?:boolean;
 disabled?:boolean;
 onFiles:(files:File[])=>void;
 description?:ReactNode;
 selectedSummary?:ReactNode;
 compact?:boolean;
 drop?:boolean;
 inputId?:string;
 inputLabel?:string;
 buttonLabel?:string;
 describedBy?:string;
 inputRef?:RefObject<HTMLInputElement|null>;
 buttonRef?:RefObject<HTMLButtonElement|null>;
};

/** Native file selection only. Upload policy, validation and transport stay with the caller. */
export default function UploadPicker({label,accept,multiple=false,disabled=false,onFiles,description,selectedSummary,compact=false,drop=false,inputId,inputLabel,buttonLabel,describedBy,inputRef,buttonRef}:Props){
 const id=useId(),localInput=useRef<HTMLInputElement>(null),input=inputRef??localInput;
 const [hover,setHover]=useState(false),[error,setError]=useState('');
 // A drag can end elsewhere while a picker is disabled. Do not revive old
 // highlighting if the parent later becomes ready (or enables dropping again).
 useLayoutEffect(()=>{if(disabled||!drop)setHover(false);},[disabled,drop]);
 const hasFiles=(event:DragEvent)=>event.dataTransfer.types.includes('Files');
 const help=description??(drop?(multiple?'可选择或拖入多个文件':'可选择或拖入单个文件'):undefined);
 const described=[describedBy,!compact?id+'-title':'',help?id+'-help':'',selectedSummary?id+'-selection':'',error?id+'-error':''].filter(Boolean).join(' ')||undefined;
 function select(files:File[],fromDrop=false){
  if(disabled)return;
  if(!files.length){if(fromDrop)setError('未收到可用文件。');return;}
  if(!multiple&&files.length!==1){setError('请一次选择一个文件。');return;}
  setError('');onFiles(files);
 }
 const dragHandlers=drop?{
  onDragOver:(event:DragEvent<HTMLDivElement>)=>{
   if(!hasFiles(event))return;
   event.preventDefault();event.stopPropagation();
   event.dataTransfer.dropEffect=disabled?'none':'copy';setHover(!disabled);
  },
  onDragLeave:(event:DragEvent<HTMLDivElement>)=>{
   if(!event.currentTarget.contains(event.relatedTarget as Node|null))setHover(false);
  },
  onDrop:(event:DragEvent<HTMLDivElement>)=>{
   if(!hasFiles(event))return;
   event.preventDefault();event.stopPropagation();setHover(false);
   if(disabled)return;
   select(Array.from(event.dataTransfer.files),true);
  }
 }:{};
 return <div className={'upload-picker'+(compact?' upload-picker-compact':'')+(drop&&!disabled&&hover?' upload-picker-hover':'')+(disabled?' upload-picker-disabled':'')}
  {...dragHandlers}>
  <input hidden id={inputId} ref={input} type="file" aria-label={inputLabel??label} aria-describedby={described}
   accept={accept} multiple={multiple} disabled={disabled} onChange={event=>{
    const files=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';select(files);
   }}/>
  <div className="upload-picker-content">
   {!compact&&<div className="upload-picker-icon" aria-hidden="true"><Upload size={23}/></div>}
   <div className="upload-picker-copy">
    {!compact&&<strong id={id+'-title'} className="upload-picker-title">{label}</strong>}
    {help&&<small id={id+'-help'} className="upload-picker-help">{help}</small>}
    {selectedSummary&&<span id={id+'-selection'} className="upload-picker-selection" aria-live="polite">{selectedSummary}</span>}
   </div>
   <button type="button" className="secondary upload-picker-button" ref={buttonRef} disabled={disabled}
    aria-describedby={described} onClick={()=>input.current?.click()}>
    {compact&&<Upload size={16} aria-hidden="true"/>}{buttonLabel??(compact?label:'选择文件')}
   </button>
  </div>
  {error&&<small id={id+'-error'} className="upload-picker-error" role="alert">{error}</small>}
 </div>;
}
