import {ResizeGrip} from './ResizeGrip';
import {useState,useRef} from 'react';
import {MDXEditor,headingsPlugin,listsPlugin,quotePlugin,thematicBreakPlugin,linkPlugin,linkDialogPlugin,tablePlugin,codeBlockPlugin,codeMirrorPlugin,markdownShortcutPlugin,imagePlugin,diffSourcePlugin,toolbarPlugin,DiffSourceToggleWrapper,UndoRedo,BlockTypeSelect,ListsToggle,CreateLink,InsertImage,InsertTable,InsertCodeBlock} from '@mdxeditor/editor';
import {upload} from '../lib/api';
import '@mdxeditor/editor/style.css';

const basePlugins=()=>[
 headingsPlugin(),listsPlugin(),quotePlugin(),thematicBreakPlugin(),linkPlugin(),tablePlugin(),
 codeBlockPlugin({defaultCodeBlockLanguage:'java'}),codeMirrorPlugin({codeBlockLanguages:{java:'Java',js:'JavaScript',python:'Python',sql:'SQL',text:'文本'}}),markdownShortcutPlugin(),
 imagePlugin({disableImageResize:true})
];

export default function MarkdownEditor({value,onChange,images=true}:{images?:boolean;value:string;onChange:(value:string)=>void}){
 const [preview,setPreview]=useState(false),[lossless,setLossless]=useState(false);
 const viewport=useRef<HTMLDivElement>(null);
 return <div className="markdown-editor">
  <div className="markdown-editor-actions">{images&&<label className="checkbox"><input type="checkbox" checked={lossless} disabled={preview} onChange={e=>setLossless(e.target.checked)}/>插图优先无损 AVIF</label>}<button type="button" className="text-button" aria-pressed={!preview} onClick={()=>setPreview(false)}>编辑</button><button type="button" className="text-button" aria-pressed={preview} onClick={()=>setPreview(true)}>预览</button></div>
  <div className="markdown-edit-viewport" ref={viewport}>{preview
   ?<div className="markdown-preview" aria-label="Markdown 预览"><MDXEditor readOnly markdown={value} suppressHtmlProcessing plugins={basePlugins()}/></div>
   :<MDXEditor markdown={value} onChange={onChange} suppressHtmlProcessing plugins={[
     headingsPlugin(),listsPlugin(),quotePlugin(),thematicBreakPlugin(),linkPlugin(),linkDialogPlugin(),tablePlugin(),
     codeBlockPlugin({defaultCodeBlockLanguage:'java'}),codeMirrorPlugin({codeBlockLanguages:{java:'Java',js:'JavaScript',python:'Python',sql:'SQL',text:'文本'}}),markdownShortcutPlugin(),
     ...(images?[imagePlugin({disableImageResize:true,imageUploadHandler:async file=>(await upload(file,lossless)).url})]:[]),diffSourcePlugin({viewMode:'rich-text'}),
     toolbarPlugin({toolbarContents:()=> <DiffSourceToggleWrapper><UndoRedo/><BlockTypeSelect/><ListsToggle/><CreateLink/>{images&&<InsertImage/>}<InsertTable/><InsertCodeBlock/></DiffSourceToggleWrapper>})
    ]}/>}</div><ResizeGrip target={viewport} label="调整 Markdown 编辑器高度" min={192}/>
 </div>;
}
