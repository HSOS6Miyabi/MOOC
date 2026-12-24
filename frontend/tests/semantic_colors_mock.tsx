import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import CodeEditor from '../src/components/CodeEditor';
import {decodeSemanticCodeTokens,syntaxCodeTokens,type CodeLanguage} from '../src/lib/codeTokenRoles';
import type {EditorSession} from '../src/lib/editorSession';

const snippets={
 java:[
  '@interface Marker {}',
  'interface Contract { int apply(int n); }',
  'enum Direction { NORTH, SOUTH; }',
  'record Pair(int point) {}',
  'class Counter implements Contract {',
  '  static final int LIMIT = 3;',
  '  public static void main(String[] args) {}',
  '  final Object fixed = new Object();',
  '  int value;',
  '  static int twice(int n) { return n + n; }',
  '  public int apply(int amount) {',
  '    int current = value;',
  '    return current + twice(amount);',
  '  }',
  '}',
 ],
 python:[
  'from typing import Final',
  'LIMIT: Final[int] = 3',
  'def total(param: int):',
  '    local = param',
  '    return local',
  'class Counter:',
  '    field = 1',
  '    @staticmethod',
  '    def size(n):',
  '        return n',
  '    @property',
  '    def value(self):',
  '        return self.field',
  '    def __add__(self, other):',
  '        return self',
  '    def ordinary(self):',
  '        return self.field + 1',
  'example = total(param=1)',
 ],
 kotlin:[
  'interface Contract {}',
  'annotation class Marker',
  'typealias Count = Int',
  'enum class Direction { NORTH, SOUTH }',
  'const val LIMIT = 3',
  'fun total(arg: Int): Int {',
  '  val local = arg',
  '  return local + LIMIT',
  '}',
  'class Counter(val x: Int) {',
  '  var property = 0;',
  '  val init = size(n = 1)',
  '  val transform = { n: Int -> n + 1 }',
  '  fun size(n: Int) = n;',
  '  operator fun plus(other: Counter): Counter = this',
  '  companion object { @JvmStatic fun make() = Counter(0) }',
  '}',
 ],
};
const query=new URLSearchParams(location.search);
const language=(query.get('language')??'java') as 'java'|'kotlin'|'python';
const compiled=query.get('jdk')==='1'?
 await fetch('/tests/semantic-java-compiler-fixture.json').then(r=>r.json()):null;
const javaVarFixture=[
 'class Counter {',
 ' int var = 1; // var in comment',
 ' void var() {}',
 ' void run(int[] items) {',
 '   final var a = 1;',
 '   for (final',
 '        var item : items) {}',
 '   for (var i = 0; i < 3; i++) {}',
 '   java.util.function.IntUnaryOperator f = (final var x) -> x;',
 '   java.util.function.IntUnaryOperator g = (var) -> var;',
 '   try (var r = new java.io.StringReader("var")) {}',
 '   var /* var in block comment */',
 '       var = 2;',
 '   int size = var + this.var;',
 '   this.var();',
 ' }',
 '}',
].join('\n');
const isVarFixture=language==='java'&&query.get('contextualVar')==='1';
const kotlinVarFixture=[
 'class Probe {',
 '  private val `var` = 2 // identifierProbe',
 '  fun probe() {',
 '    var declarationProbe = 1',
 '    val stringProbe = "var"',
 '    // commentProbe var',
 '    val referenceProbe = this.`var`',
 '  }',
 '}',
].join('\n');
const source=compiled?.text??(isVarFixture?javaVarFixture:
 language==='kotlin'&&query.get('kotlinVar')==='1'?kotlinVarFixture:snippets[language].join('\n'));
const filename=language==='java'?'Counter.java':language==='kotlin'?'Counter.kt':'counter.py';
const checkRemote=query.get('resolved')==='1'||!!compiled;
const requests:string[]=[];
const session={role:'writer',ask:async(_name:string,text:string,_offset:number,op:string)=>{
 if(op==='signature')return {signatures:[{label:'fixtureSignature(value: number)',parameters:[{label:'value: number'}]}],activeSignature:0,activeParameter:0};
 if(op==='completion')return [{label:'reviewedSuggestion',detail:'Function (value: number)',token:'synthetic-receipt',kind:2}];
 if(op==='resolve')return {detail:'Function (value: number)',documentation:'Example documentation.'};
 if(op!=='semanticTokens')return undefined;
 requests.push(text);
 if(compiled)return text===compiled.text?compiled.semantic:null;
 // Synthetic wire data tests browser decoder/application only, not a compiler.
 const position=text.indexOf('value');
 if(position<0)return null;
 const start=text.lastIndexOf('\n',position)+1,line=text.slice(0,position).split('\n').length-1;
 await new Promise(r=>setTimeout(r,text.includes('STALE')?350:20));
 return {legend:{tokenTypes:['property'],tokenModifiers:[]},data:[line,position-start,5,0,0]};
}} as unknown as EditorSession;
Object.assign(window,{roleChecks:{requests,syntax:(l:CodeLanguage,s:string)=>syntaxCodeTokens(l,s).map(t=>[s.slice(t.from,t.to),t.role]),decode:decodeSemanticCodeTokens}});
function Fixture(){
 const [value,update]=useState(source);
 return <main style={{margin:12}}><CodeEditor value={value} onChange={update} documentKey={language}
  language={language} filename={filename} semantic={checkRemote?session:undefined} height={590}/></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
