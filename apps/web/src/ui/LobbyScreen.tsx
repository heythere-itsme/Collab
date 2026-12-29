/**
 * @fileoverview Retro-modern chunky-slate pre-join lobby with live animated
 * blocky pixel character preview, palette-swappable customization (skin tone,
 * shirt/hoodie presets, pants, hair style/color, blocky accessories), live
 * microphone level meter, and `Room.getLocalDevices()` audio pickers.
 * @module @collab/web/ui/LobbyScreen
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see Step 4.2 — Safari/Firefox PannerNode quirks and WAI-ARIA keyboard navigation
 * @see D2.3 — Original blocky Roblox-inspired pixel character sprites
 * @see D2.5 — Cohesive retro-modern chunky-slate UI styling
 */

import { Room } from 'livekit-client';
import { motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { supportsSetSinkId } from '../config/themeBridge';
import { VadMeter } from '../engine/audio/VadMeter';
import {
  AVATAR_ACCESSORIES,
  AVATAR_HAIR_COLORS,
  AVATAR_HAIR_STYLES,
  AVATAR_PANTS_COLORS,
  AVATAR_SKIN_TONES,
  renderAppearancePreview,
  type AvatarDirection,
} from '../engine/canvas/BlockyAvatarFactory';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { liveKitManager } from '../network/LiveKitManager';
import { useAuthStore } from '../store/useAuthStore';
import { AVATAR_PRESETS, useRoomStore } from '../store/useRoomStore';
import { AuthPanel } from './AuthPanel';
import { FocusTrapModal } from './FocusTrapModal';

const PREVIEW_DIRS: readonly AvatarDirection[] = ['south', 'east', 'north', 'west'];

export function LobbyScreen(): ReactElement {
  const roomName = useRoomStore((s) => s.roomName);
  const identity = useRoomStore((s) => s.identity);
  const displayName = useRoomStore((s) => s.displayName);
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const error = useRoomStore((s) => s.error);
  const selectedMicId = useRoomStore((s) => s.selectedMicId);
  const selectedSpeakerId = useRoomStore((s) => s.selectedSpeakerId);
  const selectedAvatarPresetId = useRoomStore((s) => s.selectedAvatarPresetId);
  const avatarAppearance = useRoomStore((s) => s.avatarAppearance);
  const setRoomName = useRoomStore((s) => s.setRoomName);
  const setDisplayName = useRoomStore((s) => s.setDisplayName);
  const setSelectedMicId = useRoomStore((s) => s.setSelectedMicId);
  const setSelectedSpeakerId = useRoomStore((s) => s.setSelectedSpeakerId);
  const setSelectedAvatarPresetId = useRoomStore((s) => s.setSelectedAvatarPresetId);
  const setAvatarAppearance = useRoomStore((s) => s.setAvatarAppearance);

  const reducedMotion = useReducedMotion();
  const canSelectSpeaker = supportsSetSinkId();

  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [speakers, setSpeakers] = useState<MediaDeviceInfo[]>([]);
  const [micLevel, setMicLevel] = useState(0);
  const [micDenied, setMicDenied] = useState(false);
  const [showCustomize, setShowCustomize] = useState(false);
  const [previewDirIdx, setPreviewDirIdx] = useState(0);
  const [previewWave, setPreviewWave] = useState(false);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const authConfigured = useAuthStore((s) => s.isConfigured);
  const authUser = useAuthStore((s) => s.user);
  const previewStreamRef = useRef<MediaStream | null>(null);
  const previewCtxRef = useRef<AudioContext | null>(null);
  const previewSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const previewMeterRef = useRef<VadMeter | null>(null);
  const previewGenRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  const isConnecting = connectionStatus === 'connecting';

  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const dir = PREVIEW_DIRS[previewDirIdx] ?? 'south';
    renderAppearancePreview(canvas, avatarAppearance, dir, previewWave ? 'wave' : 'idle');
  }, [avatarAppearance, previewDirIdx, previewWave]);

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
      // Restricted browser contexts may block enumeration.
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
      for (const track of previewStreamRef.current.getTracks()) track.stop();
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
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        });
        if (generation !== previewGenRef.current) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        previewStreamRef.current = stream;
        setMicDenied(false);
        await enumerateDevices();
        if (generation !== previewGenRef.current) return;

        const ctx = new AudioContext();
        previewCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const meter = new VadMeter(ctx);
        source.connect(meter.node);
        previewSourceRef.current = source;
        previewMeterRef.current = meter;

        const tick = (): void => {
          if (generation !== previewGenRef.current) return;
          setMicLevel(meter.sample().level);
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
    return () => stopPreview();
  }, [enumerateDevices, stopPreview]);

  const handleMicChange = (deviceId: string): void => {
    setSelectedMicId(deviceId);
    if (previewStreamRef.current) void startMicPreview(deviceId);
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
      className="fixed inset-0 z-30 flex items-center justify-center bg-ui-panel/70 p-4 backdrop-blur-xs"
    >
      <motion.form
        onSubmit={handleJoin}
        initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 16, scale: 0.98 }}
        animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
        transition={reducedMotion ? { duration: 0 } : { duration: 0.22, ease: 'easeOut' }}
        className="pixel-panel max-h-[94vh] w-full max-w-xl space-y-3 overflow-y-auto rounded-xl p-4 text-ui-text"
      >
        <header className="flex items-start justify-between gap-3 border-b-2 border-ui-border pb-3">
          <div className="space-y-1">
            <span className="font-pixel inline-block rounded bg-avatar-local/15 px-1.5 py-0.5 text-[10px] font-bold text-avatar-local">
              SEMI-3D PIXEL OFFICE
            </span>
            <h1 id="lobby-dialog-title" className="text-xl font-bold tracking-tight text-ui-text">
              Join Collab Office
            </h1>
            <p className="text-xs text-ui-text-muted">
              Customize your blocky avatar and check audio before stepping onto the floor.
            </p>
          </div>

          <div className="flex flex-col items-center gap-1 rounded-lg border-2 border-ui-border bg-ui-panel px-2.5 py-2">
            <canvas
              ref={previewCanvasRef}
              aria-label="Avatar preview"
              className="pixelated h-16 w-12"
            />
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setPreviewDirIdx((p) => (p + 1) % PREVIEW_DIRS.length)}
                className="font-pixel rounded border border-ui-border bg-ui-surface-alt px-1.5 py-0.5 text-[9px] text-ui-text-muted hover:text-ui-text"
              >
                TURN
              </button>
              <button
                type="button"
                onClick={() => setPreviewWave((p) => !p)}
                aria-pressed={previewWave}
                className="font-pixel rounded border border-ui-border bg-ui-surface-alt px-1.5 py-0.5 text-[9px] text-zone-highlight"
              >
                WAVE
              </button>
            </div>
          </div>
        </header>

        <AuthPanel />

        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1 text-xs">
            <span className="font-medium text-ui-text-muted">Display Name</span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={64}
              placeholder="Your name"
              className="w-full rounded-lg border-2 border-ui-border bg-ui-panel px-3 py-2 text-xs text-ui-text focus:border-avatar-local focus:outline-none"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium text-ui-text-muted">Room</span>
            <input
              type="text"
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              maxLength={64}
              placeholder="lobby-1"
              className="w-full rounded-lg border-2 border-ui-border bg-ui-panel px-3 py-2 text-xs text-ui-text focus:border-avatar-local focus:outline-none"
            />
          </label>
        </div>

        <fieldset className="space-y-2">
          <div className="flex items-center justify-between">
            <legend className="text-xs font-medium text-ui-text-muted">Avatar Color</legend>
            <button
              type="button"
              onClick={() => setShowCustomize((p) => !p)}
              aria-expanded={showCustomize}
              className="font-pixel rounded border border-ui-border bg-ui-surface-alt px-2 py-0.5 text-[10px] text-avatar-local hover:brightness-110"
            >
              {showCustomize ? 'HIDE STYLE' : 'CUSTOMIZE AVATAR'}
            </button>
          </div>
          <div className="flex gap-2">
            {AVATAR_PRESETS.map((preset) => {
              const selected = preset.id === selectedAvatarPresetId;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setSelectedAvatarPresetId(preset.id)}
                  aria-pressed={selected}
                  className={`pixel-btn flex flex-1 flex-col items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium ${
                    selected
                      ? 'border-avatar-local bg-ui-surface-alt text-ui-text'
                      : 'bg-ui-panel text-ui-text-muted'
                  }`}
                >
                  <span
                    className="h-4 w-6 rounded-sm border border-ui-panel"
                    style={{ backgroundColor: preset.colorHex }}
                  />
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        {showCustomize && (
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border-2 border-ui-border bg-ui-panel p-2.5 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui-text-muted">Skin</span>
              <div className="flex gap-1.5">
                {AVATAR_SKIN_TONES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Skin ${hex}`}
                    onClick={() => setAvatarAppearance({ skinTone: hex })}
                    className={`h-5 w-5 rounded-sm border-2 ${
                      avatarAppearance.skinTone === hex ? 'border-ui-text' : 'border-ui-border'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui-text-muted">Pants</span>
              <div className="flex gap-1.5">
                {AVATAR_PANTS_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Pants ${hex}`}
                    onClick={() => setAvatarAppearance({ pantsColor: hex })}
                    className={`h-5 w-5 rounded-sm border-2 ${
                      avatarAppearance.pantsColor === hex ? 'border-ui-text' : 'border-ui-border'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui-text-muted">Hair Color</span>
              <div className="flex gap-1.5">
                {AVATAR_HAIR_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Hair ${hex}`}
                    onClick={() => setAvatarAppearance({ hairColor: hex })}
                    className={`h-5 w-5 rounded-sm border-2 ${
                      avatarAppearance.hairColor === hex ? 'border-ui-text' : 'border-ui-border'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-ui-text-muted">Hair</span>
              <div className="flex flex-wrap gap-1">
                {AVATAR_HAIR_STYLES.map((style) => (
                  <button
                    key={style}
                    type="button"
                    onClick={() => setAvatarAppearance({ hairStyle: style })}
                    className={`rounded border px-2 py-0.5 capitalize ${
                      avatarAppearance.hairStyle === style
                        ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
                        : 'border-ui-border bg-ui-surface text-ui-text-muted'
                    }`}
                  >
                    {style}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-ui-text-muted">Accessory</span>
              <div className="flex flex-wrap gap-1">
                {AVATAR_ACCESSORIES.map((acc) => (
                  <button
                    key={acc}
                    type="button"
                    onClick={() => setAvatarAppearance({ accessory: acc })}
                    className={`rounded border px-2 py-0.5 capitalize ${
                      avatarAppearance.accessory === acc
                        ? 'border-zone-highlight bg-zone-highlight/20 text-zone-highlight'
                        : 'border-ui-border bg-ui-surface text-ui-text-muted'
                    }`}
                  >
                    {acc}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="lobby-mic-select" className="text-xs font-medium text-ui-text-muted">
              Microphone
            </label>
            <button
              type="button"
              onClick={() => void startMicPreview(selectedMicId || undefined)}
              className="pixel-btn rounded-md bg-ui-surface-alt px-2.5 py-1 text-[11px] font-medium text-avatar-local"
            >
              Test Mic
            </button>
          </div>

          <select
            id="lobby-mic-select"
            value={selectedMicId}
            onChange={(e) => handleMicChange(e.target.value)}
            className="w-full rounded-lg border-2 border-ui-border bg-ui-panel px-3 py-2 text-xs text-ui-text focus:border-avatar-local focus:outline-none"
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
            <div className="h-2 w-full overflow-hidden rounded-sm border border-ui-border bg-ui-panel">
              <div
                className="h-full bg-zone-highlight transition-[width] duration-75"
                style={{ width: `${Math.round(micLevel * 100)}%` }}
              />
            </div>
            {micDenied && (
              <p className="text-[11px] text-ui-amber">
                Mic access denied — you can still join in listen-only mode.
              </p>
            )}
          </div>

          <div className="space-y-1 text-xs">
            <label htmlFor="lobby-speaker-select" className="font-medium text-ui-text-muted">
              Speaker Output
            </label>
            {canSelectSpeaker ? (
              <select
                id="lobby-speaker-select"
                value={selectedSpeakerId}
                onChange={(e) => setSelectedSpeakerId(e.target.value)}
                className="w-full rounded-lg border-2 border-ui-border bg-ui-panel px-3 py-2 text-xs text-ui-text focus:border-avatar-local focus:outline-none"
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
              <p className="rounded-lg border-2 border-ui-border bg-ui-panel px-3 py-2 text-[11px] text-ui-text-muted">
                Speaker selection is not supported in this browser (system default output used).
              </p>
            )}
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-lg border-2 border-ui-danger bg-ui-danger/15 px-3 py-2 text-xs text-ui-danger-soft"
          >
            {error}
          </p>
        )}

        <div className="space-y-2">
          <button
            type="submit"
            disabled={isConnecting || roomName.trim().length === 0 || (authConfigured && !authUser)}
            className="pixel-btn w-full rounded-lg border-avatar-local bg-avatar-local px-4 py-2.5 text-sm font-bold text-ui-panel focus-visible:ring-2 focus-visible:ring-ui-text focus-visible:outline-none disabled:cursor-wait disabled:opacity-60"
          >
            {isConnecting
              ? 'Joining...'
              : authConfigured && !authUser
                ? 'Sign In Above to Enter Office'
                : 'Enter Office'}
          </button>
          <button
            type="button"
            onClick={handleStartSoloDemo}
            disabled={isConnecting}
            className="pixel-btn w-full rounded-lg border-zone-highlight bg-zone-highlight/15 px-4 py-2 text-xs font-semibold text-zone-highlight focus-visible:ring-2 focus-visible:ring-zone-highlight focus-visible:outline-none disabled:opacity-60"
          >
            Try Solo Demo (with AI Bots)
          </button>
        </div>
      </motion.form>
    </FocusTrapModal>
  );
}
