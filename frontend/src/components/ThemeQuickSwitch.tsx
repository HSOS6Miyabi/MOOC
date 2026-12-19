import {Moon,Sun} from 'lucide-react';
import './theme-quick-switch.css';
import {setWorkspaceTheme,useWorkspaceTheme,type ThemeMode} from '../lib/workspaceTheme';

const names:Record<ThemeMode,string>={light:'浅色',dark:'深色',system:'跟随系统'};

export default function ThemeQuickSwitch({location,className=''}:{location:'global'|'editor';className?:string}){
 const {mode,resolved}=useWorkspaceTheme();
 const title=location==='global'?'全站主题':'编辑器主题';
 const current=mode==='system'?names.system+'（当前'+names[resolved]+'）':names[mode];
 const Icon=resolved==='dark'?Moon:Sun;
 return <label className={'theme-quick-switch '+className} title={title+'：'+current} data-theme-switch={location}>
  <Icon size={20} aria-hidden="true"/>
  {location==='global'&&<span className="theme-switch-text" aria-hidden="true">{current}</span>}
  <select aria-label={title} aria-description={'当前：'+current} value={mode} onChange={event=>{
   const next=event.currentTarget.value;
   if(next==='light'||next==='dark'||next==='system')setWorkspaceTheme(next);
  }}>
   <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
  </select>
 </label>;
}
