/**
 * @fileoverview Application entrypoint applying the CSS/Pixi theme bridge and
 * mounting React 19 with `MotionConfig reducedMotion="user"`.
 * @module @collab/web/main
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 */

import { MotionConfig } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { applyThemeBridge } from './config/themeBridge';
import './styles/tokens.css';
import { App } from './App';

// Synchronize Tailwind v4 @theme CSS custom properties with `colors.config.ts`.
applyThemeBridge();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element "#root" not found in document.');
}

createRoot(rootElement).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <App />
    </MotionConfig>
  </StrictMode>,
);
