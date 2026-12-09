import test from 'node:test';
import assert from 'node:assert/strict';
import {parseWorkspaceRoute,workspaceSearch,notificationDestination,workspaceHistoryInstance} from '../src/lib/workspaceRoute.ts';
test('class and course links retain their destination',()=>{
 for(const route of [{view:'classes',classId:'class-1',destination:{tab:'content',collectionId:'collection-1',itemId:'item-1'}},{view:'tasks',classId:'class-1',destination:{tab:'assessments',assessmentId:'assessment-1',attemptId:'attempt-1'}},{view:'admin',section:'security'},{view:'library',libraryCollectionId:'collection-1'},{view:'profile'},{view:'classes'}])assert.deepEqual(parseWorkspaceRoute(workspaceSearch(route)),route);
});
test('irrelevant or malformed route values are ignored',()=>{
 assert.deepEqual(parseWorkspaceRoute('?view=admin&class=123&section=%2Fbad'),{view:'admin'});
 assert.deepEqual(parseWorkspaceRoute('?class=123&tab=assessments&collection=456&item=789'),{view:'classes',classId:'123',destination:{tab:'assessments'}});
 assert.deepEqual(notificationDestination('grade','assessment-1'),{tab:'assessments',assessmentId:'assessment-1'});
 assert.deepEqual(notificationDestination('learning'),{tab:'insights',insightsTab:'alerts'});
});

test('review and delegated workspace destinations survive page reload',()=>{
 const route={view:'classes',classId:'class-1',destination:{tab:'assessments',assessmentId:'assessment-1',attemptId:'attempt-1',review:true,delegated:true}};
 assert.deepEqual(parseWorkspaceRoute(workspaceSearch(route)),route);
});

test('security record links retain their destination and ignore unrelated values',()=>{
 for(const securityTab of ['policy','sessions','tokens','logins','alerts']){
  const route={view:'admin',section:'security',securityTab};
  assert.deepEqual(parseWorkspaceRoute(workspaceSearch(route)),route);
 }
 assert.deepEqual(parseWorkspaceRoute('?view=admin&section=directory&security=alerts'),{view:'admin',section:'directory'});
 assert.deepEqual(parseWorkspaceRoute('?view=admin&section=security&security=invalid'),{view:'admin',section:'security'});
});
test('pushes and replaces preserve the workspace instance; each traversal creates a new one',()=>{
 const initial={location:'class',instance:0};
 const collection=workspaceHistoryInstance(initial,'collection','PUSH');
 const lesson=workspaceHistoryInstance(collection,'lesson','PUSH');
 const assessments=workspaceHistoryInstance(lesson,'assessments','PUSH');
 assert.equal(assessments.instance,0);
 const back=workspaceHistoryInstance(assessments,'lesson','POP');
 assert.deepEqual(back,{location:'lesson',instance:1});
 assert.strictEqual(workspaceHistoryInstance(back,'lesson','POP'),back);
 const forward=workspaceHistoryInstance(back,'assessments','POP');
 assert.deepEqual(forward,{location:'assessments',instance:2});
 assert.deepEqual(workspaceHistoryInstance(forward,'lesson','POP'),{location:'lesson',instance:3});
 assert.deepEqual(workspaceHistoryInstance(forward,'replacement','REPLACE'),{location:'replacement',instance:2});
});
test('returning to the initial or previously restored entry remounts the workspace',()=>{
 const initial={location:'lesson',instance:0};
 const assessment=workspaceHistoryInstance(initial,'assessments','PUSH');
 const back=workspaceHistoryInstance(assessment,'lesson','POP');
 assert.notEqual(back.instance,initial.instance);
 const next=workspaceHistoryInstance(back,'settings','PUSH');
 const restored=workspaceHistoryInstance(next,'lesson','POP');
 assert.notEqual(restored.instance,back.instance);
});

test('notification links open the exact assessment or graded attempt and survive reload',()=>{
 const assessment='assessment-1',attempt='attempt-1';
 assert.deepEqual(notificationDestination('assessment',assessment,attempt),{tab:'assessments',assessmentId:assessment});
 const destination=notificationDestination('grade',assessment,attempt);
 assert.deepEqual(destination,{tab:'assessments',assessmentId:assessment,attemptId:attempt,review:true});
 const route={view:'classes',classId:'class-1',destination};
 assert.deepEqual(parseWorkspaceRoute(workspaceSearch(route)),route);
 assert.deepEqual(notificationDestination('grade',null,attempt),{tab:'assessments'});
 assert.deepEqual(notificationDestination('grade',assessment,'/invalid'),{tab:'assessments',assessmentId:assessment});
 assert.deepEqual(notificationDestination('assessment',null),{tab:'assessments'});
 assert.equal(notificationDestination('announcement'),undefined);
});
