import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Rl3App from './generalisation/Rl3App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Rl3App />
  </StrictMode>,
);
