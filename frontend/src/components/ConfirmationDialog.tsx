import Modal from './Modal';
import type {ReactNode} from 'react';

export default function ConfirmationDialog({title,children,confirmLabel='确认',cancelLabel='取消',onConfirm,onCancel}:{title:string;children:ReactNode;confirmLabel?:string;cancelLabel?:string;onConfirm:()=>void;onCancel:()=>void}){
 return <Modal title={title} onDismiss={onCancel}><div className="dialog"><h2>{title}</h2><div>{children}</div><div className="actions"><button type="button" className="secondary" autoFocus onClick={onCancel}>{cancelLabel}</button><button type="button" onClick={onConfirm}>{confirmLabel}</button></div></div></Modal>;
}
