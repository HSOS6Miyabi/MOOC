import {subscribeAccessEvents,type SiteChange} from './lib/accessEvents';
import {ViewportErrors} from './components/VisibleErrors';
import PlainTextArea from "./components/PlainTextArea";
import {installEmbeddedVideoPlayback} from './lib/adaptiveVideoPlayback';
import {allows,useModuleFeatures} from './lib/features';
import {UserIdentity,CurrentAvatarContext} from './components/UserAvatar';
import type {Profile} from './components/ProfileForm';
import AvatarPolicyPrompt,{avatarPromptMode} from './components/AvatarPolicyPrompt';
import React,{useEffect,useId,useLayoutEffect,useMemo,useRef,useState,lazy,Suspense} from 'react';
import {NavigationGuardContext,createNavigationGuards} from './lib/navigationGuard';
import {createRoot} from 'react-dom/client';
import {createBrowserRouter,useBlocker,useLocation,useNavigate,useNavigationType} from 'react-router';
import {RouterProvider} from 'react-router/dom';
import {QueryClient,QueryClientProvider,useQuery} from '@tanstack/react-query';
import {BookOpen,ChevronUp,LogOut,ArrowRight,ShieldCheck,KeyRound,LibraryBig,Menu,X,CalendarDays,UserRound,Plug,Trash2,Bell} from 'lucide-react';
import {request,ApiError,setMfaChallengeHandler,waitForPendingMfaSessionReply,type User} from './lib/api';
import {loginWithPasskey,supportsPasskey,type MfaSession} from './lib/mfa';
import MfaSecurity from './components/MfaSecurity';
import {ErrorMessage} from './components/ui';
import {defaultWorkspacePreferences,type ClassSummary as Class} from './lib/taskWorkspace';
import {parseWorkspaceRoute,workspaceSearch,workspaceHistoryInstance,type WorkspaceRoute,type WorkspaceView,type WorkspaceDestination} from './lib/workspaceRoute';
const ClassDirectory=lazy(()=>import('./screens/ClassDirectory'));
import {loadHomepage,readyHomepage} from './lib/homepageEntry';
const LazyHomepage=lazy(loadHomepage);
import LoginPage,{LoginPasswordField,LoginProviderButton} from './screens/LoginPage';
import {loginColors,type SsoAppearances} from './lib/loginAppearance';
import {Button} from './components/ui/button';
import Modal from './components/Modal';
import EmailCompletion,{type ProfileCompletion,type ProfileEmailProof} from './components/EmailCompletion';
import {BrandMark,BrandFooter,useBranding,useDocumentBranding} from './lib/branding';
import './style.css';
import './workspace-theme.css';
import './scrollbars.css';
import ThemeQuickSwitch from './components/ThemeQuickSwitch';
import ConfirmationDialog from './components/ConfirmationDialog';
import {setWorkspaceThemeSurface} from './lib/workspaceTheme';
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
function WorkspaceStartup(){return <main className="browser-startup" data-stage="workspace" aria-live="polite">
  <img src="/favicon.svg" width="56" height="56" alt=""/>
  <h1>正在加载智慧课程平台</h1>
  <p>正在准备教学空间…</p>
  <div className="startup-track" aria-hidden="true"/>
 </main>;}
function WorkspaceAccountActions({busy,onProfile,onLogout}:{busy:boolean;onProfile:()=>void;onLogout:()=>void}){
 const [open,setOpen]=useState(false),menuId=useId();
 const area=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null);
 const close=()=>{trigger.current?.focus({preventScroll:true});setOpen(false);};
 useEffect(()=>{
  if(!open)return;
  const outside=(event:PointerEvent)=>{if(!area.current?.contains(event.target as Node))setOpen(false);};
  document.addEventListener('pointerdown',outside);
  return()=>document.removeEventListener('pointerdown',outside);
 },[open]);
 return <div className="workspace-account-actions" ref={area}
  onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))setOpen(false);}}
  onKeyDown={event=>{if(open&&event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}}}>
  <button type="button" ref={trigger} className="workspace-account-trigger" aria-label="账户菜单" aria-expanded={open}
   aria-controls={menuId} title="账户菜单" onClick={()=>setOpen(value=>!value)}><ChevronUp size={16} aria-hidden="true"/></button>
  <div id={menuId} role="group" aria-label="账户操作" hidden={!open} className="workspace-account-popover">
   <button type="button" onClick={()=>{close();onProfile();}}><UserRound size={16} aria-hidden="true"/>个人资料</button>
   <button type="button" disabled={busy} onClick={()=>{close();onLogout();}}><LogOut size={16} aria-hidden="true"/>退出登录</button>
  </div>
 </div>;
}

function readProfileEmailProof():ProfileEmailProof|null{
 const params=new URLSearchParams(window.location.hash.slice(1));
 if(!params.has('profile-email-token'))return null;
 window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search);
 const tokens=params.getAll('profile-email-token'),emails=params.getAll('profile-email-address');
 if(tokens.length!==1||emails.length!==1||tokens[0].length>2048||emails[0].length>254)return null;
 return tokens[0]&&emails[0]?{token:tokens[0],email:emails[0]}:null;
}
let initialProfileEmailProof=readProfileEmailProof();

function App(){
 const [emailProof,setEmailProof]=useState<ProfileEmailProof|null>(initialProfileEmailProof);
 useEffect(()=>{
  initialProfileEmailProof=null;
  const update=()=>{const proof=readProfileEmailProof();if(proof)setEmailProof(proof);};
  window.addEventListener('hashchange',update);
  return()=>window.removeEventListener('hashchange',update);
 },[]);
 const finishEmailProof=()=>{setEmailProof(null);void refresh(true);};
 const navigationGuards=useMemo(createNavigationGuards,[]);
 const location=useLocation(),navigate=useNavigate(),navigationType=useNavigationType();
 const route=useMemo(()=>parseWorkspaceRoute(location.search),[location.search]);
 const routeRef=useRef(route);routeRef.current=route;
 const locationRef=useRef(location);locationRef.current=location;
 const locationStamp=JSON.stringify([location.key,location.pathname,location.search,location.hash]);
 const previousHistory=useRef({location:locationStamp,instance:0});
 const historyInstance=workspaceHistoryInstance(previousHistory.current,locationStamp,navigationType);
 useLayoutEffect(()=>{previousHistory.current=historyInstance;},[historyInstance]);
 const view=route.view,destination=route.destination;
 function go(next:WorkspaceRoute,replace=false,flushSync=false){
  const search=workspaceSearch(next);
  const current=locationRef.current;
  if(current.pathname==='/'&&current.search===search&&!current.hash)return;
  void navigate({pathname:'/',search},{replace,flushSync});
 }
 const {branding,loading:brandingLoading}=useBranding();useDocumentBranding(branding);
 const [user,setUser]=useState<User|null>(null),[classes,setClasses]=useState<Class[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[creating,setCreating]=useState(false),[name,setName]=useState(''),[description,setDescription]=useState(''),[exam,setExam]=useState<string|null>(null),[selectedData,setSelected]=useState<Class|null>(null),[notice,setNotice]=useState(''),[navOpen,setNavOpen]=useState(false);
 const navToggleRef=useRef<HTMLButtonElement>(null),navPanelRef=useRef<HTMLElement>(null);
 const selected=selectedData?.id===route.classId?selectedData:null;
 const [classError,setClassError]=useState(''),[classRetry,setClassRetry]=useState(0);
 const selectedRef=useRef(selected);selectedRef.current=selected;
 const [maintenance,setMaintenance]=useState<{mode:string;message:string}>({mode:'off',message:''});
 const [alertCount,setAlertCount]=useState(0);
 const [adminDirty,setAdminDirty]=useState(false),[adminBusy,setAdminBusy]=useState(false),[classroomDirty,setClassroomDirty]=useState(false);
 const [refreshError,setRefreshError]=useState(''),[createError,setCreateError]=useState(''),[createBusy,setCreateBusy]=useState(false),[logoutBusy,setLogoutBusy]=useState(false);
 const [logoutConfirm,setLogoutConfirm]=useState(false);
 const createLock=useRef(false),logoutLock=useRef(false);
 const [mfa,setMfa]=useState<MfaSession|null>(null),[stepup,setStepup]=useState(false);
 const challenge=useRef<{promise:Promise<void>;resolve:()=>void;reject:(e:Error)=>void}|null>(null);
 const [accessStreamRevision,setAccessStreamRevision]=useState(0);
 const mfaPending=!!mfa?.required&&!mfa.verified;
 const [completion,setCompletion]=useState<ProfileCompletion|null>(null),[completionDismissed,setCompletionDismissed]=useState(false);
 const [avatarDismissed,setAvatarDismissed]=useState(false);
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
 const [workspacePreferences,setWorkspacePreferences]=useState(defaultWorkspacePreferences);
 const [loginMode,setLoginMode]=useState<'auto'|'unified'|'local'>('auto'),[ldapSource,setLdapSource]=useState(''),[username,setUsername]=useState(''),[password,setPassword]=useState('');
 const [rememberLogin,setRememberLogin]=useState(false);
 const reconnectTimer=useRef<number|undefined>(undefined),reconnectAttempts=useRef(0);
 const refreshGeneration=useRef(0),activeUserId=useRef<string|null>(null),refreshing=useRef<AbortController|null>(null);
 const casReturnTo=/^\/join\/[a-zA-Z0-9-]+$/.test(location.pathname)?location.pathname:null;
 function casLoginHref(source?:string){const params=new URLSearchParams();if(source)params.set('source',source);if(casReturnTo)params.set('return_to',casReturnTo);addRemember(params);return '/api/v1/auth/cas'+(params.size?'?'+params.toString():'');}
 const optionsQuery=useQuery({queryKey:['auth-options'],enabled:!user,queryFn:()=>request<{cas:boolean;ldap:boolean;local?:boolean;passkey_login?:boolean;remember_login_supported?:boolean;providers?:{id:string;label:string;protocol:'ldap'|'oidc'|'saml'|'oauth2'}[];cas_sources?:{id:string;label:string}[];appearances?:SsoAppearances}>('/auth/options'),staleTime:0,refetchOnMount:'always',refetchOnWindowFocus:true,retry:1});
 const options=optionsQuery.data??{cas:false,ldap:false};
 const ldapProviders=(options.providers??[]).filter(p=>p.protocol==='ldap');
 const ldapAvailable=options.ldap||ldapProviders.length>0;
 const activeLdapSource=ldapSource&&ldapProviders.some(p=>p.id===ldapSource)?ldapSource:options.ldap?'':ldapProviders[0]?.id??'';
 const oidcProviders=(options.providers??[]).filter(p=>p.protocol!=='ldap');
 const optionsUnavailable=optionsQuery.isError;
 const rememberAvailable=!optionsUnavailable&&options.remember_login_supported===true;
 const rememberBody=()=>rememberAvailable?{remember_login:rememberLogin}:{};
 const addRemember=(params:URLSearchParams)=>{if(rememberAvailable)params.set('remember_login',String(rememberLogin));};
 const unifiedConfigured=ldapAvailable||options.cas||oidcProviders.length>0;
 const unifiedAvailable=!optionsUnavailable&&unifiedConfigured;
 const currentLoginMode=loginMode==='local'?'local':unifiedConfigured?'unified':'local';
 function selectLoginTab(mode:'unified'|'local'){if(loginBusy||logoutBusy||(mode==='unified'&&!unifiedAvailable))return;if(currentLoginMode!==mode||(mode==='local'&&optionsUnavailable&&loginMode!=='local'))setPassword('');setLoginMode(mode);setError('');}
 const protectedWorkspace=location.pathname==='/'&&(route.view!=='classes'||!!route.classId);
 const loginPage=location.pathname==='/login'||location.pathname==='/login/'||!!casReturnTo||location.hash==='#login'||protectedWorkspace;
 useLayoutEffect(()=>{
  if(loading||brandingLoading||(!user&&refreshError))return;
  const root=document.documentElement;
  if(user){
   root.style.removeProperty('--page-background');
   root.style.removeProperty('--page-foreground');
   root.style.removeProperty('color-scheme');
   setWorkspaceThemeSurface(true);
   return;
  }
  setWorkspaceThemeSurface(false);
  const background=loginPage?loginColors(branding.login_accent_color,branding.login_background_color).panel:'#07111f';
  const foreground='#edf5ff';
  const scheme='dark';
  root.style.setProperty('--page-background',background);
  root.style.setProperty('--page-foreground',foreground);
  root.style.colorScheme=scheme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',background);
  for(const storage of ['localStorage','sessionStorage'] as const){try{window[storage].setItem('smartcourse.surface.'+(loginPage?'login':'home'),JSON.stringify({background,foreground,scheme}));}catch{}}
 },[loading,brandingLoading,user,refreshError,loginPage,branding.login_accent_color,branding.login_background_color]);
 useEffect(()=>{
  if(loading||(!user&&refreshError))return;
  if(user&&(location.pathname==='/login'||location.pathname==='/login/'))void navigate({pathname:'/',search:location.search},{replace:true});
  else if(!user&&location.pathname==='/'&&(location.hash==='#login'||protectedWorkspace))void navigate({pathname:'/login',search:location.search},{replace:true});
 },[loading,user,refreshError,location.pathname,location.search,location.hash,protectedWorkspace,navigate]);
 const [loginBusy,setLoginBusy]=useState(false),loginLock=useRef(false);
 const passkeyAttempt=useRef<AbortController|null>(null);
 const passkeyFocus=useRef<{button:HTMLButtonElement;route:string}|null>(null);
 useEffect(()=>()=>{passkeyAttempt.current?.abort();},[loginPage]);
 useLayoutEffect(()=>{
  if(loginBusy||logoutBusy)return;
  const target=passkeyFocus.current;passkeyFocus.current=null;
  if(!target||!loginPage||user||target.route!==locationStamp||!target.button.isConnected||target.button.disabled||!document.hasFocus())return;
  const active=document.activeElement;
  if(!active||active===document.body||active===document.documentElement)target.button.focus({preventScroll:true});
 },[loginBusy,logoutBusy,loginPage,locationStamp,user]);
 const authOptionsPending=!optionsQuery.data&&(optionsQuery.isPending||optionsQuery.isFetching)&&loginMode==='auto';
 const authOptionsFailed=optionsUnavailable&&loginMode!=='local';
 function federationHref(id:string,protocol:string){const params=new URLSearchParams();if(casReturnTo)params.set('return_to',casReturnTo);addRemember(params);return '/api/v1/auth/'+(protocol==='oauth2'?'oauth2':'oidc')+'/'+id+(params.size?'?'+params.toString():'');}
 const siteFeatures=useModuleFeatures(undefined,!!user&&!exam&&!mfaPending&&!completionBlocked&&maintenance.mode!=='blocked');
 const siteAllows=(id:string)=>allows(siteFeatures.data,id);
 useEffect(()=>{if(!siteFeatures.data)return;const key=({tasks:'workspace',notifications:'notifications',library:'content',integrations:'integrations',recycle:'recycle'} as Record<string,string>)[view];if(key&&!siteAllows(key))go({view:'classes'},true);},[siteFeatures.data,view]);
 const notificationQuery=useQuery({queryKey:['notification-count',user?.id],queryFn:({signal})=>request<{unread:number}>('/notifications?count_only=true','GET',undefined,signal),enabled:!!user&&!exam&&!mfaPending&&!completionBlocked&&maintenance.mode!=='blocked'&&siteAllows('notifications'),retry:false});
 const unreadCount=!exam&&!mfaPending&&!completionBlocked&&maintenance.mode!=='blocked'?(notificationQuery.data?.unread??0):0;
 const [inboxRevision,setInboxRevision]=useState(0);
 function updateUnreadCount(count?:number){
  if(!user||activeUserId.current!==user.id)return;
  const queryKey=['notification-count',user.id];
  const filters={queryKey,exact:true};
  void queryClient.cancelQueries(filters);
  if(count===undefined){
   void queryClient.invalidateQueries(filters);
   setInboxRevision(value=>value+1);
  }else queryClient.setQueryData(queryKey,{unread:count});
 }
 function profileSaved(value:Profile){
  setUser(current=>current?.id===value.id?{...current,display_name:value.display_name,avatar_asset_id:value.avatar_asset_id,student_no:value.student_no}:current);
  setClasses(previous=>previous.map(c=>c.owner_id===value.id?{...c,owner_name:value.display_name,owner_avatar_asset_id:value.avatar_asset_id}:c));
  setSelected(previous=>previous?.owner_id===value.id?{...previous,owner_name:value.display_name,owner_avatar_asset_id:value.avatar_asset_id}:previous);
  void refresh();
 }
 const createDirty=creating&&!!(name.trim()||description.trim());
 function canDismissCreate(){
  return !createLock.current&&(!createDirty||window.confirm('教学班尚未创建，是否放弃输入的内容？'));
 }
 function mayLeaveWorkspace(){
  if(stepup||!canDismissCreate())return false;
  if(!navigationGuards.check())return false;
  if(view==='admin'&&(adminBusy||(adminDirty&&!window.confirm('系统管理中有未保存的修改，是否放弃？'))))return false;
  return !selected||!classroomDirty||window.confirm('教学班中有未保存的修改，是否放弃？');
 }
 useEffect(()=>{if(!(view==='admin'&&(adminDirty||adminBusy))&&!(selected&&classroomDirty)&&!createDirty&&!createBusy)return;const guard=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);},[view,adminDirty,adminBusy,selected?.id,classroomDirty,createDirty,createBusy]);
 function resetPrivateState(){
  setCompletion(null);setCompletionDismissed(false);setAvatarDismissed(false);
  queryClient.removeQueries({predicate:query=>!['auth-options','site-branding'].includes(String(query.queryKey[0]))});
  selectedRef.current=null;setExam(null);setClasses([]);setSelected(null);setCreating(false);setNotice('');setError('');setCreateError('');setName('');setDescription('');setClassroomDirty(false);setAdminDirty(false);setAdminBusy(false);setAlertCount(0);setWorkspacePreferences(defaultWorkspacePreferences());
 }
 function enterRestrictedMode(id:string){setWorkspacePreferences(defaultWorkspacePreferences());setExam(id);setSelected(null);go({view:'classes'},true);setCreating(false);setClasses([]);setNotice('');setClassroomDirty(false);setAdminDirty(false);setAdminBusy(false);}
 async function refresh(initial=false){
  window.clearTimeout(reconnectTimer.current);
  const generation=++refreshGeneration.current;if(initial)setLoading(true);
  refreshing.current?.abort();
  const controller=new AbortController();refreshing.current=controller;
  const deadline=window.setTimeout(()=>controller.abort(),15000);
  let authenticated:User|null=null;
  try{
   const me=await request('/me','GET',undefined,controller.signal);if(generation!==refreshGeneration.current)return;
   authenticated=me.user;setRefreshError('');
   if(activeUserId.current!==me.user.id){finishStepup(false);resetPrivateState();setUser(null);setLoading(true);activeUserId.current=me.user.id;}
   setMaintenance({mode:me.maintenance_mode||'off',message:me.maintenance_message||''});
   setMfa(me.mfa??null);
   setCompletion(me.profile_completion??null);
   if(!me.profile_completion?.needs_email)setCompletionDismissed(false);
   if(me.maintenance_mode==='blocked'){finishStepup(false);setUser(me.user);setClasses([]);setExam(null);setSelected(null);setCreating(false);return;}
   if(me.mfa?.required&&!me.mfa.verified){finishStepup(false);setUser(me.user);setClasses([]);setExam(null);setSelected(null);setCreating(false);return;}
   if(me.required_exam_id){setUser(me.user);enterRestrictedMode(me.required_exam_id);}
   else if(me.profile_completion?.mode==='required'&&me.profile_completion.needs_email){setUser(me.user);setClasses([]);setExam(null);setSelected(null);setCreating(false);return;}
   else{
    const data=await request('/classes','GET',undefined,controller.signal);if(generation!==refreshGeneration.current)return;
    const current=selectedRef.current;
    if(current){
     let next:Class|undefined=data.items.find((c:Class)=>c.id===current.id);
     if(!next){try{next=await request<Class>(`/classes/${current.id}`,"GET",undefined,controller.signal);}catch(e){if(!(e instanceof ApiError)||![403,404].includes(e.status))throw e;}}
     if(generation!==refreshGeneration.current)return;
     if(!next){setSelected(value=>value?.id===current.id?null:value);if(routeRef.current.classId===current.id)setClassError('当前教学班已不可访问。');}
     else {const updated=next;setSelected(value=>{if(value?.id!==current.id)return value;const merged={...value,...updated,my_role:updated.my_role,permissions:updated.permissions};return JSON.stringify(merged)===JSON.stringify(value)?value:merged;});}
    }
    setUser(me.user);setClasses(data.items);setExam(null);
   }
  }catch(failure){
   if(generation!==refreshGeneration.current)return;
   const error=controller.signal.aborted?new ApiError('账户信息读取超时，请重试。',408):failure;
   if(!authenticated&&error instanceof ApiError&&error.status===401){reconnectAttempts.current=0;finishStepup(false);activeUserId.current=null;resetPrivateState();setMfa(null);setMaintenance({mode:'off',message:''});setUser(null);setExam(null);setRefreshError('');}
   else {
    if(authenticated)setUser(authenticated);
    const transient=error instanceof ApiError&&(error.status>=500||[0,200,401,408].includes(error.status));
    const willRetry=transient&&reconnectAttempts.current<5;
    setRefreshError(willRetry?'正在重新连接教学平台…':transient?'暂时无法连接教学平台，请手动重试。':(error as Error).message||'暂时无法连接服务，请稍后重试。');
    if(willRetry){
     const delay=Math.min(1000*2**reconnectAttempts.current++,10000);
     reconnectTimer.current=window.setTimeout(()=>{if(generation===refreshGeneration.current)void refresh();},delay);
    }
   }
   return;
  }finally{window.clearTimeout(deadline);if(refreshing.current===controller)refreshing.current=null;if(generation===refreshGeneration.current)setLoading(false);}
  reconnectAttempts.current=0;
 }
 useEffect(()=>{
  void refresh(true);
  const online=()=>void refresh();
  window.addEventListener('online',online);
  return()=>{++refreshGeneration.current;refreshing.current?.abort();window.clearTimeout(reconnectTimer.current);window.removeEventListener('online',online);};
 },[]);
 useEffect(()=>{
  if(!user||mfaPending)return;const change=()=>void refresh();
  let subscribed=true;
  const userId=user.id;
  const revalidateSession=async()=>{
   // An old-token stream can end before the local MFA response installs its replacement cookie.
   // Never treat the new session as valid here: re-read /me, including on rejection or timeout.
   await waitForPendingMfaSessionReply();
   if(!subscribed||activeUserId.current!==userId)return;
   await refresh();
  };
  const sessionEnded=async()=>{
   await revalidateSession();
   if(subscribed&&activeUserId.current===userId)setAccessStreamRevision(value=>value+1);
  };
  const storage=(event:StorageEvent)=>{if(event.key==='smartcourse-access-mode-changed')change();};
  let channel:BroadcastChannel|null=null;
  try{channel=new BroadcastChannel('smartcourse-access-mode');channel.onmessage=change;}catch{}
  const notifyAccess=(detail:{connected:boolean;accessMode?:'normal'|'exam';requiredExamId?:string|null})=>{
   window.dispatchEvent(new CustomEvent('smartcourse-access-updated',{detail}));
  };
  const notifySite=(topic:SiteChange)=>{
   window.dispatchEvent(new CustomEvent('smartcourse-site-updated',{detail:{topic}}));
   if(topic==='notifications')void queryClient.invalidateQueries({queryKey:['notification-count']});
   else if(topic==='admin_alerts')window.dispatchEvent(new Event('security-alerts-updated'));
   else if(topic==='branding')void queryClient.invalidateQueries({queryKey:['site-branding']});
   else if(topic==='features')void queryClient.invalidateQueries({queryKey:['features']});
  };
  const unsubscribe=subscribeAccessEvents((raw,reconnected)=>{
   try{
    const state=JSON.parse(raw);
    if(state?.access_mode==='normal'||state?.access_mode==='exam'){
     const requiredExamId=typeof state.required_exam_id==='string'?state.required_exam_id:null;
     if(requiredExamId){enterRestrictedMode(requiredExamId);setError('');}
     notifyAccess({connected:true,accessMode:state.access_mode,requiredExamId});
     if(reconnected&&state.access_mode==='normal'){
      // One reconciliation after a real disconnect, not a background refresh.
      for(const topic of ['notifications','branding','features','encoders','admin_alerts','admin_scheduler','admin_knowledge'] as const)notifySite(topic);
     }
    }
   }catch{}
   change();
  },()=>void sessionEnded(),()=>notifyAccess({connected:false}),notifySite,()=>void revalidateSession());
  window.addEventListener('access-mode-changed',change);window.addEventListener('storage',storage);
  return()=>{subscribed=false;window.removeEventListener('access-mode-changed',change);window.removeEventListener('storage',storage);unsubscribe();channel?.close();};
 },[user?.id,mfaPending,accessStreamRevision]);
 const workspaceAvailable=!loading&&!brandingLoading&&!!user&&maintenance.mode!=='blocked'&&!mfaPending&&!completionBlocked;
 const blocker=useBlocker(({currentLocation,nextLocation,historyAction})=>historyAction==='POP'&&!!user&&(!!exam||(currentLocation.key!==nextLocation.key&&!mayLeaveWorkspace())));
 useEffect(()=>{if(blocker.state==='blocked')blocker.reset();},[blocker]);
 useEffect(()=>{
  if(!workspaceAvailable||exam||!user)return;
  if((['library','integrations'].includes(view)&&!['admin','teacher'].includes(user.platform_role))||(view==='admin'&&!hasAdministration(user)))go({view:'classes'},true);
 },[workspaceAvailable,exam,user?.platform_role,user?.permission_codes?.join(','),view]);
 useEffect(()=>{
  if(!workspaceAvailable||exam||!route.classId){setSelected(null);setClassError('');return;}
  const id=route.classId,controller=new AbortController();
  setClassError('');
  void request<Class>(`/classes/${id}`,'GET',undefined,controller.signal).then(value=>{if(!controller.signal.aborted)setSelected(value);}).catch(e=>{if(!controller.signal.aborted){setSelected(null);setClassError(e.message);}});
  return()=>controller.abort();
 },[workspaceAvailable,exam,route.classId,user?.id,classRetry]);
 function showWorkspace(next:WorkspaceView,section?:string){
  if(exam||!mayLeaveWorkspace())return;
  dismissCreate();setNavOpen(false);setError('');go({view:next,...(section?{section}:{})});
  if(next==='classes')void refresh();
 }
 function openClass(id:string,target?:WorkspaceDestination,origin:WorkspaceView='classes',summary?:Class){
  if(exam||!mayLeaveWorkspace())return;
  if(summary)setSelected(summary);setClassError('');setNavOpen(false);dismissCreate();
  go({view:origin,classId:id,destination:target??{tab:'content'}});
 }
 function updateDestination(next:WorkspaceDestination){if(route.classId&&!exam&&routeRef.current.classId===route.classId&&routeRef.current.view===view)go({view,classId:route.classId,destination:next},false,true);}
 useEffect(()=>{if(navigationType==='POP'&&creating){dismissCreate();}},[historyInstance.instance]);
 useEffect(()=>{setNavOpen(false);setLogoutConfirm(false);},[exam,view,route.classId,user?.id,workspaceAvailable,stepup,creating]);
 useEffect(()=>{if(user?.platform_role!=='admin'||exam||mfaPending||completionBlocked){setAlertCount(0);return;}const controller=new AbortController();const read=()=>void request<{unread:number}>('/admin/security/records/alerts?count_only=true','GET',undefined,controller.signal).then(result=>{if(!controller.signal.aborted)setAlertCount(result.unread);}).catch(()=>{});read();window.addEventListener('security-alerts-updated',read);return()=>{controller.abort();window.removeEventListener('security-alerts-updated',read);};},[user?.id,user?.platform_role,exam,mfaPending,completionBlocked]);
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
 
 useEffect(()=>{if(!user||exam||mfaPending||completionBlocked||maintenance.mode==='blocked')return;const match=location.pathname.match(/^\/join\/([a-zA-Z0-9-]+)$/);if(!match)return;void request(`/join/${match[1]}`,'POST',{}).then(data=>{setNotice(data.status==='pending'?'入班申请已提交，请等待教师审核。':'已成功加入教学班。');navigate('/',{replace:true});return refresh();}).catch(e=>setError(e.message));},[user?.id,exam,mfaPending,completionBlocked,maintenance.mode,location.pathname,navigate]);
 async function login(e:React.FormEvent){e.preventDefault();if(loginLock.current||logoutBusy||authOptionsPending||authOptionsFailed||(currentLoginMode==='unified'&&(!ldapAvailable||optionsUnavailable)))return;loginLock.current=true;setLoginBusy(true);setError('');try{if(currentLoginMode==='local'){if(username.trim().toLowerCase()==='admin')await request('/auth/admin','POST',{token:password,...rememberBody()});else await request('/auth/local','POST',{username,password,...rememberBody()});}else if(ldapAvailable&&!optionsUnavailable){await request(activeLdapSource?`/auth/ldap/${activeLdapSource}`:'/auth/ldap','POST',{username,password,...rememberBody()});}setPassword('');setRememberLogin(false);await refresh(true);}catch(e){setError((e as Error).message);}finally{loginLock.current=false;setLoginBusy(false);}}
 function cancelCreate(){if(canDismissCreate())dismissCreate();}
 function dismissCreate(){if(createLock.current)return;setCreating(false);setCreateError('');setName('');setDescription('');}
 async function create(e:React.FormEvent){
  e.preventDefault();if(createLock.current)return;
  if(!name.trim()){setCreateError('请输入教学班名称。');return;}
  const owner=activeUserId.current;createLock.current=true;setCreateBusy(true);setCreateError('');
  try{await request('/classes','POST',{name:name.trim(),description});if(activeUserId.current!==owner)return;setCreating(false);setName('');setDescription('');await refresh();}
  catch(e){if(activeUserId.current===owner)setCreateError((e as Error).message);}finally{createLock.current=false;setCreateBusy(false);}
 }
 function confirmWorkspaceLogout(){
  setLogoutConfirm(false);
  if(exam||logoutLock.current||!mayLeaveWorkspace())return;
  setNavOpen(false);
  void logout();
 }
 async function logout(propagateError=false){
  setEmailProof(null);
  if(logoutLock.current)return;logoutLock.current=true;setLogoutBusy(true);setError('');
  try{await request('/auth/logout','POST',{});go({view:'classes'},true);++refreshGeneration.current;refreshing.current?.abort();window.clearTimeout(reconnectTimer.current);finishStepup(false);activeUserId.current=null;resetPrivateState();setUser(null);setMfa(null);setExam(null);setMaintenance({mode:'off',message:''});await refresh(true);}
  catch(e){setError((e as Error).message||'退出登录失败，请重试。');if(propagateError)throw e;}finally{logoutLock.current=false;setLogoutBusy(false);}
 }
 async function passkeyLogin(button:HTMLButtonElement){
  if(loginLock.current||logoutBusy||optionsUnavailable||!options.passkey_login||!supportsPasskey())return;
  const controller=new AbortController();passkeyAttempt.current=controller;
  const movedToAnotherControl=(target:EventTarget|null)=>target!==null&&target!==button&&target!==document.body&&target!==document.documentElement;
  let movedFocus=movedToAnotherControl(document.activeElement);
  const onFocus=(event:FocusEvent)=>{if(movedToAnotherControl(event.target))movedFocus=true;};
  document.addEventListener('focusin',onFocus);
  loginLock.current=true;setLoginBusy(true);setError('');
  try{await loginWithPasskey(controller.signal,rememberAvailable?rememberLogin:undefined);if(!controller.signal.aborted){setPassword('');setRememberLogin(false);await refresh(true);}}
  catch(reason){if(!controller.signal.aborted){const cancelled=reason instanceof DOMException&&(reason.name==='NotAllowedError'||reason.name==='AbortError');if(cancelled&&!movedFocus)passkeyFocus.current={button,route:locationStamp};setError(cancelled?'未完成通行密钥登录，可重试或使用原登录方式。':reason instanceof Error?reason.message:'通行密钥登录未完成。');}}
  finally{document.removeEventListener('focusin',onFocus);if(passkeyAttempt.current===controller){passkeyAttempt.current=null;loginLock.current=false;setLoginBusy(false);}}
 }
 const refreshIssue=refreshError?<div role="alert" className="notice"><p>{refreshError}</p><button type="button" className="secondary" onClick={()=>void refresh()}>重新连接</button></div>:null;
 if(loading||brandingLoading)return <WorkspaceStartup/>;
 if(!user&&refreshError)return <main className="center"><div className="dialog">{refreshIssue}</div></main>;
 if(!user&&!loginPage){
  const Homepage=readyHomepage();
  return Homepage?<Homepage branding={branding}/>:<Suspense fallback={<WorkspaceStartup/>}><LazyHomepage branding={branding}/></Suspense>;
 }
 if(!user){
  const rememberControl=<label className="login-remember"><input type="checkbox" name="remember" checked={rememberAvailable&&rememberLogin} disabled={!rememberAvailable||authOptionsPending||loginBusy||logoutBusy} onChange={event=>setRememberLogin(event.target.checked)} aria-labelledby="login-remember-title" aria-describedby="login-remember-help"/><span><span id="login-remember-title" className="login-remember-title">记住登录</span><small id="login-remember-help">{rememberAvailable?'仅建议在私人设备使用':'当前暂不可用'}</small></span></label>;
  return <LoginPage branding={branding} invited={!!casReturnTo}>
  <form onSubmit={login}>
   <h2>{branding.login_form_title}</h2>
   {branding.login_form_description&&<p className="muted site-description">{branding.login_form_description}</p>}
   <div className="login-methods" role="group" aria-label="登录方式">
    <div className="login-method-tabs" role="tablist" aria-label="账号登录方式" onKeyDown={event=>{
     if(authOptionsPending||loginBusy||logoutBusy)return;
     let target:'unified'|'local'|null=null;
     if(event.key==='Home')target=unifiedAvailable?'unified':'local';
     else if(event.key==='End')target='local';
     else if(event.key==='ArrowLeft'||event.key==='ArrowRight')target=unifiedAvailable?(currentLoginMode==='local'?'unified':'local'):'local';
     if(target){event.preventDefault();selectLoginTab(target);document.getElementById('login-tab-'+target)?.focus();}
    }}>
     <button id="login-tab-unified" type="button" role="tab" aria-controls="login-panel-unified" aria-selected={currentLoginMode==='unified'&&!authOptionsFailed} tabIndex={currentLoginMode==='unified'&&!authOptionsFailed?0:-1} disabled={authOptionsPending||!unifiedAvailable||loginBusy||logoutBusy} onClick={()=>selectLoginTab('unified')}>统一认证</button>
     <button id="login-tab-local" type="button" role="tab" aria-controls="login-panel-local" aria-selected={currentLoginMode==='local'&&!authOptionsFailed} tabIndex={currentLoginMode==='local'||authOptionsFailed?0:-1} disabled={authOptionsPending||loginBusy||logoutBusy} onClick={()=>selectLoginTab('local')}>密码登录</button>
    </div>
    <button type="button" className="login-passkey-button" disabled={authOptionsPending||optionsUnavailable||loginBusy||logoutBusy||!options.passkey_login||!supportsPasskey()} title={optionsUnavailable||!options.passkey_login||!supportsPasskey()?'当前站点或设备尚不支持通行密钥登录':undefined} onClick={event=>void passkeyLogin(event.currentTarget)}><KeyRound size={16} aria-hidden="true"/>通行密钥</button>
   </div>
   {authOptionsPending?<p role="status" className="muted">正在读取登录方式…</p>:authOptionsFailed?<><ErrorMessage message="暂时无法读取登录方式，请重试。"/><button type="button" className="secondary" onClick={()=>void optionsQuery.refetch()}>重新读取登录方式</button></>:null}
   {(authOptionsPending||authOptionsFailed)&&rememberControl}
   <div id="login-panel-unified" role="tabpanel" aria-labelledby="login-tab-unified" hidden={authOptionsPending||authOptionsFailed||currentLoginMode!=='unified'}>
    {!authOptionsPending&&!authOptionsFailed&&currentLoginMode==='unified'&&<>
     {(options.cas||oidcProviders.length>0)&&<div className="cas-source-list login-provider-list" aria-label="单点登录">
      {options.cas&&(options.cas_sources??[{id:'',label:'统一身份认证登录'}]).map(source=><LoginProviderButton key={'cas:'+source.id} protocol="cas" label={source.label} appearance={options.appearances?.['cas:'+(source.id||'default')]} href={casLoginHref(source.id||undefined)} disabled={loginBusy||logoutBusy}/>)}
      {oidcProviders.map(p=><LoginProviderButton key={p.protocol+':'+p.id} protocol={p.protocol as 'oidc'|'saml'|'oauth2'} label={p.label} appearance={options.appearances?.['federation:'+p.id]} href={federationHref(p.id,p.protocol)} disabled={loginBusy||logoutBusy}/>)}
     </div>}
     {ldapAvailable&&<div className={(options.cas||oidcProviders.length>0)?'login-ldap-fields':''}>
      {ldapProviders.length>0&&<label>认证源<select disabled={loginBusy||logoutBusy} value={activeLdapSource} onChange={e=>{setLdapSource(e.target.value);setPassword('');setError('');}}>{options.ldap&&<option value="">默认 LDAP 目录</option>}{ldapProviders.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>}
      <label>机构账号<input name="username" required disabled={loginBusy||logoutBusy} autoComplete="username" placeholder="请输入用户名" value={username} onChange={e=>setUsername(e.target.value)}/></label>
      <LoginPasswordField key={'unified:'+activeLdapSource} value={password} onChange={setPassword} disabled={loginBusy||logoutBusy}/>
      <Button type="submit" disabled={loginBusy||logoutBusy}>{loginBusy?'正在登录…':branding.login_button}<ArrowRight size={16} aria-hidden="true"/></Button>
     </div>}
     {rememberControl}
    </>}
   </div>
   <div id="login-panel-local" role="tabpanel" aria-labelledby="login-tab-local" hidden={authOptionsPending||authOptionsFailed||currentLoginMode!=='local'}>
    {!authOptionsPending&&!authOptionsFailed&&currentLoginMode==='local'&&<>
     <label>用户名或邮箱<input name="username" required disabled={loginBusy||logoutBusy} autoComplete="username" placeholder="请输入用户名或邮箱" value={username} onChange={e=>setUsername(e.target.value)}/></label>
     <LoginPasswordField key="local" value={password} onChange={setPassword} disabled={loginBusy||logoutBusy}/>
     {rememberControl}
     <Button type="submit" disabled={loginBusy||logoutBusy}>{loginBusy?'正在登录…':branding.login_button}<ArrowRight size={16} aria-hidden="true"/></Button>
    </>}
   </div>
   <ErrorMessage message={error}/>{refreshIssue}
  </form>
 </LoginPage>;
 }
 if(maintenance.mode==='blocked')return <div className="center"><div className="dialog"><ShieldCheck size={32}/><h2>系统维护中</h2><p>{maintenance.message}</p><ErrorMessage message={error}/>{refreshIssue}<div className="row-actions"><button type="button" disabled={logoutBusy} onClick={()=>void refresh(true)}>重新检查</button><button type="button" className="secondary" disabled={logoutBusy} onClick={()=>void logout()}>{logoutBusy?'正在退出…':'退出登录'}</button></div></div></div>;
 if(mfaPending)return <main className="mfa-entry"><div className="mfa-entry-brand"><BrandMark branding={branding}/></div><div className="mfa-entry-card"><ErrorMessage message={error}/>{refreshIssue}<MfaSecurity mode="login" onVerified={()=>void refresh(true)} onLogout={()=>void logout()}/></div><BrandFooter text={branding.footer}/></main>;
 const stepupDialog=stepup?<Modal title="确认身份" className="mfa-dialog" onDismiss={()=>finishStepup(false)}><div className="dialog"><MfaSecurity mode="stepup" onVerified={()=>finishStepup(true)}/><button type="button" className="secondary mfa-cancel" onClick={()=>finishStepup(false)}>取消操作</button></div></Modal>:null;
 if(completionBlocked&&completion)return <main className="mfa-entry"><div className="mfa-entry-brand"><BrandMark branding={branding}/></div><EmailCompletion key={user.id} email={user.email??''} verificationRequired={completion.verification_required} readOnly={maintenance.mode==='read_only'} proof={completion.verification_required?emailProof:null} onDiscardProof={()=>setEmailProof(null)} onSaved={finishEmailProof} onLogout={()=>logout(true)}/>{stepupDialog}<BrandFooter text={branding.footer}/></main>;
 const teacher=['admin','teacher'].includes(user.platform_role);
 // Canonical local accounts use local:; other accounts (including legacy institutional accounts) keep their identity but display the institutional number.
 const footerAccount=/^(?:oidc|cas|ldap):/.test(user.username)?(user.student_no?.trim()||'未设置学工号'):undefined;
 const emailPrompt=!!(completion&&((emailProof&&completion.verification_required)||(completion.mode==='remind'&&completion.needs_email&&!completionDismissed)));
 const avatarMode=avatarPromptMode(branding.avatar_policy,user.avatar_asset_id,avatarDismissed);
 return <NavigationGuardContext.Provider value={navigationGuards}><CurrentAvatarContext.Provider key={user.id} value={{name:user.display_name,username:user.username,userId:user.id,assetId:exam?null:user.avatar_asset_id}}><div className="shell"><div className="mobile-topbar" inert={navOpen}><button ref={navToggleRef} className="icon" aria-label="打开导航" aria-controls="workspace-navigation" aria-expanded={navOpen} onClick={()=>setNavOpen(true)}><Menu size={22}/></button><span className="brand"><BrandMark branding={branding} short/></span><span id="mobile-ai-entry" className="mobile-ai-entry"/><ThemeQuickSwitch location="global"/><button type="button" className="profile-shortcut mobile-profile-shortcut" aria-label="打开个人中心" disabled={!!exam} onClick={()=>showWorkspace('profile')}><UserIdentity className="mobile-user" name={user.display_name} username={user.username} displayAccount={footerAccount} assetId={exam?null:user.avatar_asset_id} size={28} eager/></button></div>{navOpen&&<button className="mobile-nav-backdrop" tabIndex={-1} aria-hidden="true" onClick={()=>setNavOpen(false)}/>}<aside ref={navPanelRef} id="workspace-navigation" aria-label="工作区导航" role={navOpen?'dialog':undefined} aria-modal={navOpen||undefined} className={navOpen?'mobile-open':''}><div className="mobile-nav-heading"><a className="brand" href="/" onClick={e=>{e.preventDefault();showWorkspace('classes');}}><BrandMark branding={branding}/></a><button className="icon mobile-nav-close" aria-label="关闭导航" onClick={()=>setNavOpen(false)}><X size={20}/></button></div><a className="brand desktop-brand" href="/" onClick={e=>{e.preventDefault();showWorkspace('classes');}}><BrandMark branding={branding}/></a><p className="nav-label">{branding.workspace_label}</p>{!exam&&<><button aria-current={view==='classes'?'page':undefined} className={'nav '+(view==='classes'?'active':'')} onClick={()=>showWorkspace('classes')}><BookOpen size={18}/><span className="site-nav-title">{branding.home_title}</span></button>{siteAllows('workspace')&&<button aria-current={view==='tasks'?'page':undefined} className={'nav '+(view==='tasks'?'active':'')} onClick={()=>showWorkspace('tasks')}><CalendarDays size={18}/>事务中心</button>}{siteAllows('notifications')&&<button aria-label="消息中心" aria-current={view==='notifications'?'page':undefined} aria-description={unreadCount>0?unreadCount+' 条未读消息':undefined} className={'nav '+(view==='notifications'?'active':'')} onClick={()=>showWorkspace('notifications')}><Bell size={18}/><span>消息中心</span>{unreadCount>0&&<span className="nav-unread" title={unreadCount+' 条未读消息'} aria-hidden="true">{unreadCount>99?'99+':unreadCount}</span>}</button>}{teacher&&siteAllows('content')&&<button aria-current={view==='library'?'page':undefined} className={'nav '+(view==='library'?'active':'')} onClick={()=>showWorkspace('library')}><LibraryBig size={18}/>共享内容库</button>}{teacher&&siteAllows('integrations')&&<button aria-current={view==='integrations'?'page':undefined} className={'nav '+(view==='integrations'?'active':'')} onClick={()=>showWorkspace('integrations')}><Plug size={18}/>外部接入</button>}{hasAdministration(user)&&<button aria-current={view==='admin'?'page':undefined} className={'nav '+(view==='admin'?'active':'')} onClick={()=>{if(view==='admin'){setNavOpen(false);return;}showWorkspace('admin');}}><ShieldCheck size={18}/>系统管理</button>}{siteAllows('recycle')&&<button aria-current={view==='recycle'?'page':undefined} className={'nav '+(view==='recycle'?'active':'')} onClick={()=>showWorkspace('recycle')}><Trash2 size={18}/>回收站</button>}<button aria-current={view==='profile'?'page':undefined} className={'nav '+(view==='profile'?'active':'')} onClick={()=>showWorkspace('profile')}><UserRound size={18}/>个人资料</button></>}<div className="profile"><button type="button" className="profile-shortcut" aria-label="打开个人中心" disabled={!!exam} onClick={()=>showWorkspace('profile')}><UserIdentity name={user.display_name} username={user.username} displayAccount={footerAccount} assetId={exam?null:user.avatar_asset_id} size={35} eager detail={user.platform_role==='admin'?'系统管理员':user.platform_role==='teacher'?'教师':'学生'}/></button>{!exam&&<WorkspaceAccountActions busy={logoutBusy} onProfile={()=>showWorkspace('profile')} onLogout={()=>{if(!logoutLock.current)setLogoutConfirm(true);}}/>}</div></aside><main className="workspace" inert={navOpen}><header><span className="site-breadcrumb"><span className="site-breadcrumb-desktop">{branding.name}</span><span className="site-breadcrumb-mobile">{branding.short_name}</span> / {view==='library'?'共享内容库':view==='tasks'?'事务中心':view==='notifications'?'消息中心':view==='integrations'&&teacher?'外部接入':view==='recycle'?'回收站':view==='profile'?'个人资料':view==='admin'?'系统管理':branding.workspace_label}</span>{branding.workspace_tagline&&<span className="date site-tagline">{branding.workspace_tagline}</span>}<div className="desktop-header-actions"><span id="desktop-ai-entry" className="desktop-ai-entry"/><ThemeQuickSwitch location="global" className="desktop-theme-switch" cycle/></div></header><ErrorMessage message={error}/>{refreshIssue}{notice&&<p className="notice" role="status">{notice}</p>}{maintenance.mode==='read_only'&&<p className="notice" role="status">{maintenance.message} 当前仅可进行读取操作。</p>}{user.platform_role==='admin'&&!exam&&alertCount>0&&<div className="security-warning security-alert-notice" role="status"><span>有 {alertCount} 条待处理异常告警。</span><button type="button" className="text-button" onClick={()=>{if(!mayLeaveWorkspace())return;setNavOpen(false);go({view:'admin',section:'security',securityTab:'alerts'},false,true);}}>查看异常告警</button></div>}
 {exam?<Suspense fallback={<div className="center">正在加载考试…</div>}><SecureExam id={exam}/></Suspense>:<Suspense fallback={<div className="center">正在加载内容…</div>}>{view==='notifications'?<Notifications key={user.id} revision={inboxRevision} onOpenClass={(id,target)=>openClass(id,target)} onUnreadChange={updateUnreadCount}/>:view==='integrations'&&teacher?<Integrations key={user.id} mfaProtected={!!mfa?.required}/>:view==='library'&&teacher?<Library key={historyInstance.instance} routeCollectionId={route.libraryCollectionId} onRouteCollection={id=>go({view:'library',libraryCollectionId:id})}/>:view==='recycle'?<RecycleBin key={user.id} isAdmin={user.platform_role==='admin'}/>:view==='profile'?<ProfileSettings onSecurityChanged={()=>void refresh()} onSaved={profileSaved}/>:view==='admin'&&user.platform_role==='admin'?<AdminUsers key={historyInstance.instance} initialSection={route.section} onSectionChange={section=>go({view:'admin',section})} securityTab={route.securityTab} onSecurityTabChange={securityTab=>go({view:'admin',section:'security',securityTab})} currentUserId={user.id} onProfileSaved={profileSaved} onDirtyChange={setAdminDirty} onBusyChange={setAdminBusy} onOpenClass={(id,tab)=>openClass(id,tab?{tab}:undefined)}/>:view==='admin'&&hasAdministration(user)?<ScopedAdministration key={historyInstance.instance} initialSection={route.section} onSectionChange={section=>go({view:'admin',section})} user={user} onDirtyChange={setAdminDirty} onBusyChange={setAdminBusy} onOpenClass={id=>openClass(id)}/>:selected?<Classroom key={historyInstance.instance+':'+selected.id+':'+(selected.my_role??'')+':'+(selected.permissions??[]).join(',')} classroom={selected} userId={user.id} admin={user.platform_role==='admin'} initialTab={destination?.tab} initialAssessmentId={destination?.assessmentId} initialInsightsTab={destination?.insightsTab} initialCollectionId={destination?.collectionId} initialItemId={destination?.itemId} initialAttemptId={destination?.attemptId} initialReview={destination?.review} initialDelegated={destination?.delegated} onDestinationChange={updateDestination} backLabel={view==='tasks'?'返回事务中心':'返回教学班'} onDirtyChange={setClassroomDirty} onBack={()=>{setClassroomDirty(false);go({view:view==='tasks'?'tasks':'classes'});void refresh();}}/>:route.classId?<div className="panel"><ErrorMessage message={classError}/>{classError?<div className="actions"><button className="secondary" onClick={()=>setClassRetry(n=>n+1)}>重新加载教学班</button><button className="secondary" onClick={()=>showWorkspace(view==='tasks'?'tasks':'classes')}>返回列表</button></div>:<p role="status">正在加载教学班…</p>}</div>:view==='tasks'?<TaskWorkspace key={user.id} preferences={workspacePreferences} setPreferences={setWorkspacePreferences} onOpen={(c,target)=>openClass(c.id,target,'tasks',c)}/>:<ClassDirectory branding={branding} classes={classes} templatesEnabled={siteAllows('templates')} teacher={teacher} admin={user.platform_role==='admin'} currentUserId={user.id} onRefresh={()=>void refresh()} onCreate={()=>{setCreateError('');setCreating(true);}} onOpen={c=>openClass(c.id,undefined,'classes',c)}/>}</Suspense>}
 {!exam&&<BrandFooter text={branding.footer}/>}
 {siteAllows('assistant')&&!exam&&!route.classId&&view!=='integrations'&&view!=='admin'&&view!=='recycle'&&view!=='notifications'&&<Suspense fallback={null}><AskAI key={user.id} classOptions={classes.filter(c=>c.assistant_enabled!==false)} userId={user.id}/></Suspense>}
 {!exam&&maintenance.mode==='off'&&completion&&((emailProof&&completion.verification_required)||(completion.mode==='remind'&&completion.needs_email&&!completionDismissed))&&<EmailCompletion key={user.id} email={user.email??''} verificationRequired={completion.verification_required} proof={emailProof} onDiscardProof={()=>setEmailProof(null)} onSaved={finishEmailProof} onDismiss={()=>{setEmailProof(null);setCompletionDismissed(true);}}/>}
 {!exam&&maintenance.mode==='off'&&!emailPrompt&&!stepup&&!casReturnTo&&!creating&&!logoutConfirm&&!logoutBusy&&!refreshError&&avatarMode&&<AvatarPolicyPrompt key={user.id} userId={user.id} mode={avatarMode} isCurrentUser={()=>activeUserId.current===user.id} onSaved={value=>{if(activeUserId.current===user.id)profileSaved(value);}} onDismiss={()=>{if(activeUserId.current===user.id)setAvatarDismissed(true);}} onLogout={()=>{if(!logoutLock.current)setLogoutConfirm(true);}}/>}
 {stepupDialog}
 {!exam&&logoutConfirm&&<ConfirmationDialog title="退出登录" confirmLabel="退出登录" onConfirm={confirmWorkspaceLogout} onCancel={()=>setLogoutConfirm(false)}>
  <p>确定要退出当前账号吗？</p>
 </ConfirmationDialog>}
 {!exam&&creating&&<Modal title="创建教学班" onDismiss={cancelCreate}><form className="dialog" onSubmit={create}><h2>创建教学班</h2><label>教学班名称<input autoFocus required maxLength={200} disabled={createBusy} placeholder="例如：2026 年 Java 一班" value={name} onChange={e=>setName(e.target.value)}/></label><PlainTextArea label="教学班介绍" disabled={createBusy} value={description} onChange={e=>setDescription(e.target.value)} rows={4}/><ErrorMessage message={createError}/><div className="actions"><button type="button" className="secondary" disabled={createBusy} onClick={cancelCreate}>取消</button><button type="submit" disabled={createBusy||!name.trim()}>{createBusy?'正在创建…':'创建教学班'}</button></div></form></Modal>}</main></div></CurrentAvatarContext.Provider></NavigationGuardContext.Provider>;
}
const queryClient=new QueryClient({defaultOptions:{queries:{refetchOnWindowFocus:false,retry:1}}});
declare global { var __smartcourseRoot: ReturnType<typeof createRoot> | undefined; }
globalThis.__smartcourseRoot ??= createRoot(document.getElementById('root')!);
const stopEmbeddedVideoPlayback=installEmbeddedVideoPlayback(document.getElementById('root')!);
import.meta.hot?.dispose(stopEmbeddedVideoPlayback);
const router=createBrowserRouter([{path:'*',element:<App/>}]);
globalThis.__smartcourseRoot.render(<React.StrictMode><QueryClientProvider client={queryClient}><RouterProvider router={router}/><ViewportErrors/></QueryClientProvider></React.StrictMode>);
