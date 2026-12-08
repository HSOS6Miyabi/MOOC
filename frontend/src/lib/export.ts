function csvCell(value:unknown):string{
 let text=String(value??'');
 if(typeof value!=='number'&&(/^[\t\r\n]/.test(text)||/^[=+@\-\uFF1D\uFF0B\uFF20\uFF0D]/u.test(text.trimStart())))text="'"+text;
 return '"'+text.replace(/"/g,'""')+'"';
}

export function csvText(headers:string[],rows:unknown[][]):string{
 return '\ufeff'+[headers,...rows].map(row=>row.map(csvCell).join(',')).join('\r\n');
}

export function csv(name:string,headers:string[],rows:unknown[][]){
 const blob=new Blob([csvText(headers,rows)],{type:'text/csv;charset=utf-8'});
 const url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download=name+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
