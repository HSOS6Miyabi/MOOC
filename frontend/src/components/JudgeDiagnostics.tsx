const verdicts: Record<string,string> = {
 accepted:'测试全部通过',wrong_answer:'测试样例未通过',compile_error:'编译错误',
 runtime_error:'运行异常',time_or_memory_limit:'达到时间或内存限制'
};

const oldJUnitFailure='有测试断言未通过。隐藏测试的断言内容不会显示。';
type Diagnostic={code?:unknown;file?:unknown;line?:unknown;column?:unknown;message?:unknown};
export default function JudgeDiagnostics({result,showVerdict=false}:{result:{verdict?:string;diagnostics?:Diagnostic[]};showVerdict?:boolean}){
 const label=result.verdict?verdicts[result.verdict]:undefined;
 const items=Array.isArray(result.diagnostics)?result.diagnostics.slice(0,4).filter(item=>typeof item?.message==='string'):[];
 if(!items.length&&!(showVerdict&&label))return null;
 return <div className="judge-diagnostics">
  {showVerdict&&label&&<p><strong>{label}</strong></p>}
  {items.length>0&&<ul aria-label="判题诊断">{items.map((item,index)=><li key={index}>
   {typeof item.file==='string'&&<><code>{item.file.slice(0,220)}{typeof item.line==='number'&&Number.isInteger(item.line)?':'+item.line:''}{typeof item.column==='number'&&Number.isInteger(item.column)?':'+item.column:''}</code>： </>}
   {(item.code==='wrong_answer'&&item.message===oldJUnitFailure?'有测试样例未通过。':String(item.message)).slice(0,240)}
  </li>)}</ul>}
 </div>;
}
