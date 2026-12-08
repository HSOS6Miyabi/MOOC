import assert from 'node:assert/strict';
import test from 'node:test';
import {parseCsv,normalizeImportRows,readUserImport} from '../src/lib/userImport.ts';

test('CSV accepts BOM, quoted delimiters, newlines and escaped quotes',()=>{
 assert.deepEqual(parseCsv('\ufeff账号,姓名,院系\r\n001,"王,明","一""系"\r\n002,"李\n华",二系\r\n'),[['账号','姓名','院系'],['001','王,明','一"系'],['002','李\n华','二系']]);
});
test('CSV rejects unterminated and misplaced quotes',()=>{
 for(const value of ['a,"b','a,b"c','a,"b"x'])assert.throws(()=>parseCsv(value));
});
test('import maps Chinese and English headers and preserves leading zeros',()=>{
 assert.deepEqual(normalizeImportRows([['账号','姓名','学号','角色','身份来源'],['001','学生','00007','学生','default']])[0],
 {username:'001',display_name:'学生',student_no:'00007',role:'student',identity_source:'legacy',email:'',department:''});
 assert.equal(normalizeImportRows([['username','display_name','role'],['staff','Teacher','TEACHER']])[0].role,'teacher');
});
test('import rejects duplicate identities, reserved accounts and admin role',()=>{
 for(const rows of [[['x','A','student'],['x','B','student']],[['admin','A','student']],[['cas:source:x','A','student']],[['x','A','admin']],[['x','','student']]])assert.throws(()=>normalizeImportRows([['账号','姓名','角色'],...rows]));
});
test('unknown headers cannot alter object prototypes',()=>{
 const row=normalizeImportRows([['账号','姓名','__proto__','constructor'],['alice','Alice','bad','bad']])[0];
 assert.equal(Object.getPrototypeOf(row),Object.prototype);assert.equal(row.username,'alice');assert.equal(Object.hasOwn(row,'constructor'),false);
});
test('import rejects ambiguous headings and extra data',()=>{
 assert.throws(()=>normalizeImportRows([['账号','username','姓名'],['a','b','A']]));
 assert.throws(()=>normalizeImportRows([['账号','姓名'],['a','A','unexpected']]));
});
test('CSV file supports GB18030 and UTF-8',async()=>{
 const legacy=Uint8Array.from([0xd5,0xcb,0xba,0xc5,0x2c,0xd0,0xd5,0xc3,0xfb,0x0a,0x30,0x30,0x31,0x2c,0xd5,0xc5,0xc8,0xfd]);
 assert.equal((await readUserImport(new File([legacy],'legacy.csv')))[0].display_name,'张三');
 assert.equal((await readUserImport(new File(['账号,姓名\n002,李四'],'utf.csv')))[0].username,'002');
});
test('rejects unsupported and damaged files',async()=>{
 await assert.rejects(readUserImport(new File(['bad'],'old.xls')));
 await assert.rejects(readUserImport(new File(['bad'],'broken.xlsx')));
});

test('import validates Unicode characters consistently with account and name limits',()=>{
 const name='𠮷'.repeat(200);
 assert.equal(normalizeImportRows([['账号','姓名'],['user',name]])[0].display_name,name);
 assert.throws(()=>normalizeImportRows([['账号','姓名'],['user',name+'甲']]));
 assert.throws(()=>normalizeImportRows([['账号','姓名'],['user\u0085name','学生']]));
 assert.throws(()=>normalizeImportRows([['账号','姓名'],['甲'.repeat(67),'学生']]));
});
