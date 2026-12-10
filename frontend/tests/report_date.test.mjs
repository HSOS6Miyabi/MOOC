import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_REPORT_TIME_ZONE,reportToday,localDateStart,localDateEnd} from '../src/lib/reportDate.ts';

test('report dates follow the selected time zone at midnight boundaries',()=>{
 const now=new Date('2026-12-07T16:30:00Z');
 assert.equal(reportToday(DEFAULT_REPORT_TIME_ZONE,now),'2026-12-08');
 assert.equal(reportToday('UTC',now),'2026-12-07');
 assert.equal(reportToday('America/Los_Angeles',now),'2026-12-07');
 assert.equal(reportToday('America/Los_Angeles',new Date('2026-12-08T01:00:00Z')),'2026-12-07');
 assert.equal(reportToday('Invalid/Zone',now),undefined);
});

test('local date bounds include the final microsecond and respect daylight saving transitions',()=>{
 const original=process.env.TZ;
 try{
  const cases=[
   ['UTC','2026-12-31','2026-12-31T00:00:00.000Z','2026-12-31T23:59:59.999999Z'],
   ['Asia/Shanghai','2026-12-08','2026-12-07T16:00:00.000Z','2026-12-08T15:59:59.999999Z'],
   ['America/Los_Angeles','2026-03-08','2026-03-08T08:00:00.000Z','2026-03-09T06:59:59.999999Z'],
   ['America/Los_Angeles','2026-11-01','2026-11-01T07:00:00.000Z','2026-11-02T07:59:59.999999Z'],
   ['America/Sao_Paulo','2018-11-04','2018-11-04T03:00:00.000Z','2018-11-05T01:59:59.999999Z'],
   ['UTC','2028-02-29','2028-02-29T00:00:00.000Z','2028-02-29T23:59:59.999999Z'],
  ];
  for(const [zone,date,from,until] of cases){
   process.env.TZ=zone;
   assert.equal(localDateStart(date),from,zone+' '+date+' start');
   assert.equal(localDateEnd(date),until,zone+' '+date+' end');
  }
 }finally{if(original===undefined)delete process.env.TZ;else process.env.TZ=original;}
});
