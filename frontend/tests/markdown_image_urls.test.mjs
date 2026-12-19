import test from 'node:test';
import assert from 'node:assert/strict';
import {markdownImageUrl} from '../src/lib/markdownImageUrl.ts';

const id='aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const internal='/api/v1/assets/'+id;
test('only canonical relative assets and deliberate same-site URL entry',()=>{
 assert.equal(markdownImageUrl(internal),internal);
 assert.equal(markdownImageUrl('https://course.example.com'+internal,false,'https://course.example.com'),internal);
 assert.equal(markdownImageUrl(internal+'?proxy=1'),null);
 assert.equal(markdownImageUrl('/api/v1/assets/'+id.replaceAll('-','')),null);
 assert.equal(markdownImageUrl('/api/v1/assets/../settings'),null);
});
test('external URLs are opt-in; credentials, schemes, obvious private URLs and explicit SVG are refused',()=>{
 for(const safe of ['https://images.example.com/photo.png','HTTPS://images.example.com:443/a%20b.avif?width=400','https://cdn.example.com/path/image?format=webp']){
  assert.equal(markdownImageUrl(safe),null);
  assert.equal(markdownImageUrl(safe,true),new URL(safe).href);
 }
 for(const unsafe of [
  'http://images.example.com/photo.png','https://site-user@images.example.com/photo.png',
  'https://127.0.0.1/photo.png','https://[::1]/photo.png','https://images.internal/photo.png',
  'https://images.example.com:8443/photo.png','https://images.example.com/photo.SVG',
  'https://images.example.com/photo%2e%73vg;download','https://images.example.com/photo.png#',
  '//images.example.com/photo.png','data:image/png;base64,AA==','ftp://images.example.com/photo.png',
 ])assert.equal(markdownImageUrl(unsafe,true),null,unsafe);
});
