import {MDXEditor,headingsPlugin,listsPlugin,quotePlugin,thematicBreakPlugin,linkPlugin,linkDialogPlugin,tablePlugin,codeBlockPlugin,codeMirrorPlugin,markdownShortcutPlugin,imagePlugin,diffSourcePlugin,toolbarPlugin,DiffSourceToggleWrapper,UndoRedo,BlockTypeSelect,ListsToggle,CreateLink,InsertImage,InsertTable,InsertCodeBlock} from '@mdxeditor/editor';
import {upload} from '../lib/api';
import '@mdxeditor/editor/style.css';
export default function MarkdownEditor({value,onChange}:{value:string;onChange:(value:string)=>void}){
 return <div className="markdown-editor"><MDXEditor markdown={value} onChange={onChange} suppressHtmlProcessing plugins={[
 headingsPlugin(),listsPlugin(),quotePlugin(),thematicBreakPlugin(),linkPlugin(),linkDialogPlugin(),tablePlugin(),
 codeBlockPlugin({defaultCodeBlockLanguage:'java'}),codeMirrorPlugin({codeBlockLanguages:{java:'Java',js:'JavaScript',python:'Python',sql:'SQL',text:'文本'}}),markdownShortcutPlugin(),
 imagePlugin({disableImageResize:true,imageUploadHandler:async file=>(await upload(file)).url}),diffSourcePlugin({viewMode:'rich-text'}),
 toolbarPlugin({toolbarContents:()=> <DiffSourceToggleWrapper><UndoRedo/><BlockTypeSelect/><ListsToggle/><CreateLink/><InsertImage/><InsertTable/><InsertCodeBlock/></DiffSourceToggleWrapper>})
 ]}/></div>;
}
