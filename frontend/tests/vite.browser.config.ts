import {defineConfig,mergeConfig} from 'vite';
import {fileURLToPath} from 'node:url';
import appConfig from '../vite.config';

// The long-lived browser CI server shares the source tree with short-lived
// fixture servers that use different Vite configs. Never share their mutable
// dependency optimizer cache: a fixture can replace a generation while the
// main server is still serving modules from that generation.
export default defineConfig(async env=>{
  const base=typeof appConfig==='function'?await appConfig(env):await appConfig;
  return mergeConfig(base,{cacheDir:fileURLToPath(new URL('../../.local/vite-browser-main-cache/',import.meta.url))});
});
