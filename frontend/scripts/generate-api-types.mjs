import {readFileSync,writeFileSync} from 'node:fs';

const [input,output,mode] = process.argv.slice(2);
if(!input||!output){
  console.error('Usage: node scripts/generate-api-types.mjs <openapi.json> <output.ts> [--check]');
  process.exit(2);
}
const spec=JSON.parse(readFileSync(input,'utf8'));
const paths=Object.entries(spec.paths||{}).sort(([a],[b])=>a.localeCompare(b));
const verbs=['get','post','put','patch','delete','options','head'];
const entries=paths.map(([path,operations])=>[path,verbs.filter(method=>operations?.[method]).map(method=>method.toUpperCase())]);
const schemaNames=Object.keys(spec.components?.schemas||{}).sort();
const lines=[
  '// Generated from /api/v1/openapi.json by scripts/generate-api-types.mjs. Do not edit.',
  '',
  'export type ApiPath =',
  ...entries.map(([path])=>'  | '+JSON.stringify(path)),
  ';',
  '',
  'export interface ApiMethodMap {',
  ...entries.map(([path,methods])=>'  '+JSON.stringify(path)+': '+methods.map(method=>JSON.stringify(method)).join(' | ')+';'),
  '}',
  '',
  'export type ApiMethod<P extends ApiPath> = ApiMethodMap[P];',
  'export type ApiRuntimePath<P extends string = ApiPath> =',
  '  P extends `${infer Head}{${string}}${infer Tail}` ? `${Head}${string}${ApiRuntimePath<Tail>}` : P;',
  'export type ApiRequestPath = ApiRuntimePath | `${ApiRuntimePath}?${string}`;',
  'export type OpenApiSchemaName = '+(schemaNames.length?schemaNames.map(name=>JSON.stringify(name)).join(' | '):'never')+';',
  'export interface ErrorResponse { error: string }',
  ''
];
const content=lines.join('\n');
if(mode==='--check'){
  const current=readFileSync(output,'utf8').replace(/\r\n/g,'\n');
  if(current!==content){
    console.error('Generated API types are out of date. Run the OpenAPI type generator.');
    process.exit(1);
  }
}else{
  writeFileSync(output,content,'utf8');
}
