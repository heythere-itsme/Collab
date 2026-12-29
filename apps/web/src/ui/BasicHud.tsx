/**
 * @fileoverview Retro-modern chunky-slate room controls toolbar providing a
 * crisp pixel room badge, occupancy count, snapped zoom step buttons
 * (`1x`/`1.5x`/`2x`), Audio Radius debug toggle, Telemetry toggle, Mute,
 * unified accented Share button, and Leave button.
 * @module @collab/web/ui/BasicHud
 * @see Step 1.4–4.2 — Room HUD, screen sharing, telemetry, WAI-ARIA nav
 * @see D2.1 — Crisp pixel zoom snapping controls
 * @see D2.5 — Cohesive chunky-slate HUD styling
 */

import { useState, type ReactElement } from 'react';
import { COLORS } from '../config/colors.config';
import { ZOOM_STEPS } from '../engine/canvas/StageManager';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { liveKitManager } from '../network/LiveKitManager';
import { socketClient } from '../network/SocketClient';
import { getMemberTags, useHasPermission, useIsRoomCreator } from '../store/usePermissions';
import { useAuthStore } from '../store/useAuthStore';
import { useRoomStore } from '../store/useRoomStore';
import { ShareButton } from './ShareButton';
import { ACTIVITY_STATUS_META } from './UserContextMenu';

const SELF_STATUS_PRESETS = ['Available', 'Design', 'Eng', 'Focus', 'AFK', 'Meeting'] as const;

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:ring-offset-1 focus-visible:ring-offset-ui-panel';

export function BasicHud(): ReactElement {
  const roomName = useRoomStore((s) => s.roomName);
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const isMuted = useRoomStore((s) => s.isMuted);
  const listenOnly = useRoomStore((s) => s.listenOnly);
  const isDemoMode = useRoomStore((s) => s.isDemoMode);
  const screenShareNotice = useRoomStore((s) => s.screenShareNotice);
  const showAudioRadius = useRoomStore((s) => s.showAudioRadius);
  const showTelemetry = useRoomStore((s) => s.showTelemetry);
  const cameraZoom = useRoomStore((s) => s.cameraZoom);
  const error = useRoomStore((s) => s.error);
  const peerCount = useRoomStore((s) => Object.keys(s.remotePeers).length);
  const toggleAudioRadius = useRoomStore((s) => s.toggleAudioRadius);
  const toggleTelemetry = useRoomStore((s) => s.toggleTelemetry);
  const setCameraZoom = useRoomStore((s) => s.setCameraZoom);
  const placePosterMode = useRoomStore((s) => s.placePosterMode);
  const setPlacePosterMode = useRoomStore((s) => s.setPlacePosterMode);
  const setRolesModalOpen = useRoomStore((s) => s.setRolesModalOpen);
  const setModQueueOpen = useRoomStore((s) => s.setModQueueOpen);
  const modQueueOpen = useRoomStore((s) => s.modQueueOpen);
  const openReportCount = useRoomStore((s) => s.reports.filter((r) => r.status === 'open').length);
  const megaphoneActive = useRoomStore((s) => s.megaphoneBanner?.userId === s.identity);
  const accessSnapshot = useRoomStore((s) => s.accessSnapshot);
  const identity = useRoomStore((s) => s.identity);
  const localActivityStatus = useRoomStore((s) => s.localActivityStatus);
  const setLocalActivityStatus = useRoomStore((s) => s.setLocalActivityStatus);
  const isCreator = useIsRoomCreator();
  const canViewMod = useHasPermission('view_reports_and_modlog');
  const canManagePosters = useHasPermission('manage_posters');
  const canMegaphone = useHasPermission('broadcast_megaphone');
  const canBanOrMuteOrChat =
    useHasPermission('ban_member') ||
    useHasPermission('server_mute_member') ||
    useHasPermission('moderate_chat');
  const myTags = getMemberTags(accessSnapshot, identity);

  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [statusDraft, setStatusDraft] = useState('');
  const [tagFeedback, setTagFeedback] = useState<string | null>(null);
  const authConfigured = useAuthStore((s) => s.isConfigured);
  const authUser = useAuthStore((s) => s.user);
  const setProfileSettingsOpen = useRoomStore((s) => s.setProfileSettingsOpen);

  const handleToggleMute = (): void => {
    void liveKitManager.toggleMute();
  };

  const handleLeave = (): void => {
    if (isDemoMode) {
      void soloDemoController.stop();
      return;
    }
    void liveKitManager.leave();
  };

  const cycleZoom = (): void => {
    const idx = ZOOM_STEPS.indexOf(cameraZoom);
    const next = ZOOM_STEPS[(idx + 1) % ZOOM_STEPS.length] ?? 1;
    setCameraZoom(next);
  };

  return (
    <div
      data-ui-overlay="true"
      className="fixed top-3 right-3 z-20 flex flex-col items-end gap-2"
    >
      <div
        role="toolbar"
        aria-label="Room controls"
        className="pixel-panel flex flex-wrap items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs text-ui-text"
      >
        <span className="font-pixel rounded border border-avatar-local/40 bg-avatar-local/15 px-2 py-0.5 text-[11px] font-bold text-avatar-local">
          {roomName}
        </span>
        {isDemoMode && (
          <span
            role="status"
            className="font-pixel rounded border border-zone-highlight/50 bg-zone-highlight/15 px-1.5 py-0.5 text-[10px] font-bold text-zone-highlight"
          >
            Solo Demo
          </span>
        )}
        {connectionStatus === 'reconnecting' && (
          <span
            role="status"
            aria-live="polite"
            className="font-pixel rounded border border-ui-amber/60 bg-ui-amber-bg px-1.5 py-0.5 text-[10px] font-bold text-ui-amber"
          >
            Reconnecting...
          </span>
        )}
        <span aria-live="polite" className="font-pixel px-1 text-[10px] text-avatar-remote">
          {peerCount} {peerCount === 1 ? 'peer' : 'peers'}
        </span>

        {!isDemoMode && myTags.roleBadge && (
          <span
            aria-label={`Your role: ${myTags.roleBadge.name}`}
            className="font-pixel rounded px-1.5 py-0.5 text-[9px] font-bold text-ui-panel"
            style={{ backgroundColor: myTags.roleColorHex }}
          >
            {myTags.roleBadge.name}
          </span>
        )}
        {!isDemoMode &&
          myTags.customTags.map((tag) => (
            <span
              key={tag}
              className="font-pixel rounded border border-avatar-remote/60 bg-avatar-remote/20 px-1.5 py-0.5 text-[9px] text-avatar-remote"
            >
              {tag}
            </span>
          ))}
        {!isDemoMode && (
          <button
            type="button"
            onClick={() => setTagPickerOpen((o) => !o)}
            aria-label="Set my status tag"
            aria-expanded={tagPickerOpen}
            className="pixel-btn font-pixel inline-flex items-center gap-1.5 rounded-lg bg-ui-control-idle px-2 py-1 text-[9px] text-ui-text-muted hover:text-ui-text"
          >
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{
                backgroundColor: COLORS[ACTIVITY_STATUS_META[localActivityStatus].colorToken].cssRef,
              }}
              aria-hidden="true"
            />
            {myTags.statusTag ? `#${myTags.statusTag}` : ACTIVITY_STATUS_META[localActivityStatus].label}
          </button>
        )}

        <button
          type="button"
          onClick={cycleZoom}
          aria-label={`Cycle pixel zoom (current ${cameraZoom}x)`}
          className={`pixel-btn font-pixel rounded-lg bg-ui-control-idle px-2 py-1 text-[10px] font-bold text-ui-text ${FOCUS_RING}`}
        >
          {cameraZoom}x
        </button>

        <button
          type="button"
          onClick={toggleAudioRadius}
          aria-pressed={showAudioRadius}
          aria-label="Toggle spatial audio radius overlay"
          className={`pixel-btn rounded-lg px-2.5 py-1 font-medium ${FOCUS_RING} ${
            showAudioRadius
              ? 'border-zone-highlight bg-zone-highlight/20 text-zone-highlight'
              : 'bg-ui-control-idle text-ui-text-muted hover:text-ui-text'
          }`}
        >
          Audio Radius
        </button>

        <button
          type="button"
          onClick={toggleTelemetry}
          aria-pressed={showTelemetry}
          aria-label="Toggle performance telemetry HUD"
          className={`pixel-btn rounded-lg px-2.5 py-1 font-medium ${FOCUS_RING} ${
            showTelemetry
              ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
              : 'bg-ui-control-idle text-ui-text-muted hover:text-ui-text'
          }`}
        >
          Telemetry
        </button>

        <button
          type="button"
          onClick={handleToggleMute}
          disabled={listenOnly || isDemoMode}
          aria-pressed={isMuted}
          aria-label={
            isDemoMode
              ? 'Microphone disabled in solo demo'
              : listenOnly
                ? 'Microphone unavailable (listen-only mode)'
                : isMuted
                  ? 'Unmute microphone'
                  : 'Mute microphone'
          }
          className={`pixel-btn rounded-lg px-2.5 py-1 font-semibold ${FOCUS_RING} ${
            listenOnly || isDemoMode
              ? 'cursor-not-allowed bg-ui-surface-alt text-ui-text-muted opacity-60'
              : isMuted
                ? 'border-ui-danger bg-ui-danger text-white'
                : 'border-zone-highlight bg-zone-highlight text-ui-panel'
          }`}
        >
          {isDemoMode ? 'Demo Mode' : listenOnly ? 'Listen-only' : isMuted ? 'Unmute' : 'Mute'}
        </button>

        <ShareButton />

        {!isDemoMode && canManagePosters && (
          <button
            type="button"
            onClick={() => setPlacePosterMode(!placePosterMode)}
            aria-pressed={placePosterMode}
            className={`pixel-btn rounded-lg px-2 py-1 font-medium ${FOCUS_RING} ${
              placePosterMode
                ? 'border-zone-highlight bg-zone-highlight/20 text-zone-highlight'
                : 'bg-ui-control-idle text-ui-text-muted'
            }`}
          >
            Place Poster
          </button>
        )}

        {!isDemoMode && canMegaphone && (
          <button
            type="button"
            onClick={() => void socketClient.setMegaphoneActive(!megaphoneActive)}
            aria-pressed={megaphoneActive}
            className={`pixel-btn rounded-lg px-2 py-1 font-medium ${FOCUS_RING} ${
              megaphoneActive
                ? 'border-ui-amber bg-ui-amber text-ui-panel'
                : 'bg-ui-control-idle text-ui-text-muted'
            }`}
          >
            Megaphone
          </button>
        )}

        {!isDemoMode && (isCreator || canViewMod || canBanOrMuteOrChat) && (
          <>
            <button
              type="button"
              onClick={() => setRolesModalOpen(true)}
              className={`pixel-btn rounded-lg bg-ui-control-idle px-2 py-1 font-medium text-avatar-local ${FOCUS_RING}`}
            >
              Roles
            </button>
            {(isCreator || canViewMod) && (
              <button
                type="button"
                onClick={() => setModQueueOpen(!modQueueOpen)}
                className={`pixel-btn rounded-lg bg-ui-control-idle px-2 py-1 font-medium text-ui-amber ${FOCUS_RING}`}
              >
                Queue{openReportCount > 0 ? ` (${openReportCount})` : ''}
              </button>
            )}
          </>
        )}

        {!isDemoMode && authConfigured && authUser && (
          <button
            type="button"
            onClick={() => setMoreMenuOpen((o) => !o)}
            aria-expanded={moreMenuOpen}
            aria-label="More options"
            className={`pixel-btn rounded-lg bg-ui-control-idle px-2 py-1 font-medium text-ui-text-muted hover:text-ui-text ${FOCUS_RING}`}
          >
            More
          </button>
        )}

        <button
          type="button"
          onClick={handleLeave}
          aria-label="Leave room"
          className={`pixel-btn rounded-lg bg-ui-surface-alt px-2.5 py-1 font-medium text-ui-text hover:bg-ui-danger hover:text-white ${FOCUS_RING}`}
        >
          Leave
        </button>
      </div>

      {moreMenuOpen && !isDemoMode && authConfigured && authUser && (
        <div
          role="menu"
          aria-label="More menu"
          className="pixel-panel w-48 space-y-1 rounded-xl p-1.5 text-[11px] text-ui-text"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreMenuOpen(false);
              setProfileSettingsOpen(true);
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-ui-surface-alt"
          >
            <span>Profile Settings</span>
            <span className="font-pixel text-[9px] text-avatar-local">SYNC</span>
          </button>
        </div>
      )}

      {tagPickerOpen && !isDemoMode && (
        <div
          aria-label="Status tag picker"
          className="pixel-panel w-64 space-y-2 rounded-xl p-2.5 text-[10px] text-ui-text"
        >
          <div className="flex items-center justify-between">
            <span className="font-pixel font-bold text-avatar-local">My Status Tag</span>
            {myTags.statusTag && (
              <button
                type="button"
                onClick={() => {
                  void socketClient.setOwnStatusTag(null).then(() => {
                    setTagFeedback(null);
                    setTagPickerOpen(false);
                  });
                }}
                className="text-ui-danger-soft hover:underline"
              >
                Clear
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {(['working', 'idle', 'afk', 'dnd'] as const).map((status) => {
              const meta = ACTIVITY_STATUS_META[status];
              const active = localActivityStatus === status;
              return (
                <button
                  key={status}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setLocalActivityStatus(status, status === 'dnd' || status === 'afk');
                    socketClient.sendActivityStatus(status);
                  }}
                  className={`font-pixel inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-bold ${
                    active
                      ? 'border-avatar-local bg-ui-surface-alt text-ui-text'
                      : 'border-ui-border bg-ui-panel text-ui-text-muted'
                  }`}
                >
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: COLORS[meta.colorToken].cssRef }}
                    aria-hidden="true"
                  />
                  {meta.label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-1 border-t border-ui-border pt-1.5">
            {SELF_STATUS_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  void socketClient.setOwnStatusTag(preset).then((res) => {
                    if (!res.ok) setTagFeedback(res.error ?? 'Rejected.');
                    else {
                      setTagFeedback(null);
                      setTagPickerOpen(false);
                    }
                  });
                }}
                className={`rounded border px-1.5 py-0.5 ${
                  myTags.statusTag === preset
                    ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
                    : 'border-ui-border bg-ui-panel text-ui-text-muted'
                }`}
              >
                {preset}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void socketClient.setOwnStatusTag(statusDraft.trim() || null).then((res) => {
                if (!res.ok) setTagFeedback(res.error ?? 'Rejected.');
                else {
                  setStatusDraft('');
                  setTagFeedback(null);
                  setTagPickerOpen(false);
                }
              });
            }}
            className="flex gap-1"
          >
            <input
              type="text"
              value={statusDraft}
              onChange={(e) => setStatusDraft(e.target.value)}
              placeholder="Custom status..."
              aria-label="Custom status tag"
              maxLength={20}
              className="flex-1 rounded border border-ui-border bg-ui-panel px-2 py-1 text-ui-text"
            />
            <button
              type="submit"
              className="rounded bg-avatar-local px-2 py-1 font-bold text-ui-panel"
            >
              Set
            </button>
          </form>
          {tagFeedback && <p className="text-ui-danger-soft">{tagFeedback}</p>}
        </div>
      )}

      {listenOnly && (
        <div
          role="status"
          aria-live="polite"
          className="pixel-panel rounded-lg border-zone-highlight/80 px-3 py-1 text-[11px] text-zone-highlight"
        >
          Microphone permission denied — joined in listen-only mode.
        </div>
      )}

      {screenShareNotice && (
        <div
          role="status"
          aria-live="polite"
          className="pixel-panel rounded-lg border-avatar-local/80 px-3 py-1 text-[11px] text-avatar-local"
        >
          {screenShareNotice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="pixel-panel max-w-xs rounded-lg border-ui-danger bg-ui-danger/20 px-3 py-1 text-[11px] text-ui-danger-soft"
        >
          {error}
        </div>
      )}
    </div>
  );
}
