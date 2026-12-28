/**
 * @fileoverview Application entrypoint mounting the React 19 root into `#root`.
 * @module @collab/web/main
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import { App } from './App';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element "#root" not found in document.');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
