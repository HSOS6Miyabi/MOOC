import {useId,useRef,type TextareaHTMLAttributes} from 'react';
import {ResizeGrip} from './ResizeGrip';

export default function PlainTextArea({label,id,...props}:TextareaHTMLAttributes<HTMLTextAreaElement>&{label?:string}){
 const uid=useId(),target=useRef<HTMLTextAreaElement>(null),inputId=id??uid;
 return <span className="plain-text-field">{label&&<label htmlFor={inputId}>{label}</label>}<textarea {...props} id={inputId} ref={target}/><ResizeGrip target={target} label="调整文本编辑器高度" min={48}/></span>;
}
