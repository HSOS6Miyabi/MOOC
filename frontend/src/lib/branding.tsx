import {useEffect,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {GraduationCap} from 'lucide-react';
import {request} from './api';

export type Branding={
 name:string;short_name:string;browser_title:string;description:string;logo_url:string;favicon_url:string;
 login_title:string;login_description:string;login_badge:string;login_form_title:string;login_form_description:string;login_button:string;
 home_title:string;home_eyebrow:string;home_description:string;workspace_label:string;workspace_tagline:string;footer:string;api_title:string;api_description:string;mcp_name:string;mcp_description:string;
};
export const defaultBranding:Branding={
 name:'SmartCourse',short_name:'SmartCourse',browser_title:'SmartCourse',description:'面向学校及培训机构的智慧教学平台。',
 logo_url:'',favicon_url:'/favicon.svg',login_title:'让学习，\n有序发生。',login_description:'课程、讨论与实践，汇聚在同一个教学空间。',
 login_badge:'智慧教学 · 共同成长',login_form_title:'登录教学空间',login_form_description:'使用机构账号，继续你的学习与教学。',login_button:'进入教学空间',
 home_title:'我的教学班',home_eyebrow:'YOUR CLASSROOMS',home_description:'管理教学计划，连接每一次学习与实践。',workspace_label:'教学空间',workspace_tagline:'学习始于好奇',footer:'',api_title:'SmartCourse API',api_description:'面向学校及培训机构的智慧教学平台。',
 mcp_name:'SmartCourse',mcp_description:'面向学校及培训机构的智慧教学平台。'
};
export const brandingQueryKey=['site-branding'] as const;
export function useBranding(){
 const query=useQuery({queryKey:brandingQueryKey,queryFn:()=>request<Branding>('/auth/branding'),staleTime:10000,refetchInterval:15000,refetchOnWindowFocus:true,retry:1});
 return {branding:query.data??defaultBranding,loading:query.isPending};
}
export function useDocumentBranding(branding:Branding){
 useEffect(()=>{
  document.title=branding.browser_title;
  const description=document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if(description)description.content=branding.description;
  const icon=document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if(icon){icon.href=branding.favicon_url;icon.type=branding.favicon_url==='/favicon.svg'?'image/svg+xml':'image/webp';}
 },[branding.browser_title,branding.description,branding.favicon_url]);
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
