# Architecture Guide — Collab Office

This document explains the module boundaries, real-time DSP pipeline, spatial physics algorithms, resilience state machines, and security invariants behind **Collab Office** (`v1.1.0-hardened-demo`).

---

## 1. System Architecture

```mermaid
flowchart TB
  subgraph Client["apps/web (Browser — React 19 + PixiJS v8)"]
    Theme["themeBridge.ts + colors.config.ts"]
    UI["LobbyScreen / BasicHud / MiniMap / Chat / PiP / Telemetry / EmojiBurst"]
    Store["Zustand 5 (useRoomStore.ts)"]
    Canvas["StageManager + AvatarSprite + InputController"]
    Physics["TiledMapParser + CollisionSystem + ZoneManager + RaycastOcclusion"]
    Audio["SpatialAudioEngine + PeerAudioGraph + VadMeter"]
    Demo["SoloDemoController (offline AI bots)"]
    Net["LiveKitManager + SocketClient + StatsCollector"]
  end

  subgraph Shared["packages/shared (@collab/shared)"]
    Zod["Zod 4 Schemas & Types (ESM + CJS)"]
  end

  subgraph Server["apps/server (Fastify 5 + Socket.IO 4.8)"]
    Env["config/env.ts (fail-fast Zod validation)"]
    Token["routes/token.route.ts (POST /api/token)"]
    RoomSock["sockets/room.socket.ts (dedup + heartbeat reaper)"]
    ChatSock["sockets/chat.socket.ts (server-enforced proximity)"]
  end

  SFU["LiveKit SFU (7880/tcp, 7881/tcp, 7882/udp)"]

  Theme --> UI
  Theme --> Canvas
  UI --> Store
  Canvas --> Physics
  Canvas --> Audio
  Demo --> Audio
  Demo --> Physics
  Net --> Store
  Net --> Audio
  Net -- "REST JWT" --> Token
  Net -- "WebSocket" --> RoomSock
  RoomSock --> ChatSock
  Net -- "WebRTC Audio/Video/DataChannel" --> SFU
  Token -. "Signs 1h JWT" .-> SFU
  Client --> Zod
  Server --> Zod
```

---

## 2. Web Audio 3D Spatialization & Occlusion Pipeline

Each remote LiveKit `MediaStreamTrack` (and each offline Solo Demo bot) runs through a dedicated per-peer DSP chain:

```mermaid
flowchart LR
  Track["Remote MediaStreamTrack"]
  MutedEl["Hidden muted audio element (Chromium decode workaround)"]
  Source["MediaStreamAudioSourceNode"]
  VAD["VadMeter (AnalyserNode side-tap)"]
  Filter["BiquadFilterNode (lowpass: 20kHz clear / 600Hz occluded)"]
  Panner["PannerNode (HRTF, inverse, XZ plane)"]
  Gain["GainNode (zone * cutoff * occlusion * master)"]
  Dest["AudioContext.destination"]

  Track --> MutedEl
  Track --> Source
  Source --> VAD
  Source --> Filter
  Filter --> Panner
  Panner --> Gain
  Gain --> Dest
```

Key design invariants:
- **Chromium WebRTC decode workaround** (`PeerAudioGraph.ts`): Remote WebRTC `MediaStream` tracks passed straight into `createMediaStreamSource()` remain silent in Chromium unless also attached to a playing `<audio>` element. Attaching to a hidden `muted = true` element unlocks RTP decoding without outputting duplicate unspatialized sound.
- **2D -> 3D XZ mapping**: Canvas `(x, y)` maps to Web Audio `(x, 0, y)` with listener orientation `forward = (0, 0, -1)` and `up = (0, 1, 0)`. By the right-hand rule (`forward × up = (+1, 0, 0)`), canvas `+X` maps cleanly to the right ear and `-X` to the left ear.
- **Click-free automation**: All position, gain, and lowpass cutoff updates use `AudioParam.setTargetAtTime()` (never `exponentialRampToValueAtTime` to `0 Hz`, preventing `NaN` or step clicks).
- **Pre-allocated VAD buffers** (`VadMeter.ts`): Fixed `Uint8Array<ArrayBuffer>` time-domain and FFT buffers are allocated once per peer and reused every tick to eliminate GC churn at 60fps+.
- **Cross-browser compatibility** (`SpatialAudioEngine.ts`, `PeerAudioGraph.ts`):
  - `webkitAudioContext` constructor fallback for legacy Safari/iOS WebKit.
  - Feature-detected `AudioParam` axes (`positionX/Y/Z`, `forwardX..upZ`) with fallback to legacy `setPosition()` / `setOrientation()`.
  - `try/catch` fallback from `'HRTF'` to `'equalpower'` for restricted WebKit builds.
  - iOS Safari `'interrupted'` state tracking alongside `'suspended'`, recovered via `AudioResumeBanner`.

---

## 3. Spatial Physics & Rendering Math

- **Tiled JSON v1.10+ Origin Offset** (`TiledMapParser.ts`): Tiled exports polygon vertices relative to the object's anchor `(obj.x, obj.y)`. The parser translates every vertex into world space (`obj.x + vertex.x`, `obj.y + vertex.y`).
- **Split-Axis AABB Wall Sliding** (`CollisionSystem.ts`): Movement resolves `X` independently first (snapping flush against any blocking vertical wall), then resolves `Y` using the already-resolved `nextX`. Walking diagonally into walls smoothly slides along the unblocked axis without corner tunneling.
- **Ray-Casting Point-in-Polygon** (`ZoneManager.ts`): Casts a horizontal `+X` ray from `(px, py)` using half-open edge straddling `(vi.y > py) !== (vj.y > py)` and checks `px < vi.x + ((py - vi.y) * (vj.x - vi.x)) / (vj.y - vi.y)`. Paired with `8 px` spatial hysteresis and `180 ms` exit debounce to prevent edge flicker.
- **2D Liang-Barsky / Slab Occlusion** (`RaycastOcclusion.ts`): Tests parametric segment overlap `[tMin, tMax]` against X and Y wall slabs with parallel-ray and zero-length segment guards. Raycasts are skipped completely for peers beyond `maxDistance` or in different private zones.
- **Frame-Rate-Independent Damping** (`AvatarSprite.ts`): Interpolates 20Hz remote packets using `alpha = 1 - Math.exp(-lambda * dt)` (`lambda = 14 s⁻¹`) so motion decays identically at 30/60/120Hz, and snaps immediately when delta distance `> 250 px` (tab-sleep return).
- **2-Tile Padded Viewport Culling** (`StageManager.ts`): Marks off-screen walls/zones/labels and remote sprites `renderable = false` beyond a 2-tile (`64 px`) margin while keeping `SpatialAudioEngine` active for culled avatars still within `maxDistance`.

---

## 4. Reconnection & Ghost-Avatar Cleanup Sequence

```mermaid
sequenceDiagram
  participant Client as Web Client (LiveKit + Socket.IO)
  participant Server as Fastify + Socket.IO Server
  participant SFU as LiveKit SFU

  Client->>SFU: Reconnecting (Wi-Fi blip / wake from sleep)
  Client->>Client: HUD displays Reconnecting pill (stage stays alive)
  SFU-->>Client: Reconnected (ICE restart succeeded)
  Client->>Client: replaceRemotePeers() from LiveKit roster (purge ghosts)
  Client->>SFU: Force immediate (x, y, seq, ts) DataChannel packet
  Client->>Server: room:join / room:sync (dedup old socket via userToSocket map)
  Server-->>Client: Authoritative room:snapshot (no duplicates, no false leave)

  Note over Server: Force-killed tab skips pagehide/beforeunload
  Server->>Server: Heartbeat reaper detects lastSeenAt < now - staleTimeoutMs
  Server-->>Client: Broadcasts room:leave to surviving peers
```

---

## 5. Security & Accessibility Invariants

1. **No secret leakage**: `LIVEKIT_API_SECRET` is validated strictly at startup in `apps/server/src/config/env.ts` and never serialized in HTTP responses or logs.
2. **Least-privilege LiveKit JWTs**: `POST /api/token` mints 1-hour (`3600 s`) tokens scoped solely to `roomJoin`, `room`, `canPublish`, `canSubscribe`, and `canPublishData` — no admin/recording scopes.
3. **Strict CORS & identifier allowlisting**: Wildcard (`*`) CORS origins are rejected at startup; `roomName` and `identity` must match `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/`.
4. **Server-enforced proximity chat**: `chat.socket.ts` derives `senderId`, `roomId`, coordinates, and private zone authoritatively on the server, strips control characters/`<`/`>`, applies a sliding-window rate limit (`5` msgs / `3000 ms`), and never emits private-zone messages to out-of-range or different-zone sockets.
5. **WAI-ARIA 1.2 & focus isolation**: `FocusTrapModal.tsx` traps `Tab`/`Shift+Tab`, supports `Escape`-to-close, and restores prior focus. `InputController.ts` ignores all keys inside inputs/modals and blocks `Tab`/`Space`/`Enter`/`Arrow*` on HUD toolbars/buttons so keyboard navigation never moves the canvas avatar.
6. **Reduced motion**: `<MotionConfig reducedMotion="user">` and `useReducedMotion()` honor OS accessibility preferences across lobby transitions and emoji bursts.

---

## 6. Extending the Platform

```ts
// Adding a new private zone in apps/web/public/assets/maps/office-floorplan.json
// Remember: Tiled polygon vertices are relative to the object's (x, y) origin.
{
  "name": "quiet_pod",
  "x": 400, // World-space anchor X (pixels)
  "y": 100, // World-space anchor Y (pixels)
  "polygon": [
    { "x": 0, "y": 0 },     // Resolves to (400, 100)
    { "x": 160, "y": 0 },   // Resolves to (560, 100)
    { "x": 160, "y": 140 }, // Resolves to (560, 240)
    { "x": 0, "y": 140 }    // Resolves to (400, 240)
  ],
  "properties": [{ "name": "label", "type": "string", "value": "Quiet Pod" }]
}
```

Both the client `ZoneManager` and server `chat.socket.ts` automatically read `private_zones` from `office-floorplan.json` — one map update keeps audio isolation, minimap rendering, and server-enforced chat perfectly synchronized.
