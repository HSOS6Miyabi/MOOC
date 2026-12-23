import AvatarEditor from './AvatarEditor';
import {useLayoutEffect,useRef} from 'react';
import type {Profile} from './ProfileForm';
import {request} from '../lib/api';

type PromptMode='recommend'|'required';
const registeredAvatar=(value:unknown)=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)&&value!=='00000000-0000-0000-0000-000000000000';
export function avatarPromptMode(policy:unknown,assetId:unknown,dismissed:boolean):PromptMode|null{
 if(assetId===undefined||registeredAvatar(assetId))return null;
 if(policy==='required')return 'required';
 return policy==='recommend'&&!dismissed?'recommend':null;
}
export default function AvatarPolicyPrompt({mode,userId,isCurrentUser,onSaved,onDismiss,onLogout}:{mode:PromptMode;userId:string;isCurrentUser:()=>boolean;onSaved:(profile:Profile)=>void;onDismiss:()=>void;onLogout:()=>void}){
 const required=mode==='required';
 const alive=useRef(false),generation=useRef(0);
 useLayoutEffect(()=>{alive.current=true;return()=>{alive.current=false;generation.current++;};},[]);
 async function save(file:File){
  const token=++generation.current;
  const current=()=>alive.current&&token===generation.current&&isCurrentUser();
  if(!current())return;
  const data=new FormData();data.append('file',file);
  await request<Profile>('/me/profile/avatar','POST',data);
  if(!current())return;
  const profile=await request<Profile>('/me/profile');
  if(!current())return;
  if(profile.id!==userId||!registeredAvatar(profile.avatar_asset_id))throw new Error('尚未确认头像已保存，请重试。');
  onSaved(profile);
 }
 return <AvatarEditor required={required} prompt={required?'管理员要求设置头像。请选择图片并保存头像后继续使用教学空间。退出登录会结束本次会话，不会跳过头像设置。':'建议设置头像，便于教学班成员识别你。也可以稍后在个人资料中设置。'} onSave={save} onClose={required?()=>{}:onDismiss} onLogout={required?onLogout:undefined}/>;
}