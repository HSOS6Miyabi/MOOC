type HomeModule=typeof import('../screens/Homepage');
let loading:Promise<HomeModule>|undefined;
let ready:HomeModule['default']|undefined;

export function loadHomepage(){
 return loading??=import('../screens/Homepage').then(module=>{
  ready=module.default;
  return module;
 },error=>{
  loading=undefined;
  throw error;
 });
}

// A fulfilled chunk can render synchronously when the session gate opens.
export function readyHomepage(){return ready;}
