export function scheduleIndexRefresh(
 tab:string,loading:boolean,busy:boolean,items:ReadonlyArray<{index_status:string}>|undefined,refresh:()=>void
):(()=>void)|undefined{
 if(tab!=='local'||loading||busy||!items?.some(item=>item.index_status==='queued'||item.index_status==='running'))return;
 const timer=setTimeout(refresh,5000);
 return ()=>clearTimeout(timer);
}
