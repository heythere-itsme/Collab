/**
 * @fileoverview Discord-style floating pill bottom control bar inside
 * `VideoRoomOverlay` with circular SVG icon buttons (Mic, Deafen, Camera +
 * device dropdown, Screen Share, Grid/Spotlight, Chat, Members) and an
 * unmistakable red circular Disconnect button.
 * @module @collab/web/ui/video/VideoControlBar
 * @see F1.5 — Discord-style video call rooms
 * @see D2.5 — Cohesive Discord-style theater control bar styling
 */

import { Room } from 'livekit-client';
import { useEffect, useState, type ReactElement } from 'react';
import { liveKitManager } from '../../network/LiveKitManager';
import { useRoomStore } from '../../store/useRoomStore';

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:ring-offset-1 focus-visible:ring-offset-ui-panel';

export interface VideoControlBarProps {
  readonly onToggleParticipants: () => void;
  readonly showParticipants: boolean;
  readonly onLeaveCall: () => void;
}

export function VideoControlBar({
  onToggleParticipants,
  showParticipants,
  onLeaveCall,
}: VideoControlBarProps): ReactElement {
  const isMuted = useRoomStore((s) => s.isMuted);
  const listenOnly = useRoomStore((s) => s.listenOnly);
  const isDeafened = useRoomStore((s) => s.isDeafened);
  const isCameraEnabled = useRoomStore((s) => s.isCameraEnabled);
  const selectedCameraId = useRoomStore((s) => s.selectedCameraId);
  const isScreenSharing = useRoomStore((s) => s.isScreenSharing);
  const layoutMode = useRoomStore((s) => s.videoLayoutMode);
  const chatOpen = useRoomStore((s) => s.chatDrawerOpen);
  const setLayoutMode = useRoomStore((s) => s.setVideoLayoutMode);
  const setChatOpen = useRoomStore((s) => s.setChatDrawerOpen);

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);

  useEffect(() => {
    void Room.getLocalDevices('videoinput', false)
      .then((devices) => setCameras(devices))
      .catch(() => undefined);
  }, [isCameraEnabled]);

  const roundBtn = (active: boolean, activeClass: string): string =>
    `pixel-btn flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-[11px] font-semibold ${FOCUS_RING} ${
      active ? activeClass : 'bg-ui-control-idle text-ui-text hover:bg-ui-surface-alt'
    }`;

  return (
    <div className="flex justify-center">
      <div
        role="toolbar"
        aria-label="Video call controls"
        className="pixel-panel flex flex-wrap items-center justify-center gap-2 rounded-full bg-ui-surface px-4 py-2 text-xs"
      >
        <button
          type="button"
          disabled={listenOnly}
          onClick={() => void liveKitManager.toggleMute()}
          aria-pressed={isMuted}
          aria-label={isMuted ? 'Unmute' : 'Mute'}
          title={isMuted ? 'Unmute' : 'Mute'}
          className={`${roundBtn(isMuted, 'border-ui-danger bg-ui-text text-ui-panel')} disabled:opacity-50`}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" strokeWidth="2" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3M8 21h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            {isMuted && <path d="M4 4l16 16" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />}
          </svg>
          <span className="hidden sm:inline">{isMuted ? 'Unmute' : 'Mute'}</span>
        </button>

        <button
          type="button"
          onClick={() => liveKitManager.toggleDeafen()}
          aria-pressed={isDeafened}
          aria-label={isDeafened ? 'Undeafen' : 'Deafen'}
          title={isDeafened ? 'Undeafen' : 'Deafen'}
          className={roundBtn(isDeafened, 'border-ui-amber bg-ui-amber-bg text-ui-amber')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M4 13a8 8 0 0 1 16 0v5a2 2 0 0 1-2 2h-1v-6h3M4 13v5a2 2 0 0 0 2 2h1v-6H4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            {isDeafened && <path d="M4 4l16 16" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />}
          </svg>
          <span className="hidden sm:inline">{isDeafened ? 'Undeafen' : 'Deafen'}</span>
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void liveKitManager.toggleCamera()}
            aria-pressed={isCameraEnabled}
            aria-label={isCameraEnabled ? 'Cam Off' : 'Cam On'}
            title={isCameraEnabled ? 'Cam Off' : 'Cam On'}
            className={roundBtn(isCameraEnabled, 'border-zone-highlight bg-zone-highlight text-ui-panel')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="3" y="6" width="13" height="12" rx="2" stroke="currentColor" strokeWidth="2" />
              <path d="M16 10l5-3v10l-5-3" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
            </svg>
            <span className="hidden sm:inline">{isCameraEnabled ? 'Cam Off' : 'Cam On'}</span>
          </button>
          {cameras.length > 0 && (
            <select
              value={selectedCameraId}
              onChange={(e) => void liveKitManager.switchCamera(e.target.value)}
              aria-label="Select camera device"
              className="max-w-32 rounded-full border-2 border-ui-border bg-ui-panel px-2.5 py-2 text-[11px] text-ui-text"
            >
              {cameras.map((cam, idx) => (
                <option key={cam.deviceId || idx} value={cam.deviceId}>
                  {cam.label || `Camera ${idx + 1}`}
                </option>
              ))}
            </select>
          )}
        </div>

        <button
          type="button"
          onClick={() => void liveKitManager.toggleScreenShare()}
          aria-pressed={isScreenSharing}
          aria-label={isScreenSharing ? 'Stop Share' : 'Share Screen'}
          title={isScreenSharing ? 'Stop Share' : 'Share Screen'}
          className={roundBtn(isScreenSharing, 'border-avatar-local bg-avatar-local text-ui-panel')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="4" width="18" height="13" rx="2" stroke="currentColor" strokeWidth="2" />
            <path d="M12 13V8m0 0-3 3m3-3 3 3M8 20h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="hidden sm:inline">{isScreenSharing ? 'Stop Share' : 'Share Screen'}</span>
        </button>

        <button
          type="button"
          onClick={() => setLayoutMode(layoutMode === 'grid' ? 'spotlight' : 'grid')}
          className={roundBtn(false, '')}
        >
          {layoutMode === 'grid' ? 'Spotlight' : 'Grid'}
        </button>

        <button
          type="button"
          onClick={() => setChatOpen(!chatOpen)}
          aria-pressed={chatOpen}
          className={roundBtn(chatOpen, 'border-avatar-local bg-avatar-local/20 text-avatar-local')}
        >
          Chat
        </button>

        <button
          type="button"
          onClick={onToggleParticipants}
          aria-pressed={showParticipants}
          className={roundBtn(showParticipants, 'border-avatar-remote bg-avatar-remote/20 text-avatar-remote')}
        >
          Members
        </button>

        <button
          type="button"
          onClick={onLeaveCall}
          aria-label="Leave Call"
          title="Leave Call"
          className={`pixel-btn flex h-11 items-center justify-center gap-1.5 rounded-full border-ui-danger bg-ui-danger px-4 font-bold text-white hover:brightness-110 ${FOCUS_RING}`}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M3 15.5c2.6-2.5 5.8-3.8 9-3.8s6.4 1.3 9 3.8l-2 2.5c-1.8-1.4-4.3-2.2-7-2.2s-5.2.8-7 2.2l-2-2.5Z" fill="currentColor" />
          </svg>
          <span>Leave Call</span>
        </button>
      </div>
    </div>
  );
}
