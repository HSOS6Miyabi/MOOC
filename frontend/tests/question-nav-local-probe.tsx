import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../src/style.css';
import '../src/workspace-theme.css';
import {ExperimentNavigator} from '../src/components/ExperimentNavigator';
const dark=new URLSearchParams(location.search).get('theme')==='dark';
document.documentElement.dataset.themeSurface='workspace';
document.documentElement.dataset.theme=dark?'dark':'light';
const questions=Array.from({length:18},(_,i)=>({id:'synthetic-'+i,type:i===15?'java':i>=16?'open':'fill'}));
const answers={'synthetic-0':'answered','synthetic-3':'another answer'};
function Probe(){
 const [active,select]=useState(0);
 return <main className="workspace"><div className="lab-layout"><section className="lab-question-list"><h1>合成题号导航</h1><output aria-label="当前题号">{active+1}</output></section><ExperimentNavigator questions={questions} answers={answers} active={active} select={select}/></div></main>;
}
createRoot(document.querySelector('#root')!).render(<Probe/>);
