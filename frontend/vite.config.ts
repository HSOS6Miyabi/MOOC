import {defineConfig,loadEnv} from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({mode})=>{
  const env=loadEnv(mode,'.','SMARTCOURSE_');
  return {
    plugins:[react()],
    server:{
      headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'},
      proxy:{'/api':env.SMARTCOURSE_API_TARGET||'http://127.0.0.1:18300'}
    }
  };
});
