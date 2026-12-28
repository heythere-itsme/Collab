/**
 * @fileoverview Discord-style video call room overlay triggered cleanly by an
 * explicit "Join Video Call" banner when entering `video-stage-se` or
 * `video-pod-se` (never silently activating the webcam). Supports responsive
 * 16:9 grid pagination (max 12 tiles/page), Stage/Spotlight focus with
 * horizontal filmstrip, first-class screen-share tiles, simulcast quality
 * switching (LOW grid / HIGH spotlight), expandable & minimized/docked modes,
 * and automatic spatial-audio bypass handoff on join/leave.
 * @module @collab/web/ui/video/VideoRoomOverlay
 * @see F1.5 — Discord-style video call rooms
 */

import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { liveKitManager } from '../../network/LiveKitManager';
import { socketClient } from '../../network/SocketClient';
import { getMemberTags, useHasPermission } from '../../store/usePermissions';
import { useRoomStore } from '../../store/useRoomStore';
import { VideoControlBar } from './VideoControlBar';
import { VideoParticipantList } from './VideoParticipantList';
import { VideoTile, type VideoTileItem } from './VideoTile';

const TILES_PER_PAGE = 12;

export function getGridColumnsClass(tileCount: number): string {
  if (tileCount <= 1) return 'grid-cols-1 max-w-4xl';
  if (tileCount <= 2) return 'grid-cols-1 md:grid-cols-2 max-w-5xl';
  if (tileCount <= 4) return 'grid-cols-2 max-w-5xl';
  if (tileCount <= 9) return 'grid-cols-2 lg:grid-cols-3 max-w-6xl';
  return 'grid-cols-2 md:grid-cols-3 lg:grid-cols-4 max-w-7xl';
}

export function VideoRoomOverlay(): ReactElement | null {
  const floorplan = useRoomStore((s) => s.floorplan);
  const localZoneName = useRoomStore((s) => s.localZoneName);
  const activeVideoZoneId = useRoomStore((s) => s.activeVideoZoneId);
  const minimized = useRoomStore((s) => s.videoCallMinimized);
  const layoutMode = useRoomStore((s) => s.videoLayoutMode);
  const identity = useRoomStore((s) => s.identity);
  const displayName = useRoomStore((s) => s.displayName);
  const isMuted = useRoomStore((s) => s.isMuted);
  const isDeafened = useRoomStore((s) => s.isDeafened);
  const cameraDenied = useRoomStore((s) => s.cameraDenied);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const peerZones = useRoomStore((s) => s.peerZones);
  const cameraTracks = useRoomStore((s) => s.cameraTracks);
  const remoteScreenShares = useRoomStore((s) => s.remoteScreenShares);
  const activeSpeakers = useRoomStore((s) => s.activeSpeakers);
  const peerVolumes = useRoomStore((s) => s.peerVolumes);
  const isDemoMode = useRoomStore((s) => s.isDemoMode);
  const accessSnapshot = useRoomStore((s) => s.accessSnapshot);
  const stageModStates = useRoomStore((s) => s.stageModStates);
  const canHostStage = useHasPermission('host_stage_events');
  const setMinimized = useRoomStore((s) => s.setVideoCallMinimized);
  const setLayoutMode = useRoomStore((s) => s.setVideoLayoutMode);

  const [pinnedTileId, setPinnedTileId] = useState<string | null>(null);
  const [showParticipants, setShowParticipants] = useState(false);
  const [page, setPage] = useState(0);

  const activeStageMod = activeVideoZoneId ? stageModStates[activeVideoZoneId] : undefined;
  const handRaised = Boolean(activeStageMod?.raisedHands.some((h) => h.userId === identity));

  const badgePropsFor = (peerId: string): {
    roleBadgeName?: string;
    roleBadgeColor?: string;
    customTags?: readonly string[];
    statusTag?: string | null;
    isServerMuted?: boolean;
  } => {
    const info = getMemberTags(accessSnapshot, peerId);
    const isServerMuted = Boolean(accessSnapshot?.serverMuted[peerId]);
    return {
      ...(info.roleBadge
        ? { roleBadgeName: info.roleBadge.name, roleBadgeColor: info.roleColorHex }
        : {}),
      ...(info.customTags.length > 0 ? { customTags: info.customTags } : {}),
      ...(info.statusTag ? { statusTag: info.statusTag } : {}),
      isServerMuted,
    };
  };

  const localVideoZone = useMemo(
    () =>
      floorplan?.privateZones.find(
        (z) => z.zoneId === localZoneName && z.kind === 'video_call',
      ) ?? null,
    [floorplan, localZoneName],
  );

  const activeZoneLabel =
    floorplan?.privateZones.find((z) => z.zoneId === activeVideoZoneId)?.label ?? 'Video Call';

  // Assemble all tiles: local user, remote peers in the call zone, plus LIVE screen shares.
  const allTiles = useMemo((): VideoTileItem[] => {
    if (!activeVideoZoneId) return [];
    const items: VideoTileItem[] = [];

    const localCam = cameraTracks[identity];
    items.push({
      id: `cam:${identity}`,
      peerId: identity,
      displayName,
      isLocal: true,
      isScreenShare: false,
      isSpeaking: activeSpeakers.includes(identity),
      isMuted,
      isDeafened,
      isPinned: pinnedTileId === `cam:${identity}`,
      cameraDenied,
      quality: localCam?.quality ?? 'excellent',
      volume: 1,
      ...badgePropsFor(identity),
      track: localCam?.track ?? null,
    });

    for (const peer of Object.values(remotePeers)) {
      if ((peerZones[peer.userId] ?? null) !== activeVideoZoneId) continue;
      const cam = cameraTracks[peer.userId];
      items.push({
        id: `cam:${peer.userId}`,
        peerId: peer.userId,
        displayName: peer.displayName,
        isLocal: false,
        isScreenShare: false,
        isSpeaking: activeSpeakers.includes(peer.userId),
        isMuted: false,
        isPinned: pinnedTileId === `cam:${peer.userId}`,
        quality: cam?.quality ?? 'good',
        volume: peerVolumes[peer.userId] ?? 1,
        ...badgePropsFor(peer.userId),
        track: cam?.track ?? null,
      });
    }

    for (const share of Object.values(remoteScreenShares)) {
      if ((peerZones[share.peerId] ?? null) !== activeVideoZoneId) continue;
      const id = `share:${share.peerId}`;
      items.push({
        id,
        peerId: share.peerId,
        displayName: share.displayName,
        isLocal: false,
        isScreenShare: true,
        isSpeaking: false,
        isMuted: false,
        isPinned: pinnedTileId === id,
        quality: 'excellent',
        volume: peerVolumes[share.peerId] ?? 1,
        ...badgePropsFor(share.peerId),
        track: share.track,
      });
    }

    return items;
  }, [
    accessSnapshot,
    activeSpeakers,
    activeVideoZoneId,
    cameraDenied,
    cameraTracks,
    displayName,
    identity,
    isDeafened,
    isMuted,
    peerVolumes,
    peerZones,
    pinnedTileId,
    remotePeers,
    remoteScreenShares,
  ]);

  // Upgrade simulcast quality for spotlight tile and cap grid tiles to LOW.
  useEffect(() => {
    if (!activeVideoZoneId) return;
    for (const tile of allTiles) {
      if (tile.isLocal || tile.isScreenShare) continue;
      const isSpotlight = layoutMode === 'spotlight' && tile.id === pinnedTileId;
      liveKitManager.setTileVideoQuality(tile.peerId, isSpotlight ? 'high' : 'low');
    }
  }, [activeVideoZoneId, allTiles, layoutMode, pinnedTileId]);

  // Entry prompt when stepping inside a video_call zone (explicit opt-in consent).
  if (!activeVideoZoneId) {
    if (!localVideoZone || isDemoMode) {
      return null;
    }
    return (
      <div
        role="region"
        aria-label={`Join ${localVideoZone.label}`}
        data-ui-overlay="true"
        className="pixel-panel fixed bottom-16 left-1/2 z-20 flex -translate-x-1/2 items-center gap-3 rounded-xl border-avatar-local px-4 py-2.5 text-xs text-ui-text"
      >
        <div>
          <p className="font-bold text-avatar-local">{localVideoZone.label}</p>
          <p className="text-[10px] text-ui-text-muted">
            Audio switches to crisp centered call mode; camera stays off until you enable it.
          </p>
        </div>
        <button
          type="button"
          onClick={() => liveKitManager.joinVideoCall(localVideoZone.zoneId)}
          className="pixel-btn rounded-lg border-avatar-local bg-avatar-local px-3.5 py-1.5 font-bold text-ui-panel focus-visible:ring-2 focus-visible:ring-ui-text focus-visible:outline-none"
        >
          Join Video Call
        </button>
      </div>
    );
  }

  const handlePinToggle = (tileId: string): void => {
    if (pinnedTileId === tileId) {
      setPinnedTileId(null);
      setLayoutMode('grid');
    } else {
      setPinnedTileId(tileId);
      setLayoutMode('spotlight');
    }
  };

  const handleLeaveCall = (): void => {
    setPinnedTileId(null);
    void liveKitManager.leaveVideoCall();
  };

  if (minimized) {
    return (
      <div
        role="region"
        aria-label="Minimized video call"
        data-ui-overlay="true"
        className="fixed top-16 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-zone-highlight/70 bg-canvas-bg/95 px-3 py-2 text-xs text-slate-100 shadow-2xl backdrop-blur-xl"
      >
        <span className="h-2 w-2 rounded-full bg-zone-highlight" />
        <span className="font-semibold">{activeZoneLabel}</span>
        <span className="text-slate-400">{allTiles.length} tiles</span>
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="rounded bg-avatar-local px-2 py-0.5 font-semibold text-canvas-bg"
        >
          Expand
        </button>
        <button
          type="button"
          onClick={handleLeaveCall}
          className="rounded bg-red-600 px-2 py-0.5 font-semibold text-white"
        >
          Leave
        </button>
      </div>
    );
  }

  const pageCount = Math.max(1, Math.ceil(allTiles.length / TILES_PER_PAGE));
  const safePage = Math.min(page, pageCount - 1);
  const pagedTiles = allTiles.slice(safePage * TILES_PER_PAGE, (safePage + 1) * TILES_PER_PAGE);
  const spotlightTile =
    layoutMode === 'spotlight'
      ? allTiles.find((t) => t.id === pinnedTileId) ??
        (activeStageMod?.spotlightPeerId
          ? allTiles.find((t) => t.peerId === activeStageMod.spotlightPeerId)
          : null) ??
        allTiles.find((t) => t.isScreenShare) ??
        allTiles[0] ??
        null
      : null;
  const filmstripTiles = spotlightTile ? allTiles.filter((t) => t.id !== spotlightTile.id) : [];

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label={`${activeZoneLabel} video call`}
      data-ui-overlay="true"
      className="fixed inset-0 z-30 flex flex-col gap-3 bg-ui-panel p-4 text-ui-text"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-ui-border pb-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full bg-zone-highlight" />
          <h2 className="text-sm font-bold">{activeZoneLabel}</h2>
          <span className="font-pixel rounded border border-ui-border bg-ui-surface px-2 py-0.5 text-[10px] text-ui-text-muted">
            Spatial Audio Bypassed · 20kHz
          </span>
          {activeStageMod?.isEntryLocked && (
            <span className="font-pixel rounded border border-ui-amber/60 bg-ui-amber-bg px-1.5 py-0.5 text-[9px] text-ui-amber">
              Locked
            </span>
          )}
          {activeStageMod?.audienceMicLocked && (
            <span className="font-pixel rounded border border-avatar-remote/60 bg-avatar-remote/15 px-1.5 py-0.5 text-[9px] text-avatar-remote">
              Mic-locked
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => socketClient.raiseStageHand(activeVideoZoneId, !handRaised)}
            className={`pixel-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none ${
              handRaised ? 'border-ui-amber bg-ui-amber-bg text-ui-amber' : 'bg-ui-surface-alt text-ui-text'
            }`}
          >
            {handRaised ? 'Lower Hand' : 'Raise Hand'}
          </button>
          {canHostStage && (
            <>
              <button
                type="button"
                onClick={() =>
                  void socketClient.updateStageMod({
                    zoneId: activeVideoZoneId,
                    isEntryLocked: !activeStageMod?.isEntryLocked,
                  })
                }
                className="pixel-btn rounded-lg bg-ui-surface-alt px-2.5 py-1 text-[11px] text-ui-text"
              >
                {activeStageMod?.isEntryLocked ? 'Unlock Stage' : 'Lock Stage'}
              </button>
              <button
                type="button"
                onClick={() =>
                  void socketClient.updateStageMod({
                    zoneId: activeVideoZoneId,
                    audienceMicLocked: !activeStageMod?.audienceMicLocked,
                  })
                }
                className="pixel-btn rounded-lg bg-ui-surface-alt px-2.5 py-1 text-[11px] text-ui-text"
              >
                {activeStageMod?.audienceMicLocked ? 'Unlock Mics' : 'Mute Audience'}
              </button>
              {spotlightTile && (
                <button
                  type="button"
                  onClick={() =>
                    void socketClient.updateStageMod({
                      zoneId: activeVideoZoneId,
                      spotlightPeerId:
                        activeStageMod?.spotlightPeerId === spotlightTile.peerId
                          ? null
                          : spotlightTile.peerId,
                    })
                  }
                  className="pixel-btn rounded-lg border-avatar-local bg-avatar-local/20 px-2.5 py-1 text-[11px] font-semibold text-avatar-local"
                >
                  {activeStageMod?.spotlightPeerId === spotlightTile.peerId
                    ? 'Clear Global Spotlight'
                    : 'Spotlight For All'}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={() => setMinimized(true)}
            className="pixel-btn rounded-lg bg-ui-surface-alt px-3 py-1 font-medium text-ui-text focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
          >
            Minimize to Map
          </button>
        </div>
      </header>

      {canHostStage && activeStageMod && activeStageMod.raisedHands.length > 0 && (
        <div
          aria-label="Raised hands queue"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-ui-amber/50 bg-ui-amber-bg px-3 py-1.5 text-[11px] text-ui-amber"
        >
          <span className="font-bold">Raised Hands ({activeStageMod.raisedHands.length}):</span>
          {activeStageMod.raisedHands.map((entry) => (
            <span
              key={entry.userId}
              className="flex items-center gap-1 rounded bg-ui-panel px-2 py-0.5 text-ui-text"
            >
              <span>{entry.displayName}</span>
              <button
                type="button"
                onClick={() =>
                  void socketClient.approveStageSpeaker(activeVideoZoneId, entry.userId, true)
                }
                className="rounded bg-zone-highlight px-1.5 text-[10px] font-bold text-ui-panel"
              >
                Approve
              </button>
              <button
                type="button"
                onClick={() =>
                  void socketClient.approveStageSpeaker(activeVideoZoneId, entry.userId, false)
                }
                className="rounded bg-ui-surface-alt px-1.5 text-[10px]"
              >
                Lower
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden">
          {spotlightTile ? (
            <>
              <div className="w-full max-w-5xl flex-1 min-h-0 flex items-center justify-center">
                <VideoTile
                  item={spotlightTile}
                  onPinToggle={handlePinToggle}
                  onVolumeChange={(peerId, v) => liveKitManager.setPeerVolume(peerId, v)}
                />
              </div>
              {filmstripTiles.length > 0 && (
                <div className="flex w-full gap-2 overflow-x-auto pb-1">
                  {filmstripTiles.map((tile) => (
                    <div key={tile.id} className="w-44 shrink-0">
                      <VideoTile
                        item={tile}
                        compact
                        onPinToggle={handlePinToggle}
                        onVolumeChange={(peerId, v) => liveKitManager.setPeerVolume(peerId, v)}
                      />
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div className={`grid w-full gap-3 ${getGridColumnsClass(pagedTiles.length)}`}>
                {pagedTiles.map((tile) => (
                  <VideoTile
                    key={tile.id}
                    item={tile}
                    onPinToggle={handlePinToggle}
                    onVolumeChange={(peerId, v) => liveKitManager.setPeerVolume(peerId, v)}
                  />
                ))}
              </div>
              {pageCount > 1 && (
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={safePage === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    className="rounded border border-wall-fill px-2 py-0.5 disabled:opacity-40"
                  >
                    Prev
                  </button>
                  <span>
                    Page {safePage + 1} / {pageCount}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= pageCount - 1}
                    onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                    className="rounded border border-wall-fill px-2 py-0.5 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {showParticipants && (
          <VideoParticipantList
            items={allTiles}
            onPinToggle={handlePinToggle}
            onVolumeChange={(peerId, v) => liveKitManager.setPeerVolume(peerId, v)}
          />
        )}
      </div>

      <VideoControlBar
        showParticipants={showParticipants}
        onToggleParticipants={() => setShowParticipants((p) => !p)}
        onLeaveCall={handleLeaveCall}
      />
    </section>
  );
}
