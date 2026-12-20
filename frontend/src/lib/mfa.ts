import {request} from './api';

export type MfaSession={required:boolean;verified:boolean;fresh:boolean};
export type MfaFactor={id:string;kind:'totp'|'passkey';name:string;created_at:string;last_used_at:string|null};
export type MfaStatus=MfaSession&{primary_recent:boolean;factors:MfaFactor[];recovery_remaining:number;admin_enrollment_token_required:boolean;enrollment_configured:boolean;totp_available:boolean;passkey_available:boolean};
type Descriptor=Omit<PublicKeyCredentialDescriptor,'id'>&{id:string};
type Creation=Omit<PublicKeyCredentialCreationOptions,'challenge'|'user'|'excludeCredentials'>&{challenge:string;user:Omit<PublicKeyCredentialUserEntity,'id'>&{id:string};excludeCredentials?:Descriptor[]};
type Assertion=Omit<PublicKeyCredentialRequestOptions,'challenge'|'allowCredentials'>&{challenge:string;allowCredentials?:Descriptor[]};
type Challenge<T>={challenge_id:string;options:{publicKey:T}};

function decode(value:string):ArrayBuffer{
 const raw=atob(value.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(value.length/4)*4,'='));
 return Uint8Array.from(raw,c=>c.charCodeAt(0)).buffer as ArrayBuffer;
}
function encode(value:ArrayBuffer):string{
 return btoa(Array.from(new Uint8Array(value),n=>String.fromCharCode(n)).join('')).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function descriptors(values:Descriptor[]|undefined){
 return values?.map(value=>({...value,id:decode(value.id)}));
}
function credential(value:Credential|null):PublicKeyCredential{
 if(!(value instanceof PublicKeyCredential))throw new Error('未取得有效的通行密钥响应。');
 return value;
}
export function supportsPasskey(){return window.isSecureContext&&typeof PublicKeyCredential!=='undefined'&&!!navigator.credentials;}
export async function renamePasskey(id:string,name:string,signal?:AbortSignal){
 await request(`/me/mfa/factors/${encodeURIComponent(id)}`,'PATCH',{name},signal);
}
export async function registerPasskey(body:{name?:string;enrollment_token:string},signal?:AbortSignal){
 if(!supportsPasskey())throw new Error('当前浏览器或站点不支持通行密钥。');
 const start=await request<Challenge<Creation>>('/me/mfa/passkey/start','POST',body,signal);
 const data=start.options.publicKey;
 const result=credential(await navigator.credentials.create({signal,publicKey:{...data,challenge:decode(data.challenge),user:{...data.user,id:decode(data.user.id)},excludeCredentials:descriptors(data.excludeCredentials)}}));
 const response=result.response as AuthenticatorAttestationResponse;
 await request('/me/mfa/passkey/finish','POST',{challenge_id:start.challenge_id,credential:{id:result.id,rawId:encode(result.rawId),type:result.type,response:{clientDataJSON:encode(response.clientDataJSON),attestationObject:encode(response.attestationObject),transports:response.getTransports?.()},extensions:result.getClientExtensionResults()}},signal);
}
export async function authenticatePasskey(signal?:AbortSignal){
 if(!supportsPasskey())throw new Error('当前浏览器或站点不支持通行密钥。');
 const start=await request<Challenge<Assertion>>('/me/mfa/verify/passkey/start','POST',{},signal);
 const data=start.options.publicKey;
 const result=credential(await navigator.credentials.get({signal,publicKey:{...data,challenge:decode(data.challenge),allowCredentials:descriptors(data.allowCredentials)}}));
 const response=result.response as AuthenticatorAssertionResponse;
 await request('/me/mfa/verify/passkey/finish','POST',{challenge_id:start.challenge_id,credential:{id:result.id,rawId:encode(result.rawId),type:result.type,response:{clientDataJSON:encode(response.clientDataJSON),authenticatorData:encode(response.authenticatorData),signature:encode(response.signature),userHandle:response.userHandle?encode(response.userHandle):null},extensions:result.getClientExtensionResults()}},signal);
}
