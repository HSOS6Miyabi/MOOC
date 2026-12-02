import {defineConfig,loadEnv} from 'vite';
import react from '@vitejs/plugin-react';
import {readFile} from 'node:fs/promises';

const runtimeFiles=['ffmpeg-core.js','ffmpeg-core.wasm','ffmpeg-core.worker.js'];
async function runtimeFile(name:string){
  const source=await readFile(new URL(`./node_modules/@ffmpeg/core-mt/dist/esm/${name}`,import.meta.url));
  if(name!=='ffmpeg-core.js')return source;
  const cores='function _emscripten_num_logical_cores(){return navigator["hardwareConcurrency"]}';
  const pool='getNewWorker:function(){if(PThread.unusedWorkers.length==0){PThread.allocateUnusedWorker();PThread.loadWasmModuleToWorker(PThread.unusedWorkers[0])}return PThread.unusedWorkers.pop()}';
  const code=source.toString('utf8');
  if(!code.includes(cores)||!code.includes(pool))throw new Error('Unsupported ffmpeg-core-mt runtime version');
  return Buffer.from(code
    .replace(cores,'function _emscripten_num_logical_cores(){return Math.min(4,Math.max(1,navigator["hardwareConcurrency"]||1))}')
    .replace(pool,'getNewWorker:function(){return PThread.unusedWorkers.pop()}'));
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
