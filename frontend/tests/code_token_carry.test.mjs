import assert from 'node:assert/strict';
import test from 'node:test';
import {carryCodeTokens,codeTokensForDocument} from '../src/lib/codeTokenCarry.ts';
import {mergeCodeTokens,syntaxCodeTokens} from '../src/lib/codeTokenRoles.ts';

const token=(from,to,role='variable',source='resolved')=>({from,to,role,source});
const byText=(text,words)=>words.map((word,i)=>{
 const from=text.indexOf(word);
 assert(from>=0);
 return token(from,from+word.length,i===0?'property':'field');
});
const describe=(text,tokens)=>tokens.map(t=>[text.slice(t.from,t.to),t.role,t.source]);

test('carries unchanged tokens across typing, deletion and newline changes, in UTF-16 coordinates',()=>{
 const previous='left 🧪 value  right';
 const source=byText(previous,['left','value','right']);
 for(const current of ['left 🧪 valXue  right','left 🧪 vlue  right']){
  assert.deepEqual(describe(current,carryCodeTokens(source,previous,current)),
   [['left','property','resolved'],['right','field','resolved']]);
 }
 for(const current of ['left 🧪 value \n right','left 🧪 value right']){
  assert.deepEqual(describe(current,carryCodeTokens(source,previous,current)),describe(previous,source));
 }
 const next='left 🧪 value \n right';
 const nextSnapshot=carryCodeTokens(source,previous,next);
 assert.deepEqual(carryCodeTokens(nextSnapshot,next,previous),source,'undoing the newline yields the original ranges');
 assert.strictEqual(carryCodeTokens(source,previous,previous),source,'exact text keeps the token identity');
});

test('never extends a decoration onto a newly joined token or uncertain lexical suffix',()=>{
 const previous='left value box\nright';
 const source=byText(previous,['left','value','box','right']);
 const add=(marker)=>'left value '+marker+'box\nright';
 for(const marker of ['/*','//','#','"',"'","\\"]) {
  assert.deepEqual(describe(add(marker),carryCodeTokens(source,previous,add(marker))),
   [['left','property','resolved'],['value','field','resolved']]);
 }
 const joined='left_value box\nright';
 assert.deepEqual(describe(joined,carryCodeTokens(source,previous,joined)),
  [['box','field','resolved'],['right','field','resolved']]);
 const commented='left // value\nright';
 const commentTokens=byText(commented,['left','right']);
 const merged='left // value right';
 assert.deepEqual(describe(merged,carryCodeTokens(commentTokens,commented,merged)),[['left','property','resolved']]);
});

test('carries only within the same live file and language and bounds large snapshots',()=>{
 const key={language:'java',documentKey:'one',filename:'Counter.java',text:'value'};
 const tokens=[token(0,5)];
 const snapshot={key,tokens};
 assert.strictEqual(codeTokensForDocument(snapshot,key),tokens);
 for(const other of [{documentKey:'two'},{filename:'Other.java'},{language:'python'},{language:'plaintext'}]){
  assert.deepEqual(codeTokensForDocument(snapshot,{...key,...other}),[]);
 }
 assert.deepEqual(codeTokensForDocument(snapshot,{...key,text:'a'.repeat(40_000)}),[]);
});

test('only the Java type slot gets var keyword color and it is not carried to an edited context',()=>{
 const previous='class C { void f(){ var var = 1; } }';
 const from=previous.indexOf('var');
 const local=syntaxCodeTokens('java',previous);
 const [keyword]=local.filter(t=>t.role==='contextual-keyword');
 assert.deepEqual(keyword,token(from,from+3,'contextual-keyword','syntax'));
 assert.deepEqual(local.find(t=>t.from===from+4),token(from+4,from+7,'variable','syntax'));
 assert.deepEqual(mergeCodeTokens(local,[token(from,from+3,'type')]).find(t=>t.from===from),keyword);
 const edited=previous.replace('var = 1','(1)');
 assert(!carryCodeTokens(local,previous,edited).some(t=>t.role==='contextual-keyword'));
 assert(!syntaxCodeTokens('java',edited).some(t=>t.role==='contextual-keyword'));
});

test('Kotlin val and var share the lexical keyword role while the escaped reference is an identifier',()=>{
 const text='class C(var prop: Int) { val `var` = 1; fun f(){ var local = this.`var`; val literal = "var" } }';
 const tokens=syntaxCodeTokens('kotlin',text),word=(role)=>tokens.filter(t=>t.role===role);
 assert.deepEqual(word('keyword').map(t=>text.slice(t.from,t.to)),['var','val','var','val']);
 assert.deepEqual(word('escaped-identifier').map(t=>text.slice(t.from,t.to)),['`var`']);
 assert.deepEqual(word('contextual-keyword'),[]);
 const [keyword]=word('keyword');
 assert.deepEqual(mergeCodeTokens(tokens,[token(keyword.from,keyword.to,'type')]).find(t=>t.from===keyword.from),keyword);
 assert(!carryCodeTokens(tokens,text,text+' ').some(t=>['keyword','escaped-identifier'].includes(t.role)));
});
