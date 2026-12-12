import {createRoot} from 'react-dom/client';
import {BrandMark,defaultBranding} from '../src/lib/branding';
import '../src/style.css';
import './brand_mark_fallback_mock.css';

const blankLogo={...defaultBranding,logo_url:'',name:'空白 Logo 测试平台',short_name:'空白测试'};
const brokenLogo={...defaultBranding,logo_url:'/invalid-brand-logo-for-test.avif',name:'自定义 Logo 测试平台',short_name:'自定义测试'};

function Example({name,branding,short=false}:{name:string;branding:typeof blankLogo;short?:boolean}){
 return <section className="branding-qa-card" data-case={name}>
  <h2>{name}</h2>
  <div className="brand"><BrandMark branding={branding} short={short}/></div>
 </section>;
}

createRoot(document.getElementById('root')!).render(<main className="branding-qa-page">
 <h1>Brand mark fallback</h1>
 <Example name="blank-full" branding={blankLogo}/>
 <Example name="blank-short" branding={blankLogo} short/>
 <Example name="failed-full" branding={brokenLogo}/>
 <Example name="failed-short" branding={brokenLogo} short/>
</main>);
