import {useEffect,useRef} from 'react';
import * as echarts from 'echarts/core';
import {BarChart,LineChart,PieChart,ScatterChart} from 'echarts/charts';
import {GridComponent,TooltipComponent,LegendComponent,DataZoomComponent} from 'echarts/components';
import {CanvasRenderer} from 'echarts/renderers';
import {EmbeddedHeightGrip,useEmbeddedViewportHeight} from './EmbeddedViewportResize';
echarts.use([BarChart,LineChart,PieChart,ScatterChart,GridComponent,TooltipComponent,LegendComponent,DataZoomComponent,CanvasRenderer]);
export default function Chart({option,label,height=320}:{option:any;label:string;height?:number}){
 const ref=useRef<HTMLDivElement>(null),viewport=useEmbeddedViewportHeight();
 const instance=useRef<ReturnType<typeof echarts.init>|null>(null);
 useEffect(()=>{
  const element=ref.current;if(!element)return;
  const chart=echarts.init(element);instance.current=chart;
  const observer=new ResizeObserver(()=>chart.resize());
  observer.observe(element);
  return()=>{observer.disconnect();instance.current=null;chart.dispose();};
 },[]);
 useEffect(()=>{
  instance.current?.setOption({...option,tooltip:{trigger:'axis',renderMode:'richText',...option.tooltip}},{notMerge:true});
 },[option]);
 return <div style={{minWidth:0}}>
  <div ref={ref} role="img" aria-label={label} style={{height:viewport.height??height,width:'100%',minWidth:0}}/>
  <EmbeddedHeightGrip target={ref} state={viewport} label={'调整图表高度：'+label}/>
 </div>;
}
