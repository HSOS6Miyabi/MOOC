/** Deterministic, bounded geometry for the public knowledge-space illustration. */
export const knowledgeNodes=[
 {label:'课程正文',category:'source',description:'检索已经开放的课程正文，帮助学生理解课程中的核心概念。'},
 {label:'文档文本',category:'source',description:'从支持解析的课程文档中检索文本，并定位相关原始资料。'},
 {label:'视频字幕',category:'source',description:'检索课程视频的字幕内容，帮助学生找到相关的学习资料。'},
 {label:'高频问答',category:'source',description:'教师审核并发布的高频问答可纳入课程资料检索。'},
 {label:'智能问答',category:'application',description:'配置 AI 服务后，学生可以结合课程资料开展问答与学习辅导。'},
 {label:'资料检索',category:'application',description:'根据学习问题检索已开放的课程资料，并查看相关出处。'}
] as const;
export type Vec3=[number,number,number];
export type KnowledgeGeometry={points:Float32Array;lines:Float32Array;nodes:Vec3[]};
const stride=7;
const tau=Math.PI*2;
function random(seed:number){
 let state=seed>>>0;
 return()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
}
function sphere(index:number,count:number,radius:number):Vec3{
 const y=1-2*(index+.5)/count;
 const a=index*Math.PI*(3-Math.sqrt(5));
 const r=Math.sqrt(Math.max(0,1-y*y));
 return [radius*r*Math.cos(a),radius*y,radius*r*Math.sin(a)];
}
function ring(a:number,r:number,tilt:number,phase=0):Vec3{
 const x=r*Math.cos(a),y=r*Math.sin(a)*Math.cos(tilt),z=r*Math.sin(a)*Math.sin(tilt);
 return [x*Math.cos(phase)-y*Math.sin(phase),x*Math.sin(phase)+y*Math.cos(phase),z];
}
export function createKnowledgeGeometry():KnowledgeGeometry{
 const points:number[]=[],lines:number[]=[];
 const rng=random(71293);
 const point=(p:Vec3,size:number,kind:number,node=-1,alpha=1)=>points.push(...p,size,kind,node,alpha);
 const line=(a:Vec3,b:Vec3,kind:number,node=-1,alpha=.25)=>lines.push(...a,1,kind,node,alpha,...b,1,kind,node,alpha);
 const shell=Array.from({length:420},(_,i)=>sphere(i,420,.84));
 shell.forEach((p,i)=>point(p,1.8+rng()*2.8,0,-1,.45+rng()*.5));
 // Thin connections reveal the surface structure without obscuring the central glow.
 for(let i=0;i<shell.length;i++)for(let j=i+1;j<shell.length;j++){
  const a=shell[i],b=shell[j],d=(a[0]-b[0])**2+(a[1]-b[1])**2+(a[2]-b[2])**2;
  if(d<.047&&d>.001)line(a,b,0,-1,.13);
 }
 for(let r=0;r<3;r++){
  const radius=1.17+r*.25,tilt=[.72,1.15,.95][r],phase=[-.36,.74,1.86][r];
  for(let i=0;i<100;i++){
   const a=ring(tau*i/100,radius,tilt,phase),b=ring(tau*(i+1)/100,radius,tilt,phase);
   line(a,b,r===2?2:1,-1,.27-r*.045);
   if(i%10===0)point(a,2.3,r===2?2:1,-1,.64);
  }
 }
 const nodes=knowledgeNodes.map((_,i)=>{
  const angle= tau*i/knowledgeNodes.length+.19;
  return [2.05*Math.cos(angle),1.63*Math.sin(angle),.67*Math.sin(angle*2+.42)] as Vec3;
 });
 nodes.forEach((p,i)=>{
  const kind=i<4?1:2;
  point(p,13,kind,i,1);
  point(p,25,kind,i,.30);
  const end=p.map(v=>v*.38) as Vec3;
  line(end,p,kind,i,.45);
  for(let j=0;j<52;j++){
   const q=sphere(j,52,.22);
   const translated:Vec3=[p[0]+q[0],p[1]+q[1],p[2]+q[2]];
   point(translated,1.7+rng()*2.1,kind,i,.7);
   if(j%4===0)line(p,translated,kind,i,.18);
  }
  for(let j=0;j<48;j++){
   const a=tau*j/48,b=tau*(j+1)/48;
   line([p[0]+.29*Math.cos(a),p[1]+.29*Math.sin(a),p[2]],[p[0]+.29*Math.cos(b),p[1]+.29*Math.sin(b),p[2]],kind,i,.42);
  }
 });
 for(let i=0;i<180;i++){
  const p=sphere(i,180,2.35+rng()*.35);
  point(p,.8+rng()*1.8,3,-1,.18+rng()*.30);
 }
 point([0,0,0],40,0,-1,.65);
 point([0,0,0],14,0,-1,1);
 return {points:new Float32Array(points),lines:new Float32Array(lines),nodes};
}
export function rotateKnowledgePoint(p:Vec3,yaw:number,pitch:number):Vec3{
 const x=p[0]*Math.cos(yaw)+p[2]*Math.sin(yaw);
 const z=-p[0]*Math.sin(yaw)+p[2]*Math.cos(yaw);
 return [x,p[1]*Math.cos(pitch)-z*Math.sin(pitch),p[1]*Math.sin(pitch)+z*Math.cos(pitch)];
}
export function projectKnowledgePoint(p:Vec3,yaw:number,pitch:number,aspect:number):[number,number]{
 const [x,y,z]=rotateKnowledgePoint(p,yaw,pitch);
 const fit=3.05*Math.min(1,aspect)/(6.3-z);
 return [x*fit/aspect,y*fit];
}
export function knowledgeCanvasSize(width:number,height:number,dpr:number):[number,number]{
 const w=Math.max(1,width),h=Math.max(1,height);
 const scale=Math.min(Math.max(1,dpr),1.65,Math.sqrt(1_050_000/(w*h)));
 return [Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale))];
}
const vertex=`
attribute vec3 a_position;
attribute float a_size;
attribute float a_kind;
attribute float a_node;
attribute float a_opacity;
uniform float u_yaw;
uniform float u_pitch;
uniform float u_aspect;
uniform float u_dpr;
uniform float u_selected;
varying mediump vec3 v_color;
varying mediump float v_opacity;
void main(){
 float cy=cos(u_yaw),sy=sin(u_yaw),cx=cos(u_pitch),sx=sin(u_pitch);
 float x=a_position.x*cy+a_position.z*sy;
 float z=-a_position.x*sy+a_position.z*cy;
 vec3 p=vec3(x,a_position.y*cx-z*sx,a_position.y*sx+z*cx);
 float fit=3.05*min(1.0,u_aspect)/(6.3-p.z);
 gl_Position=vec4(p.x*fit/u_aspect,p.y*fit,0.0,1.0);
 float front=clamp((p.z+2.7)/5.4,0.0,1.0);
 bool selected=a_node>=0.0&&abs(a_node-u_selected)<0.1;
 vec3 teal=vec3(0.28,0.93,0.83),blue=vec3(0.33,0.69,1.0),violet=vec3(0.73,0.59,1.0);
 v_color=a_kind<0.5?teal:(a_kind<1.5?blue:(a_kind<2.5?violet:vec3(0.55,0.71,0.96)));
 if(selected)v_color=mix(v_color,vec3(0.82,1.0,0.94),0.65);
 v_opacity=a_opacity*(0.50+0.50*front)*(selected?1.65:1.0);
 gl_PointSize=clamp(a_size*u_dpr*(0.80+front*0.55)*(selected?1.25:1.0),1.0,52.0);
}`;
const fragment=`
precision mediump float;
uniform float u_points;
varying mediump vec3 v_color;
varying mediump float v_opacity;
void main(){
 float intensity=1.0;
 if(u_points>0.5){
  float radius=length(gl_PointCoord-vec2(0.5))*2.0;
  if(radius>1.0)discard;
  intensity=pow(max(0.0,1.0-radius),1.65);
 }
 gl_FragColor=vec4(v_color,clamp(v_opacity*intensity,0.0,1.0));
}`;
type RenderState={yaw:number;pitch:number;selected:number};
export type KnowledgeRenderer={draw:(state:RenderState)=>void;dispose:()=>void};
export function createKnowledgeRenderer(canvas:HTMLCanvasElement,geometry=createKnowledgeGeometry()):KnowledgeRenderer|null{
 let gl:WebGLRenderingContext|null;
 try{gl=canvas.getContext('webgl',{alpha:true,antialias:true,depth:false,premultipliedAlpha:false,powerPreference:'low-power'});}catch{return null;}
 if(!gl)return null;
 const context=gl;
 const allocatedShaders:WebGLShader[]=[],allocatedBuffers:WebGLBuffer[]=[];
 let program:WebGLProgram|null=null;
 function dispose(){
  allocatedBuffers.forEach(b=>context.deleteBuffer(b));
  allocatedShaders.forEach(s=>context.deleteShader(s));
  if(program)context.deleteProgram(program);
 }
 function compile(kind:number,source:string){
  const shader=context.createShader(kind);
  if(!shader)throw new Error('Unable to allocate shader');
  allocatedShaders.push(shader);context.shaderSource(shader,source);context.compileShader(shader);
  if(!context.getShaderParameter(shader,context.COMPILE_STATUS))throw new Error('Unable to compile knowledge illustration');
  return shader;
 }
 try{
  program=context.createProgram();
  if(!program)throw new Error('Unable to allocate program');
  context.attachShader(program,compile(context.VERTEX_SHADER,vertex));
  context.attachShader(program,compile(context.FRAGMENT_SHADER,fragment));
  context.linkProgram(program);
  if(!context.getProgramParameter(program,context.LINK_STATUS))throw new Error('Unable to link knowledge illustration');
  context.useProgram(program);
  const attribs=[['a_position',3,0],['a_size',1,3],['a_kind',1,4],['a_node',1,5],['a_opacity',1,6]] as const;
  const locations=attribs.map(([name,size,offset])=>({location:context.getAttribLocation(program!,name),size,offset}));
  const uniform=(name:string)=>context.getUniformLocation(program!,name);
  const u={yaw:uniform('u_yaw'),pitch:uniform('u_pitch'),aspect:uniform('u_aspect'),dpr:uniform('u_dpr'),selected:uniform('u_selected'),points:uniform('u_points')};
  const makeBuffer=(data:Float32Array)=>{
   const b=context.createBuffer();if(!b)throw new Error('Unable to allocate geometry');
   allocatedBuffers.push(b);context.bindBuffer(context.ARRAY_BUFFER,b);context.bufferData(context.ARRAY_BUFFER,data,context.STATIC_DRAW);return b;
  };
  const pointBuffer=makeBuffer(geometry.points),lineBuffer=makeBuffer(geometry.lines);
  context.enable(context.BLEND);context.blendFuncSeparate(context.SRC_ALPHA,context.ONE,context.ONE,context.ONE_MINUS_SRC_ALPHA);
  context.clearColor(0,0,0,0);
  function drawBuffer(buffer:WebGLBuffer,count:number,mode:number,isPoints:boolean){
   context.bindBuffer(context.ARRAY_BUFFER,buffer);
   for(const {location,size,offset} of locations){if(location<0)continue;context.enableVertexAttribArray(location);context.vertexAttribPointer(location,size,context.FLOAT,false,stride*4,offset*4);}
   context.uniform1f(u.points,isPoints?1:0);
   context.drawArrays(mode,0,count);
  }
  return {draw({yaw,pitch,selected}){
   if(context.isContextLost())return;
   const cssWidth=canvas.clientWidth,cssHeight=canvas.clientHeight;
   if(cssWidth<1||cssHeight<1)return;
   const [width,height]=knowledgeCanvasSize(cssWidth,cssHeight,window.devicePixelRatio||1);
   if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
   context.viewport(0,0,width,height);context.clear(context.COLOR_BUFFER_BIT);
   context.uniform1f(u.yaw,yaw);context.uniform1f(u.pitch,pitch);context.uniform1f(u.aspect,width/height);
   context.uniform1f(u.dpr,width/cssWidth);context.uniform1f(u.selected,selected);
   drawBuffer(lineBuffer,geometry.lines.length/stride,context.LINES,false);
   drawBuffer(pointBuffer,geometry.points.length/stride,context.POINTS,true);
  },dispose};
 }catch{dispose();return null;}
}
