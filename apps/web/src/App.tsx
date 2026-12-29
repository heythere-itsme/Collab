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
import { buildAuthHeaders } from './lib/supabaseClient';
import { getServerUrl } from './network/SocketClient';
import { useAuthStore } from './store/useAuthStore';
import { useRoomStore } from './store/useRoomStore';
import { AudioResumeBanner } from './ui/AudioResumeBanner';
import { BasicHud } from './ui/BasicHud';
import { BlockedUsersPanel } from './ui/BlockedUsersPanel';
import {
  CanvasViewport,
  clearGatePrompt,
  dismissGatePrompt,
  teleportLocalAvatar,
} from './ui/CanvasViewport';
import { ChatHub } from './ui/ChatHub';
import { EmojiBurst } from './ui/EmojiBurst';
import { LobbyScreen } from './ui/LobbyScreen';
import { MiniMap } from './ui/MiniMap';
import { ModerationQueueDrawer } from './ui/ModerationQueueDrawer';
import { PasscodeGateDialog } from './ui/PasscodeGateDialog';
import { PosterViewerModal } from './ui/PosterViewerModal';
import { PrivateRoomControls } from './ui/PrivateRoomControls';
import { ProfileSettingsModal } from './ui/ProfileSettingsModal';
import { ReportModal } from './ui/ReportModal';
import { RolesManagerModal } from './ui/RolesManagerModal';
import { ScreenSharePiP } from './ui/ScreenSharePiP';
import { TelemetryHud } from './ui/TelemetryHud';
import { UserContextMenu } from './ui/UserContextMenu';
import { VideoRoomOverlay } from './ui/video/VideoRoomOverlay';

export function App(): ReactElement {
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const inviteBannerError = useRoomStore((s) => s.inviteBannerError);
  const setInviteBannerError = useRoomStore((s) => s.setInviteBannerError);
  const rolesModalOpen = useRoomStore((s) => s.rolesModalOpen);
  const setRolesModalOpen = useRoomStore((s) => s.setRolesModalOpen);
  const modQueueOpen = useRoomStore((s) => s.modQueueOpen);
  const setModQueueOpen = useRoomStore((s) => s.setModQueueOpen);
  const activeBillboardSlot = useRoomStore((s) => s.activeBillboardSlot);
  const setActiveBillboardSlot = useRoomStore((s) => s.setActiveBillboardSlot);
  const activePasscodeZoneId = useRoomStore((s) => s.activePasscodeZoneId);
  const setActivePasscodeZoneId = useRoomStore((s) => s.setActivePasscodeZoneId);
  const profileSettingsOpen = useRoomStore((s) => s.profileSettingsOpen);
  const setProfileSettingsOpen = useRoomStore((s) => s.setProfileSettingsOpen);
  const megaphoneBanner = useRoomStore((s) => s.megaphoneBanner);
  const serverMutedBanner = useRoomStore((s) => s.serverMutedBanner);
  const isInRoom = connectionStatus === 'connected' || connectionStatus === 'reconnecting';

  useEffect(() => {
    void useAuthStore.getState().initialize();
  }, []);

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
          void buildAuthHeaders({ 'Content-Type': 'application/json' }).then((headers) =>
            fetch(
              `${getServerUrl()}/api/invites/${encodeURIComponent(inviteToken)}/redeem`,
              {
                method: 'POST',
                headers,
                body: JSON.stringify({
                  userId: store.identity,
                  roomName: data.roomName,
                  zoneId: data.zoneId,
                }),
              },
            ),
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
          <BlockedUsersPanel />
          <UserContextMenu />
          <ReportModal />
          {rolesModalOpen && <RolesManagerModal onClose={() => setRolesModalOpen(false)} />}
          {modQueueOpen && <ModerationQueueDrawer onClose={() => setModQueueOpen(false)} />}
          {profileSettingsOpen && (
            <ProfileSettingsModal onClose={() => setProfileSettingsOpen(false)} />
          )}
          {activeBillboardSlot && (
            <PosterViewerModal
              slot={activeBillboardSlot}
              onClose={() => setActiveBillboardSlot(null)}
            />
          )}
          {megaphoneBanner && (
            <div
              role="status"
              aria-live="polite"
              className="pixel-panel fixed top-14 left-1/2 z-40 -translate-x-1/2 rounded-xl border-ui-amber bg-ui-amber-bg px-4 py-1.5 text-xs font-bold text-ui-amber"
            >
              Town Hall Announcement · {megaphoneBanner.displayName} is speaking
            </div>
          )}
          {serverMutedBanner && (
            <div
              role="alert"
              className="pixel-panel fixed bottom-16 left-1/2 z-40 -translate-x-1/2 rounded-xl border-ui-danger bg-ui-danger/20 px-4 py-1.5 text-xs font-semibold text-ui-danger-soft"
            >
              Server-muted: {serverMutedBanner}
            </div>
          )}
          {activePasscodeZoneId && (
            <PasscodeGateDialog
              zoneId={activePasscodeZoneId}
              onUnlocked={(zoneId) => {
                clearGatePrompt(zoneId);
                setActivePasscodeZoneId(null);
                useRoomStore
                  .getState()
                  .setPrivateRoomNotice(`Unlocked ${zoneId} — walk right in.`);
              }}
              onDismiss={(zoneId) => {
                dismissGatePrompt(zoneId);
                setActivePasscodeZoneId(null);
              }}
            />
          )}
          <VideoRoomOverlay />
        </>
      )}
    </div>
  );
}
