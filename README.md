# Collab Office — 2D Spatial Audio Collaboration Platform

> Project for the WFH colleagues, place for them to meet and engage in a simulated office environment.

Real-time virtual office powered by **PixiJS v8**, **Web Audio HRTF spatialization**, **LiveKit WebRTC**, **Socket.IO**, and **React 19**. Walk across a Tiled office floorplan with smooth AABB wall-sliding collisions, talk with directional 3D audio and wall-occlusion muffling, step into sound-isolated private booths, share screens via proximity-scoped PiP, and chat securely through server-enforced proximity filtering.

Includes a **one-click offline Solo Demo** that runs 100% client-side with synthesized AI bots routed through the real `PannerNode` + `BiquadFilterNode` DSP graph — no Docker or backend required.

```mermaid
flowchart LR
  Web["apps/web (React 19 + PixiJS v8 + Web Audio)"]
  Shared["packages/shared (Zod 4 schemas & types)"]
  Server["apps/server (Fastify 5 + Socket.IO 4.8)"]
  LiveKit["LiveKit SFU (Docker 7880/7881/7882)"]

  Web -- "POST /api/token (1h JWT)" --> Server
  Web -- "Socket.IO (presence, chat, reaper)" --> Server
  Web -- "WebRTC audio, screen, 20Hz lossy DataChannel" --> LiveKit
  Server -. "Mints AccessToken" .-> LiveKit
  Web --> Shared
  Server --> Shared
```

---

## Pinned Tech Stack

| Layer | Technology / Version |
| --- | --- |
| Runtime & Monorepo | Node.js `26.15.0` (`.nvmrc`; builds locally on `>=24.18.0`), `pnpm@9.15.9`, `turbo@^2.5.0` |
| Language | TypeScript `^5.8.0` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) |
| Shared Validation | `zod@^4.0.0` (dual ESM + CJS exports in `@collab/shared`) |
| Frontend | `react@^19.0.0`, `vite@^6.0.0`, `pixi.js@8.23.0`, `zustand@^5.0.0` |
| Styling & Motion | `tailwindcss@^4.3.0`, `@tailwindcss/vite@^4.3.0`, `motion@^12.0.0` |
| Realtime Media | `livekit-client@2.26.3`, `livekit-server-sdk@2.20.2`, `@livekit/rtc-node@^1.2.4` |
| Backend | `fastify@^5.0.0`, `@fastify/cors`, `fastify-type-provider-zod`, `socket.io@^4.8.0` |
| Testing & CI | `vitest@^4.1.0`, `@playwright/test@^1.50.0`, GitHub Actions, Docker `node:26.15.0-alpine` |

---

## Quick Start

### Option A — One-Click Offline Solo Demo (Zero Backend)

```powershell
pnpm install
pnpm --filter @collab/web dev
```

Open `http://localhost:5173` and click **"Try Solo Demo (with AI Bots)"**. Walk toward **Marcus (AI)** behind the south divider wall to hear `BiquadFilterNode` muffling (`20 kHz -> 600 Hz`), or step into **Focus Booth A** to isolate **Sora (AI)** from the open office.

### Option B — Full Multi-Peer Stack (Docker LiveKit + Fastify)

```powershell
# 1. Start local LiveKit SFU (7880 signaling, 7881 ICE/TCP, 7882/udp RTP)
docker compose up -d

# 2. Configure server env from example
Copy-Item .env.example .env

# 3. Build shared types and start server + web in separate terminals
pnpm build
# Load .env variables into your shell before starting @collab/server
node apps/server/dist/index.js
pnpm --filter @collab/web dev
```

Open two browser tabs to `http://localhost:5173`, join the same room, and test live spatial voice, wall occlusion, screen sharing, and proximity chat.

---

## Workspace Commands

| Command | Description |
| --- | --- |
| `pnpm build` | Builds `@collab/shared` (ESM+CJS), `@collab/server`, and `@collab/web` |
| `pnpm typecheck` | Runs strict `tsc --noEmit` across all packages |
| `pnpm lint` | Runs strict TypeScript lint gate across all packages |
| `pnpm test` | Runs Vitest 4.1 unit tests (physics, audio, a11y, solo demo) |
| `pnpm test:e2e` | Runs Playwright Chromium tests (set `E2E_LIVEKIT=1` for live SFU specs) |
| `pnpm stress:bots` | Runs headless 20-peer bot load generator (`--room`, `--count`, `--hz`, `--mode`) |

```powershell
# Run 20 simulated moving bots at 20Hz against local server + LiveKit
node scripts/load-test-bots.ts --room demo --count 20 --hz 20 --mode auto
```

---

## Git Milestone Checkout Guide

| Tag | Branch | What's Included |
| --- | --- | --- |
| `v0.1.0-canvas-audio-mvp` | `milestone/v0.1-canvas-mvp` | Monorepo scaffold, PixiJS v8 delta-time movement, Fastify LiveKit tokens, 20Hz DataChannel sync & live audio |
| `v0.2.0-spatial-audio-physics` | `milestone/v0.2-spatial-physics` | 3D HRTF `PannerNode`, Tiled JSON collisions & private zones, 2D raycast occlusion, sprites & VAD rings, screen share & server proximity chat |
| `v1.0.0-production-release` | `milestone/v1.0-production` | Glassmorphic HUD & `@theme` bridge, pre-join lobby, autoplay/ICE/ghost resilience, 2-tile culling & telemetry HUD, Vitest/Playwright/Docker/CI |
| `v1.1.0-hardened-demo` | `milestone/v1.1-hardened-demo` | 20-bot load test runner, edge E2E scenarios, Safari/Firefox Web Audio fallbacks & WAI-ARIA focus trap, offline Solo Demo & docs |

```powershell
# Inspect any milestone snapshot in detached HEAD mode
git checkout v0.1.0-canvas-audio-mvp
git checkout v0.2.0-spatial-audio-physics
git checkout v1.0.0-production-release
git checkout v1.1.0-hardened-demo

# Return to latest hardened demo branch
git checkout milestone/v1.1-hardened-demo
```

---

## Customization Guides

### 1. Theme Colors (`apps/web/src/config/colors.config.ts`)

`themeBridge.ts` binds `COLORS` directly to Tailwind CSS v4 `@theme` custom properties before React mounts and feeds `resolveThemeColor()` into PixiJS. Edit one file to re-theme both HUD and canvas:

```ts
// apps/web/src/config/colors.config.ts
export const COLORS = {
  canvasBg: {
    hex: '#0B1120', // Update both canvas clear color and bg-canvas-bg utilities
    cssVar: '--color-canvas-bg',
    cssRef: 'var(--color-canvas-bg)',
  },
  avatarLocal: {
    hex: '#22D3EE', // Updates local sprite tint, minimap dot, and primary buttons
    cssVar: '--color-avatar-local',
    cssRef: 'var(--color-avatar-local)',
  },
  // ...avatarRemote, wallFill, zoneHighlight
} as const;
```

### 2. Physics & Spatial Audio (`apps/web/src/config/physics.config.ts`)

All simulation speeds, network tick rates, and HRTF attenuation radii live in one typed module:

```ts
// apps/web/src/config/physics.config.ts
export const PHYSICS_CONFIG = {
  avatarRadius: 16,   // pixels — collision half-extent & render radius
  movementSpeed: 180, // pixels per second
  tickRateHz: 20,     // Hz — DataChannel position broadcast rate
  maxDistance: 640,   // pixels — full silence cutoff & chat/PiP radius
  refDistance: 96,    // pixels — nominal full-volume distance
  rolloffFactor: 1.5, // dimensionless — inverse-distance attenuation steepness
} as const;
```

### 3. Sprites, Tilemaps & SFX (`apps/web/src/config/assets.manifest.ts`)

Swap any art or floorplan asset strictly by updating its manifest path (no engine code edits required):

```ts
// apps/web/src/config/assets.manifest.ts
export const TILEMAP_ASSETS = {
  officeFloor: {
    path: '/assets/maps/office-floorplan.json', // Tiled JSON v1.10+ map export
    description: 'Primary collaborative office floorplan (Tiled JSON v1.10+)',
  },
} as const;
```

If any sprite fails to load at runtime, `AvatarSprite.ts` automatically falls back to a procedural PixiJS `Graphics` circle tinted with the active theme token.

---

## Further Reading

See [ARCHITECTURE.md](./ARCHITECTURE.md) for full system diagrams, DSP pipeline math, reconnection state machines, and security invariants.
