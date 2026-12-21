import AvatarEditor from './AvatarEditor';
import type {Profile} from './ProfileForm';
import {request} from '../lib/api';

type PromptMode='recommend'|'required';
const registeredAvatar=(value:unknown)=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)&&value!=='00000000-0000-0000-0000-000000000000';
export function avatarPromptMode(policy:unknown,assetId:unknown,dismissed:boolean):PromptMode|null{
 if(assetId===undefined||registeredAvatar(assetId))return null;
 if(policy==='required')return 'required';
 return policy==='recommend'&&!dismissed?'recommend':null;
}
export default function AvatarPolicyPrompt({mode,userId,onSaved,onDismiss}:{mode:PromptMode;userId:string;onSaved:(profile:Profile)=>void;onDismiss:()=>void}){
 const required=mode==='required';
 async function save(file:File){
  const data=new FormData();data.append('file',file);
  await request<Profile>('/me/profile/avatar','POST',data);
  const profile=await request<Profile>('/me/profile');
  if(profile.id!==userId||!registeredAvatar(profile.avatar_asset_id))throw new Error('尚未确认头像已保存，请重试。');
  onSaved(profile);
 }
 return <AvatarEditor required={required} prompt={required?'管理员要求设置头像。请选择图片并保存头像后继续使用教学空间。':'建议设置头像，便于教学班成员识别你。也可以稍后在个人资料中设置。'} onSave={save} onClose={required?()=>{}:onDismiss}/>;
}