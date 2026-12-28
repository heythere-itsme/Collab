/**
 * @fileoverview Discord-style bottom control bar inside `VideoRoomOverlay`:
 * Mic Mute, Deafen, Camera toggle + device selector dropdown, Share Screen,
 * Grid/Spotlight toggle, Chat drawer toggle, Participants toggle, and Leave Call.
 * @module @collab/web/ui/video/VideoControlBar
 * @see F1.5 — Discord-style video call rooms
 */

import { Room } from 'livekit-client';
import { useEffect, useState, type ReactElement } from 'react';
import { liveKitManager } from '../../network/LiveKitManager';
import { useRoomStore } from '../../store/useRoomStore';

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:ring-offset-1 focus-visible:ring-offset-canvas-bg';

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

  return (
    <div
      role="toolbar"
      aria-label="Video call controls"
      className="flex flex-wrap items-center justify-center gap-2 rounded-2xl border border-wall-fill/80 bg-canvas-bg/95 px-4 py-2.5 text-xs shadow-2xl backdrop-blur-xl"
    >
      <button
        type="button"
        disabled={listenOnly}
        onClick={() => void liveKitManager.toggleMute()}
        aria-pressed={isMuted}
        className={`rounded-xl px-3 py-2 font-semibold transition ${FOCUS_RING} ${
          isMuted ? 'bg-wall-fill text-white' : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
        } disabled:opacity-50`}
      >
        {isMuted ? 'Unmute' : 'Mute'}
      </button>

      <button
        type="button"
        onClick={() => liveKitManager.toggleDeafen()}
        aria-pressed={isDeafened}
        className={`rounded-xl px-3 py-2 font-semibold transition ${FOCUS_RING} ${
          isDeafened
            ? 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/60'
            : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
        }`}
      >
        {isDeafened ? 'Undeafen' : 'Deafen'}
      </button>

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => void liveKitManager.toggleCamera()}
          aria-pressed={isCameraEnabled}
          className={`rounded-xl px-3 py-2 font-semibold transition ${FOCUS_RING} ${
            isCameraEnabled
              ? 'bg-zone-highlight text-canvas-bg'
              : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
          }`}
        >
          {isCameraEnabled ? 'Cam Off' : 'Cam On'}
        </button>
        {cameras.length > 0 && (
          <select
            value={selectedCameraId}
            onChange={(e) => void liveKitManager.switchCamera(e.target.value)}
            aria-label="Select camera device"
            className="max-w-32 rounded-lg border border-wall-fill bg-slate-950 px-2 py-2 text-[11px] text-slate-200"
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
        className={`rounded-xl px-3 py-2 font-semibold transition ${FOCUS_RING} ${
          isScreenSharing
            ? 'bg-avatar-local text-canvas-bg'
            : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
        }`}
      >
        {isScreenSharing ? 'Stop Share' : 'Share Screen'}
      </button>

      <button
        type="button"
        onClick={() => setLayoutMode(layoutMode === 'grid' ? 'spotlight' : 'grid')}
        className={`rounded-xl bg-slate-800 px-3 py-2 font-medium text-slate-100 hover:bg-slate-700 ${FOCUS_RING}`}
      >
        {layoutMode === 'grid' ? 'Spotlight' : 'Grid'}
      </button>

      <button
        type="button"
        onClick={() => setChatOpen(!chatOpen)}
        aria-pressed={chatOpen}
        className={`rounded-xl bg-slate-800 px-3 py-2 font-medium text-slate-100 hover:bg-slate-700 ${FOCUS_RING}`}
      >
        Chat
      </button>

      <button
        type="button"
        onClick={onToggleParticipants}
        aria-pressed={showParticipants}
        className={`rounded-xl bg-slate-800 px-3 py-2 font-medium text-slate-100 hover:bg-slate-700 ${FOCUS_RING}`}
      >
        Members
      </button>

      <button
        type="button"
        onClick={onLeaveCall}
        className={`rounded-xl bg-red-600 px-4 py-2 font-bold text-white hover:bg-red-500 ${FOCUS_RING}`}
      >
        Leave Call
      </button>
    </div>
  );
}
