import {useRef,useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {featureKey,useModuleFeatures,type FeatureSnapshot} from '../lib/features';
import {request} from '../lib/api';
import {Panel,ErrorMessage} from './ui';

export default function ModuleSettings({classId,onBusyChange}:{classId?:string;onBusyChange?:(busy:boolean)=>void}){
 const query=useModuleFeatures(classId),client=useQueryClient();
 const lock=useRef(false);
 const [busy,setBusy]=useState(false),[pending,setPending]=useState<{id:string;enabled:boolean}|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
 async function change(id:string,enabled:boolean){
  if(lock.current)return;
  lock.current=true;
  setPending({id,enabled});setBusy(true);onBusyChange?.(true);setError('');setNotice('');
  try{
   await client.cancelQueries({queryKey:featureKey(classId),exact:true});
   const next=await request<FeatureSnapshot>(classId?`/classes/${classId}/features`:'/admin/features','PATCH',{[id]:enabled});
   await client.cancelQueries({queryKey:featureKey(classId),exact:true});
   client.setQueryData(featureKey(classId),next);
   if(!classId)void client.invalidateQueries({queryKey:['features']});
   setNotice('功能设置已保存。');
  }catch(e){setError((e as Error).message);}finally{lock.current=false;setPending(null);setBusy(false);onBusyChange?.(false);}
 }
 return <Panel title={classId?'课程功能开关':'全站功能开关'}><p className="muted">{classId?'在学校允许的范围内选择本教学班使用的功能。学校停用的功能暂不可用；教学班可预先保存偏好，待学校重新开放后生效。':'选择学校需要开放的功能。停用后全站及各教学班均无法使用该功能。'} 停用功能不会删除已有资料、作答或历史记录。</p><ErrorMessage message={error||(query.error?.message??'')}/>{busy?<p className="muted" role="status">正在保存功能设置…</p>:notice&&<p className="notice" role="status">{notice}</p>}{query.data?<fieldset disabled={busy} className="settings-fields"><div className="check-grid">{query.data.modules.map(module=><label className="checkbox" key={module.id}><input type="checkbox" checked={pending?.id===module.id?pending.enabled:classId?module.class_enabled:module.site_enabled} onChange={e=>void change(module.id,e.target.checked)}/><span>{module.label}<small className="muted">（{module.enabled?'已启用':classId&&!module.site_enabled?'学校已停用':module.requires&&query.data?.modules.some(item=>item.id===module.requires&&!item.enabled)?'所需功能未启用':'已停用'}）</small></span></label>)}</div></fieldset>:query.isLoading?<p role="status">正在读取功能设置…</p>:<button className="secondary" onClick={()=>void query.refetch()}>重新加载</button>}</Panel>;
}
