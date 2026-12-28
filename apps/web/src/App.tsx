/**
 * @fileoverview Root React 19 component rendering the PixiJS v8 `CanvasViewport`,
 * `BasicHud`, collapsible `ProximityChatDrawer`, and `ScreenSharePiP`.
 * @module @collab/web/App
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 */

import type { ReactElement } from 'react';
import { BasicHud } from './ui/BasicHud';
import { CanvasViewport } from './ui/CanvasViewport';
import { ProximityChatDrawer } from './ui/ProximityChatDrawer';
import { ScreenSharePiP } from './ui/ScreenSharePiP';

/**
 * Renders the collaborative spatial office application.
 */
export function App(): ReactElement {
  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <CanvasViewport />
      <BasicHud />
      <ProximityChatDrawer />
      <ScreenSharePiP />
    </div>
  );
}
