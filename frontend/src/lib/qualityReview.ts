export function normalizeQualityBudget(rounds:number,maxCalls:number,serverCap?:number){
 const cap=typeof serverCap==='number'&&Number.isFinite(serverCap)?Math.max(1,Math.floor(serverCap)):20;
 const allowed=[5,3,1].find(value=>value<=cap&&value<=rounds)??1;
 const calls=Number.isFinite(maxCalls)?Math.floor(maxCalls):allowed;
 return {rounds:allowed,maxCalls:Math.max(allowed,Math.min(calls,cap)),cap};
}
