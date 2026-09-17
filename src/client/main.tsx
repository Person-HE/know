import { StrictMode } from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { AppProviders } from './app/providers';
import router from './app/router';
import { bootstrapToken } from './shared/api/client';
import './design/index.css';

async function mount(): Promise<void> {
  await bootstrapToken();

  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('#root 未找到');

  ReactDOM.createRoot(rootEl).render(
    <StrictMode>
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>
    </StrictMode>,
  );
}

void mount();
