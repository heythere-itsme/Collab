/**
 * @fileoverview Root React 19 component switching between the pre-join
 * `LobbyScreen` and the connected/reconnecting glassmorphic office HUD.
 * @module @collab/web/App
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see Step 3.2 — AudioContext autoplay recovery, ICE restarts, and ghost cleanup
 */

import type { ReactElement } from 'react';
import { useRoomStore } from './store/useRoomStore';
import { AudioResumeBanner } from './ui/AudioResumeBanner';
import { BasicHud } from './ui/BasicHud';
import { CanvasViewport } from './ui/CanvasViewport';
import { EmojiBurst } from './ui/EmojiBurst';
import { LobbyScreen } from './ui/LobbyScreen';
import { MiniMap } from './ui/MiniMap';
import { ProximityChatDrawer } from './ui/ProximityChatDrawer';
import { ScreenSharePiP } from './ui/ScreenSharePiP';
import { TelemetryHud } from './ui/TelemetryHud';

/**
 * Renders the collaborative spatial office application.
 */
export function App(): ReactElement {
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const isInRoom = connectionStatus === 'connected' || connectionStatus === 'reconnecting';

  return (
    <div className="relative h-full w-full overflow-hidden">
      <CanvasViewport />
      {!isInRoom ? (
        <LobbyScreen />
      ) : (
        <>
          <AudioResumeBanner />
          <BasicHud />
          <MiniMap />
          <EmojiBurst />
          <ProximityChatDrawer />
          <ScreenSharePiP />
          <TelemetryHud />
        </>
      )}
    </div>
  );
}
