import AdaptiveVideo from './AdaptiveVideo';
import {ResizableCourseVideo} from './EmbeddedViewportResize';
import './question-attachment-video.css';

/** A real video is not a thumbnail: preserve its native playback and use the shared height grip. */
export default function QuestionAttachmentVideo({src,codec,name}:{src:string;codec?:unknown;name?:string|null}){
 return <div className="question-video-preview">
  <ResizableCourseVideo label={'视频附件高度：'+(name||'视频附件')}>
   <AdaptiveVideo className="discussion-video course-video" controls playsInline preload="metadata" crossOrigin="anonymous" src={src} codec={codec}/>
  </ResizableCourseVideo>
 </div>;
}
