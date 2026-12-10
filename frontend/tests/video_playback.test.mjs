import assert from 'node:assert/strict';
import test from 'node:test';
import {codecFromMovieBox,readVideoCodec,normalizeVideoCodec,shouldTrySoftwareDecode} from '../src/lib/videoCodec.ts';
import {chooseOptimizedAsset,preferredServerEncoder,validEncodingParameters} from '../src/lib/videoEncodingPreferences.ts';
import {hevcPlaybackArguments} from '../src/lib/browserEncoding.ts';

function box(name,...payload){
 const body=Buffer.concat(payload.map(value=>Buffer.from(value))),header=Buffer.alloc(8);
 header.writeUInt32BE(8+body.length);header.write(name,4,'ascii');
 return Buffer.concat([header,body]);
}
function movie(codec){
 const handler=Buffer.alloc(12);handler.write('vide',8,'ascii');
 return box('moov',box('trak',box('mdia',box('hdlr',handler),box('minf',box('stbl',box('stsd',Buffer.alloc(8),box(codec)))))));
}
test('detects HEVC and AVC from MP4 sample entries including a trailing movie box',async()=>{
 const hevc=movie('hvc1'),avc=movie('avc1');
 assert.equal(codecFromMovieBox(hevc),'hevc');
 assert.equal(codecFromMovieBox(avc),'h264');
 const file=Buffer.concat([box('ftyp',Buffer.alloc(12)),box('mdat',Buffer.alloc(256*1024)),hevc]);
 const requests=[];
 assert.equal(await readVideoCodec(async(offset,length)=>{requests.push([offset,length]);return file.subarray(offset,offset+length);}), 'hevc');
 assert.ok(requests.every(([,length])=>length<1024));
 assert.equal(normalizeVideoCodec('hev1.1.6.L93.B0'),'hevc');
 assert.equal(normalizeVideoCodec('H.265'),'hevc');
 assert.equal(normalizeVideoCodec('vp09'),'vp9');
});
test('software decoding is limited to HEVC decoder or format errors',()=>{
 assert.equal(shouldTrySoftwareDecode('hevc',3),true);
 assert.equal(shouldTrySoftwareDecode('hevc',4),true);
 assert.equal(shouldTrySoftwareDecode('hevc',2),false);
 assert.equal(shouldTrySoftwareDecode('h264',4),false);
 assert.equal(shouldTrySoftwareDecode(undefined,4),false);
});
test('software playback explicitly selects the HEVC decoder and VP9 output',()=>{
 const args=hevcPlaybackArguments(8),input=args.indexOf('-i');
 assert.equal(args[args.indexOf('-c:v')+1],'hevc');
 assert.ok(args.indexOf('-c:v')<input);
 assert.equal(args[args.lastIndexOf('-c:v')+1],'libvpx-vp9');
 assert.equal(args[args.indexOf('-c:a')+1],'libvorbis');
 assert.ok(!args.includes('-r')&&!args.includes('-vf'));
});
test('attachment optimization keeps the source unless a smaller ready result fits',()=>{
 const source={id:'source',size:100,state:'ready'},output={id:'output',size:90,state:'ready'};
 assert.equal(chooseOptimizedAsset(source,output,100),output);
 assert.equal(chooseOptimizedAsset(source,{...output,size:100},100),source);
 assert.equal(chooseOptimizedAsset(source,{...output,state:'failed'},100),source);
 assert.equal(chooseOptimizedAsset(source,output,80),source);
});

test('server encoder selection prefers HEVC on GPU and CPU',()=>{
 assert.equal(preferredServerEncoder(['libvpx-vp9','libx264','libx265']),'libx265');
 assert.equal(preferredServerEncoder(['libx265','hevc_nvenc']),'hevc_nvenc');
 assert.equal(preferredServerEncoder(['libx264','libvpx-vp9']),'libvpx-vp9');
 assert.equal(preferredServerEncoder([]),undefined);
 assert.equal(validEncodingParameters({method:'server',encoder:'libx265',crf:24,x264Preset:'medium'}),true);
 assert.equal(validEncodingParameters({method:'server',encoder:'libx265',crf:52,x264Preset:'medium'}),false);
});
