/**
 * @fileoverview Root React 19 component rendering the PixiJS v8 `CanvasViewport`
 * and `BasicHud` overlay.
 * @module @collab/web/App
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 */

import type { ReactElement } from 'react';
import { BasicHud } from './ui/BasicHud';
import { CanvasViewport } from './ui/CanvasViewport';

/**
 * Renders the collaborative canvas and LiveKit audio MVP.
 */
export function App(): ReactElement {
  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <CanvasViewport />
      <BasicHud />
    </div>
  );
}
