export type ImportRow={username:string;display_name:string;role:string;identity_source:string;email:string;student_no:string;department:string};

const aliases:Record<string,keyof ImportRow>={
 username:'username','账号':'username','用户名':'username',
 display_name:'display_name','姓名':'display_name',
 role:'role','角色':'role',
 identity_source:'identity_source','身份来源':'identity_source',
 email:'email','邮箱':'email',
 student_no:'student_no','学号':'student_no','工号':'student_no',
 department:'department','院系':'department'
};
export const importHeaders=['账号','姓名','角色','身份来源','邮箱','学号','院系'];
export function parseCsv(text:string):string[][]{
 const rows:string[][]=[];let row:string[]=[],cell='',quoted=false,closed=false;
 const raw=text.replace(/^\uFEFF/,'');
 const endCell=()=>{row.push(cell);cell='';closed=false;};
 const endRow=()=>{endCell();rows.push(row);row=[];};
 for(let i=0;i<raw.length;i++){
  const c=raw[i];
  if(quoted){if(c==='"'){if(raw[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;continue;}
  if(c===','){endCell();continue;}
  if(c==='\r'||c==='\n'){if(c==='\r'&&raw[i+1]==='\n')i++;endRow();continue;}
  if(closed)throw new Error('CSV 引号后存在无效字符。');
  if(c==='"'){if(cell)throw new Error('CSV 引号位置无效。');quoted=true;}else cell+=c;
 }
 if(quoted)throw new Error('CSV 中存在未闭合的引号。');
 if(cell||row.length||closed)endRow();
 return rows;
}
export function normalizeImportRows(table:string[][]):ImportRow[]{
 const nonempty=table.filter(row=>row.some(value=>value.trim()));
 if(nonempty.length<2)throw new Error('文件应包含表头及至少一条账号记录。');
 if(nonempty.length>1001)throw new Error('每次最多导入 1000 个账号。');
 const keys=nonempty[0].map(value=>{const key=value.trim().toLowerCase();return Object.hasOwn(aliases,key)?aliases[key]:undefined;});
 if(!keys.includes('username')||!keys.includes('display_name'))throw new Error('表头必须包含账号和姓名。');
 const known=keys.filter(Boolean);
 if(new Set(known).size!==known.length)throw new Error('表头存在重复字段。');
 const seen=new Set<string>();
 return nonempty.slice(1).map((cells,i)=>{
  if(cells.slice(keys.length).some(value=>value.trim()))throw new Error('第 '+(i+2)+' 行含有表头之外的数据。');
  const row:ImportRow={username:'',display_name:'',role:'student',identity_source:'legacy',email:'',student_no:'',department:''};
  keys.forEach((key,index)=>{if(key&&cells[index]?.trim())row[key]=cells[index].trim();});
  row.role=({'学生':'student','教师':'teacher'} as Record<string,string>)[row.role]||row.role.toLowerCase();
  if(row.identity_source==='default')row.identity_source='legacy';
  if(!row.username||new TextEncoder().encode(row.username).length>200||/\p{Cc}/u.test(row.username)||/^admin$|^(cas|local|ldap|oidc):/i.test(row.username)||!row.display_name||Array.from(row.display_name).length>200||!['student','teacher'].includes(row.role)||!/^[A-Za-z0-9_-]{1,40}$/.test(row.identity_source))throw new Error('第 '+(i+2)+' 行的账号、姓名、角色或身份来源无效。');
  const account=row.identity_source==='legacy'?row.username:'cas:'+row.identity_source+':'+row.username;
  if(seen.has(account))throw new Error('第 '+(i+2)+' 行包含重复账号：'+account);
  seen.add(account);return row;
 });
}
const MAX_FILE=8*1024*1024;
const MAX_XML=16*1024*1024;
function xmlDocument(text:string):Document{
 if(/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error('Excel 文件含有不支持的 XML 声明。');
 const doc=new DOMParser().parseFromString(text,'application/xml');
 if(doc.getElementsByTagName('parsererror').length)throw new Error('Excel 文件中的 XML 无法解析。');
 return doc;
}
const elements=(doc:Document|Element,tag:string)=>Array.from(doc.getElementsByTagNameNS('*',tag));
function excelColumn(ref:string):number{
 const letters=/^[A-Z]+/.exec(ref)?.[0];if(!letters)throw new Error('Excel 单元格编号无效。');
 let index=0;for(const letter of letters)index=index*26+letter.charCodeAt(0)-64;
 if(index>128)throw new Error('导入表格最多支持 128 列。');
 return index-1;
}
async function xlsxTable(file:File):Promise<string[][]>{
 const data=new Uint8Array(await file.arrayBuffer()),view=new DataView(data.buffer);
 let eocd=-1;
 for(let i=data.length-22;i>=Math.max(0,data.length-65557);i--)if(view.getUint32(i,true)===0x06054b50&&i+22+view.getUint16(i+20,true)===data.length){eocd=i;break;}
 if(eocd<0||view.getUint16(eocd+4,true)!==0||view.getUint16(eocd+6,true)!==0)throw new Error('无法读取 Excel 工作簿。');
 const entries=view.getUint16(eocd+10,true);
 let offset=view.getUint32(eocd+16,true);
 if(entries>2048)throw new Error('Excel 文件内的项目过多。');
 const files=new Map<string,{offset:number,size:number,expanded:number,method:number}>();
 const decoder=new TextDecoder('utf-8',{fatal:true});
 for(let i=0;i<entries;i++){
  if(offset+46>eocd||view.getUint32(offset,true)!==0x02014b50)throw new Error('Excel 文件目录损坏。');
  const flags=view.getUint16(offset+8,true),method=view.getUint16(offset+10,true),size=view.getUint32(offset+20,true),expanded=view.getUint32(offset+24,true);
  const nameLength=view.getUint16(offset+28,true),extra=view.getUint16(offset+30,true),comment=view.getUint16(offset+32,true);
  const position=view.getUint32(offset+42,true),next=offset+46+nameLength+extra+comment;
  if(next>eocd||flags&1)throw new Error('Excel 文件目录无效或文件已加密。');
  const name=decoder.decode(data.subarray(offset+46,offset+46+nameLength));
  if(files.has(name))throw new Error('Excel 文件含重复目录项。');
  files.set(name,{offset:position,size,expanded,method});offset=next;
 }
 async function read(name:string):Promise<Document>{
  const entry=files.get(name);
  if(!entry||entry.expanded>MAX_XML||entry.offset+30>data.length||view.getUint32(entry.offset,true)!==0x04034b50)throw new Error('Excel 工作簿内容缺失或过大。');
  const start=entry.offset+30+view.getUint16(entry.offset+26,true)+view.getUint16(entry.offset+28,true);
  if(start+entry.size>data.length)throw new Error('Excel 工作簿内容损坏。');
  const content=data.slice(start,start+entry.size);
  if(entry.method===0){if(content.length!==entry.expanded)throw new Error('Excel 内容长度无效。');return xmlDocument(decoder.decode(content));}
  if(entry.method!==8)throw new Error('不支持此 Excel 文件的压缩方式。');
  const stream=new Blob([content]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader=stream.getReader();const chunks:Uint8Array[]=[];let length=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>MAX_XML||length>entry.expanded){await reader.cancel();throw new Error('Excel 解压内容过大。');}chunks.push(value);}}finally{reader.releaseLock();}
  if(length!==entry.expanded)throw new Error('Excel 内容长度无效。');
  const result=new Uint8Array(length);let pos=0;for(const chunk of chunks){result.set(chunk,pos);pos+=chunk.length;}
  return xmlDocument(decoder.decode(result));
 }
 const workbook=await read('xl/workbook.xml');
 const first=elements(workbook,'sheet')[0];
 if(!first)throw new Error('Excel 中没有工作表。');
 const relationship=first.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id')||first.getAttribute('r:id');
 const relations=await read('xl/_rels/workbook.xml.rels');
 const target=elements(relations,'Relationship').find(node=>node.getAttribute('Id')===relationship)?.getAttribute('Target');
 if(!target||!/^\/?((xl\/)?worksheets\/)[A-Za-z0-9_.-]+\.xml$/.test(target))throw new Error('Excel 第一张工作表的地址无效。');
 const sheetPath=target.startsWith('/')?target.slice(1):target.startsWith('xl/')?target:'xl/'+target;
 const shared=files.has('xl/sharedStrings.xml')?elements(await read('xl/sharedStrings.xml'),'si').map(node=>elements(node,'t').map(t=>t.textContent||'').join('')):[];
 const sheet=await read(sheetPath),rows=elements(sheet,'row');
 if(rows.length>1001)throw new Error('每次最多导入 1000 个账号。');
 return rows.map(row=>{
  const cells:string[]=[];
  for(const cell of elements(row,'c')){
   const index=excelColumn(cell.getAttribute('r')||'');
   if(elements(cell,'f').length)throw new Error('账号导入不支持公式，请将公式转换为文本或数值。');
   const type=cell.getAttribute('t'),value=elements(cell,'v')[0]?.textContent||'';
   if(type==='s'&&(!/^\d+$/.test(value)||Number(value)>=shared.length))throw new Error('Excel 共享字符串索引无效。');
   if(type==='e')throw new Error('Excel 单元格存在错误值。');
   cells[index]=type==='s'?shared[Number(value)]:type==='inlineStr'?elements(cell,'t').map(t=>t.textContent||'').join(''):value;
  }
  return Array.from({length:cells.length},(_,i)=>cells[i]||'');
 });
}
export async function readUserImport(file:File):Promise<ImportRow[]>{
 if(file.size>MAX_FILE)throw new Error('导入文件不得超过 8 MiB。');
 if(file.name.toLowerCase().endsWith('.xlsx'))return normalizeImportRows(await xlsxTable(file));
 if(!file.name.toLowerCase().endsWith('.csv'))throw new Error('请选择 Excel（.xlsx）或 CSV 文件。');
 const bytes=await file.arrayBuffer();
 let content:string;
 try{content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{content=new TextDecoder('gb18030',{fatal:true}).decode(bytes);}
 return normalizeImportRows(parseCsv(content));
}
