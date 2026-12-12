export function normalizeVideoCodec(value:unknown):string|undefined{
 if(typeof value!=='string'||!value.trim())return undefined;
 const full=value.trim().toLowerCase(),name=full.split('.')[0];
 if(['h265','hevc','hvc1','hev1'].includes(name)||full==='h.265'||full==='v_mpegh/iso/hevc')return 'hevc';
 if(['h264','avc','avc1','avc3'].includes(name)||full==='h.264')return 'h264';
 if(['vp09','vp9','v_vp9'].includes(name))return 'vp9';
 if(['vp08','vp8','v_vp8'].includes(name))return 'vp8';
 if(['av01','av1','v_av1'].includes(name))return 'av1';
 return /^[a-z0-9_-]{1,32}$/.test(name)?name:undefined;
}
export type VideoRangeReader=(offset:number,length:number)=>Promise<Uint8Array>;
type Atom={type:string;end:number;payload:number};
const text=(bytes:Uint8Array,offset:number,length:number)=>String.fromCharCode(...bytes.subarray(offset,offset+length));
function atomAt(bytes:Uint8Array,offset:number,limit:number,headerOnly=false):Atom|null{
 if(offset<0||offset+8>bytes.length||offset+8>limit)return null;
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 let size=view.getUint32(offset),header=8;
 if(size===1){
  if(offset+16>bytes.length||offset+16>limit)return null;
  const extended=view.getBigUint64(offset+8);
  if(extended>BigInt(Number.MAX_SAFE_INTEGER))return null;
  size=Number(extended);header=16;
 }else if(size===0){if(headerOnly)return null;size=limit-offset;}
 if(size<header||!Number.isSafeInteger(offset+size)||(!headerOnly&&offset+size>limit))return null;
 return {type:text(bytes,offset+4,4),end:offset+size,payload:offset+header};
}
function children(bytes:Uint8Array,start:number,end:number):Atom[]{
 const result:Atom[]=[];
 for(let cursor=start;cursor<end&&result.length<4096;){
  const atom=atomAt(bytes,cursor,end);
  if(!atom)break;
  result.push(atom);cursor=atom.end;
 }
 return result;
}
export function codecFromMovieBox(bytes:Uint8Array):string|undefined{
 const moov=atomAt(bytes,0,bytes.length);
 if(!moov||moov.type!=='moov')return undefined;
 for(const trak of children(bytes,moov.payload,moov.end).filter(box=>box.type==='trak')){
  const mdia=children(bytes,trak.payload,trak.end).find(box=>box.type==='mdia');
  if(!mdia)continue;
  const media=children(bytes,mdia.payload,mdia.end);
  const handler=media.find(box=>box.type==='hdlr');
  if(!handler||handler.payload+12>handler.end||text(bytes,handler.payload+8,4)!=='vide')continue;
  const minf=media.find(box=>box.type==='minf');
  if(!minf)continue;
  const stbl=children(bytes,minf.payload,minf.end).find(box=>box.type==='stbl');
  if(!stbl)continue;
  const stsd=children(bytes,stbl.payload,stbl.end).find(box=>box.type==='stsd');
  if(!stsd||stsd.payload+8>stsd.end)continue;
  const entry=atomAt(bytes,stsd.payload+8,stsd.end);
  if(entry)return normalizeVideoCodec(entry.type);
 }
 return undefined;
}
const maximumMovieBox=16*1024*1024;
export async function readVideoCodec(read:VideoRangeReader):Promise<string|undefined>{
 const initial=await read(0,16);
 if(initial.length>=4&&initial[0]===0x1a&&initial[1]===0x45&&initial[2]===0xdf&&initial[3]===0xa3){
  const ascii=new TextDecoder().decode(await read(0,65536));
  for(const name of ['V_MPEGH/ISO/HEVC','V_VP9','V_VP8','V_AV1']){
   if(ascii.includes(name))return normalizeVideoCodec(name);
  }
  return undefined;
 }
 let offset=0;
 for(let i=0;i<128;i++){
  const header=offset===0?initial:await read(offset,16);
  const atom=atomAt(header,0,Number.MAX_SAFE_INTEGER,true);
  if(!atom)return undefined;
  if(atom.type==='moov'){
   if(atom.end>maximumMovieBox)return undefined;
   return codecFromMovieBox(await read(offset,atom.end));
  }
  offset+=atom.end;
  if(!Number.isSafeInteger(offset))return undefined;
 }
 return undefined;
}
export function shouldTrySoftwareDecode(codec:string|undefined,errorCode:number|undefined):boolean{
 return codec==='hevc'&&(errorCode===3||errorCode===4);
}
