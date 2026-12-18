import {defineConfig,loadEnv} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const runtimeFiles=['ffmpeg-core.js','ffmpeg-core.wasm'];
const runtimeRoot=new URL('./vendor/ffmpeg-core-mt/',import.meta.url);
const expectedRevision='4519c1d31cebb89b683073306e6deb317e466595';
let validation:Promise<void>|null=null;

function validateRuntime(){
  if(validation)return validation;
  validation=(async()=>{
    const manifest=JSON.parse(await readFile(new URL('build.json',runtimeRoot),'utf8'));
    const js=await readFile(new URL('ffmpeg-core.js',runtimeRoot),'utf8');
    if(manifest.runtime!=='core-mt'||manifest.revision!==expectedRevision||manifest.emscripten!=='6.0.10'||manifest.ffmpeg!=='9.0.2'||manifest.libvpx!=='1.17.0'||manifest.worker_file!==false){
      throw new Error('Invalid vendored ffmpeg-core-mt build metadata');
    }
    if(!js.includes('mainScriptUrlOrBlob')||!js.includes('var pthreadPoolSize=64')||js.includes('ffmpeg-core.worker.js')){
      throw new Error('Vendored ffmpeg-core-mt runtime does not match the expected modern pthread build');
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
    plugins:[react(),tailwindcss(),mediaRuntime(),{
      name:'inline-production-capability-probe',
      apply:'build',
      transformIndexHtml:{order:'pre',async handler(html){
        // Keep the AVIF gate and one-reload recovery listener ahead of the app
        // without another blocking network request. Dev still serves the probe
        // separately so the startup-state tests can pause each stage.
        const tag='<script src="/browser-capability.js"></script>';
        if(!html.includes(tag))return html; // The encoding tool has its own entry.
        const probe=await readFile(new URL('./public/browser-capability.js',import.meta.url),'utf8');
        return html.replace(tag,()=>'<script>'+probe+'</script>');
      }}
    },{
      name:'dev-entry-responses',
      apply:'serve',
      configureServer(server){
        server.middlewares.use((req,res,next)=>{
          const path=req.url?.split('?')[0]||'';
          if(path.startsWith('/@')||path.startsWith('/src/')||path==='/browser-capability.js'||req.headers.accept?.includes('text/html')){
            // A different app may have occupied the same loopback origin.
            delete req.headers['if-none-match'];
            delete req.headers['if-modified-since'];
            res.setHeader('Cache-Control','no-store');
          }
          next();
        });
      },
      transformIndexHtml:{order:'post',handler(html){
        // Signal UTF-8 before the browser parses Vite's injected scripts.
        return html.startsWith('\uFEFF')?html:'\uFEFF'+html;
      }}
    }],
    optimizeDeps:{exclude:['@ffmpeg/ffmpeg','@jsquash/avif']},
    worker:{format:'es'},
    build:{rollupOptions:{input:{main:fileURLToPath(new URL('./index.html',import.meta.url)),encoding:fileURLToPath(new URL('./encoding.html',import.meta.url))}}},
    server:{
      headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'},
      proxy:{'/api':env.SMARTCOURSE_API_TARGET||'http://127.0.0.1:18300','/editor-ws':{target:env.SMARTCOURSE_EDITOR_TARGET||'ws://127.0.0.1:8081',ws:true}}
    }
  };
});
