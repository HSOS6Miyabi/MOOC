import {useEffect,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {GraduationCap} from 'lucide-react';
import {request} from './api';

export const defaultLanding = {
 "slide_1_label": "01 / KNOWLEDGE",
 "slide_1_short": "智慧课程",
 "slide_1_title": "连接知识，\n开启无限可能。",
 "slide_1_description": "让优质课程、丰富资源与课堂互动汇聚于同一个空间，让每一次学习都成为探索的起点。",
 "slide_2_label": "02 / INTELLIGENCE",
 "slide_2_short": "AI 助教",
 "slide_2_title": "让智慧相伴，\n让学习更深入。",
 "slide_2_description": "依托课程知识与人工智能，获得及时的学习辅导，探索知识之间的联系，发现下一步学习方向。",
 "slide_3_label": "03 / EXPERIENCE",
 "slide_3_short": "实践与成长",
 "slide_3_title": "从理解到实践，\n见证每一次成长。",
 "slide_3_description": "将课程学习、编程实践、作业考试与学情分析融为一体，让教学有据可循，让成长清晰可见。",
 "hero_caption": "DESIGNED FOR THE FUTURE OF LEARNING",
 "hero_tagline": "学习 · 探索 · 成长",
 "features_eyebrow": "ONE PLATFORM · MANY POSSIBILITIES",
 "features_title": "一站式智慧教学，\n连接每一个环节。",
 "features_description": "从课程建设、日常学习到实践考核，以统一的教学空间串联完整的教与学过程。",
 "feature_1_title": "课程与资源",
 "feature_1_description": "组织课程章节、视频、文档与共享资料，让教学内容有序呈现。",
 "feature_2_title": "AI 教学助手",
 "feature_2_description": "结合课程知识开展智能问答、学习辅导与教学辅助。",
 "feature_3_title": "实践与考核",
 "feature_3_description": "从日常作业到考试及编程实验，在实践中理解知识。",
 "feature_4_title": "智慧学情分析",
 "feature_4_description": "关注学习进度、学习表现和教学反馈，辅助教学决策。",
 "feature_5_title": "互动教学空间",
 "feature_5_description": "围绕教学班开展课堂讨论、交流协作与学习管理。",
 "feature_6_title": "统一身份与管理",
 "feature_6_description": "支持统一身份认证、角色权限及机构教学管理。",
 "experience_eyebrow": "TEACH · LEARN · GROW",
 "experience_title": "每一种角色，\n都有专属的学习与教学空间。",
 "experience_description": "围绕真实教学场景组织功能，帮助师生在同一平台内完成日常教学与学习任务。",
 "experience_chip": "AI × EDUCATION",
 "student_title": "学生 · 探索与成长",
 "student_description": "阅读课程、参与讨论、提交作业、完成实验与考试。",
 "teacher_title": "教师 · 教学与创新",
 "teacher_description": "建设课程、组织教学班、开展考核与学情分析。",
 "login_note": "机构身份认证 · 统一教学空间",
 "invite_description": "登录后即可继续办理邀请入班。",
 "footer_tagline": "连接知识，启发未来。"
};
export type LandingBranding=typeof defaultLanding;
export type Branding={
 landing:LandingBranding;name:string;short_name:string;browser_title:string;description:string;logo_url:string;favicon_url:string;logo_mime_type?:string;favicon_mime_type?:string;
 login_title:string;login_description:string;login_badge:string;login_form_title:string;login_form_description:string;login_button:string;login_accent_color:string;login_background_color:string;
 home_title:string;home_eyebrow:string;home_description:string;workspace_label:string;workspace_tagline:string;footer:string;api_title:string;api_description:string;mcp_name:string;mcp_description:string;
};
export const defaultBranding:Branding={
 landing:defaultLanding,name:'智慧课程平台',short_name:'智慧课程平台',browser_title:'智慧课程平台',description:'面向学校及培训机构的智慧教学平台。',
 logo_url:'',favicon_url:'/favicon.svg',login_title:'下一段探索，\n从这里开始。',login_description:'登录后进入你的专属教学空间。',
 login_badge:'YOUR LEARNING JOURNEY STARTS HERE',login_form_title:'登录教学空间',login_form_description:'使用机构账号，继续你的学习与教学。',login_button:'进入教学空间',login_accent_color:'',login_background_color:'',
 home_title:'我的教学班',home_eyebrow:'YOUR CLASSROOMS',home_description:'管理教学计划，连接每一次学习与实践。',workspace_label:'教学空间',workspace_tagline:'学习始于好奇',footer:'',api_title:'智慧课程平台 API',api_description:'面向学校及培训机构的智慧教学平台。',
 mcp_name:'智慧课程平台',mcp_description:'面向学校及培训机构的智慧教学平台。'
};
export const brandingQueryKey=['site-branding'] as const;
export function useBranding(){
 const query=useQuery({queryKey:brandingQueryKey,queryFn:()=>request<Branding>('/auth/branding'),staleTime:10000,refetchInterval:15000,refetchOnWindowFocus:true,retry:1});
 return {branding:{...defaultBranding,...query.data,landing:{...defaultLanding,...query.data?.landing}},loading:query.isPending};
}
export function useDocumentBranding(branding:Branding){
 useEffect(()=>{
  document.title=branding.browser_title;
  const description=document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if(description)description.content=branding.description;
  const icon=document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if(icon){icon.href=branding.favicon_url;icon.type=branding.favicon_mime_type||(branding.favicon_url==='/favicon.svg'?'image/svg+xml':'image/avif');}
 },[branding.browser_title,branding.description,branding.favicon_url,branding.favicon_mime_type]);
}
export function BrandMark({branding,short=false}:{branding:Branding;short?:boolean}){
 const [failed,setFailed]=useState(false);
 useEffect(()=>setFailed(false),[branding.logo_url]);
 const name=short?branding.short_name:branding.name;
 return <>{branding.logo_url&&!failed?<img className="site-logo" src={branding.logo_url} alt="" onError={()=>setFailed(true)}/>:<GraduationCap aria-hidden="true"/>}<span className="site-brand-name" title={name}>{name}</span></>;
}
export function BrandFooter({text}:{text:string}){
 return text?<footer className="site-footer">{text}</footer>:null;
}
