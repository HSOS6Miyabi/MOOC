import {forwardRef,useImperativeHandle,useLayoutEffect,useRef,useState,type ComponentPropsWithoutRef} from 'react';
import {attachAdaptivePlayback} from '../lib/adaptiveVideoPlayback';

type Props=Omit<ComponentPropsWithoutRef<'video'>,'src'|'onError'>&{
 src:string;codec?:unknown;onPlaybackError?:()=>void;
};
const AdaptiveVideo=forwardRef<HTMLVideoElement,Props>(function AdaptiveVideo({src,codec,onPlaybackError,...props},ref){
 const video=useRef<HTMLVideoElement>(null);
 const callbacks=useRef({codec,onPlaybackError});
 callbacks.current={codec,onPlaybackError};
 const [status,setStatus]=useState('');
 useImperativeHandle(ref,()=>video.current!,[]);
 useLayoutEffect(()=>{
  setStatus('');
  if(!src||!video.current)return;
  return attachAdaptivePlayback(video.current,src,{codec:callbacks.current.codec,onStatus:setStatus,onFailure:()=>callbacks.current.onPlaybackError?.()});
 },[src]);
 return <div className="adaptive-video"><video {...props} data-adaptive-video="true" ref={video}/>{status&&<p className="muted" role="status">{status}</p>}</div>;
});
export default AdaptiveVideo;
