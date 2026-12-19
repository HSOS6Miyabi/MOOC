import test from 'node:test';
import assert from 'node:assert/strict';
import {javaCompletionRowSignature} from '../src/lib/editorHints.ts';

test('uses the real Java overload parameter and return types without inventing names',()=>{
 for(const [raw,row] of [
  ['binarySearch (int[],int)int','(int[], int) : int'],
  ['binarySearch (int[],int,int,int)int','(int[], int, int, int) : int'],
  ['binarySearch (long[],long)int','(long[], long) : int'],
 ])assert.equal(javaCompletionRowSignature({label:'binarySearch',kind:2,detail:raw}),row);
});
test('keeps generic and constructor signatures but ignores non-call rows',()=>{
 assert.equal(javaCompletionRowSignature({label:'of',kind:2,detail:'of <T>(java.util.Map<T,T>)java.util.List<T>'}),
  '<T> (java.util.Map<T, T>) : java.util.List<T>');
 assert.equal(javaCompletionRowSignature({label:'ArrayList',kind:4,detail:'ArrayList(int capacity)'}),'(int capacity)');
 assert.equal(javaCompletionRowSignature({label:'Arrays',kind:7,detail:'java.util.Arrays'}),undefined);
 assert.equal(javaCompletionRowSignature({label:'of',kind:2,detail:'other (T)T'}),undefined);
});
