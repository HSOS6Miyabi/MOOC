export function scheduleIndexRefresh(
 tab:string,loading:boolean,busy:boolean,summary:Readonly<Record<string,number>>|undefined,refresh:()=>void
):(()=>void)|undefined{
 if(tab!=='local'||loading||busy||!summary||!((summary.queued??0)+(summary.running??0)>0))return;
 const timer=setTimeout(refresh,5000);
 return ()=>clearTimeout(timer);
}
