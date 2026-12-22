import test from 'node:test';
import assert from 'node:assert/strict';
import {javaDocumentation,javaDocumentationMarkdown} from '../src/lib/javaDocumentation.ts';

test('retains real JDK wording and renders null and symbolic references as code',()=>{
 const parts=javaDocumentation('Returns non-{@code null}; sorted by {@link #sort(char[], int, int)}.');
 assert.deepEqual(parts,[
  {text:'Returns non-',code:false},{text:'null',code:true},{text:'; sorted by ',code:false},
  {text:'#sort(char[], int, int)',code:true},{text:'.',code:false},
 ]);
 assert.deepEqual(javaDocumentation('A {@link java.lang.String#length() length method} and {@linkplain #sort(int[]) sort}.'),[
  {text:'A ',code:false},{text:'length method',code:true},{text:' and ',code:false},
  {text:'sort',code:false},{text:'.',code:false},
 ]);
});

test('handles angle brackets, backticks and braces as literal code',()=>{
 const raw='{@code a < b ? `x` : new int[]{1}}';
 assert.deepEqual(javaDocumentation(raw),[{text:'a < b ? `x` : new int[]{1}',code:true}]);
 assert.equal(javaDocumentationMarkdown(raw,s=>s),'`` a < b ? `x` : new int[]{1} ``');
});

test('keeps unsupported/empty/malformed constructs and external targets as literal text',()=>{
 for(const raw of ['{@unknown a {@code null}}','{@code}','{@link #sort(int[] literal}',
  '{@link https://example.invalid default}', '{@link javascript:example}',
  'B {@link foo', '<?xml?> & <img src="t">']){
  assert.deepEqual(javaDocumentation(raw),[{text:raw,code:false}]);
 }
 assert.equal(javaDocumentationMarkdown('https://example.invalid and www.example.invalid',s=>s),
  'https\\://example\\.invalid and www\\.example\\.invalid');
});
