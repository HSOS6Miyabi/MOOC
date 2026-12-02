import {defineConfig,loadEnv} from 'vite';
import react from '@vitejs/plugin-react';
import {readFile} from 'node:fs/promises';

const runtimeFiles=['ffmpeg-core.js','ffmpeg-core.wasm','ffmpeg-core.worker.js'];
const runtimeRoot=new URL('./vendor/ffmpeg-core-mt/',import.meta.url);
let validation:Promise<void>|null=null;

function validateRuntime(){
  if(validation)return validation;
  validation=(async()=>{
    const manifest=JSON.parse(await readFile(new URL('build.json',runtimeRoot),'utf8'));
    const js=await readFile(new URL('ffmpeg-core.js',runtimeRoot),'utf8');
    if(manifest.runtime!=='core-mt'||manifest.stack!=='5MB'||manifest.pthread_stack!=='5MB'||Number(manifest.pool)!==4||Number(manifest.logical_cores)!==4){
      throw new Error('Invalid vendored ffmpeg-core-mt build metadata');
    }
    if(!String(manifest.ldflags||'').includes('PTHREAD_POOL_SIZE_STRICT=2')){
      throw new Error('Vendored ffmpeg-core-mt must use strict pthread pool allocation');
    }
    if(!js.includes('pthreadPoolSize=4')||!js.includes('getNewWorker:function(){if(PThread.unusedWorkers.length==0){return}')){
      throw new Error('Vendored ffmpeg-core-mt runtime does not match the expected pthread build');
    }
  })();
  return validation;
}

async function runtimeFile(name:string){
  await validateRuntime();
  return readFile(new URL(name,runtimeRoot));
}

function mediaRuntime(){
  return {
    name:'media-runtime',
    configureServer(server:any){
      server.middlewares.use('/media-runtime/',async(req:any,res:any,next:any)=>{
        const name=req.url?.split('?')[0]?.replace(/^\/+/, '');
        if(!runtimeFiles.includes(name))return next();
        try{
          const data=await runtimeFile(name);
          res.setHeader('Content-Type',name.endsWith('.wasm')?'application/wasm':'text/javascript');
          res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
          res.setHeader('Cross-Origin-Opener-Policy','same-origin');
          res.setHeader('Cross-Origin-Resource-Policy','same-origin');
          res.end(data);
        }catch(error){next(error);}
      });
    },
    async generateBundle(this:any){
      for(const name of runtimeFiles)this.emitFile({type:'asset',fileName:`media-runtime/${name}`,source:await runtimeFile(name)});
    }
  };
}

export default defineConfig(({mode})=>{
  const env=loadEnv(mode,'.','SMARTCOURSE_');
  return {
    plugins:[react(),mediaRuntime()],
    optimizeDeps:{exclude:['@ffmpeg/ffmpeg']},
    server:{
      headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'},
      proxy:{'/api':env.SMARTCOURSE_API_TARGET||'http://127.0.0.1:18300'}
    }
  };
});
