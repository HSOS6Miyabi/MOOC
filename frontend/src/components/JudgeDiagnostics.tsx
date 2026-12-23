const verdicts: Record<string,string> = {
 accepted:'测试全部通过',wrong_answer:'测试样例未通过',compile_error:'编译错误',
 runtime_error:'运行异常',time_or_memory_limit:'达到时间或内存限制'
};

const oldJUnitFailure='有测试断言未通过。隐藏测试的断言内容不会显示。';
const oldStdioFailure='有测试的输出不符合要求。隐藏测试的输入和期望输出不会显示。';
const oldCompilerRejected='编译器指出此处有错误；未返回可公开的详细原因。';
function diagnosticText(code:unknown,message:string,verdict?:string){
 if(message===oldCompilerRejected&&(code==='compiler_rejected'||((code===undefined||code===null)&&verdict==='compile_error')))
  return '编译器在此处报告错误，请检查代码。';
 // Old stored public diagnostics may lack their code. Only the exact legacy
 // fallback text under a wrong-answer verdict is normalized in that case.
 if(code!=='wrong_answer'&&!((code===undefined||code===null)&&verdict==='wrong_answer'))return message;
 if(message===oldJUnitFailure)return '有测试样例未通过。';
 return message===oldStdioFailure?'有测试样例的输出不符合要求。':message;
}
type Diagnostic={code?:unknown;file?:unknown;line?:unknown;column?:unknown;message?:unknown};
export default function JudgeDiagnostics({result,showVerdict=false}:{result:{verdict?:string;diagnostics?:Diagnostic[]};showVerdict?:boolean}){
 const label=result.verdict?verdicts[result.verdict]:undefined;
 const items=Array.isArray(result.diagnostics)?result.diagnostics.slice(0,4).filter(item=>typeof item?.message==='string'):[];
 if(!items.length&&!(showVerdict&&label))return null;
 return <div className="judge-diagnostics">
  {showVerdict&&label&&<p><strong>{label}</strong></p>}
  {items.length>0&&<ul aria-label="判题诊断">{items.map((item,index)=><li key={index}>
   {typeof item.file==='string'&&<><code>{item.file.slice(0,220)}{typeof item.line==='number'&&Number.isInteger(item.line)?':'+item.line:''}{typeof item.column==='number'&&Number.isInteger(item.column)?':'+item.column:''}</code>： </>}
   {diagnosticText(item.code,String(item.message),result.verdict).slice(0,240)}
  </li>)}</ul>}
 </div>;
}
