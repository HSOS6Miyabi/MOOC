import {request,type ApiRequestPath} from './api';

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
 requirePasskeySupport();
 const start=await request<Challenge<Creation>>('/me/mfa/passkey/start','POST',body,signal);
 await request('/me/mfa/passkey/finish','POST',{challenge_id:start.challenge_id,credential:await createCredential(start,signal)},signal);
}
export async function authenticatePasskey(signal?:AbortSignal){
 requirePasskeySupport();
 const start=await request<Challenge<Assertion>>('/me/mfa/verify/passkey/start','POST',{},signal);
 await request('/me/mfa/verify/passkey/finish','POST',{challenge_id:start.challenge_id,credential:await getCredential(start,signal)},signal);
}

async function createCredential(start:Challenge<Creation>,signal?:AbortSignal){
 const data=start.options.publicKey;
 const result=credential(await navigator.credentials.create({signal,publicKey:{...data,challenge:decode(data.challenge),user:{...data.user,id:decode(data.user.id)},excludeCredentials:descriptors(data.excludeCredentials)}}));
 const response=result.response as AuthenticatorAttestationResponse;
 return {id:result.id,rawId:encode(result.rawId),type:result.type,response:{clientDataJSON:encode(response.clientDataJSON),attestationObject:encode(response.attestationObject),transports:response.getTransports?.()},extensions:result.getClientExtensionResults()};
}
async function getCredential(start:Challenge<Assertion>,signal?:AbortSignal,discoverable=false){
 const data=start.options.publicKey;
 const result=credential(await navigator.credentials.get({signal,...(discoverable?{mediation:'required' as const}:{}),publicKey:{...data,challenge:decode(data.challenge),allowCredentials:descriptors(data.allowCredentials)}}));
 const response=result.response as AuthenticatorAssertionResponse;
 return {id:result.id,rawId:encode(result.rawId),type:result.type,response:{clientDataJSON:encode(response.clientDataJSON),authenticatorData:encode(response.authenticatorData),signature:encode(response.signature),userHandle:response.userHandle?encode(response.userHandle):null},extensions:result.getClientExtensionResults()};
}
function requirePasskeySupport(){
 if(!supportsPasskey())throw new Error('当前浏览器或站点不支持通行密钥。');
}
const loginKeyPath='/me/mfa/login-passkeys';
export async function registerLoginPasskey(name:string,signal?:AbortSignal){
 requirePasskeySupport();
 const start=await request<Challenge<Creation>>(`${loginKeyPath}/register/start`,'POST',name?{name}:{},signal);
 await request(`${loginKeyPath}/register/finish`,'POST',{challenge_id:start.challenge_id,credential:await createCredential(start,signal)},signal);
}
export async function activateLoginPasskey(id:string,signal?:AbortSignal){
 requirePasskeySupport();
 const path=`${loginKeyPath}/${encodeURIComponent(id)}/activate` as const;
 const start=await request<Challenge<Assertion>>(`${path}/start`,'POST',{},signal);
 await request(`${path}/finish`,'POST',{challenge_id:start.challenge_id,credential:await getCredential(start,signal,true)},signal);
}
export async function loginWithPasskey(signal?:AbortSignal,rememberLogin?:boolean){
 requirePasskeySupport();
 const path='/auth/passkey';
 const startPath:ApiRequestPath=rememberLogin===undefined?'/auth/passkey/start':`/auth/passkey/start?remember_login=${rememberLogin}`;
 const start=await request<Challenge<Assertion>>(startPath,'POST',{},signal);
 await request(`${path}/finish`,'POST',{challenge_id:start.challenge_id,credential:await getCredential(start,signal,true)},signal);
}
