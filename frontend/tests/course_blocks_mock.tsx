import {createRoot} from 'react-dom/client';
import Library from '../src/screens/Library';
import {CurrentAvatarContext} from '../src/components/UserAvatar';
import type {Collection} from '../src/lib/api';
import '../src/style.css';
import '../src/workspace-theme.css';

const shared=new URLSearchParams(location.search).has('shared');
const collection:Collection={id:'fixture-collection',name:shared?'示例资料集':'示例课程集',description:'本地合成数据',kind:shared?'resource':'course',published:false,owner_id:'fixture-owner'};
createRoot(document.getElementById('root')!).render(<CurrentAvatarContext.Provider value={{name:'测试教师',userId:'fixture-owner'}}>
 <main className="workspace"><Library initialCollection={collection}/><div className="ai-widget"><button type="button" className="ai-toggle">问 AI</button></div></main>
</CurrentAvatarContext.Provider>);
