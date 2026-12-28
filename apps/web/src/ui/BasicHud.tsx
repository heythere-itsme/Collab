/**
 * @fileoverview Minimal room controls HUD providing Room input, Join/Leave
 * actions, Mute toggle, Screen Share toggle, and listen-only/cancel notices.
 * @module @collab/web/ui/BasicHud
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 */

import type { FormEvent, ReactElement } from 'react';
import { COLORS } from '../config/colors.config';
import { liveKitManager } from '../network/LiveKitManager';
import { useRoomStore } from '../store/useRoomStore';

/**
 * Floating control bar layered above the PixiJS canvas viewport.
 */
export function BasicHud(): ReactElement {
  const roomName = useRoomStore((s) => s.roomName);
  const identity = useRoomStore((s) => s.identity);
  const displayName = useRoomStore((s) => s.displayName);
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const isMuted = useRoomStore((s) => s.isMuted);
  const listenOnly = useRoomStore((s) => s.listenOnly);
  const isScreenSharing = useRoomStore((s) => s.isScreenSharing);
  const screenShareNotice = useRoomStore((s) => s.screenShareNotice);
  const error = useRoomStore((s) => s.error);
  const peerCount = useRoomStore((s) => Object.keys(s.remotePeers).length);
  const setRoomName = useRoomStore((s) => s.setRoomName);

  const isConnected = connectionStatus === 'connected';
  const isConnecting = connectionStatus === 'connecting';

  const handleJoin = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void liveKitManager.join(roomName, identity, displayName);
  };

  const handleToggleMute = (): void => {
    void liveKitManager.toggleMute();
  };

  const handleToggleScreenShare = (): void => {
    void liveKitManager.toggleScreenShare();
  };

  const handleLeave = (): void => {
    void liveKitManager.leave();
  };

  return (
    <div
      style={{
        position: 'absolute',
        top: '0.75rem',
        right: '0.75rem',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: '0.5rem',
        zIndex: 10,
      }}
    >
      <form
        onSubmit={handleJoin}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
          padding: '0.5rem 0.75rem',
          borderRadius: '0.5rem',
          backgroundColor: 'rgba(15, 23, 42, 0.88)',
          border: `1px solid ${COLORS.wallFill.hex}`,
          color: '#f8fafc',
          fontSize: '0.8rem',
        }}
      >
        <input
          type="text"
          value={roomName}
          onChange={(e) => setRoomName(e.target.value)}
          placeholder="Room name"
          aria-label="Room name"
          disabled={isConnected || isConnecting}
          style={{
            width: '9rem',
            padding: '0.3rem 0.5rem',
            borderRadius: '0.35rem',
            border: `1px solid ${COLORS.wallFill.hex}`,
            backgroundColor: COLORS.canvasBg.hex,
            color: '#f8fafc',
            fontSize: '0.8rem',
          }}
        />

        {!isConnected ? (
          <button
            type="submit"
            disabled={isConnecting || roomName.trim().length === 0}
            style={{
              padding: '0.3rem 0.7rem',
              borderRadius: '0.35rem',
              border: 'none',
              backgroundColor: COLORS.avatarLocal.hex,
              color: COLORS.canvasBg.hex,
              fontWeight: 600,
              cursor: isConnecting ? 'wait' : 'pointer',
            }}
          >
            {isConnecting ? 'Joining...' : 'Join'}
          </button>
        ) : (
          <>
            <span style={{ color: COLORS.avatarRemote.hex }}>
              {peerCount} {peerCount === 1 ? 'peer' : 'peers'}
            </span>
            <button
              type="button"
              onClick={handleToggleMute}
              disabled={listenOnly}
              style={{
                padding: '0.3rem 0.7rem',
                borderRadius: '0.35rem',
                border: `1px solid ${COLORS.wallFill.hex}`,
                backgroundColor: isMuted ? COLORS.wallFill.hex : COLORS.zoneHighlight.hex,
                color: '#f8fafc',
                fontWeight: 600,
                cursor: listenOnly ? 'not-allowed' : 'pointer',
                opacity: listenOnly ? 0.6 : 1,
              }}
            >
              {listenOnly ? 'Listen-only' : isMuted ? 'Unmute' : 'Mute'}
            </button>
            <button
              type="button"
              onClick={handleToggleScreenShare}
              style={{
                padding: '0.3rem 0.7rem',
                borderRadius: '0.35rem',
                border: `1px solid ${COLORS.wallFill.hex}`,
                backgroundColor: isScreenSharing ? COLORS.zoneHighlight.hex : 'transparent',
                color: '#f8fafc',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {isScreenSharing ? 'Stop Share' : 'Share Screen'}
            </button>
            <button
              type="button"
              onClick={handleLeave}
              style={{
                padding: '0.3rem 0.7rem',
                borderRadius: '0.35rem',
                border: `1px solid ${COLORS.wallFill.hex}`,
                backgroundColor: 'transparent',
                color: '#f8fafc',
                cursor: 'pointer',
              }}
            >
              Leave
            </button>
          </>
        )}
      </form>

      {listenOnly && (
        <div
          role="status"
          style={{
            padding: '0.35rem 0.65rem',
            borderRadius: '0.4rem',
            backgroundColor: 'rgba(15, 23, 42, 0.9)',
            border: `1px solid ${COLORS.zoneHighlight.hex}`,
            color: COLORS.zoneHighlight.hex,
            fontSize: '0.75rem',
          }}
        >
          Microphone permission denied — joined in listen-only mode.
        </div>
      )}

      {screenShareNotice && (
        <div
          role="status"
          style={{
            padding: '0.35rem 0.65rem',
            borderRadius: '0.4rem',
            backgroundColor: 'rgba(15, 23, 42, 0.9)',
            border: `1px solid ${COLORS.avatarLocal.hex}`,
            color: COLORS.avatarLocal.hex,
            fontSize: '0.75rem',
          }}
        >
          {screenShareNotice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          style={{
            padding: '0.35rem 0.65rem',
            borderRadius: '0.4rem',
            backgroundColor: 'rgba(127, 29, 29, 0.9)',
            color: '#fecaca',
            fontSize: '0.75rem',
            maxWidth: '22rem',
          }}
        >
          {error}
        </div>
      )}
    </div>
  );
}
