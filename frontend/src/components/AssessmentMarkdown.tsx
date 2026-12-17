import {lazy,Suspense} from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './assessment-markdown.css';

const Editor=lazy(()=>import('./MarkdownEditor'));

export function DescriptionEditor({label,value,onChange,disabled}:{label:string;value?:string;onChange:(value:string)=>void;disabled?:boolean}){
 return <div role="group" aria-label={label} className="assessment-description" inert={disabled}>
  <strong>{label}</strong>
  <Suspense fallback={<p>正在加载编辑器…</p>}>
   <Editor value={value||''} onChange={onChange} images={false}/>
  </Suspense>
 </div>;
}

export default function AssessmentMarkdown({text}:{text?:string}){
 if(!text)return null;
 return <div className="assessment-markdown"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{img:({alt})=><span>{alt}</span>}}>{text}</Markdown></div>;
}
