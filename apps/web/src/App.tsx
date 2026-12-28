/**
 * @fileoverview Root React 19 component handling deep-link query parameters
 * (`?room=`, `?x=`, `?y=`, `?zone=`, `?invite=`), signed invite validation
 * (F1.4), and switching between `LobbyScreen` and the full connected spatial
 * office (F1.1–F1.5).
 * @module @collab/web/App
 * @see Step 1.2–4.3 — Full platform & v1.2 features expansion
 */

import type { ValidateInviteResponse } from '@collab/shared';
import { useEffect, type ReactElement } from 'react';
import { getServerUrl } from './network/SocketClient';
import { useRoomStore } from './store/useRoomStore';
import { AudioResumeBanner } from './ui/AudioResumeBanner';
import { BasicHud } from './ui/BasicHud';
import { CanvasViewport, teleportLocalAvatar } from './ui/CanvasViewport';
import { ChatHub } from './ui/ChatHub';
import { EmojiBurst } from './ui/EmojiBurst';
import { LobbyScreen } from './ui/LobbyScreen';
import { MiniMap } from './ui/MiniMap';
import { PrivateRoomControls } from './ui/PrivateRoomControls';
import { ScreenSharePiP } from './ui/ScreenSharePiP';
import { TelemetryHud } from './ui/TelemetryHud';
import { VideoRoomOverlay } from './ui/video/VideoRoomOverlay';

export function App(): ReactElement {
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const inviteBannerError = useRoomStore((s) => s.inviteBannerError);
  const setInviteBannerError = useRoomStore((s) => s.setInviteBannerError);
  const isInRoom = connectionStatus === 'connected' || connectionStatus === 'reconnecting';

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const store = useRoomStore.getState();

    const roomParam = params.get('room');
    if (roomParam && roomParam.trim().length > 0) {
      store.setRoomName(roomParam.trim());
    }

    const xRaw = params.get('x');
    const yRaw = params.get('y');
    if (xRaw !== null && yRaw !== null) {
      const x = Number(xRaw);
      const y = Number(yRaw);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        store.setDeepLinkSpawn({ x, y });
      }
    }

    // F1.4: Validate signed invite token server-side; never trust raw `?private=true`.
    const inviteToken = params.get('invite');
    const zoneParam = params.get('zone');
    if (params.get('private') === 'true' && !inviteToken) {
      store.setInviteBannerError('Invite expired or revoked — unsigned private links are rejected.');
      return;
    }

    if (inviteToken) {
      const query = new URLSearchParams();
      if (roomParam) query.set('room', roomParam);
      if (zoneParam) query.set('zone', zoneParam);
      void fetch(
        `${getServerUrl()}/api/invites/${encodeURIComponent(inviteToken)}/validate?${query.toString()}`,
      )
        .then(async (res) => {
          if (!res.ok) {
            throw new Error('Invite expired or revoked.');
          }
          const data = (await res.json()) as ValidateInviteResponse;
          if (!data.valid) {
            store.setInviteBannerError(data.reason ?? 'Invite expired or revoked.');
            return;
          }
          if (data.roomName) {
            store.setRoomName(data.roomName);
          }
          // Redeem immediately to grant server-side ACL access.
          await fetch(
            `${getServerUrl()}/api/invites/${encodeURIComponent(inviteToken)}/redeem`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                userId: store.identity,
                roomName: data.roomName,
                zoneId: data.zoneId,
              }),
            },
          );
        })
        .catch(() => {
          store.setInviteBannerError('Invite expired or revoked.');
        });
    }
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <CanvasViewport />

      {inviteBannerError && (
        <div
          role="alert"
          data-ui-overlay="true"
          className="fixed top-3 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-red-400/70 bg-red-950/95 px-4 py-2 text-xs text-red-100 shadow-2xl"
        >
          <span>{inviteBannerError}</span>
          <button
            type="button"
            onClick={() => setInviteBannerError(null)}
            className="rounded border border-red-400/50 px-2 py-0.5 text-[10px] hover:bg-red-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {!isInRoom ? (
        <LobbyScreen />
      ) : (
        <>
          <AudioResumeBanner />
          <BasicHud />
          <MiniMap onTeleport={(x, y) => teleportLocalAvatar(x, y)} />
          <PrivateRoomControls />
          <EmojiBurst />
          <ChatHub />
          <ScreenSharePiP />
          <TelemetryHud />
          <VideoRoomOverlay />
        </>
      )}
    </div>
  );
}
