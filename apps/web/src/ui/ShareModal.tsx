/**
 * @fileoverview Unified Share modal exposing:
 * - Copy Map Link (`?room=<roomId>`)
 * - Copy Current Location Link (`?room=<roomId>&x=<roundX>&y=<roundY>`)
 * - Invite to Private Room (`POST /api/invites` signed token with expiry/uses)
 * - Share Screen quick action (reusing `LiveKitManager`)
 * - Native Share (`navigator.share()` with Clipboard API fallback)
 * @module @collab/web/ui/ShareModal
 * @see F1.4 — Unified Share button & deep-link invites
 */

import type { CreateInviteLinkResponse } from '@collab/shared';
import { useState, type ReactElement } from 'react';
import { liveKitManager } from '../network/LiveKitManager';
import { getServerUrl } from '../network/SocketClient';
import { useRoomStore } from '../store/useRoomStore';
import { FocusTrapModal } from './FocusTrapModal';

export interface ShareModalProps {
  readonly onClose: () => void;
}

export function ShareModal({ onClose }: ShareModalProps): ReactElement {
  const roomName = useRoomStore((s) => s.roomName);
  const identity = useRoomStore((s) => s.identity);
  const localPosition = useRoomStore((s) => s.localPosition);
  const localZoneName = useRoomStore((s) => s.localZoneName);
  const floorplan = useRoomStore((s) => s.floorplan);
  const privateRooms = useRoomStore((s) => s.privateRooms);
  const isScreenSharing = useRoomStore((s) => s.isScreenSharing);
  const isDemoMode = useRoomStore((s) => s.isDemoMode);

  const [toast, setToast] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [maxUses, setMaxUses] = useState<number>(5);
  const [expiryMinutes, setExpiryMinutes] = useState<number>(60);
  const [minting, setMinting] = useState(false);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';
  const mapUrl = `${origin}/?room=${encodeURIComponent(roomName)}`;
  const locationUrl = `${mapUrl}&x=${Math.round(localPosition.x)}&y=${Math.round(localPosition.y)}`;

  const currentZone = floorplan?.privateZones.find((z) => z.zoneId === localZoneName) ?? null;
  const acl = currentZone ? privateRooms[currentZone.zoneId] : undefined;
  const canMintPrivateInvite =
    !isDemoMode &&
    currentZone?.kind === 'private_invite' &&
    (!acl?.isLocked || acl.ownerId === identity || acl.invitedUserIds.includes(identity));

  const copyText = async (text: string, message: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setToast(message);
    } catch {
      setToast(`Copy manually: ${text}`);
    }
  };

  const handleNativeShare = async (): Promise<void> => {
    const shareUrl = inviteUrl ?? locationUrl;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Join ${roomName} on Collab Office`,
          text: 'Hop into our spatial office room.',
          url: shareUrl,
        });
        setToast('Shared!');
        return;
      } catch {
        // User canceled or browser rejected native share; fall back to copy.
      }
    }
    await copyText(shareUrl, 'Link copied to clipboard.');
  };

  const handleCreatePrivateInvite = async (): Promise<void> => {
    if (!currentZone) return;
    setMinting(true);
    try {
      const response = await fetch(`${getServerUrl()}/api/invites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomName,
          zoneId: currentZone.zoneId,
          createdBy: identity,
          expiresInSeconds: expiryMinutes * 60,
          maxUses,
        }),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = (await response.json()) as CreateInviteLinkResponse;
      const fullUrl = `${origin}${data.invitePath}`;
      setInviteUrl(fullUrl);
      await copyText(fullUrl, 'Signed private invite link copied.');
    } catch {
      setToast('Failed to mint invite token — is the server running?');
    } finally {
      setMinting(false);
    }
  };

  return (
    <FocusTrapModal
      ariaLabel="Share room and screen"
      onClose={onClose}
      className="fixed inset-0 z-40 flex items-center justify-center bg-canvas-bg/60 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-wall-fill bg-canvas-bg/95 p-5 text-xs text-slate-100 shadow-2xl">
        <header className="flex items-center justify-between border-b border-wall-fill/70 pb-2.5">
          <h2 className="text-sm font-bold text-avatar-local">Share & Invite</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="rounded border border-wall-fill px-2 py-0.5 text-[11px] text-slate-300 hover:bg-wall-fill/50 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
          >
            Close
          </button>
        </header>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => void copyText(mapUrl, 'Map link copied.')}
            className="flex w-full items-center justify-between rounded-lg border border-wall-fill bg-slate-900/70 px-3 py-2 text-left hover:bg-wall-fill/50 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
          >
            <div>
              <p className="font-semibold text-slate-100">Copy Map Link</p>
              <p className="truncate text-[10px] text-slate-400">?room={roomName}</p>
            </div>
            <span className="text-avatar-local">Copy</span>
          </button>

          <button
            type="button"
            onClick={() => void copyText(locationUrl, 'Location link copied.')}
            className="flex w-full items-center justify-between rounded-lg border border-wall-fill bg-slate-900/70 px-3 py-2 text-left hover:bg-wall-fill/50 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
          >
            <div>
              <p className="font-semibold text-slate-100">Copy Current Location Link</p>
              <p className="text-[10px] text-slate-400">
                ?room={roomName}&x={Math.round(localPosition.x)}&y={Math.round(localPosition.y)}
              </p>
            </div>
            <span className="text-avatar-local">Copy</span>
          </button>

          <button
            type="button"
            disabled={isDemoMode}
            onClick={() => {
              void liveKitManager.toggleScreenShare();
              onClose();
            }}
            className="flex w-full items-center justify-between rounded-lg border border-wall-fill bg-slate-900/70 px-3 py-2 text-left hover:bg-wall-fill/50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <div>
              <p className="font-semibold text-slate-100">
                {isScreenSharing ? 'Stop Sharing Screen' : 'Share Screen'}
              </p>
              <p className="text-[10px] text-slate-400">
                Broadcasts to nearby or same-zone peers
              </p>
            </div>
            <span className={isScreenSharing ? 'text-zone-highlight' : 'text-slate-300'}>
              {isScreenSharing ? 'Active' : 'Start'}
            </span>
          </button>
        </div>

        {canMintPrivateInvite && currentZone && (
          <div className="space-y-2 rounded-xl border border-avatar-remote/60 bg-avatar-remote/10 p-3">
            <p className="font-semibold text-avatar-remote">
              Invite to {currentZone.label}
            </p>
            <div className="flex gap-2">
              <label className="flex-1 text-[10px] text-slate-300">
                Expiry (min)
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={expiryMinutes}
                  onChange={(e) => setExpiryMinutes(Math.max(1, Number(e.target.value) || 60))}
                  className="mt-0.5 w-full rounded border border-wall-fill bg-canvas-bg px-2 py-1 text-xs"
                />
              </label>
              <label className="flex-1 text-[10px] text-slate-300">
                Max uses
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={maxUses}
                  onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))}
                  className="mt-0.5 w-full rounded border border-wall-fill bg-canvas-bg px-2 py-1 text-xs"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={minting}
              onClick={() => void handleCreatePrivateInvite()}
              className="w-full rounded-lg bg-avatar-remote px-3 py-1.5 font-semibold text-canvas-bg hover:brightness-110 disabled:opacity-60"
            >
              {minting ? 'Generating signed link...' : 'Create Signed Private Invite'}
            </button>
            {inviteUrl && (
              <p className="truncate rounded bg-canvas-bg/80 px-2 py-1 font-mono text-[10px] text-slate-300">
                {inviteUrl}
              </p>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleNativeShare()}
          className="w-full rounded-lg border border-avatar-local/70 bg-avatar-local/15 px-3 py-2 font-semibold text-avatar-local hover:bg-avatar-local/25"
        >
          Native Share / Copy Link
        </button>

        {toast && (
          <p role="status" aria-live="polite" className="text-center text-[11px] text-zone-highlight">
            {toast}
          </p>
        )}
      </div>
    </FocusTrapModal>
  );
}
