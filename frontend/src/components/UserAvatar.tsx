import {createContext,useState} from 'react';

export type AvatarIdentity={name?:string|null;assetId?:string|null;size?:number;eager?:boolean};
export const CurrentAvatarContext=createContext<{name:string;userId?:string;assetId?:string|null}>({name:'我'});
export default function UserAvatar({name,assetId,size=32,eager=false}:AvatarIdentity){
 const [failed,setFailed]=useState<string|null>(null);
 const initial=Array.from(name?.trim()||'?')[0].toLocaleUpperCase();
 const show=!!assetId&&failed!==assetId;
 return <span className="avatar user-avatar" style={{width:size,height:size,fontSize:Math.max(11,Math.round(size*.42))}} aria-hidden="true" data-avatar-id={assetId||undefined}>
  {show&&assetId?<img src={'/api/v1/avatars/'+encodeURIComponent(assetId)} alt="" width={size} height={size} loading={eager?'eager':'lazy'} decoding="async" draggable={false} onError={()=>setFailed(assetId)}/>:initial}
 </span>;
}
