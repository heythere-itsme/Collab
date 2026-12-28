/**
 * @fileoverview Root React 19 component rendering the PixiJS v8 `CanvasViewport`.
 * @module @collab/web/App
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 */

import type { ReactElement } from 'react';
import { CanvasViewport } from './ui/CanvasViewport';

/**
 * Renders the collaborative canvas MVP viewport.
 */
export function App(): ReactElement {
  return <CanvasViewport />;
}
