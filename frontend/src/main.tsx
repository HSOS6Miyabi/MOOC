import {allows,useModuleFeatures} from './lib/features';
import {UserIdentity,CurrentAvatarContext} from './components/UserAvatar';
import type {Profile} from './components/ProfileForm';
import React,{useEffect,useMemo,useRef,useState,lazy,Suspense} from 'react';
import {NavigationGuardContext,createNavigationGuards} from './lib/navigationGuard';
import {LatestRequest} from './lib/latestRequest';
import {createRoot} from 'react-dom/client';
import {BrowserRouter,useLocation,useNavigate} from 'react-router';
import {QueryClient,QueryClientProvider,useQuery} from '@tanstack/react-query';
import {BookOpen,LogOut,ArrowRight,ShieldCheck,LibraryBig,Menu,X,CalendarDays,UserRound,Plug,Trash2,Bell} from 'lucide-react';
import {request,ApiError,setMfaChallengeHandler,type User} from './lib/api';
import type {MfaSession} from './lib/mfa';
import MfaSecurity from './components/MfaSecurity';
import {ErrorMessage} from './components/ui';
import {defaultWorkspacePreferences,type ClassSummary as Class} from './lib/taskWorkspace';
import type {WorkspaceDestination} from './screens/TaskWorkspace';
import ClassDirectory from './screens/ClassDirectory';
import Homepage from './screens/Homepage';
import {Button} from './components/ui/button';
import Modal from './components/Modal';
import EmailCompletion,{type ProfileCompletion} from './components/EmailCompletion';
import {BrandMark,BrandFooter,useBranding,useDocumentBranding} from './lib/branding';
import './style.css';
const Library=lazy(()=>import('./screens/Library'));
const RecycleBin=lazy(()=>import('./screens/RecycleBin'));
import {hasAdministration} from './lib/permissions';
const ScopedAdministration=lazy(()=>import('./screens/ScopedAdministration'));
const AdminUsers=lazy(()=>import('./screens/AdminUsers'));
const Integrations=lazy(()=>import('./screens/Integrations'));
const ProfileSettings=lazy(()=>import('./screens/ProfileSettings'));
const Classroom=lazy(()=>import('./screens/Classroom'));
const SecureExam=lazy(()=>import('./screens/SecureExam'));
const AskAI=lazy(()=>import('./components/AskAI'));
const TaskWorkspace=lazy(()=>import('./screens/TaskWorkspace'));
const Notifications=lazy(()=>import('./screens/Notifications'));
function App(){
 const navigationGuards=useMemo(createNavigationGuards,[]);
 const {branding,loading:brandingLoading}=useBranding();useDocumentBranding(branding);
 const [user,setUser]=useState<User|null>(null),[classes,setClasses]=useState<Class[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[token,setToken]=useState(''),[creating,setCreating]=useState(false),[name,setName]=useState(''),[description,setDescription]=useState(''),[exam,setExam]=useState<string|null>(null),[selected,setSelected]=useState<Class|null>(null),[view,setView]=useState('classes'),[notice,setNotice]=useState(''),[navOpen,setNavOpen]=useState(false);
 const navToggleRef=useRef<HTMLButtonElement>(null),navPanelRef=useRef<HTMLElement>(null);
 const selectedRef=useRef(selected);selectedRef.current=selected;
 const classOpenRequest=useRef(new LatestRequest()).current,[openingClass,setOpeningClass]=useState(false);
 const mayLeaveRef=useRef<()=>boolean>(()=>false);
 const [maintenance,setMaintenance]=useState<{mode:string;message:string}>({mode:'off',message:''});
 const [alertCount,setAlertCount]=useState(0),[alertNavigation,setAlertNavigation]=useState(0);
 const [adminDirty,setAdminDirty]=useState(false),[adminBusy,setAdminBusy]=useState(false),[classroomDirty,setClassroomDirty]=useState(false);
 const [refreshError,setRefreshError]=useState(''),[createError,setCreateError]=useState(''),[createBusy,setCreateBusy]=useState(false),[logoutBusy,setLogoutBusy]=useState(false);
 const createLock=useRef(false),logoutLock=useRef(false);
 const [mfa,setMfa]=useState<MfaSession|null>(null),[stepup,setStepup]=useState(false);
 const challenge=useRef<{promise:Promise<void>;resolve:()=>void;reject:(e:Error)=>void}|null>(null);
 const mfaPending=!!mfa?.required&&!mfa.verified;
 const [completion,setCompletion]=useState<ProfileCompletion|null>(null),[completionDismissed,setCompletionDismissed]=useState(false);
 const completionBlocked=!exam&&completion?.mode==='required'&&completion.needs_email;
 function finishStepup(ok:boolean){
  const current=challenge.current;challenge.current=null;setStepup(false);
  if(ok){current?.resolve();setMfa(value=>value?{...value,required:true,verified:true,fresh:true}:value);}
  else current?.reject(new ApiError('已取消身份验证。',428));
 }
 useEffect(()=>{
  setMfaChallengeHandler(()=>{
   if(challenge.current)return challenge.current.promise;
   let resolve!:()=>void,reject!:(e:Error)=>void;
   const promise=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
   challenge.current={promise,resolve,reject};setStepup(true);return promise;
  });
  return()=>{setMfaChallengeHandler(null);challenge.current?.reject(new Error('已取消身份验证。'));challenge.current=null;};
 },[]);
 const [destination,setDestination]=useState<WorkspaceDestination|null>(null),[workspacePreferences,setWorkspacePreferences]=useState(defaultWorkspacePreferences);
 const [loginMode,setLoginMode]=useState<'auto'|'admin'|'ldap'|'local'>('auto'),[ldapSource,setLdapSource]=useState(''),[username,setUsername]=useState(''),[password,setPassword]=useState('');
 const location=useLocation(),navigate=useNavigate();
 const refreshGeneration=useRef(0),activeUserId=useRef<string|null>(null);
 const casReturnTo=/^\/join\/[a-zA-Z0-9-]+$/.test(location.pathname)?location.pathname:null;
 function casLoginHref(source?:string){const params=new URLSearchParams();if(source)params.set('source',source);if(casReturnTo)params.set('return_to',casReturnTo);return '/api/v1/auth/cas'+(params.size?'?'+params.toString():'');}
 const optionsQuery=useQuery({queryKey:['auth-options'],queryFn:()=>request<{cas:boolean;ldap:boolean;local?:boolean;providers?:{id:string;label:string;protocol:'ldap'|'oidc'|'saml'|'oauth2'}[];cas_sources?:{id:string;label:string}[]}>('/auth/options'),staleTime:0,refetchOnMount:'always',retry:1});
 const options=optionsQuery.data??{cas:false,ldap:false};
 const ldapProviders=(options.providers??[]).filter(p=>p.protocol==='ldap');
 const ldapAvailable=options.ldap||ldapProviders.length>0;
 const activeLdapSource=ldapSource&&ldapProviders.some(p=>p.id===ldapSource)?ldapSource:options.ldap?'':ldapProviders[0]?.id??'';
 const oidcProviders=(options.providers??[]).filter(p=>p.protocol!=='ldap');
 const currentLoginMode=loginMode==='auto'?(ldapAvailable?'ldap':options.local?'local':'admin'):loginMode==='ldap'&&!ldapAvailable?(options.local?'local':'admin'):loginMode;
 const accountLogin=currentLoginMode==='local'||currentLoginMode==='ldap';
 const [loginBusy,setLoginBusy]=useState(false),loginLock=useRef(false);
 const authOptionsPending=!optionsQuery.data&&(optionsQuery.isPending||optionsQuery.isFetching)&&loginMode==='auto';
 const authOptionsFailed=!optionsQuery.data&&optionsQuery.isError&&loginMode==='auto';
 function federationHref(id:string,protocol:string){return '/api/v1/auth/'+(protocol==='oauth2'?'oauth2':'oidc')+'/'+id+(casReturnTo?'?'+new URLSearchParams({return_to:casReturnTo}):'');}
 const siteFeatures=useModuleFeatures(undefined,!!user&&!exam&&!mfaPending&&!completionBlocked&&maintenance.mode!=='blocked');
 const siteAllows=(id:string)=>allows(siteFeatures.data,id);
 useEffect(()=>{if(!siteFeatures.data)return;const key=({tasks:'workspace',notifications:'notifications',library:'content',integrations:'integrations',recycle:'recycle'} as Record<string,string>)[view];if(key&&!siteAllows(key)){setView('classes');setSelected(null);setDestination(null);}},[siteFeatures.data,view]);
 const notificationQuery=useQuery({queryKey:['notification-count',user?.id],queryFn:({signal})=>request<{unread:number}>('/notifications?count_only=true','GET',undefined,signal),enabled:!!user&&!exam&&!mfaPending&&!completionBlocked&&maintenance.mode!=='blocked'&&siteAllows('notifications'),refetchInterval:30000,retry:false});
 const unreadCount=!exam&&!mfaPending&&!completionBlocked&&maintenance.mode!=='blocked'?(notificationQuery.data?.unread??0):0;
 function profileSaved(value:Profile){
  setUser(current=>current?.id===value.id?{...current,display_name:value.display_name,avatar_asset_id:value.avatar_asset_id}:current);
  setClasses(previous=>previous.map(c=>c.owner_id===value.id?{...c,owner_name:value.display_name,owner_avatar_asset_id:value.avatar_asset_id}:c));
  setSelected(previous=>previous?.owner_id===value.id?{...previous,owner_name:value.display_name,owner_avatar_asset_id:value.avatar_asset_id}:previous);
  void refresh();
 }
 function mayLeaveWorkspace(){
  if(!navigationGuards.check())return false;
  if(view==='admin'&&(adminBusy||(adminDirty&&!window.confirm('系统管理中有未保存的修改，是否放弃？'))))return false;
  return !selected||!classroomDirty||window.confirm('教学班中有未保存的修改，是否放弃？');
 }
 useEffect(()=>{if(!(view==='admin'&&(adminDirty||adminBusy))&&!(selected&&classroomDirty)&&!createBusy)return;const guard=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);},[view,adminDirty,adminBusy,selected?.id,classroomDirty,createBusy]);
 function resetPrivateState(){
  classOpenRequest.cancel();setOpeningClass(false);
  setCompletion(null);setCompletionDismissed(false);
  queryClient.removeQueries({predicate:query=>!['auth-options','site-branding'].includes(String(query.queryKey[0]))});
  selectedRef.current=null;setExam(null);setClasses([]);setSelected(null);setDestination(null);setCreating(false);setView('classes');setNotice('');setError('');setCreateError('');setName('');setDescription('');setClassroomDirty(false);setAdminDirty(false);setAdminBusy(false);setAlertCount(0);setAlertNavigation(0);setWorkspacePreferences(defaultWorkspacePreferences());
 }
 function enterRestrictedMode(id:string){classOpenRequest.cancel();setOpeningClass(false);setWorkspacePreferences(defaultWorkspacePreferences());setExam(id);setSelected(null);setDestination(null);setView('classes');setCreating(false);setClasses([]);setNotice('');setClassroomDirty(false);setAdminDirty(false);setAdminBusy(false);}
 async function refresh(initial=false){
  const generation=++refreshGeneration.current;if(initial)setLoading(true);
  let authenticated:User|null=null;
  try{
   const me=await request('/me');if(generation!==refreshGeneration.current)return;
   authenticated=me.user;setRefreshError('');
   if(activeUserId.current!==me.user.id){finishStepup(false);resetPrivateState();setUser(null);setLoading(true);activeUserId.current=me.user.id;}
   setMaintenance({mode:me.maintenance_mode||'off',message:me.maintenance_message||''});
   setMfa(me.mfa??null);
   setCompletion(me.profile_completion??null);
   if(!me.profile_completion?.needs_email)setCompletionDismissed(false);
   if(me.maintenance_mode==='blocked'){finishStepup(false);setUser(me.user);setClasses([]);setExam(null);setSelected(null);setDestination(null);setView('classes');setCreating(false);return;}
   if(me.mfa?.required&&!me.mfa.verified){finishStepup(false);setUser(me.user);setClasses([]);setExam(null);setSelected(null);setDestination(null);setCreating(false);setView('classes');return;}
   if(me.required_exam_id){setUser(me.user);enterRestrictedMode(me.required_exam_id);}
   else if(me.profile_completion?.mode==='required'&&me.profile_completion.needs_email){setUser(me.user);setClasses([]);setExam(null);setSelected(null);setDestination(null);setView('classes');setCreating(false);return;}
   else{
    const data=await request('/classes');if(generation!==refreshGeneration.current)return;
    const current=selectedRef.current;
    if(current){
     let next:Class|undefined=data.items.find((c:Class)=>c.id===current.id);
     if(!next){try{next=await request<Class>(`/classes/${current.id}`);}catch(e){if(!(e instanceof ApiError)||![403,404].includes(e.status))throw e;}}
     if(generation!==refreshGeneration.current)return;
     if(!next){setSelected(value=>value?.id===current.id?null:value);if(selectedRef.current?.id===current.id)setDestination(null);}
     else {const updated=next;setSelected(value=>{if(value?.id!==current.id)return value;const merged={...value,...updated,my_role:updated.my_role,permissions:updated.permissions};return JSON.stringify(merged)===JSON.stringify(value)?value:merged;});}
    }
    setUser(me.user);setClasses(data.items);setExam(null);
    setView(previous=>((['integrations','library'].includes(previous)&&!['admin','teacher'].includes(me.user.platform_role))||(previous==='admin'&&!hasAdministration(me.user)))?'classes':previous);
   }
  }catch(error){
   if(generation!==refreshGeneration.current)return;
   if(error instanceof ApiError&&error.status===401){finishStepup(false);activeUserId.current=null;resetPrivateState();setMfa(null);setMaintenance({mode:'off',message:''});setUser(null);setExam(null);setRefreshError('');}
   else {if(authenticated)setUser(authenticated);setRefreshError((error as Error).message||'暂时无法连接服务，请稍后重试。');}
  }finally{if(generation===refreshGeneration.current)setLoading(false);}
 }
 useEffect(()=>{void refresh(true);},[]);
 useEffect(()=>{
  if(!user||mfaPending)return;const change=()=>void refresh();
  const storage=(event:StorageEvent)=>{if(event.key==='smartcourse-access-mode-changed')change();};
  let channel:BroadcastChannel|null=null;
  try{channel=new BroadcastChannel('smartcourse-access-mode');channel.onmessage=change;}catch{}
  let source:EventSource|null=null;
  if(typeof EventSource!=='undefined'){
   source=new EventSource('/api/v1/access-events');
   source.addEventListener('access',event=>{
    try{const state=JSON.parse((event as MessageEvent<string>).data);if(typeof state?.required_exam_id==='string'){enterRestrictedMode(state.required_exam_id);setError('');}}catch{}
    change();
   });
   source.addEventListener('session',()=>{source?.close();change();});
  }
  window.addEventListener('access-mode-changed',change);window.addEventListener('storage',storage);
  const timer=setInterval(change,15000);
  return()=>{window.removeEventListener('access-mode-changed',change);window.removeEventListener('storage',storage);source?.close();channel?.close();clearInterval(timer);};
 },[user?.id,mfaPending]);
 const workspaceAvailable=!loading&&!brandingLoading&&!!user&&maintenance.mode!=='blocked'&&!mfaPending&&!completionBlocked;
 useEffect(()=>{setOpeningClass(false);return()=>classOpenRequest.cancel();},[classOpenRequest,view,user?.id,exam,workspaceAvailable]);
 mayLeaveRef.current=mayLeaveWorkspace;
 async function openManagedClass(id:string,tab?:string){
  if(view!=='admin'||adminBusy||!workspaceAvailable||exam)return;
  const controller=classOpenRequest.begin();setOpeningClass(true);setError('');
  const unregister=navigationGuards.register(()=>{if(classOpenRequest.isCurrent(controller)){classOpenRequest.cancel();setOpeningClass(false);}return true;});
  try{
   const value=await request<Class>(`/classes/${id}`,'GET',undefined,controller.signal);
   if(!classOpenRequest.isCurrent(controller))return;
   unregister();
   if(!mayLeaveRef.current())return;
   setSelected(value);setDestination(tab?{tab}:null);setView('classes');
  }catch(e){if(classOpenRequest.isCurrent(controller))setError((e as Error).message);}
  finally{unregister();if(classOpenRequest.isCurrent(controller)){classOpenRequest.cancel();setOpeningClass(false);}}
 }
 useEffect(()=>{setNavOpen(false);},[exam,view,selected?.id,user?.id,workspaceAvailable,stepup,creating]);
 useEffect(()=>{if(user?.platform_role!=='admin'||exam||mfaPending||completionBlocked){setAlertCount(0);return;}const controller=new AbortController();const read=()=>void request<{unread:number}>('/admin/security/records/alerts?count_only=true','GET',undefined,controller.signal).then(result=>{if(!controller.signal.aborted)setAlertCount(result.unread);}).catch(()=>{});read();const timer=setInterval(read,30000);window.addEventListener('security-alerts-updated',read);return()=>{controller.abort();clearInterval(timer);window.removeEventListener('security-alerts-updated',read);};},[user?.id,user?.platform_role,exam,mfaPending,completionBlocked]);
 useEffect(()=>{const mobile=window.matchMedia('(max-width:760px)');const reset=()=>{if(!mobile.matches)setNavOpen(false);};mobile.addEventListener('change',reset);return()=>mobile.removeEventListener('change',reset);},[]);
 useEffect(()=>{
  if(!navOpen)return;
  const panel=navPanelRef.current,toggle=navToggleRef.current;
  if(!panel)return;
  const oldOverflow=document.body.style.overflow;
  document.body.style.overflow='hidden';
  panel.querySelector<HTMLButtonElement>('.mobile-nav-close')?.focus({preventScroll:true});
  const onKey=(event:KeyboardEvent)=>{
   if(event.defaultPrevented||!panel.isConnected||document.querySelector('dialog[open]'))return;
   if(event.key==='Escape'){event.preventDefault();setNavOpen(false);return;}
   if(event.key!=='Tab')return;
   const targets=Array.from(panel.querySelectorAll<HTMLElement>('a[href],button:not(:disabled),[tabindex]:not([tabindex="-1"])')).filter(el=>el.tabIndex>=0&&el.getClientRects().length>0&&getComputedStyle(el).visibility!=='hidden');
   const first=targets[0],last=targets[targets.length-1];
   if(!first||!last)return;
   if(event.shiftKey&&(document.activeElement===first||!panel.contains(document.activeElement))){event.preventDefault();last.focus();}
   else if(!event.shiftKey&&(document.activeElement===last||!panel.contains(document.activeElement))){event.preventDefault();first.focus();}
  };
  document.addEventListener('keydown',onKey);
  return()=>{
   document.removeEventListener('keydown',onKey);
   document.body.style.overflow=oldOverflow;
   if(toggle?.isConnected&&window.matchMedia('(max-width:760px)').matches&&!document.querySelector('dialog[open]'))toggle.focus({preventScroll:true});
  };
 },[navOpen]);
 
 useEffect(()=>{if(!user&&!loading)void optionsQuery.refetch();},[user,loading]);
 useEffect(()=>{if(!user||exam||mfaPending||completionBlocked||maintenance.mode==='blocked')return;const match=location.pathname.match(/^\/join\/([a-zA-Z0-9-]+)$/);if(!match)return;void request(`/join/${match[1]}`,'POST',{}).then(data=>{setNotice(data.status==='pending'?'入班申请已提交，请等待教师审核。':'已成功加入教学班。');navigate('/',{replace:true});return refresh();}).catch(e=>setError(e.message));},[user?.id,exam,mfaPending,completionBlocked,maintenance.mode,location.pathname,navigate]);
 async function login(e:React.FormEvent){e.preventDefault();if(loginLock.current||logoutBusy||authOptionsPending||authOptionsFailed)return;loginLock.current=true;setLoginBusy(true);setError('');try{if(currentLoginMode==='local'){await request('/auth/local','POST',{username,password});setPassword('');}else if(currentLoginMode==='ldap'&&ldapAvailable){await request(activeLdapSource?`/auth/ldap/${activeLdapSource}`:'/auth/ldap','POST',{username,password});setPassword('');}else{await request('/auth/admin','POST',{token});setToken('');}await refresh(true);}catch(e){setError((e as Error).message);}finally{loginLock.current=false;setLoginBusy(false);}}
 function dismissCreate(){if(createLock.current)return;setCreating(false);setCreateError('');setName('');setDescription('');}
 async function create(e:React.FormEvent){
  e.preventDefault();if(createLock.current)return;
  if(!name.trim()){setCreateError('请输入教学班名称。');return;}
  const owner=activeUserId.current;createLock.current=true;setCreateBusy(true);setCreateError('');
  try{await request('/classes','POST',{name:name.trim(),description});if(activeUserId.current!==owner)return;setCreating(false);setName('');setDescription('');await refresh();}
  catch(e){if(activeUserId.current===owner)setCreateError((e as Error).message);}finally{createLock.current=false;setCreateBusy(false);}
 }
 async function logout(propagateError=false){
  if(logoutLock.current)return;logoutLock.current=true;setLogoutBusy(true);setError('');
  try{await request('/auth/logout','POST',{});++refreshGeneration.current;finishStepup(false);activeUserId.current=null;resetPrivateState();setUser(null);setMfa(null);setExam(null);setMaintenance({mode:'off',message:''});await refresh(true);}
  catch(e){setError((e as Error).message||'退出登录失败，请重试。');if(propagateError)throw e;}finally{logoutLock.current=false;setLogoutBusy(false);}
 }
 function goHome(event:React.MouseEvent<HTMLAnchorElement>){
  if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  event.preventDefault();
  if(exam||!mayLeaveWorkspace())return;
  setView('classes');setSelected(null);setDestination(null);setNavOpen(false);
  if(location.pathname!=='/')navigate('/',{replace:true});
  void refresh();
 }
 const refreshIssue=refreshError?<div role="alert" className="notice"><p>{refreshError}</p><button type="button" className="secondary" onClick={()=>void refresh()}>重新连接</button></div>:null;
 if(loading||brandingLoading)return <div className="center">正在加载…</div>;
 if(!user)return <Homepage branding={branding} invited={!!casReturnTo}><form onSubmit={login}><ShieldCheck size={32}/><h2>{branding.login_form_title}</h2>{branding.login_form_description&&<p className="muted site-description">{branding.login_form_description}</p>}{authOptionsPending?<p role="status" className="muted">正在读取登录方式…</p>:authOptionsFailed?<><ErrorMessage message="暂时无法读取登录方式，请重试。"/><button type="button" className="secondary" onClick={()=>void optionsQuery.refetch()}>重新读取登录方式</button><button type="button" className="secondary" onClick={()=>{setLoginMode('admin');setError('');}}>管理员入口</button></>:<>{options.cas&&<div className="cas-source-list" aria-label="统一身份认证">{(options.cas_sources??[{id:'',label:'统一身份认证登录'}]).map(source=><a key={source.id} className="sso-link" aria-disabled={loginBusy||logoutBusy} onClick={e=>{if(loginBusy||logoutBusy)e.preventDefault();}} href={casLoginHref(source.id||undefined)}>{source.label}<ArrowRight size={16}/></a>)}</div>}{oidcProviders.length>0&&<div className="cas-source-list" aria-label="联合身份认证">{oidcProviders.map(p=><a key={p.id} className="sso-link" aria-disabled={loginBusy||logoutBusy} onClick={e=>{if(loginBusy||logoutBusy)e.preventDefault();}} href={federationHref(p.id,p.protocol)}>{p.label}<ArrowRight size={16}/></a>)}</div>}{accountLogin?<>{currentLoginMode==='ldap'&&ldapProviders.length>0&&<label>认证源<select disabled={loginBusy||logoutBusy} value={activeLdapSource} onChange={e=>setLdapSource(e.target.value)}>{options.ldap&&<option value="">默认 LDAP 目录</option>}{ldapProviders.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>}<label>{currentLoginMode==='local'?'本地账号':'机构账号'}<input required disabled={loginBusy||logoutBusy} autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)}/></label><label>密码<input type="password" required disabled={loginBusy||logoutBusy} autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)}/></label></>:<label>管理员密钥<input type="password" required disabled={loginBusy||logoutBusy} autoComplete="current-password" value={token} onChange={e=>setToken(e.target.value)}/></label>}<ErrorMessage message={error}/>{refreshIssue}<Button type="submit" disabled={loginBusy||logoutBusy}>{loginBusy?'正在登录…':branding.login_button} <ArrowRight size={16}/></Button>{ldapAvailable&&currentLoginMode!=='ldap'&&<button className="secondary" type="button" disabled={loginBusy} style={{marginTop:8}} onClick={()=>{setPassword('');setToken('');setError('');setLoginMode('ldap');}}>使用机构账号登录</button>}{options.local&&currentLoginMode!=='local'&&<button className="secondary" type="button" disabled={loginBusy} style={{marginTop:8}} onClick={()=>{setPassword('');setToken('');setError('');setLoginMode('local');}}>使用本地账号登录</button>}{currentLoginMode!=='admin'&&<button className="secondary" type="button" disabled={loginBusy} style={{marginTop:8}} onClick={()=>{setPassword('');setToken('');setError('');setLoginMode('admin');}}>管理员入口</button>}</>}</form></Homepage>;
 if(maintenance.mode==='blocked')return <div className="center"><div className="dialog"><ShieldCheck size={32}/><h2>系统维护中</h2><p>{maintenance.message}</p><ErrorMessage message={error}/>{refreshIssue}<div className="row-actions"><button type="button" disabled={logoutBusy} onClick={()=>void refresh(true)}>重新检查</button><button type="button" className="secondary" disabled={logoutBusy} onClick={()=>void logout()}>{logoutBusy?'正在退出…':'退出登录'}</button></div></div></div>;
 if(mfaPending)return <main className="mfa-entry"><div className="mfa-entry-brand"><BrandMark branding={branding}/></div><div className="mfa-entry-card"><ErrorMessage message={error}/>{refreshIssue}<MfaSecurity mode="login" onVerified={()=>void refresh(true)} onLogout={()=>void logout()}/></div><BrandFooter text={branding.footer}/></main>;
 const stepupDialog=stepup?<Modal title="确认身份" className="mfa-dialog" onDismiss={()=>finishStepup(false)}><div className="dialog"><MfaSecurity mode="stepup" onVerified={()=>finishStepup(true)}/><button type="button" className="secondary mfa-cancel" onClick={()=>finishStepup(false)}>取消操作</button></div></Modal>:null;
 if(completionBlocked&&completion)return <main className="mfa-entry"><div className="mfa-entry-brand"><BrandMark branding={branding}/></div><EmailCompletion key={user.id} email={user.email??''} verificationRequired={completion.verification_required} readOnly={maintenance.mode==='read_only'} onSaved={()=>void refresh(true)} onLogout={()=>logout(true)}/>{stepupDialog}<BrandFooter text={branding.footer}/></main>;
 const teacher=['admin','teacher'].includes(user.platform_role);
 return <NavigationGuardContext.Provider value={navigationGuards}><CurrentAvatarContext.Provider key={user.id} value={{name:user.display_name,username:user.username,userId:user.id,assetId:exam?null:user.avatar_asset_id}}><div className="shell"><div className="mobile-topbar" inert={navOpen}><button ref={navToggleRef} className="icon" aria-label="打开导航" aria-controls="workspace-navigation" aria-expanded={navOpen} onClick={()=>setNavOpen(true)}><Menu size={22}/></button><span className="brand"><BrandMark branding={branding} short/></span><UserIdentity className="mobile-user" name={user.display_name} username={user.username} assetId={exam?null:user.avatar_asset_id} size={28} eager/></div>{navOpen&&<button className="mobile-nav-backdrop" tabIndex={-1} aria-hidden="true" onClick={()=>setNavOpen(false)}/>}<aside ref={navPanelRef} id="workspace-navigation" aria-label="工作区导航" role={navOpen?'dialog':undefined} aria-modal={navOpen||undefined} className={navOpen?'mobile-open':''}><div className="mobile-nav-heading">{exam?<span className="brand"><BrandMark branding={branding}/></span>:<a className="brand" href="/" onClick={goHome}><BrandMark branding={branding}/></a>}<button className="icon mobile-nav-close" aria-label="关闭导航" onClick={()=>setNavOpen(false)}><X size={20}/></button></div>{exam?<span className="brand desktop-brand"><BrandMark branding={branding}/></span>:<a className="brand desktop-brand" href="/" onClick={goHome}><BrandMark branding={branding}/></a>}<p className="nav-label">{branding.workspace_label}</p>{!exam&&<><button aria-current={view==='classes'?'page':undefined} className={'nav '+(view==='classes'?'active':'')} onClick={()=>{if(!mayLeaveWorkspace())return;setView('classes');setSelected(null);setNavOpen(false);void refresh();}}><BookOpen size={18}/><span className="site-nav-title">{branding.home_title}</span></button>{siteAllows('workspace')&&<button aria-current={view==='tasks'?'page':undefined} className={'nav '+(view==='tasks'?'active':'')} onClick={()=>{if(!mayLeaveWorkspace())return;setView('tasks');setSelected(null);setDestination(null);setNavOpen(false);}}><CalendarDays size={18}/>事务中心</button>}{siteAllows('notifications')&&<button aria-label="消息中心" aria-current={view==='notifications'?'page':undefined} aria-description={unreadCount>0?unreadCount+' 条未读消息':undefined} className={'nav '+(view==='notifications'?'active':'')} onClick={()=>{if(!mayLeaveWorkspace())return;setView('notifications');setSelected(null);setDestination(null);setNavOpen(false);}}><Bell size={18}/><span>消息中心</span>{unreadCount>0&&<span className="nav-unread" title={unreadCount+' 条未读消息'} aria-hidden="true">{unreadCount>99?'99+':unreadCount}</span>}</button>}{teacher&&siteAllows('content')&&<button aria-current={view==='library'?'page':undefined} className={'nav '+(view==='library'?'active':'')} onClick={()=>{if(!mayLeaveWorkspace())return;setView('library');setSelected(null);setNavOpen(false);}}><LibraryBig size={18}/>共享内容库</button>}{teacher&&siteAllows('integrations')&&<button aria-current={view==='integrations'?'page':undefined} className={'nav '+(view==='integrations'?'active':'')} onClick={()=>{if(!mayLeaveWorkspace())return;setView('integrations');setSelected(null);setDestination(null);setNavOpen(false);}}><Plug size={18}/>外部接入</button>}{hasAdministration(user)&&<button aria-current={view==='admin'?'page':undefined} className={'nav '+(view==='admin'?'active':'')} onClick={()=>{if(view==='admin'){setNavOpen(false);return;}if(!mayLeaveWorkspace())return;setAlertNavigation(0);setView('admin');setSelected(null);setNavOpen(false);}}><ShieldCheck size={18}/>系统管理</button>}{siteAllows('recycle')&&<button aria-current={view==='recycle'?'page':undefined} className={'nav '+(view==='recycle'?'active':'')} onClick={()=>{if(!mayLeaveWorkspace())return;setView('recycle');setSelected(null);setDestination(null);setNavOpen(false);}}><Trash2 size={18}/>回收站</button>}<button aria-current={view==='profile'?'page':undefined} className={'nav '+(view==='profile'?'active':'')} onClick={()=>{if(!mayLeaveWorkspace())return;setView('profile');setSelected(null);setDestination(null);setNavOpen(false);}}><UserRound size={18}/>个人资料</button></>}<div className="profile"><UserIdentity name={user.display_name} username={user.username} assetId={exam?null:user.avatar_asset_id} size={35} eager detail={user.platform_role==='admin'?'系统管理员':user.platform_role==='teacher'?'教师':'学生'}/><button className="icon" aria-label="退出登录" disabled={logoutBusy} onClick={()=>{if(!mayLeaveWorkspace())return;setNavOpen(false);void logout();}}><LogOut size={18}/></button></div></aside><main className="workspace" inert={navOpen}><header><span className="site-breadcrumb"><span className="site-breadcrumb-desktop">{branding.name}</span><span className="site-breadcrumb-mobile">{branding.short_name}</span> / {view==='library'?'共享内容库':view==='tasks'?'事务中心':view==='notifications'?'消息中心':view==='integrations'&&teacher?'外部接入':view==='recycle'?'回收站':view==='profile'?'个人资料':view==='admin'?'系统管理':branding.workspace_label}</span>{branding.workspace_tagline&&<span className="date site-tagline">{branding.workspace_tagline}</span>}</header><ErrorMessage message={error}/>{refreshIssue}{openingClass&&<div className="notice section-actions" role="status"><span>正在读取教学班…</span><button type="button" className="secondary" onClick={()=>{classOpenRequest.cancel();setOpeningClass(false);}}>取消</button></div>}{notice&&<p className="notice" role="status">{notice}</p>}{maintenance.mode==='read_only'&&<p className="notice" role="status">{maintenance.message} 当前仅可进行读取操作。</p>}{user.platform_role==='admin'&&!exam&&alertCount>0&&<div className="security-warning security-alert-notice" role="status"><span>有 {alertCount} 条待处理异常告警。</span><button type="button" className="text-button" onClick={()=>{if(!mayLeaveWorkspace())return;setAlertNavigation(n=>n+1);setView('admin');setSelected(null);setNavOpen(false);}}>查看异常告警</button></div>}
 {exam?<Suspense fallback={<div className="center">正在加载考试…</div>}><SecureExam id={exam}/></Suspense>:<Suspense fallback={<div className="center">正在加载内容…</div>}>{view==='notifications'?<Notifications key={user.id} onUnreadChange={unread=>queryClient.setQueryData(['notification-count',user.id],{unread})}/>:view==='integrations'&&teacher?<Integrations key={user.id} mfaProtected={!!mfa?.required}/>:view==='library'&&teacher?<Library/>:view==='recycle'?<RecycleBin key={user.id} isAdmin={user.platform_role==='admin'}/>:view==='profile'?<ProfileSettings onSecurityChanged={()=>void refresh()} onSaved={profileSaved}/>:view==='admin'&&user.platform_role==='admin'?<AdminUsers key={alertNavigation} initialAlerts={alertNavigation>0} currentUserId={user.id} onProfileSaved={profileSaved} onDirtyChange={setAdminDirty} onBusyChange={setAdminBusy} onOpenClass={openManagedClass}/>:view==='admin'&&hasAdministration(user)?<ScopedAdministration user={user} onDirtyChange={setAdminDirty} onBusyChange={setAdminBusy} onOpenClass={openManagedClass}/>:selected?<Classroom key={selected.id+':'+(selected.my_role??'')+':'+(selected.permissions??[]).join(',')} classroom={selected} userId={user.id} admin={user.platform_role==='admin'} initialTab={destination?.tab} initialAssessmentId={destination?.assessmentId} initialInsightsTab={destination?.insightsTab} backLabel={view==='tasks'?'返回事务中心':'返回教学班'} onDirtyChange={setClassroomDirty} onBack={()=>{setClassroomDirty(false);setSelected(null);setDestination(null);void refresh();}}/>:view==='tasks'?<TaskWorkspace key={user.id} preferences={workspacePreferences} setPreferences={setWorkspacePreferences} onOpen={(c,target)=>{if(!mayLeaveWorkspace())return;setDestination(target);setSelected(c);}}/>:<ClassDirectory branding={branding} classes={classes} templatesEnabled={siteAllows('templates')} teacher={teacher} admin={user.platform_role==='admin'} currentUserId={user.id} onRefresh={()=>void refresh()} onCreate={()=>{setCreateError('');setCreating(true);}} onOpen={c=>{if(!mayLeaveWorkspace())return;setDestination(null);setSelected(c);}}/>}</Suspense>}
 {!exam&&<BrandFooter text={branding.footer}/>}
 {siteAllows('assistant')&&!exam&&!selected&&view!=='integrations'&&view!=='admin'&&view!=='recycle'&&view!=='notifications'&&<Suspense fallback={null}><AskAI key={user.id} classOptions={classes.filter(c=>c.assistant_enabled!==false)} userId={user.id}/></Suspense>}
 {!exam&&maintenance.mode==='off'&&completion?.mode==='remind'&&completion.needs_email&&!completionDismissed&&<EmailCompletion key={user.id} email={user.email??''} verificationRequired={completion.verification_required} onSaved={()=>void refresh(true)} onDismiss={()=>setCompletionDismissed(true)}/>}
 {stepupDialog}
 {!exam&&creating&&<Modal title="创建教学班" onDismiss={dismissCreate}><form className="dialog" onSubmit={create}><h2>创建教学班</h2><label>教学班名称<input autoFocus required maxLength={200} disabled={createBusy} placeholder="例如：2026 年 Java 一班" value={name} onChange={e=>setName(e.target.value)}/></label><label>教学班介绍<textarea disabled={createBusy} value={description} onChange={e=>setDescription(e.target.value)} rows={4}/></label><ErrorMessage message={createError}/><div className="actions"><button type="button" className="secondary" disabled={createBusy} onClick={dismissCreate}>取消</button><button type="submit" disabled={createBusy||!name.trim()}>{createBusy?'正在创建…':'创建教学班'}</button></div></form></Modal>}</main></div></CurrentAvatarContext.Provider></NavigationGuardContext.Provider>;
}
const queryClient=new QueryClient({defaultOptions:{queries:{refetchOnWindowFocus:false,retry:1}}});
declare global { var __smartcourseRoot: ReturnType<typeof createRoot> | undefined; }
globalThis.__smartcourseRoot ??= createRoot(document.getElementById('root')!);
globalThis.__smartcourseRoot.render(<React.StrictMode><QueryClientProvider client={queryClient}><BrowserRouter><App/></BrowserRouter></QueryClientProvider></React.StrictMode>);
