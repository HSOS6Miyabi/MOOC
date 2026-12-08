import test from 'node:test';
import assert from 'node:assert/strict';
import {parseWorkspaceRoute,workspaceSearch,notificationDestination} from '../src/lib/workspaceRoute.ts';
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
