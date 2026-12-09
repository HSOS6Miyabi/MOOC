export const workspaceViews=['classes','tasks','notifications','library','integrations','admin','recycle','profile'] as const;
export type WorkspaceView=typeof workspaceViews[number];
export type WorkspaceDestination={tab:string;assessmentId?:string;insightsTab?:'alerts';collectionId?:string;itemId?:string;attemptId?:string;review?:boolean;delegated?:boolean};
export const securityTabs=['policy','sessions','tokens','logins','alerts'] as const;
export type SecurityTab=typeof securityTabs[number];
export type WorkspaceRoute={view:WorkspaceView;classId?:string;destination?:WorkspaceDestination;section?:string;securityTab?:SecurityTab;libraryCollectionId?:string};
export type WorkspaceHistoryInstance={location:string;instance:number};
export function workspaceHistoryInstance(previous:WorkspaceHistoryInstance,location:string,navigationType:'POP'|'PUSH'|'REPLACE'):WorkspaceHistoryInstance{
 if(previous.location===location)return previous;
 return {location,instance:navigationType==='POP'?previous.instance+1:previous.instance};
}
const identifier=(value:string|null)=>value&&/^[a-zA-Z0-9-]{1,100}$/.test(value)?value:undefined;
export function parseWorkspaceRoute(search:string):WorkspaceRoute{
 const params=new URLSearchParams(search);
 const value=params.get('view');
 const view=workspaceViews.includes(value as WorkspaceView)?value as WorkspaceView:'classes';
 const classId=['classes','tasks'].includes(view)?identifier(params.get('class')):undefined;
 if(classId){
  const tab=identifier(params.get('tab'))??'content';
  const collectionId=tab==='content'?identifier(params.get('collection')):undefined;
  const itemId=collectionId?identifier(params.get('item')):undefined;
  const assessmentId=tab==='assessments'?identifier(params.get('assessment')):undefined;
  const attemptId=assessmentId?identifier(params.get('attempt')):undefined;
  return {view,classId,destination:{tab,...(collectionId?{collectionId}:{}),...(itemId?{itemId}:{}),...(assessmentId?{assessmentId}:{}),...(attemptId?{attemptId}:{}),...(assessmentId&&params.get('review')==='1'?{review:true}:{}),...(params.get('delegated')==='1'?{delegated:true}:{}),...(tab==='insights'&&params.get('insights')==='alerts'?{insightsTab:'alerts' as const}:{})}};
 }
 const section=view==='admin'?identifier(params.get('section')):undefined;
 const requestedSecurity=params.get('security');
 const securityTab=section==='security'&&securityTabs.includes(requestedSecurity as SecurityTab)?requestedSecurity as SecurityTab:undefined;
 const libraryCollectionId=view==='library'?identifier(params.get('collection')):undefined;
 return {view,...(section?{section}:{}),...(securityTab?{securityTab}:{}),...(libraryCollectionId?{libraryCollectionId}:{})};
}
export function workspaceSearch(route:WorkspaceRoute):string{
 const params=new URLSearchParams();
 if(route.view!=='classes')params.set('view',route.view);
 if(route.classId&&['classes','tasks'].includes(route.view)){
  params.set('class',route.classId);
  const dest=route.destination;
  if(dest?.tab)params.set('tab',dest.tab);
  if(dest?.tab==='content'&&dest.collectionId){params.set('collection',dest.collectionId);if(dest.itemId)params.set('item',dest.itemId);}
  if(dest?.tab==='assessments'&&dest.assessmentId){params.set('assessment',dest.assessmentId);if(dest.attemptId)params.set('attempt',dest.attemptId);if(dest.review)params.set('review','1');}
  if(dest?.delegated)params.set('delegated','1');
  if(dest?.tab==='insights'&&dest.insightsTab)params.set('insights',dest.insightsTab);
 }else if(route.view==='admin'&&route.section){params.set('section',route.section);if(route.section==='security'&&route.securityTab)params.set('security',route.securityTab);}
 else if(route.view==='library'&&route.libraryCollectionId)params.set('collection',route.libraryCollectionId);
 return params.size?'?'+params.toString():'';
}
export function notificationDestination(kind:string,assessmentId?:string|null,attemptId?:string|null):WorkspaceDestination|undefined{
 if(kind==='assessment'||kind==='grade'){
  const assessment=identifier(assessmentId??null),attempt=kind==='grade'&&assessment?identifier(attemptId??null):undefined;
  return {tab:'assessments',...(assessment?{assessmentId:assessment}:{}),...(attempt?{attemptId:attempt,review:true}:{})};
 }
 if(kind==='membership')return {tab:'members'};
 if(kind==='discussion')return {tab:'discussion'};
 if(kind==='learning')return {tab:'insights',insightsTab:'alerts'};
 return undefined;
}
