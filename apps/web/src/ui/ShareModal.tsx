/**
 * @fileoverview Retro-modern chunky-slate unified Share modal with crisp inline
 * SVG icons (copy/link/screen-share/lock) exposing map links, current location
 * links, HMAC-signed private invites, screen-share toggle, and native share.
 * @module @collab/web/ui/ShareModal
 * @see F1.4 — Unified Share button & deep-link invites
 * @see D2.5 — Cohesive chunky-slate modal styling
 */

import type { CreateInviteLinkResponse } from '@collab/shared';
import { useState, type ReactElement } from 'react';
import { buildAuthHeaders } from '../lib/supabaseClient';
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
        // Fallback to copy.
      }
    }
    await copyText(shareUrl, 'Link copied to clipboard.');
  };

  const handleCreatePrivateInvite = async (): Promise<void> => {
    if (!currentZone) return;
    setMinting(true);
    try {
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const response = await fetch(`${getServerUrl()}/api/invites`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          roomName,
          zoneId: currentZone.zoneId,
          createdBy: identity,
          expiresInSeconds: expiryMinutes * 60,
          maxUses,
        }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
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
      className="fixed inset-0 z-40 flex items-center justify-center bg-ui-panel/75 p-4 backdrop-blur-xs"
    >
      <div className="pixel-panel w-full max-w-md space-y-4 rounded-xl p-5 text-xs text-ui-text">
        <header className="flex items-center justify-between border-b-2 border-ui-border pb-2.5">
          <h2 className="text-sm font-bold text-ui-text">Share & Invite</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="pixel-btn rounded-md bg-ui-surface-alt px-2 py-0.5 text-[11px] text-ui-text-muted hover:text-ui-text focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
          >
            Close
          </button>
        </header>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => void copyText(mapUrl, 'Map link copied.')}
            className="pixel-btn flex w-full items-center justify-between rounded-lg bg-ui-panel px-3 py-2.5 text-left"
          >
            <div className="flex items-center gap-2.5">
              <span className="rounded bg-avatar-local/20 p-1.5 text-avatar-local" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <path d="M6.5 9.5a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-1 1M9.5 6.5a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1-1" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </span>
              <div>
                <p className="font-semibold text-ui-text">Copy Map Link</p>
                <p className="truncate text-[10px] text-ui-text-muted">?room={roomName}</p>
              </div>
            </div>
            <span className="font-pixel text-[10px] text-avatar-local">COPY</span>
          </button>

          <button
            type="button"
            onClick={() => void copyText(locationUrl, 'Location link copied.')}
            className="pixel-btn flex w-full items-center justify-between rounded-lg bg-ui-panel px-3 py-2.5 text-left"
          >
            <div className="flex items-center gap-2.5">
              <span className="rounded bg-zone-highlight/20 p-1.5 text-zone-highlight" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <path d="M8 14s4.5-4.1 4.5-7.5a4.5 4.5 0 1 0-9 0C3.5 9.9 8 14 8 14Z" stroke="currentColor" strokeWidth="1.8" />
                  <circle cx="8" cy="6.5" r="1.5" fill="currentColor" />
                </svg>
              </span>
              <div>
                <p className="font-semibold text-ui-text">Copy Current Location Link</p>
                <p className="text-[10px] text-ui-text-muted">
                  ?room={roomName}&x={Math.round(localPosition.x)}&y={Math.round(localPosition.y)}
                </p>
              </div>
            </div>
            <span className="font-pixel text-[10px] text-zone-highlight">COPY</span>
          </button>

          <button
            type="button"
            disabled={isDemoMode}
            onClick={() => {
              void liveKitManager.toggleScreenShare();
              onClose();
            }}
            className="pixel-btn flex w-full items-center justify-between rounded-lg bg-ui-panel px-3 py-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50"
          >
            <div className="flex items-center gap-2.5">
              <span className="rounded bg-avatar-remote/20 p-1.5 text-avatar-remote" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <rect x="2" y="3" width="12" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M6 13.5h4M8 11v2.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </span>
              <div>
                <p className="font-semibold text-ui-text">
                  {isScreenSharing ? 'Stop Sharing Screen' : 'Share Screen'}
                </p>
                <p className="text-[10px] text-ui-text-muted">
                  Broadcasts to nearby or same-zone peers
                </p>
              </div>
            </div>
            <span className={`font-pixel text-[10px] ${isScreenSharing ? 'text-zone-highlight' : 'text-ui-text-muted'}`}>
              {isScreenSharing ? 'LIVE' : 'START'}
            </span>
          </button>
        </div>

        {canMintPrivateInvite && currentZone && (
          <div className="space-y-2 rounded-lg border-2 border-avatar-remote/60 bg-avatar-remote/10 p-3">
            <p className="font-semibold text-avatar-remote">Invite to {currentZone.label}</p>
            <div className="flex gap-2">
              <label className="flex-1 text-[10px] text-ui-text-muted">
                Expiry (min)
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={expiryMinutes}
                  onChange={(e) => setExpiryMinutes(Math.max(1, Number(e.target.value) || 60))}
                  className="mt-0.5 w-full rounded border-2 border-ui-border bg-ui-panel px-2 py-1 text-xs text-ui-text"
                />
              </label>
              <label className="flex-1 text-[10px] text-ui-text-muted">
                Max uses
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={maxUses}
                  onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))}
                  className="mt-0.5 w-full rounded border-2 border-ui-border bg-ui-panel px-2 py-1 text-xs text-ui-text"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={minting}
              onClick={() => void handleCreatePrivateInvite()}
              className="pixel-btn w-full rounded-lg border-avatar-remote bg-avatar-remote px-3 py-1.5 font-bold text-ui-panel disabled:opacity-60"
            >
              {minting ? 'Generating signed link...' : 'Create Signed Private Invite'}
            </button>
            {inviteUrl && (
              <p className="truncate rounded border border-ui-border bg-ui-panel px-2 py-1 font-mono text-[10px] text-ui-text-muted">
                {inviteUrl}
              </p>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleNativeShare()}
          className="pixel-btn w-full rounded-lg border-avatar-local bg-avatar-local/20 px-3 py-2 font-bold text-avatar-local"
        >
          Native Share / Copy Link
        </button>

        {toast && (
          <p role="status" aria-live="polite" className="text-center text-[11px] font-medium text-zone-highlight">
            {toast}
          </p>
        )}
      </div>
    </FocusTrapModal>
  );
}
