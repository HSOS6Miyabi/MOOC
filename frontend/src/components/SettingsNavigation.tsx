import {Tabs} from './ui';

type Item={id:string;label:string};
export default function SettingsNavigation({label,items,value,onChange,disabled=false}:{label:string;items:Item[];value:string;onChange:(value:string)=>void;disabled?:boolean}){
 return <div className="settings-navigation">
  <div className="settings-navigation-desktop"><Tabs wrap disabled={disabled} value={value} onChange={next=>{if(!disabled)onChange(next);}} tabs={items}/></div>
  <label className="settings-navigation-mobile"><span>{label}</span><select aria-label={label} value={value} disabled={disabled} onChange={event=>onChange(event.target.value)}>{items.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
 </div>;
}
