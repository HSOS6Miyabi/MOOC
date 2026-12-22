'use strict';
// Browser gate on a stock runner: the Java analyzer is real. Only the editor
// websocket/auth framing is synthetic. Never run any Java received from a browser.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');

const file='Solution.java';
const method='requireNonNullElse';
const prefix='Objects.requireNonNullEls';
const call='Objects.'+method+'(';
function checked(command,args,input){
 const result=spawnSync(command,args,{input,encoding:'utf8',timeout:30000,maxBuffer:2*1024*1024,
  env:{PATH:process.env.PATH,LANG:'C.UTF-8',LC_ALL:'C.UTF-8'}});
 assert.equal(result.status,0,result.error?.message||result.stderr);
 return result;
}
function position(source,offset){
 const lines=source.slice(0,offset).split('\n');
 return {line:lines.length-1,character:lines.at(-1).length};
}
function rows(raw){
 const kinds={method:2,constructor:4,type:7,'global-type':7,field:5,package:9};
 return raw.trimEnd().split('\n').filter(line=>line.includes('\t')).map(line=>{
  const [label,kind,detail,documentation,params='']=line.split('\t');
  return {label,kind:kinds[kind]||1,detail,documentation,parameters:params.split('|').filter(Boolean).map(label=>({label}))};
 });
}

function buildJdk21WireFixture({root,output,code}){
 const home=process.env.SC_JAVA_HOVER_JDK_HOME||process.env.JAVA_HOME_21_X64;
 assert(home,'Offline Chromium fixture needs the runner preinstalled JDK 21 (JAVA_HOME_21_X64)');
 assert(fs.statSync(path.join(home,'lib','src.zip')).isFile(),'JDK 21 source archive is required for real Javadoc');
 const java=path.join(home,'bin',process.platform==='win32'?'java.exe':'java');
 assert.match(checked(java,['-version']).stderr,/version "21(?:\.|")/,'fixture must use JDK 21');
 const classes=path.join(output,'jdk-hover-classes');
 fs.mkdirSync(classes,{recursive:true});
 const analyzer=path.join(root,'..','deploy','editor-analysis','JdkHints.java');
 // Same compiler module as javac; compile only the checked-in analyzer, never
 // fixture/user Java source into executable classes. JdkHints only parses/analyzes.
 checked(java,['-m','jdk.compiler/com.sun.tools.javac.Main','-proc:none','-encoding','UTF-8','-d',classes,analyzer]);
 const ask=(mode,source,offset)=>checked(java,['--add-modules','ALL-SYSTEM','-Xmx256m','-cp',classes,
  'JdkHints',String(offset),mode,file],source).stdout;
 const fill=value=>{
  const empty='        \n    }\n}\n';
  assert(code.endsWith(empty),'fixed Java source does not have its intended blank line');
  return code.slice(0,-empty.length)+'        '+value+'\n    }\n}\n';
 };

 const rawDiagnostic=ask('diagnostics',code,0).split('\n').find(line=>/^1\t\d+\t\d+\tno suitable method found/.test(line));
 assert(rawDiagnostic,'javac must diagnose the invalid Arrays call');
 const [severity,start,end,message]=rawDiagnostic.split('\t');
 const diagnostics=[{range:{start:position(code,+start),end:position(code,+end)},severity:+severity,message,source:'javac'}];

 const symbol='binarySearch',symbolOffset=code.indexOf(symbol);
 assert(symbolOffset>=0);
 const overloads=rows(ask('detail',code,symbolOffset+symbol.length)).filter(row=>row.label===symbol).slice(0,4);
 assert.equal(overloads.length,4,'real Java provider must supply the four legacy hover overloads');
 assert.equal(new Set(overloads.map(row=>row.detail)).size,4,'overloads must be distinct');
 assert(overloads.every(row=>row.documentation),'real Java provider must supply its original Javadoc');
 const hover=overloads.map(row=>row.detail+'\n'+row.documentation).join('\n');

 const completionText=fill(prefix);
 const choices=rows(ask('completion',completionText,completionText.indexOf(prefix)+prefix.length));
 const candidate=choices.find(row=>row.label===method);
 assert(candidate,'real completion provider must find Objects.requireNonNullElse');
 const completion=[{...candidate,insertText:candidate.label,token:'synthetic-jdk-selected-method'}];

 const detailText=fill('Objects.'+method);
 const detail=rows(ask('detail',detailText,detailText.indexOf(method)+method.length)).find(row=>row.label===method&&row.detail===candidate.detail);
 assert(detail?.documentation.includes('non-{@code null}'),'real completion resolution must contain original null tag');

 const openText=fill(call+')');
 const signatures=rows(ask('signature',openText,openText.indexOf(call)+call.length-1)).filter(row=>row.label===method)
  .map(row=>({label:row.detail.slice(row.detail.lastIndexOf(')')+1)+' '+row.label+'('+row.parameters.map(p=>p.label).join(', ')+')',
   parameters:row.parameters,documentation:row.documentation}));
 assert.equal(signatures[0]?.parameters[0]?.label,'T obj','analyzer must provide the actual first Objects parameter');
 assert(signatures[0].documentation.includes('non-{@code null}'));
 return {code,symbolOffset,symbol,diagnostics,hover,completion,detail,signatures};
}

function bindWireFixture(socket,fixture,{sent,ready}){
 let text=fixture.code,rev=0;
 const reply=packet=>socket.send(JSON.stringify(packet));
 socket.onMessage(raw=>{
  const q=JSON.parse(raw.toString());
  if(!q.op){reply({type:'ready',role:'writer',capabilities:{diagnostics:true}});ready();return;}
  if(q.name!==file)return;
  if(q.op==='read'){reply({type:'state',name:file,rev,text});return;}
  if(q.op==='update'){
   if(q.base!==rev)return;
   // Text is kept only to model editor acknowledgements; it never reaches a subprocess.
   text=q.text;reply({type:'ack',name:file,rev:++rev});return;
  }
  if(q.rev!==rev||!Number.isInteger(q.id)||!Number.isSafeInteger(q.offset)||q.offset<0||q.offset>text.length)return;
  const before=text.slice(0,q.offset);
  let data=null;
  if(q.op==='diagnostics'&&text===fixture.code)data=fixture.diagnostics;
  if(q.op==='hover'&&text===fixture.code&&q.offset>=fixture.symbolOffset&&q.offset<fixture.symbolOffset+fixture.symbol.length)data=fixture.hover;
  if(q.op==='completion'&&before.endsWith(prefix))data=fixture.completion;
  if(q.op==='resolve'&&before.endsWith(prefix)&&q.token===fixture.completion[0].token)data=fixture.detail;
  if(q.op==='signature'){
   const args=/Objects\.requireNonNullElse\(([^()]*)$/.exec(before)?.[1];
   if(args!==undefined){
    const activeParameter=(args.match(/,/g)||[]).length;
    data={signatures:fixture.signatures,activeSignature:0,activeParameter};
   }
  }
  reply({id:q.id,type:'result',rev,data});sent(q.op,data);
 });
}
module.exports={buildJdk21WireFixture,bindWireFixture};
