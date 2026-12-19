export const PDF_ZOOM_LEVELS=[.5,.75,1,1.25,1.5,1.75,2] as const;

export function pdfFitScale(pageWidth:number,availableWidth:number){
 if(!Number.isFinite(pageWidth)||pageWidth<=0)return 1;
 if(!Number.isFinite(availableWidth)||availableWidth<=0)return 1;
 return Math.min(1,availableWidth/pageWidth);
}

export function pdfZoomStep(actualScale:number,direction:-1|1):number|null{
 const epsilon=1e-6;
 if(direction>0)return PDF_ZOOM_LEVELS.find(value=>value>actualScale+epsilon)??null;
 return [...PDF_ZOOM_LEVELS].reverse().find(value=>value<actualScale-epsilon)??null;
}

export function pdfPageInput(text:string,current:number,last:number){
 const trimmed=text.trim();
 if(!/^\d+$/.test(trimmed))return current;
 // Oversized numeric input moves to the last page without losing precision for normal page numbers.
 const value=Number(trimmed);
 return Math.min(Math.max(value,1),Math.max(last,1));
}
