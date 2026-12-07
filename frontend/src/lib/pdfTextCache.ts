export class PdfTextCache {
 private readonly pages=new Map<number,Promise<string>>();

 read(page:number,load:()=>Promise<string>):Promise<string>{
  const cached=this.pages.get(page);
  if(cached){
   this.pages.delete(page);
   this.pages.set(page,cached);
   return cached;
  }
  const pending=Promise.resolve().then(load);
  this.pages.set(page,pending);
  if(this.pages.size>32){
   const oldest=this.pages.keys().next();
   if(!oldest.done)this.pages.delete(oldest.value);
  }
  const remove=()=>{if(this.pages.get(page)===pending)this.pages.delete(page);};
  void pending.then(text=>{if(text.length>65536)remove();},remove);
  return pending;
 }
}
