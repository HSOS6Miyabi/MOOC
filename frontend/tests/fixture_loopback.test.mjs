import assert from 'node:assert/strict';
import test from 'node:test';
import helper from './fixture-loopback.cjs';

const {fixtureHttpOrigin}=helper;
const variable='SMARTCOURSE_READER_ORIGIN';
test('existing fixed and OS-allocated loopback ports remain valid',()=>{
 for(const [raw,expected] of [
  ['http://127.0.0.1:5193','http://127.0.0.1:5193'],
  ['http://localhost:46029','http://localhost:46029'],
  ['http://[::1]:56107/','http://[::1]:56107'],
  ['HTTP://LOCALHOST:80/','http://localhost'],
  ['http://127.0.0.1','http://127.0.0.1'],
 ])assert.equal(fixtureHttpOrigin(raw,variable),expected,raw);
});
test('production-shaped and noncanonical hosts cannot become the fixture origin',()=>{
 for(const raw of [
  'https://localhost:5279','http://origin.example.invalid:8443','http://localhost.example.invalid:5279',
  'http://127.0.0.1.example.invalid','http://0.0.0.0:5193','http://192.0.2.1:5193','http://127.0.0.2:5193',
  'http://127.1:5193','http://2130706433:5193','http://[::ffff:127.0.0.1]:5193','http://%6cocalhost:5193',
 ])assert.throws(()=>fixtureHttpOrigin(raw,variable),{name:'TypeError'});
});
test('refuses misleading credentials and non-origin suffixes without echoing the value',()=>{
 for(const raw of [
  'http://synthetic:fixture-only@localhost:5279','http://127.0.0.1@origin.example.invalid:5279',
  'http://localhost:5193/path','http://localhost:5193//','http://localhost:5193/./',
  'http://localhost:5193?','http://localhost:5193/#','http://localhost:5193?next=x','http://localhost:5193#fragment',
  'http://localhost:5193\\path',' http://localhost:5193','http://localhost:5193\n',
  'http://[::1]:0','http://localhost:65536','http://localhost:',null,
 ])assert.throws(()=>fixtureHttpOrigin(raw,variable),error=>
  error instanceof TypeError&&error.message.startsWith(variable+' must')&&!error.message.includes('fixture-only@'));
});
