import test from 'node:test';
import assert from 'node:assert/strict';
import {explicitAnswerLanguage,jvmSourceLanguage,supportsJvmAnswers} from '../src/lib/jvmAnswerLanguage.ts';

test('both server-enabled JVM languages are required and never enable Python',()=>{
 assert.equal(supportsJvmAnswers('java',['java','kotlin']),true);
 assert.equal(supportsJvmAnswers('kotlin',['kotlin','java']),true);
 for(const absent of [null,{},true,['java'],['java','python']])assert.equal(supportsJvmAnswers('java',absent),false);
 assert.equal(supportsJvmAnswers('python',['java','kotlin','python']),false);
});
test('file syntax is separate and the explicit answer omits the old default',()=>{
 assert.equal(jvmSourceLanguage('pkg/X.java'),'java');
 assert.equal(jvmSourceLanguage('pkg/X.kt'),'kotlin');
 assert.equal(jvmSourceLanguage('pkg/X.kt.zip'),undefined);
 assert.equal(jvmSourceLanguage('pkg/X.KT'),undefined);
 assert.equal(explicitAnswerLanguage('java','kotlin'),'kotlin');
 assert.equal(explicitAnswerLanguage('kotlin','java'),'java');
 assert.equal(explicitAnswerLanguage('java','java'),undefined);
 assert.equal(explicitAnswerLanguage('python','kotlin'),undefined);
});
