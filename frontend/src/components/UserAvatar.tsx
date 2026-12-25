import {createContext,useState,type CSSProperties} from 'react';
import './user-identity.css';

export type AvatarIdentity={name?:string|null;assetId?:string|null;size?:number;eager?:boolean};
export const CurrentAvatarContext=createContext<{name:string;username?:string;userId?:string;assetId?:string|null}>({name:'我'});
export default function UserAvatar(props:AvatarIdentity){
 return <AvatarImage key={props.assetId??''} {...props}/>;
}
function AvatarImage({name,assetId,size=32,eager=false}:AvatarIdentity){
 const [failed,setFailed]=useState(false);
 const initial=Array.from(name?.trim()||'?')[0].toLocaleUpperCase();
 const show=!!assetId&&!failed;
 return <span className="avatar user-avatar" style={{width:size,height:size,fontSize:Math.max(11,Math.round(size*.42))}} aria-hidden="true" data-avatar-id={assetId||undefined}>
  {show&&assetId?<img src={'/api/v1/avatars/'+encodeURIComponent(assetId)} alt="" width={size} height={size} loading={eager?'eager':'lazy'} decoding="async" draggable={false} onError={()=>setFailed(true)}/>:initial}
 </span>;
}

export type UserIdentityProps=AvatarIdentity&{username?:string|null;displayAccount?:string;detail?:string|null;className?:string;prefix?:string};
export function loginName(username:string){return username.replace(/^local:/,"");}
export function UserIdentityText({name,username,displayAccount,detail,size=32,prefix}:UserIdentityProps){
 const account=displayAccount===undefined?loginName(username?.trim()||''):displayAccount.trim(),realName=name?.trim()||'',primary=realName||account||'未知用户';
 const secondary=[realName?account:'',detail?.trim()].filter(Boolean).join(' · ');
 const nameSize=size<=24?12:size<32?13:size<48?14:16;
 const accountSize=size<=26?10:size<48?11:12;
 const style={'--identity-name-size':nameSize+'px','--identity-name-line':(nameSize+(size<=24?1:2))+'px','--identity-account-size':accountSize+'px','--identity-account-line':(accountSize+1)+'px'} as CSSProperties;
 return <span className="identity-text" style={style}>
  <span className="identity-name" title={prefix?prefix+primary:primary}>{prefix}{primary}</span>
  {secondary&&<span className="identity-account" title={secondary}>{realName&&account&&<span className="identity-account-name">{account}</span>}{realName&&account&&detail?.trim()&&' · '}{detail?.trim()&&<span className="identity-detail">{detail.trim()}</span>}</span>}
 </span>;
}
export function UserIdentity({name,username,displayAccount,assetId,size=32,eager=false,detail,className='',prefix}:UserIdentityProps){
 return <span className={['user-identity','compact-user-identity',className].filter(Boolean).join(' ')} data-identity-username={username||undefined}>
  <UserAvatar name={name?.trim()||(displayAccount===undefined?username:displayAccount)} assetId={assetId} size={size} eager={eager}/>
  <UserIdentityText name={name} username={username} displayAccount={displayAccount} size={size} detail={detail} prefix={prefix}/>
 </span>;
}
