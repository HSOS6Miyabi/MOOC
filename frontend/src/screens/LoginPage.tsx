import {useState,type ReactNode} from 'react';
import {ArrowLeft,ArrowRight,Building2,Eye,EyeOff,KeyRound,ShieldCheck} from 'lucide-react';
import {BrandMark,defaultBranding,type Branding} from '../lib/branding';
import './login-page.css';

export function LoginPasswordField({value,onChange,disabled}:{value:string;onChange:(value:string)=>void;disabled:boolean}){
 const [visible,setVisible]=useState(false);
 return <div className="login-password-field"><label htmlFor="login-password">密码</label><div className="login-password-input"><input id="login-password" name="password" type={visible?'text':'password'} required disabled={disabled} autoComplete="current-password" value={value} onChange={event=>onChange(event.target.value)}/><button className="login-password-toggle" type="button" aria-label={visible?'隐藏密码':'显示密码'} aria-pressed={visible} disabled={disabled} onClick={()=>setVisible(show=>!show)}>{visible?<EyeOff size={19} aria-hidden="true"/>:<Eye size={19} aria-hidden="true"/>}</button></div></div>;
}

export function LoginProviderButton({label,protocol,href,disabled}:{label:string;protocol:'cas'|'oidc'|'saml'|'oauth2';href:string;disabled:boolean}){
 const Icon=protocol==='cas'?Building2:protocol==='oauth2'?KeyRound:ShieldCheck;
 const protocolLabel={cas:'CAS',oidc:'OpenID Connect',saml:'SAML 2.0',oauth2:'OAuth 2.0'}[protocol];
 return <a className="sso-link login-provider-button" href={href} aria-label={label} aria-disabled={disabled} onClick={event=>{if(disabled)event.preventDefault();}}><span className="login-provider-mark" aria-hidden="true"><Icon size={27}/></span><span className="login-provider-name"><strong>{label}</strong><small>{protocolLabel} · 单点登录</small></span><ArrowRight className="login-provider-arrow" size={18} aria-hidden="true"/></a>;
}

export default function LoginPage({children,branding,invited=false}:{children:ReactNode;branding:Branding;invited?:boolean}){
 const [first,...rest]=branding.login_title.split('\n');
 const description=branding.login_description;
 const defaultLogo=!branding.logo_url&&branding.name===defaultBranding.name;
 return <main className="login landing-page login-page">
  <section className="login-promo" aria-label="平台介绍">
   <div className="login-promo-art" aria-hidden="true"/>
   <div className="login-promo-brand"><span className="login-promo-signal"/> SMART LEARNING SPACE</div>
   <div className="login-promo-copy">
    {branding.login_badge&&<p className="login-promo-eyebrow">{branding.login_badge}</p>}
    {branding.login_title&&<h2 className="site-login-title" aria-label={branding.login_title.replace(/\s+/g,' ').trim()}>{first}{rest.length>0&&<><br/><span>{rest.join('\n')}</span></>}</h2>}
    {description&&<p className="site-description">{description}</p>}
   </div>
   {branding.landing.login_note&&<p className="login-promo-note"><ShieldCheck size={17} aria-hidden="true"/>{branding.landing.login_note}</p>}
  </section>
  <section id="login" className="login-panel" aria-label="登录教学空间">
   <div className="login-panel-navigation"><a className="login-back" href="/"><ArrowLeft size={17} aria-hidden="true"/> 返回首页</a></div>
   <div className="login-panel-content">
    <a className="login-brand" href="/" aria-label={branding.name+'首页'}>{defaultLogo?<img className="login-brand-image" src="/smart-course-logo-dark.svg" alt={branding.name} width="660" height="150"/>:<BrandMark branding={branding}/>}</a>
    <div className="login-form landing-login-card">
     {invited&&<p className="login-invite-notice">{branding.landing.invite_description}</p>}
     {children}
    </div>
    {description.length>120&&<details className="login-mobile-description site-description-mobile"><summary>查看站点介绍</summary><p className="site-description">{description}</p></details>}
   </div>
   {branding.footer&&<p className="site-footer login-footer">{branding.footer}</p>}
  </section>
 </main>;
}
