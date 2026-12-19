import {ResizeGrip} from './ResizeGrip';
import {useState,useRef} from 'react';
import {MDXEditor,headingsPlugin,listsPlugin,quotePlugin,thematicBreakPlugin,linkPlugin,linkDialogPlugin,tablePlugin,codeBlockPlugin,codeMirrorPlugin,markdownShortcutPlugin,imagePlugin,diffSourcePlugin,toolbarPlugin,DiffSourceToggleWrapper,UndoRedo,BlockTypeSelect,ListsToggle,CreateLink,InsertTable,InsertCodeBlock} from '@mdxeditor/editor';
import {MarkdownImageButton,MarkdownImageControls,MarkdownImageDialog} from './MarkdownImageDialog';
import {BLOCKED_MARKDOWN_IMAGE,markdownImageUrl} from '../lib/markdownImageUrl';
import '@mdxeditor/editor/style.css';

const imageTranslations:Record<string,string>={
 'imageEditor.deleteImage':'删除图片','imageEditor.editImage':'编辑图片',
};
const imageTranslation=(key:string,defaultValue:string)=>imageTranslations[key]??defaultValue;
const imagePreview=async (src:string)=>markdownImageUrl(src)??BLOCKED_MARKDOWN_IMAGE;
const externalImagePreview=async (src:string)=>markdownImageUrl(src,true)??BLOCKED_MARKDOWN_IMAGE;
const basePlugins=(external:boolean)=>[
 headingsPlugin(),listsPlugin(),quotePlugin(),thematicBreakPlugin(),linkPlugin(),tablePlugin(),
 codeBlockPlugin({defaultCodeBlockLanguage:'java'}),codeMirrorPlugin({codeBlockLanguages:{java:'Java',js:'JavaScript',python:'Python',sql:'SQL',text:'文本'}}),markdownShortcutPlugin(),
 imagePlugin({disableImageResize:true,imagePreviewHandler:external?externalImagePreview:imagePreview})
];

export default function MarkdownEditor({value,onChange,images=true,externalImages=false}:{images?:boolean;externalImages?:boolean;value:string;onChange:(value:string)=>void}){
 const [preview,setPreview]=useState(false),[lossless,setLossless]=useState(false);
 const viewport=useRef<HTMLDivElement>(null);
 return <div className="markdown-editor">
  <div className="markdown-editor-actions">{images&&<label className="checkbox"><input type="checkbox" checked={lossless} disabled={preview} onChange={e=>setLossless(e.target.checked)}/>插图优先无损 AVIF</label>}<button type="button" className="text-button" aria-pressed={!preview} onClick={()=>setPreview(false)}>编辑</button><button type="button" className="text-button" aria-pressed={preview} onClick={()=>setPreview(true)}>预览</button></div>
  <div className="markdown-edit-viewport" ref={viewport}>{preview
   ?<div className="markdown-preview" aria-label="Markdown 预览"><MDXEditor readOnly markdown={value} suppressHtmlProcessing plugins={basePlugins(externalImages)}/></div>
   :<MarkdownImageControls lossless={lossless} external={externalImages}><MDXEditor markdown={value} onChange={onChange} suppressHtmlProcessing translation={imageTranslation} plugins={[
     headingsPlugin(),listsPlugin(),quotePlugin(),thematicBreakPlugin(),linkPlugin(),linkDialogPlugin(),tablePlugin(),
     codeBlockPlugin({defaultCodeBlockLanguage:'java'}),codeMirrorPlugin({codeBlockLanguages:{java:'Java',js:'JavaScript',python:'Python',sql:'SQL',text:'文本'}}),markdownShortcutPlugin(),
     imagePlugin({disableImageResize:true,disableImageSettingsButton:!images,ImageDialog:images?MarkdownImageDialog:()=>null,imagePreviewHandler:externalImages?externalImagePreview:imagePreview}),diffSourcePlugin({viewMode:'rich-text'}),
     toolbarPlugin({toolbarContents:()=> <DiffSourceToggleWrapper><UndoRedo/><BlockTypeSelect/><ListsToggle/><CreateLink/>{images&&<MarkdownImageButton/>}<InsertTable/><InsertCodeBlock/></DiffSourceToggleWrapper>})
    ]}/></MarkdownImageControls>}</div><ResizeGrip target={viewport} label="调整 Markdown 编辑器高度" min={192}/>
 </div>;
}
