import test from 'node:test';
import assert from 'node:assert/strict';
import {passkeyName,passkeyTimestamp,sortedPasskeys} from '../src/lib/passkeyPresentation.ts';

test('passkeys exclude other factors, keep never used last, and sort without mutating',()=>{
 const make=(id,date,kind='passkey')=>({id,kind,name:'通行密钥',created_at:'2026-02-02T00:00:00Z',last_used_at:date});
 const rows=[make('a',null),make('d','2026-03-01T00:00:00Z'),make('b','2026-02-18T00:00:00Z'),
             make('totp','2026-12-10T00:00:00Z','totp'),make('c','not-a-timestamp')];
 assert.deepEqual(sortedPasskeys(rows,'recent').map(f=>f.id),['d','b','a','c']);
 assert.deepEqual(sortedPasskeys(rows,'oldest').map(f=>f.id),['b','d','a','c']);
 assert.deepEqual(rows.map(f=>f.id),['a','d','b','totp','c']);
 assert.equal(passkeyTimestamp('not-a-timestamp'),null);
});

test('only the historical default is translated in display, not custom names',()=>{
 assert.equal(passkeyName('Passkey'),'通行密钥');
 assert.equal(passkeyName('Mac · Safari'),'Mac · Safari');
 assert.equal(passkeyName('同事电脑'),'同事电脑');
});
