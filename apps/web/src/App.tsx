/**
 * @fileoverview Root React 19 component switching between the pre-join
 * `LobbyScreen` and the connected glassmorphic spatial office HUD.
 * @module @collab/web/App
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 */

import type { ReactElement } from 'react';
import { useRoomStore } from './store/useRoomStore';
import { BasicHud } from './ui/BasicHud';
import { CanvasViewport } from './ui/CanvasViewport';
import { EmojiBurst } from './ui/EmojiBurst';
import { LobbyScreen } from './ui/LobbyScreen';
import { MiniMap } from './ui/MiniMap';
import { ProximityChatDrawer } from './ui/ProximityChatDrawer';
import { ScreenSharePiP } from './ui/ScreenSharePiP';

/**
 * Renders the collaborative spatial office application.
 */
export function App(): ReactElement {
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const isConnected = connectionStatus === 'connected';

  return (
    <div className="relative h-full w-full overflow-hidden">
      <CanvasViewport />
      {!isConnected ? (
        <LobbyScreen />
      ) : (
        <>
          <BasicHud />
          <MiniMap />
          <EmojiBurst />
          <ProximityChatDrawer />
          <ScreenSharePiP />
        </>
      )}
    </div>
  );
}
