import test from 'node:test';
import assert from 'node:assert/strict';
import {PdfTextCache} from '../src/lib/pdfTextCache.ts';

test('concurrent and repeated reads share one extraction',async()=>{
 const cache=new PdfTextCache();
 let reads=0;
 const load=async()=>{reads++;return '课程正文';};
 const first=cache.read(1,load),second=cache.read(1,load);
 assert.equal(first,second);
 assert.deepEqual(await Promise.all([first,second]),['课程正文','课程正文']);
 assert.equal(await cache.read(1,load),'课程正文');
 assert.equal(reads,1);
});

test('least recently used pages are evicted',async()=>{
 const cache=new PdfTextCache();
 for(let page=1;page<=32;page++)await cache.read(page,async()=>String(page));
 await cache.read(1,async()=>assert.fail('cached page extracted again'));
 await cache.read(33,async()=>'33');
 assert.equal(await cache.read(2,async()=>'reloaded'),'reloaded');
 assert.equal(await cache.read(1,async()=>assert.fail('recent page evicted')),'1');
});

test('errors and exceptionally large page text are not retained',async()=>{
 const cache=new PdfTextCache();
 await assert.rejects(cache.read(1,async()=>{throw Error('read failed');}));
 assert.equal(await cache.read(1,async()=>'retry'),'retry');
 await cache.read(2,async()=>'x'.repeat(65537));
 assert.equal(await cache.read(2,async()=>'reloaded'),'reloaded');
});
