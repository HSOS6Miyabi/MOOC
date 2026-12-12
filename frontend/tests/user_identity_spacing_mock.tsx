import {createRoot} from 'react-dom/client';
import {UserIdentity} from '../src/components/UserAvatar';
import '../src/style.css';
import './user_identity_spacing_mock.css';

const longName='示例学习者姓名示例学习者姓名示例学习者姓名';
const longAccount='student.account.with.a.long.identifier.2026';
const longDetail='计算机与人工智能学院 · 2026 级本科生';

function IdentityCase({size}:{size:32|72}){
 return <section className="identity-case" data-size={size} aria-label={`${size}px 头像身份信息`}>
  <h2>{size}px 头像</h2>
  <div className="profile-summary">
   <UserIdentity name={longName} username={longAccount} detail={longDetail} size={size}/>
  </div>
 </section>;
}

createRoot(document.getElementById('root')!).render(<main className="identity-qa-page">
 <h1>User identity spacing</h1>
 <IdentityCase size={32}/>
 <IdentityCase size={72}/>
</main>);
