/**
 * @fileoverview Glassmorphic pre-join lobby with live microphone level meter,
 * avatar preset selector, and `Room.getLocalDevices()` audio pickers.
 * Re-enumerates devices after mic permission grant to resolve empty labels and
 * feature-detects `HTMLMediaElement.prototype.setSinkId` for speaker selection.
 * @module @collab/web/ui/LobbyScreen
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see Step 4.2 — Safari/Firefox PannerNode quirks and WAI-ARIA keyboard navigation
 */

import { Room } from 'livekit-client';
import { motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { supportsSetSinkId } from '../config/themeBridge';
import { VadMeter } from '../engine/audio/VadMeter';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { liveKitManager } from '../network/LiveKitManager';
import { AVATAR_PRESETS, useRoomStore } from '../store/useRoomStore';
import { FocusTrapModal } from './FocusTrapModal';

/**
 * Frosted-glass pre-join modal displayed above the live canvas preview before
 * connecting to a room.
 */
export function LobbyScreen(): ReactElement {
  const roomName = useRoomStore((s) => s.roomName);
  const identity = useRoomStore((s) => s.identity);
  const displayName = useRoomStore((s) => s.displayName);
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const error = useRoomStore((s) => s.error);
  const selectedMicId = useRoomStore((s) => s.selectedMicId);
  const selectedSpeakerId = useRoomStore((s) => s.selectedSpeakerId);
  const selectedAvatarPresetId = useRoomStore((s) => s.selectedAvatarPresetId);
  const setRoomName = useRoomStore((s) => s.setRoomName);
  const setDisplayName = useRoomStore((s) => s.setDisplayName);
  const setSelectedMicId = useRoomStore((s) => s.setSelectedMicId);
  const setSelectedSpeakerId = useRoomStore((s) => s.setSelectedSpeakerId);
  const setSelectedAvatarPresetId = useRoomStore((s) => s.setSelectedAvatarPresetId);

  const reducedMotion = useReducedMotion();
  const canSelectSpeaker = supportsSetSinkId();

  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [speakers, setSpeakers] = useState<MediaDeviceInfo[]>([]);
  const [micLevel, setMicLevel] = useState(0);
  const [micDenied, setMicDenied] = useState(false);

  const previewStreamRef = useRef<MediaStream | null>(null);
  const previewCtxRef = useRef<AudioContext | null>(null);
  const previewSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const previewMeterRef = useRef<VadMeter | null>(null);
  const previewGenRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  const isConnecting = connectionStatus === 'connecting';

  const enumerateDevices = useCallback(async (): Promise<void> => {
    try {
      const [inputDevices, outputDevices] = await Promise.all([
        Room.getLocalDevices('audioinput', false),
        canSelectSpeaker ? Room.getLocalDevices('audiooutput', false) : Promise.resolve([]),
      ]);
      setMics(inputDevices);
      setSpeakers(outputDevices);

      if (!useRoomStore.getState().selectedMicId && inputDevices[0]) {
        setSelectedMicId(inputDevices[0].deviceId);
      }
      if (canSelectSpeaker && !useRoomStore.getState().selectedSpeakerId && outputDevices[0]) {
        setSelectedSpeakerId(outputDevices[0].deviceId);
      }
    } catch {
      // Device enumeration may fail in restricted browser contexts.
    }
  }, [canSelectSpeaker, setSelectedMicId, setSelectedSpeakerId]);

  const stopPreview = useCallback((): void => {
    previewGenRef.current += 1;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (previewSourceRef.current) {
      previewSourceRef.current.disconnect();
      previewSourceRef.current = null;
    }
    if (previewMeterRef.current) {
      previewMeterRef.current.dispose();
      previewMeterRef.current = null;
    }
    if (previewStreamRef.current) {
      for (const track of previewStreamRef.current.getTracks()) {
        track.stop();
      }
      previewStreamRef.current = null;
    }
    if (previewCtxRef.current) {
      const ctx = previewCtxRef.current;
      previewCtxRef.current = null;
      void ctx.close().catch(() => undefined);
    }
    setMicLevel(0);
  }, []);

  const startMicPreview = useCallback(
    async (deviceId?: string): Promise<void> => {
      stopPreview();
      const generation = previewGenRef.current;
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        });
        if (generation !== previewGenRef.current) {
          for (const track of stream.getTracks()) {
            track.stop();
          }
          return;
        }
        previewStreamRef.current = stream;
        setMicDenied(false);

        // Immediately re-enumerate devices after permission grant so Chromium
        // and Safari populate human-readable labels instead of empty strings.
        await enumerateDevices();
        if (generation !== previewGenRef.current) {
          return;
        }

        const ctx = new AudioContext();
        previewCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const meter = new VadMeter(ctx);
        source.connect(meter.node);
        previewSourceRef.current = source;
        previewMeterRef.current = meter;

        const tick = (): void => {
          if (generation !== previewGenRef.current) {
            return;
          }
          const sample = meter.sample();
          setMicLevel(sample.level);
          rafRef.current = window.requestAnimationFrame(tick);
        };
        rafRef.current = window.requestAnimationFrame(tick);
      } catch {
        if (generation === previewGenRef.current) {
          setMicDenied(true);
          setMicLevel(0);
        }
      }
    },
    [enumerateDevices, stopPreview],
  );

  useEffect(() => {
    void enumerateDevices();
    return () => {
      stopPreview();
    };
  }, [enumerateDevices, stopPreview]);

  const handleMicChange = (deviceId: string): void => {
    setSelectedMicId(deviceId);
    if (previewStreamRef.current) {
      void startMicPreview(deviceId);
    }
  };

  const handleJoin = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    stopPreview();
    void liveKitManager.join(roomName, identity, displayName.trim() || 'Guest');
  };

  const handleStartSoloDemo = (): void => {
    stopPreview();
    void soloDemoController.start();
  };

  return (
    <FocusTrapModal
      ariaLabelledBy="lobby-dialog-title"
      className="fixed inset-0 z-30 flex items-center justify-center bg-canvas-bg/55 p-4 backdrop-blur-sm"
    >
      <motion.form
        onSubmit={handleJoin}
        initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 18, scale: 0.98 }}
        animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
        transition={reducedMotion ? { duration: 0 } : { duration: 0.25, ease: 'easeOut' }}
        className="w-full max-w-md space-y-5 rounded-2xl border border-wall-fill/80 bg-canvas-bg/85 p-6 text-slate-100 shadow-2xl backdrop-blur-xl"
      >
        <header className="space-y-1">
          <h1 id="lobby-dialog-title" className="text-xl font-bold tracking-tight text-avatar-local">
            Join Collab Office
          </h1>
          <p className="text-xs text-slate-400">
            Configure your avatar and audio devices before entering the spatial floor.
          </p>
        </header>

        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1 text-xs">
            <span className="font-medium text-slate-300">Display Name</span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={64}
              placeholder="Your name"
              className="w-full rounded-lg border border-wall-fill bg-canvas-bg/90 px-3 py-2 text-xs text-slate-100 focus:border-avatar-local focus:outline-none"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium text-slate-300">Room</span>
            <input
              type="text"
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              maxLength={64}
              placeholder="lobby-1"
              className="w-full rounded-lg border border-wall-fill bg-canvas-bg/90 px-3 py-2 text-xs text-slate-100 focus:border-avatar-local focus:outline-none"
            />
          </label>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-slate-300">Avatar Color</legend>
          <div className="flex gap-2">
            {AVATAR_PRESETS.map((preset) => {
              const selected = preset.id === selectedAvatarPresetId;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setSelectedAvatarPresetId(preset.id)}
                  aria-pressed={selected}
                  className={`flex flex-1 flex-col items-center gap-1 rounded-lg border px-2 py-2 text-[11px] transition ${
                    selected
                      ? 'border-avatar-local bg-wall-fill/50 text-white'
                      : 'border-wall-fill/60 bg-canvas-bg/60 text-slate-400 hover:border-slate-500'
                  }`}
                >
                  <span
                    className="h-5 w-5 rounded-full ring-2 ring-canvas-bg"
                    style={{ backgroundColor: preset.colorHex }}
                  />
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="lobby-mic-select" className="text-xs font-medium text-slate-300">
              Microphone
            </label>
            <button
              type="button"
              onClick={() => void startMicPreview(selectedMicId || undefined)}
              className="rounded-md border border-wall-fill px-2.5 py-1 text-[11px] font-medium text-avatar-local hover:bg-wall-fill/40"
            >
              Test Mic
            </button>
          </div>

          <select
            id="lobby-mic-select"
            value={selectedMicId}
            onChange={(e) => handleMicChange(e.target.value)}
            className="w-full rounded-lg border border-wall-fill bg-canvas-bg/90 px-3 py-2 text-xs text-slate-100 focus:border-avatar-local focus:outline-none"
          >
            {mics.length === 0 ? (
              <option value="">Default Microphone</option>
            ) : (
              mics.map((device, index) => (
                <option key={device.deviceId || index} value={device.deviceId}>
                  {device.label || `Microphone ${index + 1}`}
                </option>
              ))
            )}
          </select>

          <div className="space-y-1">
            <div className="h-2 w-full overflow-hidden rounded-full bg-wall-fill/60">
              <div
                className="h-full rounded-full bg-zone-highlight transition-[width] duration-75"
                style={{ width: `${Math.round(micLevel * 100)}%` }}
              />
            </div>
            {micDenied && (
              <p className="text-[11px] text-amber-300">
                Mic access denied — you can still join in listen-only mode.
              </p>
            )}
          </div>

          <div className="space-y-1 text-xs">
            <label htmlFor="lobby-speaker-select" className="font-medium text-slate-300">
              Speaker Output
            </label>
            {/* Feature-detect `HTMLMediaElement.prototype.setSinkId` before enabling output switching. */}
            {canSelectSpeaker ? (
              <select
                id="lobby-speaker-select"
                value={selectedSpeakerId}
                onChange={(e) => setSelectedSpeakerId(e.target.value)}
                className="w-full rounded-lg border border-wall-fill bg-canvas-bg/90 px-3 py-2 text-xs text-slate-100 focus:border-avatar-local focus:outline-none"
              >
                {speakers.length === 0 ? (
                  <option value="">Default Speaker</option>
                ) : (
                  speakers.map((device, index) => (
                    <option key={device.deviceId || index} value={device.deviceId}>
                      {device.label || `Speaker ${index + 1}`}
                    </option>
                  ))
                )}
              </select>
            ) : (
              <p className="rounded-lg border border-wall-fill/60 bg-canvas-bg/50 px-3 py-2 text-[11px] text-slate-400">
                Speaker selection is not supported in this browser (system default output used).
              </p>
            )}
          </div>
        </div>

        {error && (
          <p role="alert" className="rounded-lg border border-red-900/70 bg-red-950/70 px-3 py-2 text-xs text-red-200">
            {error}
          </p>
        )}

        <div className="space-y-2">
          <button
            type="submit"
            disabled={isConnecting || roomName.trim().length === 0}
            className="w-full rounded-lg bg-avatar-local px-4 py-2.5 text-sm font-semibold text-canvas-bg transition hover:brightness-110 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none disabled:cursor-wait disabled:opacity-60"
          >
            {isConnecting ? 'Joining...' : 'Enter Office'}
          </button>
          <button
            type="button"
            onClick={handleStartSoloDemo}
            disabled={isConnecting}
            className="w-full rounded-lg border border-zone-highlight/70 bg-zone-highlight/10 px-4 py-2 text-xs font-semibold text-zone-highlight transition hover:bg-zone-highlight/20 focus-visible:ring-2 focus-visible:ring-zone-highlight focus-visible:outline-none disabled:opacity-60"
          >
            Try Solo Demo (with AI Bots)
          </button>
        </div>
      </motion.form>
    </FocusTrapModal>
  );
}
