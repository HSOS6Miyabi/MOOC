import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_EDITOR_PREFERENCES,EDITOR_FONTS,EDITOR_PREFERENCES_KEY,parseEditorPreferences} from '../src/lib/editorPreferences.ts';

test('uses browser-local defaults and a separate v1 key',()=>{
 assert.equal(EDITOR_PREFERENCES_KEY,'smartcourse.editor.display.v1');
 assert.deepEqual(parseEditorPreferences(null),{fontFamily:'system',fontSize:14,theme:'site'});
 assert.match(EDITOR_FONTS['jetbrains-mono'].css,/"JetBrains Mono".*ui-monospace/);
});
test('accepts known values and never forwards unknown data',()=>{
 assert.deepEqual(parseEditorPreferences('{"fontFamily":"consolas","fontSize":24,"theme":"kenvix-dark","source":"not-a-preference","session":"not-a-preference"}'),
  {fontFamily:'consolas',fontSize:24,theme:'kenvix-dark'});
 assert.deepEqual(parseEditorPreferences('{"theme":"light","fontSize":12,"fontFamily":"cascadia-code"}'),
  {theme:'light',fontSize:12,fontFamily:'cascadia-code'});
});
test('rejects malformed/custom fonts, unknown themes and unsafe sizes',()=>{
 for(const input of ['null','[]','{','false','{"fontFamily":"__proto__","theme":"constructor","fontSize":999}',
   '{"fontFamily":"url(https://test.invalid)","theme":"system","fontSize":"20"}','{"fontSize":14.5}']){
  assert.deepEqual(parseEditorPreferences(input),DEFAULT_EDITOR_PREFERENCES);
 }
});
