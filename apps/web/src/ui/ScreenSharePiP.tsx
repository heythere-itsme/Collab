/**
 * @fileoverview Collapsible Picture-in-Picture (PiP) viewer for remote LiveKit
 * screen shares, filtered to display only shares from nearby or same-zone peers.
 * @module @collab/web/ui/ScreenSharePiP
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { PHYSICS_CONFIG } from '../config/physics.config';
import { useRoomStore, type RemoteScreenShareState } from '../store/useRoomStore';

/**
 * Determines whether a remote peer's screen share should appear in the local
 * user's PiP viewer based on private-zone isolation and open-floor proximity.
 */
export function isScreenShareVisibleToListener(
  listenerPos: { readonly x: number; readonly y: number },
  listenerZone: string | null,
  sharerPos: { readonly x: number; readonly y: number },
  sharerZone: string | null,
  maxDistancePx: number = PHYSICS_CONFIG.maxDistance,
): boolean {
  if (listenerZone !== sharerZone) {
    return false;
  }
  if (listenerZone !== null) {
    return true;
  }
  return Math.hypot(sharerPos.x - listenerPos.x, sharerPos.y - listenerPos.y) <= maxDistancePx;
}

/**
 * Attaches a remote LiveKit screen-share video track into a `<video>` element
 * and detaches cleanly on unmount or track change.
 */
function ScreenShareVideo({ share }: { readonly share: RemoteScreenShareState }): ReactElement {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) {
      return;
    }
    share.track.attach(el);
    return () => {
      share.track.detach(el);
    };
  }, [share.track]);

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted
      className="h-44 w-full bg-slate-950 object-contain"
    />
  );
}

/**
 * Floating collapsible PiP viewer rendered in the bottom-right corner whenever
 * at least one nearby or same-zone peer is sharing their screen.
 */
export function ScreenSharePiP(): ReactElement | null {
  const remoteScreenShares = useRoomStore((s) => s.remoteScreenShares);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const peerZones = useRoomStore((s) => s.peerZones);
  const privateRooms = useRoomStore((s) => s.privateRooms);
  const identity = useRoomStore((s) => s.identity);
  const localPosition = useRoomStore((s) => s.localPosition);
  const localZoneName = useRoomStore((s) => s.localZoneName);
  const activeVideoZoneId = useRoomStore((s) => s.activeVideoZoneId);
  const videoCallMinimized = useRoomStore((s) => s.videoCallMinimized);
  const [collapsed, setCollapsed] = useState(false);
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);

  const visibleShares = useMemo(() => {
    if (activeVideoZoneId && !videoCallMinimized) {
      return [];
    }
    return Object.values(remoteScreenShares).filter((share) => {
      const peer = remotePeers[share.peerId];
      if (!peer) {
        return false;
      }
      const sharerZone = peerZones[share.peerId] ?? null;
      // WHY (F1.2 defense-in-depth): Never expose a locked private room's
      // screen share to unauthorized outsiders even if zone sync lags briefly.
      if (sharerZone) {
        const roomAcl = privateRooms[sharerZone];
        if (
          roomAcl?.isLocked &&
          roomAcl.ownerId !== identity &&
          !roomAcl.invitedUserIds.includes(identity)
        ) {
          return false;
        }
      }
      return isScreenShareVisibleToListener(
        localPosition,
        localZoneName,
        { x: peer.x, y: peer.y },
        sharerZone,
      );
    });
  }, [activeVideoZoneId, identity, localPosition, localZoneName, peerZones, privateRooms, remotePeers, remoteScreenShares, videoCallMinimized]);

  const activeShare =
    visibleShares.find((entry) => entry.peerId === selectedPeerId) ?? visibleShares[0] ?? null;

  if (!activeShare) {
    return null;
  }

  return (
    <section
      aria-label="Screen share viewer"
      data-ui-overlay="true"
      className="fixed right-3 bottom-3 z-20 w-80 overflow-hidden rounded-lg border border-slate-700 bg-slate-900/95 text-slate-100 shadow-2xl backdrop-blur"
    >
      <header className="flex items-center justify-between border-b border-slate-700/80 px-3 py-2 text-xs">
        <div className="flex items-center gap-2 truncate">
          <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
          <span className="truncate font-semibold">{activeShare.displayName}</span>
          <span className="text-slate-400">sharing</span>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          className="rounded border border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
        >
          {collapsed ? 'Expand' : 'Collapse'}
        </button>
      </header>

      {!collapsed && (
        <>
          <ScreenShareVideo share={activeShare} />
          {visibleShares.length > 1 && (
            <div className="flex flex-wrap gap-1 border-t border-slate-800 px-2 py-1.5">
              {visibleShares.map((share) => (
                <button
                  key={share.peerId}
                  type="button"
                  onClick={() => setSelectedPeerId(share.peerId)}
                  className={`rounded px-2 py-0.5 text-[11px] ${
                    share.peerId === activeShare.peerId
                      ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-400/50'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {share.displayName}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
