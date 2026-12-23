import {createRoot} from 'react-dom/client';
import JudgeDiagnostics from '../src/components/JudgeDiagnostics';
import {useCodeDiagnosticsPanel} from '../src/components/CodeDiagnosticsPanel';
import {decodeStaticDiagnostics} from '../src/lib/staticCodeDiagnostics';
import '../src/style.css';
import '../src/workspace-theme.css';

const longSafeFile='src/'+ 'Abcdefghij'.repeat(17)+'/CompileFixture.java';
const original='Unmapped artificial diagnostic\n'+ 'PublicIdentifier'.repeat(23)+'\nsynthetic continuation';
const text='int fixture = 1;\nint value = 2;';
const raw=[
 {range:{start:{line:0,character:4},end:{line:0,character:11}},severity:1,message:"';' expected",source:'synthetic javac'},
 {range:{start:{line:1,character:4},end:{line:1,character:9}},severity:1,message:original,source:'synthetic diagnostics provider'},
];
const stable=decodeStaticDiagnostics(raw,text)!;
function Fixture(){
 const panel=useCodeDiagnosticsPanel({phase:'ready',snapshot:stable},'ordinary-practice',true);
 const grade={verdict:'compile_error',diagnostics:[
  {file:longSafeFile,line:17,column:29,code:'missing_semicolon',message:'此处缺少分号。'},
  {file:'Main.java',line:8,code:'syntax',message:'此处语法有误。请检查符号与代码结构。'},
 ]};
 return <main className="workspace" style={{boxSizing:'border-box',width:'min(100%,880px)',margin:'0 auto',padding:'12px'}}>
  <section className="panel" aria-label="合成静态诊断">{panel.button}{panel.panel}</section>
  <section className="run-output" aria-label="合成运行结果"><JudgeDiagnostics result={grade} showVerdict/></section>
  <section className="grade-feedback" aria-label="合成历史结果"><JudgeDiagnostics result={grade} showVerdict/></section>
  <section className="grade-feedback" aria-label="合成旧版样例结果"><JudgeDiagnostics showVerdict result={{verdict:'wrong_answer',diagnostics:[
   {message:'有测试断言未通过。隐藏测试的断言内容不会显示。'},
   {code:null,message:'有测试的输出不符合要求。隐藏测试的输入和期望输出不会显示。'},
   {code:'compile_error',file:'Public.java',line:3,message:'Unmapped public compiler explanation'},
   {message:'Unmapped public result explanation'},
  ]}}/></section>
  <section className="grade-feedback" aria-label="合成旧版编译结果"><JudgeDiagnostics result={{verdict:'compile_error',diagnostics:[
   {code:'compiler_rejected',file:'Main.java',line:12,column:4,message:'编译器指出此处有错误；未返回可公开的详细原因。'},
   {message:'编译器指出此处有错误；未返回可公开的详细原因。'},
   {code:null,message:'编译器指出此处有错误；未返回可公开的详细原因。'},
   {code:'compiler_rejected',message:'A different synthetic compiler explanation.'},
  ]}}/></section>
  <section className="grade-feedback" aria-label="合成其他编译诊断"><JudgeDiagnostics result={{verdict:'compile_error',diagnostics:[
   {code:'syntax',message:'编译器指出此处有错误；未返回可公开的详细原因。'},
   {code:'compiler_rejected',message:'编译器指出此处有错误；未返回可公开的详细原因。 (synthetic suffix)'},
  ]}}/></section>
  <section className="grade-feedback" aria-label="合成其他旧版结果"><JudgeDiagnostics result={{verdict:'wrong_answer',diagnostics:[
   {message:'编译器指出此处有错误；未返回可公开的详细原因。'},
   {code:null,message:'编译器指出此处有错误；未返回可公开的详细原因。'},
  ]}}/></section>
 </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
