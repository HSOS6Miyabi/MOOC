import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_REPORT_TIME_ZONE,reportToday} from '../src/lib/reportDate.ts';

test('report dates follow the selected time zone at midnight boundaries',()=>{
 const now=new Date('2026-12-07T16:30:00Z');
 assert.equal(reportToday(DEFAULT_REPORT_TIME_ZONE,now),'2026-12-08');
 assert.equal(reportToday('UTC',now),'2026-12-07');
 assert.equal(reportToday('America/Los_Angeles',now),'2026-12-07');
 assert.equal(reportToday('America/Los_Angeles',new Date('2026-12-08T01:00:00Z')),'2026-12-07');
 assert.equal(reportToday('Invalid/Zone',now),undefined);
});
