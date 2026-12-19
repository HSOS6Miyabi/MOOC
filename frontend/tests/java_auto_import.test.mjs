import test from 'node:test';
import assert from 'node:assert/strict';
import {javaCompletionImportTarget,javaImportCompletion,readJavaImportHeader} from '../src/lib/javaAutoImport.ts';

function accept(source,typed='Collec',label='Collections',target='java.util.Collections'){
 const at=source.lastIndexOf(typed);
 assert(at>=0);
 const plan=javaImportCompletion(readJavaImportHeader(source),target,label,at);
 const replaced=source.slice(0,at)+plan.insertText+source.slice(at+typed.length);
 return plan.edit?replaced.slice(0,plan.edit.at)+plan.edit.text+replaced.slice(plan.edit.at):replaced;
}
test('inserts below package/import comments, preserving other bytes and CRLF',()=>{
 const s='/* license */\r\npackage school.audit; // package note\r\nimport java.util.List; // keep import note\r\n\r\nclass Main { Collec }';
 assert.equal(accept(s),s.replace(' // keep import note\r\n',' // keep import note\r\nimport java.util.Collections;\r\n').replace('Collec }','Collections }'));
});
test('inserts below package and below leading comments in default package',()=>{
 assert.equal(accept('package school; class M { Collec }'),'package school;\nimport java.util.Collections;\n class M { Collections }');
 assert.equal(accept('// header\nclass M { Collec }'),'// header\nimport java.util.Collections;\n\nclass M { Collections }');
 assert.equal(accept('\ufeff// header\nclass M { Collec }'),'\ufeff// header\nimport java.util.Collections;\n\nclass M { Collections }');
});
test('does not duplicate exact, wildcard, package or qualified references',()=>{
 for(const s of [
  'import java.util.Collections;\nclass M { Collec }',
  'import java.util.*;\nclass M { Collec }',
  'package java.util;\nclass M { Collec }',
  'class M { java.util.Collec }'
 ])assert.equal(accept(s),s.replace('Collec }','Collections }'));
});
test('keeps a qualified insertion instead of conflicting with another import or type',()=>{
 for(const s of [
  'import third.party.Collections;\nclass M { Collec }',
  'import static api.Owner.Collections;\nclass M { Collec }',
  'class Collections { Collec }',
  'class M { class Collections {} Collec }',
  'import third.party.*;\nimport java.util.*;\nclass M { Collec }'
 ])assert.equal(accept(s),s.replace('Collec }','java.util.Collections }'));
});
test('Java lang requires no import and only recognized worker type metadata can add one',()=>{
 assert.equal(accept('class M { Strin }','Strin','String','java.lang.String'),'class M { String }');
 assert.equal(javaCompletionImportTarget({kind:7,label:'Collections',detail:'java.util.Collections',insertText:'java.util.Collections'}),'java.util.Collections');
 assert.equal(javaCompletionImportTarget({kind:7,label:'Collections',importTarget:'java.util.Collections'}),'java.util.Collections');
 assert.equal(javaCompletionImportTarget({kind:7,label:'Collections',detail:'java.util.Collections',insertText:'Collections'}),undefined);
 assert.equal(javaCompletionImportTarget({kind:7,label:'Collections',importTarget:'java.util.Arrays'}),undefined);
 assert.equal(javaCompletionImportTarget({kind:2,label:'Collections',importTarget:'java.util.Collections'}),undefined);
 assert.equal(javaCompletionImportTarget({kind:7,label:'Collections',importTarget:'java.util.Collections;\nSystem'}),undefined);
 assert.equal(javaCompletionImportTarget({kind:7,label:'Collections',importTarget:'untrusted.package.Collections'}),undefined);
});
test('does not write into a malformed Unicode-escaped header',()=>{
 assert.equal(accept('package sch\\u006fol;\nclass M { Collec }'),'package sch\\u006fol;\nclass M { java.util.Collections }');
});
