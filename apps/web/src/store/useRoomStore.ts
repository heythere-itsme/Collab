/**
 * @fileoverview Zustand 5 store managing room connection state, multi-room
 * zone/seat state (F1.1), invite-only private room ACLs (F1.2), multi-channel
 * tagged chat & unread/mention counters (F1.3), deep-link invite errors (F1.4),
 * and Discord-style video call states (F1.5).
 * @module @collab/web/store/useRoomStore
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see F1.1–F1.5 — Milestone v1.2 features expansion
 */

import type {
  ActivityStatus,
  AuditLogEntry,
  BillboardSlot,
  ChatChannel,
  ChatMessage,
  DynamicPrivateRoom,
  Permission,
  PosterItem,
  PrivateRoomState,
  ReportEntry,
  RoomAccessSnapshot,
  StageModState,
  VideoLayoutMode,
} from '@collab/shared';
import type { LocalVideoTrack, RemoteVideoTrack } from 'livekit-client';
import { create } from 'zustand';
import { COLORS } from '../config/colors.config';
import {
  DEFAULT_LOCAL_APPEARANCE,
  type AvatarAppearance,
} from '../engine/canvas/BlockyAvatarFactory';
import type { ParsedFloorplan } from '../engine/physics/TiledMapParser';

/** Selectable avatar appearance presets for the pre-join lobby. */
export interface AvatarPreset {
  readonly id: string;
  readonly label: string;
  readonly colorHex: string;
}

export const AVATAR_PRESETS: readonly AvatarPreset[] = [
  { id: 'sky', label: 'Sky', colorHex: COLORS.avatarLocal.hex },
  { id: 'violet', label: 'Violet', colorHex: COLORS.avatarRemote.hex },
  { id: 'emerald', label: 'Emerald', colorHex: COLORS.zoneHighlight.hex },
  { id: 'amber', label: 'Amber', colorHex: '#F59E0B' },
] as const;

/** Active floating emoji reaction burst item. */
export interface EmojiBurstItem {
  readonly id: string;
  readonly emoji: string;
  readonly xOffsetPct: number;
  readonly createdAt: number;
}

/** Connection lifecycle states for the collaborative room session. */
export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

/** Synchronized state for a remote participant rendered on the canvas stage. */
export interface RemotePeerState {
  readonly userId: string;
  readonly displayName: string;
  readonly x: number;
  readonly y: number;
  readonly seatId?: string | null;
  readonly joinedAt?: number;
  readonly activityStatus?: ActivityStatus;
  readonly lastActiveAt?: number;
  readonly lastSeq: number;
  readonly lastTs: number;
}

/** Active remote screen-share video track metadata. */
export interface RemoteScreenShareState {
  readonly peerId: string;
  readonly displayName: string;
  readonly trackSid: string;
  readonly track: RemoteVideoTrack;
}

/** Active camera video track metadata (local or remote). */
export interface CameraTrackState {
  readonly peerId: string;
  readonly displayName: string;
  readonly trackSid: string;
  readonly isLocal: boolean;
  readonly track: RemoteVideoTrack | LocalVideoTrack;
  readonly quality: 'excellent' | 'good' | 'poor' | 'unknown';
}

const MAX_CHAT_HISTORY = 200;

const EMPTY_CHANNEL_COUNTS: Record<ChatChannel, number> = {
  global: 0,
  proximity: 0,
  private_room: 0,
  announcements: 0,
};

/** Public state and actions exposed by `useRoomStore`. */
export interface RoomStoreState {
  roomName: string;
  identity: string;
  displayName: string;
  connectionStatus: ConnectionStatus;
  isMuted: boolean;
  listenOnly: boolean;
  audioBlocked: boolean;
  isDemoMode: boolean;
  error: string | null;
  localPosition: { readonly x: number; readonly y: number };
  localZoneName: string | null;
  localZoneLabel: string | null;
  localJoinedAt: number;
  localActivityStatus: ActivityStatus;
  localActivityManual: boolean;
  seatedSeatId: string | null;
  peerZones: Record<string, string | null>;
  selectedMicId: string;
  selectedSpeakerId: string;
  selectedCameraId: string;
  selectedAvatarPresetId: string;
  avatarAppearance: AvatarAppearance;
  cameraZoom: 1 | 1.5 | 2 | 3;
  waveNonce: number;
  showAudioRadius: boolean;
  showTelemetry: boolean;
  floorplan: ParsedFloorplan | null;
  emojiBursts: readonly EmojiBurstItem[];

  // F1.2 / P1.2 Private pods
  privateRooms: Record<string, PrivateRoomState>;
  privateRoomNotice: string | null;
  activePasscodeZoneId: string | null;

  // F1.3 Chat hub
  chatChannel: ChatChannel;
  chatDrawerOpen: boolean;
  chatMessages: readonly ChatMessage[];
  chatError: string | null;
  unreadCounts: Record<ChatChannel, number>;
  mentionCounts: Record<ChatChannel, number>;
  unreadMessageIds: Record<string, ChatChannel>;
  mentionChimeEnabled: boolean;
  noiseSuppression: boolean;
  pushToTalkEnabled: boolean;
  pushToTalkKey: string;
  masterVolume: number;
  ecoModeEnabled: boolean;
  reducedMotionPref: boolean;
  showTimezoneOnHover: boolean;
  profileSettingsOpen: boolean;

  // F1.4 Share & deep links
  inviteBannerError: string | null;
  deepLinkSpawn: { readonly x: number; readonly y: number } | null;

  // F1.5 Screen share & Discord video rooms
  isScreenSharing: boolean;
  screenShareNotice: string | null;
  remoteScreenShares: Record<string, RemoteScreenShareState>;
  activeVideoZoneId: string | null;
  videoCallMinimized: boolean;
  videoLayoutMode: VideoLayoutMode;
  isDeafened: boolean;
  isCameraEnabled: boolean;
  cameraDenied: boolean;
  activeSpeakers: readonly string[];
  peerVolumes: Record<string, number>;
  cameraTracks: Record<string, CameraTrackState>;
  // R1.1–R1.6 RBAC, dynamic private rooms, billboards, moderation, blocks, reports
  accessSnapshot: RoomAccessSnapshot | null;
  creatorToken: string | null;
  auditLog: readonly AuditLogEntry[];
  dynamicPrivateRooms: readonly DynamicPrivateRoom[];
  activeDynamicRoomId: string | null;
  dynamicChatMessages: Record<string, readonly ChatMessage[]>;
  posters: readonly PosterItem[];
  placePosterMode: boolean;
  activeBillboardSlot: BillboardSlot | null;
  blockedByMe: readonly string[];
  mutuallyBlocked: readonly string[];
  reports: readonly ReportEntry[];
  stageModStates: Record<string, StageModState>;
  megaphoneBanner: { readonly userId: string; readonly displayName: string } | null;
  serverMutedBanner: string | null;
  rolesModalOpen: boolean;
  modQueueOpen: boolean;
  reportModalTarget: {
    readonly targetType: 'user' | 'chat_message' | 'poster';
    readonly targetId: string;
    readonly label: string;
  } | null;
  contextMenuTarget: { readonly userId: string; readonly displayName: string; readonly x: number; readonly y: number } | null;
  remotePeers: Record<string, RemotePeerState>;

  // Actions
  setRoomName: (roomName: string) => void;
  setIdentity: (identity: string) => void;
  setDisplayName: (displayName: string) => void;
  setConnectionStatus: (status: ConnectionStatus, error?: string | null) => void;
  setMuted: (muted: boolean) => void;
  setListenOnly: (listenOnly: boolean) => void;
  setAudioBlocked: (blocked: boolean) => void;
  setDemoMode: (isDemoMode: boolean) => void;
  setLocalPosition: (x: number, y: number) => void;
  setLocalZone: (zoneName: string | null, zoneLabel: string | null) => void;
  setLocalJoinedAt: (joinedAt: number) => void;
  setLocalActivityStatus: (status: ActivityStatus, manual?: boolean) => void;
  setPeerActivity: (userId: string, activityStatus: ActivityStatus, lastActiveAt?: number) => void;
  setSeatedSeatId: (seatId: string | null) => void;
  setPeerZone: (peerId: string, zoneName: string | null) => void;
  setSelectedMicId: (deviceId: string) => void;
  setSelectedSpeakerId: (deviceId: string) => void;
  setSelectedCameraId: (deviceId: string) => void;
  setSelectedAvatarPresetId: (presetId: string) => void;
  setAvatarAppearance: (patch: Partial<AvatarAppearance>) => void;
  setCameraZoom: (zoom: 1 | 1.5 | 2 | 3) => void;
  triggerWave: () => void;
  toggleAudioRadius: () => void;
  toggleTelemetry: () => void;
  setFloorplan: (floorplan: ParsedFloorplan | null) => void;
  triggerEmojiBurst: (emoji: string) => void;
  removeEmojiBurst: (id: string) => void;

  setPrivateRoomState: (state: PrivateRoomState) => void;
  setPrivateRoomNotice: (notice: string | null) => void;
  setActivePasscodeZoneId: (zoneId: string | null) => void;
  purgePeersInZone: (zoneId: string) => void;

  setChatChannel: (channel: ChatChannel) => void;
  setChatDrawerOpen: (open: boolean) => void;
  appendChatMessage: (message: ChatMessage) => void;
  mergeChatHistory: (messages: readonly ChatMessage[]) => void;
  setMessagePinned: (messageId: string, pinned: boolean) => void;
  setChatError: (error: string | null) => void;
  toggleMentionChime: () => void;
  setMentionChimeEnabled: (enabled: boolean) => void;
  setAudioPrefs: (patch: {
    noiseSuppression?: boolean;
    pushToTalkEnabled?: boolean;
    pushToTalkKey?: string;
    masterVolume?: number;
    ecoModeEnabled?: boolean;
    reducedMotionPref?: boolean;
    showTimezoneOnHover?: boolean;
  }) => void;
  setProfileSettingsOpen: (open: boolean) => void;

  setInviteBannerError: (error: string | null) => void;
  setDeepLinkSpawn: (spawn: { readonly x: number; readonly y: number } | null) => void;

  setScreenSharing: (active: boolean, notice?: string | null) => void;
  upsertRemoteScreenShare: (share: RemoteScreenShareState) => void;
  removeRemoteScreenShare: (peerId: string, trackSid?: string) => void;

  setActiveVideoZoneId: (zoneId: string | null) => void;
  setVideoCallMinimized: (minimized: boolean) => void;
  setVideoLayoutMode: (mode: VideoLayoutMode) => void;
  setDeafened: (deafened: boolean) => void;
  setCameraState: (enabled: boolean, denied?: boolean) => void;
  setActiveSpeakers: (speakerIds: readonly string[]) => void;
  setPeerVolume: (peerId: string, volume: number) => void;
  upsertCameraTrack: (track: CameraTrackState) => void;
  removeCameraTrack: (peerId: string, trackSid?: string) => void;

  upsertRemotePeer: (
    peer: Omit<RemotePeerState, 'lastSeq' | 'lastTs'> & { lastSeq?: number; lastTs?: number },
  ) => void;
  replaceRemotePeers: (
    peers: readonly (Omit<RemotePeerState, 'lastSeq' | 'lastTs'> & {
      lastSeq?: number;
      lastTs?: number;
    })[],
  ) => string[];
  applyRemotePosition: (userId: string, x: number, y: number, seq: number, ts: number) => boolean;
  setPeerSeat: (userId: string, seatId: string | null) => void;
  removeRemotePeer: (userId: string) => void;
  setAccessSnapshot: (snapshot: RoomAccessSnapshot | null) => void;
  setCreatorToken: (token: string | null) => void;
  setAuditLog: (entries: readonly AuditLogEntry[]) => void;
  setDynamicPrivateRooms: (rooms: readonly DynamicPrivateRoom[]) => void;
  setActiveDynamicRoomId: (id: string | null) => void;
  appendDynamicChatMessage: (privateRoomId: string, msg: ChatMessage) => void;
  setPosters: (posters: readonly PosterItem[]) => void;
  setPlacePosterMode: (active: boolean) => void;
  setActiveBillboardSlot: (slot: BillboardSlot | null) => void;
  setBlockState: (blockedByMe: readonly string[], mutuallyBlocked: readonly string[]) => void;
  setReports: (reports: readonly ReportEntry[]) => void;
  setStageModState: (state: StageModState) => void;
  setMegaphoneBanner: (banner: { readonly userId: string; readonly displayName: string } | null) => void;
  setServerMutedBanner: (banner: string | null) => void;
  setRolesModalOpen: (open: boolean) => void;
  setModQueueOpen: (open: boolean) => void;
  setReportModalTarget: (target: RoomStoreState['reportModalTarget']) => void;
  setContextMenuTarget: (target: RoomStoreState['contextMenuTarget']) => void;
  markChatMessageDeleted: (messageId: string) => void;
  resetSession: () => void;
}

function generateDefaultIdentity(): string {
  const suffix = Math.random().toString(36).slice(2, 8);
  return `peer-${suffix}`;
}

export const useRoomStore = create<RoomStoreState>((set, get) => ({
  roomName: 'lobby-1',
  identity: generateDefaultIdentity(),
  displayName: 'Guest',
  connectionStatus: 'idle',
  isMuted: false,
  listenOnly: false,
  audioBlocked: false,
  isDemoMode: false,
  error: null,
  localPosition: { x: 1280, y: 896 },
  localZoneName: null,
  localZoneLabel: null,
  localJoinedAt: Date.now(),
  localActivityStatus: 'working',
  localActivityManual: false,
  seatedSeatId: null,
  peerZones: {},
  selectedMicId: '',
  selectedSpeakerId: '',
  selectedCameraId: '',
  selectedAvatarPresetId: AVATAR_PRESETS[0]?.id ?? 'sky',
  avatarAppearance: { ...DEFAULT_LOCAL_APPEARANCE },
  cameraZoom: 1,
  waveNonce: 0,
  showAudioRadius: false,
  showTelemetry: false,
  floorplan: null,
  emojiBursts: [],

  privateRooms: {},
  privateRoomNotice: null,
  activePasscodeZoneId: null,

  chatChannel: 'global',
  chatDrawerOpen: false,
  chatMessages: [],
  chatError: null,
  unreadCounts: { ...EMPTY_CHANNEL_COUNTS },
  mentionCounts: { ...EMPTY_CHANNEL_COUNTS },
  unreadMessageIds: {},
  mentionChimeEnabled: true,
  noiseSuppression: true,
  pushToTalkEnabled: false,
  pushToTalkKey: 'KeyV',
  masterVolume: 1,
  ecoModeEnabled: false,
  reducedMotionPref: false,
  showTimezoneOnHover: true,
  profileSettingsOpen: false,

  inviteBannerError: null,
  deepLinkSpawn: null,

  isScreenSharing: false,
  screenShareNotice: null,
  remoteScreenShares: {},
  activeVideoZoneId: null,
  videoCallMinimized: false,
  videoLayoutMode: 'grid',
  isDeafened: false,
  isCameraEnabled: false,
  cameraDenied: false,
  activeSpeakers: [],
  peerVolumes: {},
  cameraTracks: {},
  accessSnapshot: null,
  creatorToken: null,
  auditLog: [],
  dynamicPrivateRooms: [],
  activeDynamicRoomId: null,
  dynamicChatMessages: {},
  posters: [],
  placePosterMode: false,
  activeBillboardSlot: null,
  blockedByMe: [],
  mutuallyBlocked: [],
  reports: [],
  stageModStates: {},
  megaphoneBanner: null,
  serverMutedBanner: null,
  rolesModalOpen: false,
  modQueueOpen: false,
  reportModalTarget: null,
  contextMenuTarget: null,
  remotePeers: {},

  setRoomName: (roomName) => set({ roomName }),
  setIdentity: (identity) => set({ identity }),
  setDisplayName: (displayName) => set({ displayName }),
  setConnectionStatus: (connectionStatus, error = null) => set({ connectionStatus, error }),
  setMuted: (isMuted) => set({ isMuted }),
  setListenOnly: (listenOnly) => set({ listenOnly }),
  setAudioBlocked: (audioBlocked) => set({ audioBlocked }),
  setDemoMode: (isDemoMode) => set({ isDemoMode }),
  setLocalPosition: (x, y) => set({ localPosition: { x, y } }),
  setLocalZone: (localZoneName, localZoneLabel) => set({ localZoneName, localZoneLabel }),
  setLocalJoinedAt: (localJoinedAt) => set({ localJoinedAt }),
  setLocalActivityStatus: (localActivityStatus, manual = false) =>
    set({ localActivityStatus, localActivityManual: manual }),
  setPeerActivity: (userId, activityStatus, lastActiveAt) =>
    set((state) => {
      const existing = state.remotePeers[userId];
      if (!existing) return state;
      return {
        remotePeers: {
          ...state.remotePeers,
          [userId]: {
            ...existing,
            activityStatus,
            ...(lastActiveAt !== undefined ? { lastActiveAt } : {}),
          },
        },
      };
    }),
  setSeatedSeatId: (seatedSeatId) => set({ seatedSeatId }),
  setPeerZone: (peerId, zoneName) =>
    set((state) => {
      if (state.peerZones[peerId] === zoneName) {
        return state;
      }
      return { peerZones: { ...state.peerZones, [peerId]: zoneName } };
    }),
  setSelectedMicId: (selectedMicId) => set({ selectedMicId }),
  setSelectedSpeakerId: (selectedSpeakerId) => set({ selectedSpeakerId }),
  setSelectedCameraId: (selectedCameraId) => set({ selectedCameraId }),
  setSelectedAvatarPresetId: (selectedAvatarPresetId) =>
    set((state) => {
      const preset = AVATAR_PRESETS.find((p) => p.id === selectedAvatarPresetId);
      return {
        selectedAvatarPresetId,
        avatarAppearance: preset
          ? { ...state.avatarAppearance, shirtColor: preset.colorHex }
          : state.avatarAppearance,
      };
    }),
  setAvatarAppearance: (patch) =>
    set((state) => ({
      avatarAppearance: { ...state.avatarAppearance, ...patch },
    })),
  setCameraZoom: (cameraZoom) => set({ cameraZoom }),
  triggerWave: () => set((state) => ({ waveNonce: state.waveNonce + 1 })),
  toggleAudioRadius: () => set((state) => ({ showAudioRadius: !state.showAudioRadius })),
  toggleTelemetry: () => set((state) => ({ showTelemetry: !state.showTelemetry })),
  setFloorplan: (floorplan) => set({ floorplan }),
  triggerEmojiBurst: (emoji) =>
    set((state) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const item: EmojiBurstItem = {
        id,
        emoji,
        xOffsetPct: 20 + Math.random() * 60,
        createdAt: Date.now(),
      };
      return { emojiBursts: [...state.emojiBursts.slice(-15), item] };
    }),
  removeEmojiBurst: (id) =>
    set((state) => ({
      emojiBursts: state.emojiBursts.filter((entry) => entry.id !== id),
    })),

  setPrivateRoomState: (roomState) =>
    set((state) => ({
      privateRooms: {
        ...state.privateRooms,
        [roomState.zoneId]: roomState,
      },
    })),
  setPrivateRoomNotice: (privateRoomNotice) => set({ privateRoomNotice }),
  setActivePasscodeZoneId: (activePasscodeZoneId) => set({ activePasscodeZoneId }),
  purgePeersInZone: (zoneId) =>
    set((state) => {
      // WHY (P1.3 anti-peek): Immediately wipe local cached interior peer
      // sprites/coordinates for a locked pod when leaving or losing access so
      // frozen ghost avatars never linger beneath the dark fog.
      const nextPeers = { ...state.remotePeers };
      const nextZones = { ...state.peerZones };
      const nextShares = { ...state.remoteScreenShares };
      const nextCameras = { ...state.cameraTracks };
      let changed = false;
      for (const [peerId, peerZone] of Object.entries(state.peerZones)) {
        if (peerZone === zoneId) {
          delete nextPeers[peerId];
          delete nextZones[peerId];
          delete nextShares[peerId];
          delete nextCameras[peerId];
          changed = true;
        }
      }
      if (!changed) return state;
      return {
        remotePeers: nextPeers,
        peerZones: nextZones,
        remoteScreenShares: nextShares,
        cameraTracks: nextCameras,
      };
    }),

  setChatChannel: (chatChannel) =>
    set((state) => {
      const nextUnreadIds: Record<string, ChatChannel> = {};
      for (const [id, ch] of Object.entries(state.unreadMessageIds)) {
        if (ch !== chatChannel) nextUnreadIds[id] = ch;
      }
      return {
        chatChannel,
        unreadCounts: { ...state.unreadCounts, [chatChannel]: 0 },
        mentionCounts: { ...state.mentionCounts, [chatChannel]: 0 },
        unreadMessageIds: nextUnreadIds,
      };
    }),
  setChatDrawerOpen: (chatDrawerOpen) =>
    set((state) => {
      if (!chatDrawerOpen) {
        return { chatDrawerOpen };
      }
      const nextUnreadIds: Record<string, ChatChannel> = {};
      for (const [id, ch] of Object.entries(state.unreadMessageIds)) {
        if (ch !== state.chatChannel) nextUnreadIds[id] = ch;
      }
      return {
        chatDrawerOpen,
        unreadCounts: { ...state.unreadCounts, [state.chatChannel]: 0 },
        mentionCounts: { ...state.mentionCounts, [state.chatChannel]: 0 },
        unreadMessageIds: nextUnreadIds,
      };
    }),
  appendChatMessage: (message) =>
    set((state) => {
      if (state.chatMessages.some((entry) => entry.id === message.id)) {
        return state;
      }
      const next = [...state.chatMessages, message];
      const channel = message.channel ?? 'proximity';
      const isActiveView = state.chatDrawerOpen && state.chatChannel === channel;
      const isSelf = message.senderId === state.identity;

      const lowerId = state.identity.toLowerCase();
      const lowerName = state.displayName.toLowerCase();
      const mentionedMe =
        !isSelf &&
        (message.mentionAll === true ||
          (message.mentions ?? []).some(
            (m) => m.toLowerCase() === lowerId || m.toLowerCase() === lowerName,
          ));

      const nextUnreadIds =
        isActiveView || isSelf
          ? state.unreadMessageIds
          : { ...state.unreadMessageIds, [message.id]: channel };

      return {
        chatMessages: next.length > MAX_CHAT_HISTORY ? next.slice(-MAX_CHAT_HISTORY) : next,
        chatError: null,
        unreadCounts:
          isActiveView || isSelf
            ? state.unreadCounts
            : { ...state.unreadCounts, [channel]: state.unreadCounts[channel] + 1 },
        mentionCounts:
          isActiveView || !mentionedMe
            ? state.mentionCounts
            : { ...state.mentionCounts, [channel]: state.mentionCounts[channel] + 1 },
        unreadMessageIds: nextUnreadIds,
      };
    }),
  mergeChatHistory: (messages) =>
    set((state) => {
      const seen = new Set(state.chatMessages.map((m) => m.id));
      const merged = [...state.chatMessages];
      for (const msg of messages) {
        if (!seen.has(msg.id)) {
          seen.add(msg.id);
          merged.push(msg);
        }
      }
      merged.sort((a, b) => a.sentAt - b.sentAt);
      return {
        chatMessages: merged.length > MAX_CHAT_HISTORY ? merged.slice(-MAX_CHAT_HISTORY) : merged,
      };
    }),
  setMessagePinned: (messageId, pinned) =>
    set((state) => ({
      chatMessages: state.chatMessages.map((m) => (m.id === messageId ? { ...m, pinned } : m)),
    })),
  setChatError: (chatError) => set({ chatError }),
  toggleMentionChime: () =>
    set((state) => ({ mentionChimeEnabled: !state.mentionChimeEnabled })),
  setMentionChimeEnabled: (mentionChimeEnabled) => set({ mentionChimeEnabled }),
  setAudioPrefs: (patch) =>
    set((state) => ({
      noiseSuppression: patch.noiseSuppression ?? state.noiseSuppression,
      pushToTalkEnabled: patch.pushToTalkEnabled ?? state.pushToTalkEnabled,
      pushToTalkKey: patch.pushToTalkKey ?? state.pushToTalkKey,
      masterVolume: patch.masterVolume ?? state.masterVolume,
      ecoModeEnabled: patch.ecoModeEnabled ?? state.ecoModeEnabled,
      reducedMotionPref: patch.reducedMotionPref ?? state.reducedMotionPref,
      showTimezoneOnHover: patch.showTimezoneOnHover ?? state.showTimezoneOnHover,
    })),
  setProfileSettingsOpen: (profileSettingsOpen) => set({ profileSettingsOpen }),

  setInviteBannerError: (inviteBannerError) => set({ inviteBannerError }),
  setDeepLinkSpawn: (deepLinkSpawn) => set({ deepLinkSpawn }),

  setScreenSharing: (isScreenSharing, screenShareNotice = null) =>
    set({ isScreenSharing, screenShareNotice }),
  upsertRemoteScreenShare: (share) =>
    set((state) => {
      if (share.peerId === state.identity) {
        return state;
      }
      return {
        remoteScreenShares: {
          ...state.remoteScreenShares,
          [share.peerId]: share,
        },
      };
    }),
  removeRemoteScreenShare: (peerId, trackSid) =>
    set((state) => {
      const existing = state.remoteScreenShares[peerId];
      if (!existing || (trackSid !== undefined && existing.trackSid !== trackSid)) {
        return state;
      }
      const next = { ...state.remoteScreenShares };
      delete next[peerId];
      return { remoteScreenShares: next };
    }),

  setActiveVideoZoneId: (activeVideoZoneId) =>
    set({ activeVideoZoneId, videoCallMinimized: false }),
  setVideoCallMinimized: (videoCallMinimized) => set({ videoCallMinimized }),
  setVideoLayoutMode: (videoLayoutMode) => set({ videoLayoutMode }),
  setDeafened: (isDeafened) => set({ isDeafened }),
  setCameraState: (isCameraEnabled, cameraDenied = false) =>
    set({ isCameraEnabled, cameraDenied }),
  setActiveSpeakers: (activeSpeakers) => set({ activeSpeakers }),
  setPeerVolume: (peerId, volume) =>
    set((state) => ({
      peerVolumes: { ...state.peerVolumes, [peerId]: Math.min(2, Math.max(0, volume)) },
    })),
  upsertCameraTrack: (track) =>
    set((state) => ({
      cameraTracks: { ...state.cameraTracks, [track.peerId]: track },
    })),
  removeCameraTrack: (peerId, trackSid) =>
    set((state) => {
      const existing = state.cameraTracks[peerId];
      if (!existing || (trackSid !== undefined && existing.trackSid !== trackSid)) {
        return state;
      }
      const next = { ...state.cameraTracks };
      delete next[peerId];
      return { cameraTracks: next };
    }),

  upsertRemotePeer: (peer) =>
    set((state) => {
      if (peer.userId === state.identity) {
        return state;
      }
      const existing = state.remotePeers[peer.userId];
      return {
        remotePeers: {
          ...state.remotePeers,
          [peer.userId]: {
            userId: peer.userId,
            displayName: peer.displayName,
            x: existing ? existing.x : peer.x,
            y: existing ? existing.y : peer.y,
            seatId: existing?.seatId ?? peer.seatId ?? null,
            joinedAt: peer.joinedAt ?? existing?.joinedAt ?? Date.now(),
            activityStatus: peer.activityStatus ?? existing?.activityStatus ?? 'working',
            lastActiveAt: peer.lastActiveAt ?? existing?.lastActiveAt ?? Date.now(),
            lastSeq: existing ? existing.lastSeq : (peer.lastSeq ?? -1),
            lastTs: existing ? existing.lastTs : (peer.lastTs ?? Date.now()),
          },
        },
      };
    }),

  replaceRemotePeers: (peers) => {
    const state = get();
    const nextPeers: Record<string, RemotePeerState> = {};
    const nextZones: Record<string, string | null> = {};
    const nextShares: Record<string, RemoteScreenShareState> = {};
    const seen = new Set<string>();

    for (const peer of peers) {
      if (peer.userId === state.identity || seen.has(peer.userId)) {
        continue;
      }
      seen.add(peer.userId);
      const existing = state.remotePeers[peer.userId];
      nextPeers[peer.userId] = {
        userId: peer.userId,
        displayName: peer.displayName,
        x: existing && existing.lastSeq >= 0 ? existing.x : peer.x,
        y: existing && existing.lastSeq >= 0 ? existing.y : peer.y,
        seatId: existing?.seatId ?? peer.seatId ?? null,
        joinedAt: peer.joinedAt ?? existing?.joinedAt ?? Date.now(),
        activityStatus: peer.activityStatus ?? existing?.activityStatus ?? 'working',
        lastActiveAt: peer.lastActiveAt ?? existing?.lastActiveAt ?? Date.now(),
        lastSeq: existing ? existing.lastSeq : (peer.lastSeq ?? -1),
        lastTs: existing ? existing.lastTs : (peer.lastTs ?? Date.now()),
      };
      if (peer.userId in state.peerZones) {
        nextZones[peer.userId] = state.peerZones[peer.userId] ?? null;
      }
      const existingShare = state.remoteScreenShares[peer.userId];
      if (existingShare) {
        nextShares[peer.userId] = existingShare;
      }
    }

    const removedIds: string[] = [];
    for (const oldId of Object.keys(state.remotePeers)) {
      if (!seen.has(oldId)) {
        removedIds.push(oldId);
      }
    }

    set({
      remotePeers: nextPeers,
      peerZones: nextZones,
      remoteScreenShares: nextShares,
    });
    return removedIds;
  },

  applyRemotePosition: (userId, x, y, seq, ts) => {
    const state = get();
    if (userId === state.identity) {
      return false;
    }

    const existing = state.remotePeers[userId];
    // WHY: Over lossy/unreliable WebRTC DataChannels, packets can arrive out of
    // order. Dropping stale sequence numbers prevents backward avatar snaps.
    if (existing && seq <= existing.lastSeq) {
      return false;
    }

    set({
      remotePeers: {
        ...state.remotePeers,
        [userId]: {
          ...(existing ?? {}),
          userId,
          displayName: existing?.displayName ?? userId,
          x,
          y,
          seatId: existing?.seatId ?? null,
          lastSeq: seq,
          lastTs: ts,
        },
      },
    });
    return true;
  },

  setPeerSeat: (userId, seatId) =>
    set((state) => {
      const existing = state.remotePeers[userId];
      if (!existing) return state;
      return {
        remotePeers: {
          ...state.remotePeers,
          [userId]: { ...existing, seatId },
        },
      };
    }),

  removeRemotePeer: (userId) =>
    set((state) => {
      const nextPeers = { ...state.remotePeers };
      delete nextPeers[userId];
      const nextZones = { ...state.peerZones };
      delete nextZones[userId];
      const nextShares = { ...state.remoteScreenShares };
      delete nextShares[userId];
      const nextCameras = { ...state.cameraTracks };
      delete nextCameras[userId];
      return {
        remotePeers: nextPeers,
        peerZones: nextZones,
        remoteScreenShares: nextShares,
        cameraTracks: nextCameras,
      };
    }),

  setAccessSnapshot: (accessSnapshot) => set({ accessSnapshot }),
  setCreatorToken: (creatorToken) => set({ creatorToken }),
  setAuditLog: (auditLog) => set({ auditLog }),
  setDynamicPrivateRooms: (dynamicPrivateRooms) => set({ dynamicPrivateRooms }),
  setActiveDynamicRoomId: (activeDynamicRoomId) => set({ activeDynamicRoomId }),
  appendDynamicChatMessage: (privateRoomId, msg) =>
    set((state) => {
      const existing = state.dynamicChatMessages[privateRoomId] ?? [];
      if (existing.some((m) => m.id === msg.id)) return state;
      return {
        dynamicChatMessages: {
          ...state.dynamicChatMessages,
          [privateRoomId]: [...existing.slice(-199), msg],
        },
      };
    }),
  setPosters: (posters) => set({ posters }),
  setPlacePosterMode: (placePosterMode) => set({ placePosterMode }),
  setActiveBillboardSlot: (activeBillboardSlot) => set({ activeBillboardSlot }),
  setBlockState: (blockedByMe, mutuallyBlocked) => set({ blockedByMe, mutuallyBlocked }),
  setReports: (reports) => set({ reports }),
  setStageModState: (stageState) =>
    set((state) => ({
      stageModStates: { ...state.stageModStates, [stageState.zoneId]: stageState },
    })),
  setMegaphoneBanner: (megaphoneBanner) => set({ megaphoneBanner }),
  setServerMutedBanner: (serverMutedBanner) => set({ serverMutedBanner }),
  setRolesModalOpen: (rolesModalOpen) => set({ rolesModalOpen }),
  setModQueueOpen: (modQueueOpen) => set({ modQueueOpen }),
  setReportModalTarget: (reportModalTarget) => set({ reportModalTarget }),
  setContextMenuTarget: (contextMenuTarget) => set({ contextMenuTarget }),
  markChatMessageDeleted: (messageId) =>
    set((state) => ({
      chatMessages: state.chatMessages.map((m) =>
        m.id === messageId ? { ...m, body: 'Message removed by moderator', deletedByMod: true } : m,
      ),
    })),

  resetSession: () =>
    set({
      connectionStatus: 'idle',
      isMuted: false,
      listenOnly: false,
      audioBlocked: false,
      isDemoMode: false,
      error: null,
      seatedSeatId: null,
      localActivityStatus: 'working',
      localActivityManual: false,
      privateRooms: {},
      privateRoomNotice: null,
      activePasscodeZoneId: null,
      isScreenSharing: false,
      screenShareNotice: null,
      remoteScreenShares: {},
      activeVideoZoneId: null,
      videoCallMinimized: false,
      isDeafened: false,
      isCameraEnabled: false,
      cameraDenied: false,
      activeSpeakers: [],
      cameraTracks: {},
      peerZones: {},
      chatMessages: [],
      chatError: null,
      unreadCounts: { ...EMPTY_CHANNEL_COUNTS },
      mentionCounts: { ...EMPTY_CHANNEL_COUNTS },
      unreadMessageIds: {},
      accessSnapshot: null,
      creatorToken: null,
      auditLog: [],
      dynamicPrivateRooms: [],
      activeDynamicRoomId: null,
      dynamicChatMessages: {},
      posters: [],
      placePosterMode: false,
      activeBillboardSlot: null,
      blockedByMe: [],
      mutuallyBlocked: [],
      reports: [],
      stageModStates: {},
      megaphoneBanner: null,
      serverMutedBanner: null,
      rolesModalOpen: false,
      modQueueOpen: false,
      reportModalTarget: null,
      contextMenuTarget: null,
      remotePeers: {},
    }),
}));
