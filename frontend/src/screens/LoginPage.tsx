import {useState,type CSSProperties,type ReactNode} from 'react';
import {ArrowLeft,ArrowRight,Building2,Eye,EyeOff,KeyRound,ShieldCheck} from 'lucide-react';
import {BrandMark,defaultBranding,type Branding} from '../lib/branding';
import {appearanceColors,loginColors,validLogo,type SsoAppearance,type SsoProtocol} from '../lib/loginAppearance';
import './login-page.css';

export function LoginPasswordField({value,onChange,disabled}:{value:string;onChange:(value:string)=>void;disabled:boolean}){
 const [visible,setVisible]=useState(false);
 return <div className="login-password-field"><label htmlFor="login-password">密码</label><div className="login-password-input"><input id="login-password" name="password" type={visible?'text':'password'} required disabled={disabled} autoComplete="current-password" value={value} onChange={event=>onChange(event.target.value)}/><button className="login-password-toggle" type="button" aria-label={visible?'隐藏密码':'显示密码'} aria-pressed={visible} disabled={disabled} onClick={()=>setVisible(show=>!show)}>{visible?<EyeOff size={19} aria-hidden="true"/>:<Eye size={19} aria-hidden="true"/>}</button></div></div>;
}

export function LoginProviderMark({protocol,logo}:{protocol:SsoProtocol;logo?:string}){
 const [failed,setFailed]=useState(false);
 const Icon=protocol==='cas'?Building2:protocol==='oauth2'?KeyRound:ShieldCheck;
 return <span className="login-provider-mark" aria-hidden="true">{validLogo(logo)&&!failed?<img src={logo} alt="" onError={()=>setFailed(true)}/>:<Icon size={27}/>}</span>;
}

export function LoginProviderButton({label,protocol,href,disabled,appearance,preview=false}:{label:string;protocol:SsoProtocol;href:string;disabled:boolean;appearance?:SsoAppearance;preview?:boolean}){
 const protocolLabel={cas:'CAS',oidc:'OpenID Connect',saml:'SAML 2.0',oauth2:'OAuth 2.0'}[protocol];
 const name=appearance?.label||label;
 const colors=appearanceColors(appearance);
 const styled=(!!appearance?.background||!!appearance?.foreground)&&colors.contrast>=4.5;
 const style=styled?{'--sso-background':colors.background,'--sso-foreground':colors.foreground} as CSSProperties:undefined;
 const className='sso-link login-provider-button'+(styled?' login-provider-custom':'')+(validLogo(appearance?.logo)?' login-provider-branded':'');
 const content=<><LoginProviderMark key={appearance?.logo||protocol} protocol={protocol} logo={appearance?.logo}/><span className="login-provider-name"><strong>{name}</strong><small>{protocolLabel} · 单点登录</small></span><ArrowRight className="login-provider-arrow" size={18} aria-hidden="true"/></>;
 if(preview)return <div className={className} style={style} role="img" aria-label={name}>{content}</div>;
 return <a className={className} style={style} href={href} aria-label={name} aria-disabled={disabled} onClick={event=>{if(disabled)event.preventDefault();}}>{content}</a>;
}

export default function LoginPage({children,branding,invited=false}:{children:ReactNode;branding:Branding;invited?:boolean}){
 const [first,...rest]=branding.login_title.split('\n');
 const description=branding.login_description;
 const defaultLogo=!branding.logo_url&&branding.name===defaultBranding.name;
 const colors=loginColors(branding.login_accent_color,branding.login_background_color);
 const style={'--login-panel-color':colors.panel,'--login-accent-color':colors.primary,'--login-accent-text':colors.primaryText,'--login-promo-accent':colors.promoAccent,'--login-focus-color':colors.focus} as CSSProperties;
 return <main className={'login landing-page login-page'+(colors.customAccent?' login-custom-accent':'')} style={style}>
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
