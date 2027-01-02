import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';

import './index.css';

// After a new deploy an open tab can ask for a page file that is gone: reload once to get the new one.
window.addEventListener('vite:preloadError', (event) => {
  try {
    if (Date.now() - Number(sessionStorage.getItem('cg-reloaded')) < 60_000) return;
    sessionStorage.setItem('cg-reloaded', String(Date.now()));
  } catch {
    return; // Without storage a reload could loop; the error screen is shown instead.
  }
  event.preventDefault();
  window.location.reload();
});

createRoot(document.getElementById('root')!, {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
