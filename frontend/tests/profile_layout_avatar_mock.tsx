import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import AvatarEditor from '../src/components/AvatarEditor';
import '../src/style.css';

function Fixture(){
 const [editing,setEditing]=useState(new URLSearchParams(window.location.search).get('editor')==='1');
 return <>
  <div className="shell">
   <aside aria-label="测试导航"><div className="profile"><button type="button" className="profile-shortcut" aria-label="测试个人中心">测试身份</button></div></aside>
   <main className="workspace" data-workspace-probe>
    <header><span>测试教学工作区</span></header>
    <div className="chart-grid" data-chart-grid>
     <section className="panel" data-chart-panel="first"><h2>第一张统计卡</h2><p>课程完成情况</p></section>
     <section className="panel" data-chart-panel="second"><h2>第二张统计卡</h2><p>学习活动情况</p></section>
    </div>
    {!editing&&<button type="button" onClick={()=>setEditing(true)}>打开头像编辑器</button>}
   </main>
  </div>
  {editing&&<AvatarEditor onClose={()=>setEditing(false)} onSave={async()=>{}}/>}
 </>;
}

createRoot(document.getElementById('root')!).render(<Fixture/>);
