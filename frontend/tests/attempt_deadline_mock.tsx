import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import Attempt from '../src/screens/Attempt';

createRoot(document.getElementById('root')!).render(
 <StrictMode><Attempt id="expired-synthetic-attempt" assistantEnabled={false}/></StrictMode>
);
