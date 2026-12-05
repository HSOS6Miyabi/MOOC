import {useId} from 'react';

const palettes=[['#82efd9','#90b9ff'],['#c2b1ff','#81d4fa'],['#8bf2d5','#86aeed'],['#9cc6ff','#86e7da'],['#a9cfff','#bcb8ff'],['#93e6d6','#a1bcf3']];
export function FeatureArtwork({index}:{index:number}){
 const id=useId(),[a,b]=palettes[index]||palettes[0],gradient='url(#'+id+'-g)',light='url(#'+id+'-r)';
 return <svg className="landing-feature-art" viewBox="0 0 340 184" fill="none" aria-hidden="true">
  <defs><linearGradient id={id+'-g'} x1="0" y1="0" x2="1" y2="1"><stop stopColor={a} stopOpacity=".72"/><stop offset="1" stopColor={b} stopOpacity=".20"/></linearGradient><radialGradient id={id+'-r'}><stop stopColor={a} stopOpacity=".22"/><stop offset="1" stopColor={b} stopOpacity="0"/></radialGradient></defs>
  <ellipse cx="185" cy="100" rx="164" ry="95" fill={light}/><g stroke={b} strokeOpacity=".13">{[18,43,68,93,118,143,168].map(y=><path key={y} d={'M12 '+y+'H327'}/>)}{[28,68,108,148,188,228,268,308].map(x=><path key={x} d={'M'+x+' 10V176'}/>)}</g>
  {index===0&&<g transform="translate(20 14)">
   {[2,1,0].map((n)=><g key={n} transform={'translate('+n*19+' '+(-n*8)+')'}><rect x="60" y="31" width="213" height="124" rx="11" fill="#102e47" stroke={gradient}/>{n===0&&<><rect x="71" y="42" width="73" height="100" rx="7" fill="#173c55" stroke={b} strokeOpacity=".3"/>{[0,1,2,3].map(i=><g key={i}><rect x="80" y={53+i*20} width="12" height="12" rx="3" fill={a} fillOpacity={i===1?.85:.24}/><path d={'M98 '+(58+i*20)+'h'+[33,25,35,18][i]} stroke={b} strokeOpacity=".62" strokeWidth="3" strokeLinecap="round"/></g>)}<rect x="155" y="42" width="105" height="53" rx="6" fill={gradient}/><path d="m200 57 18 11-18 11Z" fill="#e3fff7"/><path d="M155 109h83m-83 12h96m-96 12h63" stroke={b} strokeOpacity=".6" strokeWidth="3" strokeLinecap="round"/></>}</g>)}
   <path d="M45 159h245" stroke={a} strokeOpacity=".45" strokeDasharray="4 6"/>
  </g>}
  {index===1&&<g transform="translate(25 8)">
   <circle cx="158" cy="85" r="53" stroke={gradient} strokeWidth="1.4"/><ellipse cx="158" cy="85" rx="93" ry="31" transform="rotate(-26 158 85)" stroke={b} strokeOpacity=".54"/><ellipse cx="158" cy="85" rx="90" ry="32" transform="rotate(38 158 85)" stroke={a} strokeOpacity=".42"/>
   <path d="M158 59 181 72v26l-23 13-23-13V72Z" fill="#293e64" stroke={a}/><path d="M158 59v52m-23-39 46 26m-46 0 46-26" stroke={a} strokeOpacity=".55"/>
   {Array.from({length:18},(_,i)=><circle key={i} cx={158+52*Math.cos(i*Math.PI/9)} cy={85+52*Math.sin(i*Math.PI/9)} r={i%4===0?3:1.5} fill={i%2===0?a:b}/>)}
   <g transform="translate(4 22)"><rect width="94" height="34" rx="8" fill="#203c58" stroke={b} strokeOpacity=".62"/><path d="M13 13h62m-62 9h43" stroke={b} strokeWidth="3" strokeOpacity=".66" strokeLinecap="round"/></g><g transform="translate(201 113)"><rect width="100" height="42" rx="9" fill="#2a3961" stroke={a} strokeOpacity=".65"/><path d="M12 13h70m-70 10h55m-55 9h32" stroke={a} strokeOpacity=".64" strokeWidth="2.7" strokeLinecap="round"/></g>
  </g>}
  {index===2&&<g transform="translate(17 15)">
   <rect x="30" y="8" width="245" height="145" rx="12" fill="#0d2238" stroke={gradient}/><path d="M30 35h245" stroke={b} strokeOpacity=".3"/>{[0,1,2].map(i=><circle key={i} cx={44+i*11} cy="22" r="3" fill={a} opacity={1-i*.25}/>)}
   {[0,1,2,3,4,5].map(i=><g key={i} transform={'translate(48 '+(50+i*14)+')'}><path d="M0 0h8" stroke={b} strokeOpacity=".45" strokeWidth="3" strokeLinecap="round"/><path d={'M'+(22+(i%3)*10)+' 0h'+[36,55,44,63,27,53][i]} stroke={i%2?a:b} strokeOpacity=".8" strokeWidth="4" strokeLinecap="round"/><path d={'M'+(70+(i%3)*10)+' 0h'+[33,26,54,25,48,31][i]} stroke={b} strokeOpacity=".35" strokeWidth="3" strokeLinecap="round"/></g>)}
   <g transform="translate(199 100)"><rect width="104" height="49" rx="9" fill="#183e48" stroke={a} strokeOpacity=".83"/><circle cx="23" cy="24" r="11" fill={a} fillOpacity=".21" stroke={a}/><path d="m17 24 4 4 7-8" stroke={a} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/><path d="M42 18h48m-48 11h31" stroke={a} strokeOpacity=".7" strokeWidth="3" strokeLinecap="round"/></g>
  </g>}
  {index===3&&<g transform="translate(17 12)">
   <rect x="22" y="16" width="275" height="143" rx="12" fill="#102b42" stroke={gradient}/>
   {[0,1,2].map(i=><g key={i} transform={'translate('+(34+i*85)+' 29)'}><rect width="78" height="33" rx="6" fill="#1c3e59" stroke={b} strokeOpacity=".28"/><path d="M8 10h29m-29 11h44" stroke={i===1?a:b} strokeOpacity=".73" strokeWidth="3.5" strokeLinecap="round"/></g>)}
   {[82,105,128,151].map(y=><path key={y} d={'M34 '+y+'H283'} stroke={b} strokeOpacity=".15" strokeDasharray="4 5"/>)}
   <path d="M35 141 72 129 110 135 148 108 186 115 226 90 281 78V151H35Z" fill={gradient} opacity=".35"/><path d="M35 141 72 129 110 135 148 108 186 115 226 90 281 78" stroke={a} strokeWidth="2.7" strokeLinejoin="round" strokeLinecap="round"/>{[[35,141],[72,129],[110,135],[148,108],[186,115],[226,90],[281,78]].map(([x,y],i)=><circle key={i} cx={x} cy={y} r="3" fill="#18374d" stroke={a} strokeWidth="1.5"/>)}
  </g>}
  {index===4&&<g transform="translate(20 6)">
   <g stroke={b} strokeOpacity=".55">{[[158,83,70,45],[158,83,249,44],[158,83,60,132],[158,83,248,134],[70,45,60,132],[249,44,248,134]].map(([x,y,X,Y],i)=><path key={i} d={'M'+x+' '+y+'L'+X+' '+Y} strokeDasharray={i>3?'4 5':undefined}/>)}</g>
   {[[158,83,34],[70,45,21],[249,44,21],[60,132,21],[248,134,21]].map(([x,y,r],i)=><g key={i}><circle cx={x} cy={y} r={r+8} stroke={a} strokeOpacity=".17"/><circle cx={x} cy={y} r={r} fill="#1d3b59" stroke={i===0?a:b}/><circle cx={x} cy={y-r*.23} r={r*.25} fill={a} fillOpacity=".82"/><path d={'M'+(x-r*.47)+' '+(y+r*.48)+'q0 '+(-r*.55)+' '+r*.47+' '+(-r*.55)+'t'+r*.47+' '+r*.55} stroke={a} strokeWidth="2" strokeLinecap="round"/></g>)}
  </g>}
  {index===5&&<g transform="translate(17 8)">
   <ellipse cx="156" cy="137" rx="95" ry="23" stroke={b} strokeOpacity=".25"/><ellipse cx="156" cy="137" rx="69" ry="15" stroke={a} strokeOpacity=".35"/>
   <path d="M156 17 221 41v41c0 39-26 61-65 80-39-19-65-41-65-80V41Z" fill="#14364b" stroke={a} strokeWidth="1.8"/><path d="M156 31 207 49v32c0 31-20 51-51 67-31-16-51-36-51-67V49Z" fill={gradient} opacity=".55" stroke={b}/><rect x="138" y="72" width="36" height="32" rx="6" fill="#17384d" stroke={a} strokeWidth="1.7"/><path d="M146 72V64a10 10 0 0 1 20 0v8m-10 15v7" stroke={a} strokeWidth="2" strokeLinecap="round"/>
   <g stroke={b} strokeOpacity=".45"><path d="M91 58H46v-22m175 27h43v-22M104 113H44v20m165-21h60v20"/>{[[46,36],[264,41],[44,133],[269,132]].map(([x,y],i)=><circle key={i} cx={x} cy={y} r="4" fill={a}/>)}</g>
  </g>}
 </svg>;
}
