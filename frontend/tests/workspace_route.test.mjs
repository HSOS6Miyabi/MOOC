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
test('history traversal restores a previous destination while pushes retain the workspace instance',()=>{
 const initial={location:'class',instance:'class'};
 const collection=workspaceHistoryInstance(initial,'collection','PUSH');
 const lesson=workspaceHistoryInstance(collection,'lesson','PUSH');
 const assessments=workspaceHistoryInstance(lesson,'assessments','PUSH');
 assert.equal(assessments.instance,'class');
 const back=workspaceHistoryInstance(assessments,'lesson','POP');
 assert.deepEqual(back,{location:'lesson',instance:'lesson'});
 assert.strictEqual(workspaceHistoryInstance(back,'lesson','POP'),back);
 assert.deepEqual(workspaceHistoryInstance(back,'assessments','POP'),{location:'assessments',instance:'assessments'});
});
