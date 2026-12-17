import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import Assessments from '../src/screens/Assessments';
import '../src/style.css';

const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
createRoot(document.getElementById('root')!).render(
 <QueryClientProvider client={client}>
  <Assessments classId="class-1" userId="teacher-1" manage assistantEnabled={false}/>
 </QueryClientProvider>
);
