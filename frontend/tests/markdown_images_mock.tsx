import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Editor from '../src/components/MarkdownEditor';
import {assetHtml} from '../src/lib/assetMedia';
import '../src/style.css';
import '../src/workspace-theme.css';

function Mock(){
 const search=new URLSearchParams(location.search);
 const external=search.has('external'),unsafe=search.has('unsafe');
 const unsafeMarkdown='![不显示远程 SVG](https://images.example.com/probe.svg)\n\n![不显示不安全协议](data:image/png;base64,AA==)';
 const [text,setText]=useState(unsafe?unsafeMarkdown:'前文\n\n后文');
 const unsafeHtml='<img src="https://images.example.com/probe.svg"><img src="data:image/png;base64,AA=="><img src="https://images.example.com/approved.png">';
 return <main style={{margin:12,minWidth:0}}>
  <h1>课程正文</h1>
  <Editor value={text} onChange={setText} externalImages={external}/>
  <pre id="saved">{text}</pre>
  {unsafe&&<div id="html-preview" dangerouslySetInnerHTML={{__html:assetHtml(unsafeHtml,external)}}/>}
  <label>独立附件<input type="file" aria-label="独立附件"/></label>
 </main>;
}
createRoot(document.querySelector('#root')!).render(<Mock/>);
