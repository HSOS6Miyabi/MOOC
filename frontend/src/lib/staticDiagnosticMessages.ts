// Presentation only: immutable provider messages still determine identity and ranges.
// Exact public compiler text and our own literal warnings have an independently
// reviewable translation. Unknown messages survive unchanged; do not infer a rule.
const phrases:ReadonlyMap<string,string>=new Map([
 ["not a statement","不是有效的语句"],
 ["';' expected","缺少分号（;）"],
 ["illegal start of expression","表达式起始位置无效"],
 ["illegal start of type","类型声明起始位置无效"],
 ["reached end of file while parsing","解析时意外到达文件末尾"],
 ["unclosed string literal","字符串字面量未闭合"],
 ["unclosed character literal","字符字面量未闭合"],
 ["missing return statement","缺少返回语句"],
 ["unreachable statement","无法到达的语句"],
 ["cannot find symbol","找不到符号"],
 ["Expecting an expression","此处应为表达式"],
 ["Expression expected","此处应为表达式"],
 ["Expected indented block","此处需要缩进的代码块"],
 ["Unexpected indentation","此处不应缩进"],
 ['Expected expression to the right of "="',"等号（=）右侧缺少表达式"],
 ["Known null value is unboxed.","正在拆箱已知为 null 的值。"],
 ["Integer remainder by zero.","整数取余的除数为零。"],
 ["Integer division by zero.","整数除法的除数为零。"],
 ["Known null receiver is used for an instance method.","在已知为 null 的接收者上调用实例方法。"],
 ["Known null array is used to read its length.","正在读取已知为 null 的数组长度。"],
 ["Known null receiver is used for an instance field.","正在读取已知为 null 的接收者的实例字段。"],
 ["Known null array is indexed.","正在以索引访问已知为 null 的数组。"],
 ["Negative array length in this allocation.","此处分配数组时指定了负长度。"],
 ["Known null receiver is bound to an instance method reference.","将已知为 null 的接收者绑定到实例方法引用。"],
 ["Throwing a known null value throws NullPointerException.","抛出已知为 null 的值将导致 NullPointerException。"],
 ["A known null monitor throws NullPointerException before the synchronized block.","已知为 null 的监视器将在进入 synchronized 块前抛出 NullPointerException。"],
 ["Literal sequence index is outside its exact bounds (raises IndexError if evaluated).","字面量序列的索引超出确定的边界（求值时将抛出 IndexError）。"],
]);
export function staticDiagnosticPresentation(message:string):{text:string;original?:string}{
 let translated=phrases.get(message);
 if(!translated){
  const bounds=/^Array index (-?\d+) is outside the length (\d+) of this new array\.$/.exec(message);
  if(bounds)translated='数组索引 '+bounds[1]+' 超出此新数组的长度 '+bounds[2]+'。';
 }
 return translated?{text:translated,original:message}:{text:message};
}
export function staticDiagnosticTooltip(message:string,source?:string){
 const {text,original}=staticDiagnosticPresentation(message);
 return [text,original,source&&'来源：'+source].filter(Boolean).join('\n');
}
