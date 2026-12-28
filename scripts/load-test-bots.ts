/**
 * @fileoverview Headless multi-peer load generator spawning simulated moving
 * avatars over Socket.IO and LiveKit DataChannels (`@livekit/rtc-node`) to
 * stress-test server broadcasts and 60fps browser client rendering.
 *
 * Why `@livekit/rtc-node`:
 * Plain Node.js lacks browser `RTCPeerConnection`, `RTCDataChannel`, and
 * `MediaStream` APIs, so the browser `livekit-client` SDK cannot establish
 * WebRTC sessions from a CLI script. `@livekit/rtc-node` binds LiveKit's
 * native Rust/libwebrtc stack so headless Node bots publish genuine lossy
 * DataChannel packets indistinguishable from real browser peers.
 *
 * CLI flags:
 *   --room <name>         Target room ID (default: "stress-lobby")
 *   --count <n>           Number of simulated bots (default: 20)
 *   --hz <rate>           Position broadcast rate in Hz (default: 20)
 *   --server <url>        Backend server base URL (default: "http://localhost:3001")
 *   --duration-ms <ms>    Optional auto-stop duration in ms (0 = run until signal)
 *   --mode <auto|socket|livekit>
 *                         Transport mode (default: "auto": uses both LiveKit + Socket.IO,
 *                         falling back to Socket.IO-only when SFU is unavailable)
 *
 * Signal cleanup:
 * Traps `SIGINT` and `SIGTERM` to halt every broadcast timer, emit `room:leave`,
 * disconnect all Socket.IO clients, and cleanly close every `@livekit/rtc-node`
 * `Room` via `Promise.allSettled()` so zero ghost avatars linger on the server.
 *
 * Example:
 *   node scripts/load-test-bots.ts --room demo --count 20 --hz 20
 *
 * @see Step 4.1 — 20-peer bot load runner and edge-case acceptance scenarios
 */

import { Room } from '@livekit/rtc-node';
import { io, type Socket } from 'socket.io-client';

type BotMode = 'auto' | 'socket' | 'livekit';

interface CliConfig {
  readonly room: string;
  readonly count: number;
  readonly hz: number;
  readonly server: string;
  readonly durationMs: number;
  readonly mode: BotMode;
}

interface BotInstance {
  readonly userId: string;
  readonly displayName: string;
  readonly socket: Socket;
  livekitRoom: Room | null;
  angle: number;
  readonly orbitCenterX: number;
  readonly orbitCenterY: number;
  readonly orbitRadius: number;
  readonly angularSpeed: number;
  seq: number;
}

interface TokenResponse {
  readonly token: string;
  readonly livekitUrl: string;
}

const TEXT_ENCODER = new TextEncoder();

function readFlag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  return args[index + 1];
}

function parsePositiveInt(raw: string | undefined, fallback: number, label: string): number {
  if (raw === undefined) {
    return fallback;
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Flag ${label} must be a positive integer (received "${raw}").`);
  }
  return value;
}

function parseCliConfig(argv: readonly string[]): CliConfig {
  const room = (readFlag(argv, '--room') ?? 'stress-lobby').trim();
  const count = parsePositiveInt(readFlag(argv, '--count'), 20, '--count');
  const hz = parsePositiveInt(readFlag(argv, '--hz'), 20, '--hz');
  const server = (readFlag(argv, '--server') ?? 'http://localhost:3001').replace(/\/+$/, '');
  const durationRaw = readFlag(argv, '--duration-ms');
  const durationMs =
    durationRaw !== undefined ? Math.max(0, Number.parseInt(durationRaw, 10) || 0) : 0;
  const modeRaw = (readFlag(argv, '--mode') ?? 'auto') as BotMode;
  if (modeRaw !== 'auto' && modeRaw !== 'socket' && modeRaw !== 'livekit') {
    throw new Error(`Flag --mode must be one of auto|socket|livekit (received "${modeRaw}").`);
  }

  return { room, count, hz, server, durationMs, mode: modeRaw };
}

async function fetchBotToken(
  serverUrl: string,
  roomName: string,
  identity: string,
  displayName: string,
): Promise<TokenResponse> {
  const response = await fetch(`${serverUrl}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomName, identity, displayName }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Token request failed for ${identity} (${response.status}): ${body}`);
  }

  return (await response.json()) as TokenResponse;
}

async function connectSocket(
  serverUrl: string,
  roomId: string,
  userId: string,
  displayName: string,
  x: number,
  y: number,
): Promise<Socket> {
  const socket = io(serverUrl, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    timeout: 10_000,
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Socket connection timeout for ${userId}`));
    }, 10_000);

    socket.once('connect', () => {
      clearTimeout(timer);
      socket.emit('room:join', {
        roomId,
        userId,
        displayName,
        transform: { position: { x, y } },
      });
      resolve();
    });

    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  return socket;
}

async function spawnBot(config: CliConfig, index: number): Promise<BotInstance> {
  const userId = `bot-${String(index + 1).padStart(2, '0')}`;
  const displayName = `Bot ${index + 1}`;
  // Distribute bots safely inside the open office region away from outer walls.
  const orbitCenterX = 480 + (index % 5) * 110;
  const orbitCenterY = 200 + Math.floor(index / 5) * 110;
  const orbitRadius = 40 + (index % 3) * 18;
  const angle = (index / config.count) * Math.PI * 2;
  const angularSpeed = (index % 2 === 0 ? 1 : -1) * (0.9 + (index % 4) * 0.25);

  const initX = Math.round((orbitCenterX + Math.cos(angle) * orbitRadius) * 100) / 100;
  const initY = Math.round((orbitCenterY + Math.sin(angle) * orbitRadius) * 100) / 100;

  const socket = await connectSocket(config.server, config.room, userId, displayName, initX, initY);
  let livekitRoom: Room | null = null;

  if (config.mode !== 'socket') {
    try {
      const tokenData = await fetchBotToken(config.server, config.room, userId, displayName);
      const room = new Room();
      await room.connect(tokenData.livekitUrl, tokenData.token);
      livekitRoom = room;
    } catch (error) {
      if (config.mode === 'livekit') {
        socket.disconnect();
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (index === 0) {
        console.warn(`[bots] LiveKit unavailable (${message}); falling back to Socket.IO-only mode.`);
      }
    }
  }

  return {
    userId,
    displayName,
    socket,
    livekitRoom,
    angle,
    orbitCenterX,
    orbitCenterY,
    orbitRadius,
    angularSpeed,
    seq: 0,
  };
}

async function main(): Promise<void> {
  const config = parseCliConfig(process.argv.slice(2));
  const intervalMs = Math.max(10, Math.round(1000 / config.hz));
  const bots: BotInstance[] = [];
  let shuttingDown = false;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let statsTimer: ReturnType<typeof setInterval> | null = null;
  let durationTimer: ReturnType<typeof setTimeout> | null = null;

  let socketPacketsSent = 0;
  let livekitPacketsSent = 0;
  let publishErrors = 0;
  const startedAtMs = Date.now();

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    console.log(`\n[bots] Received ${signal} — disconnecting ${bots.length} bots...`);

    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (statsTimer !== null) {
      clearInterval(statsTimer);
      statsTimer = null;
    }
    if (durationTimer !== null) {
      clearTimeout(durationTimer);
      durationTimer = null;
    }

    await Promise.allSettled(
      bots.map(async (bot) => {
        if (bot.socket.connected) {
          bot.socket.emit('room:leave', { roomId: config.room, userId: bot.userId });
        }
        bot.socket.removeAllListeners();
        bot.socket.disconnect();
        if (bot.livekitRoom) {
          await bot.livekitRoom.disconnect();
          bot.livekitRoom = null;
        }
      }),
    );

    const elapsedSec = Math.max(0.001, (Date.now() - startedAtMs) / 1000);
    console.log(
      `[bots] Shutdown complete. socketPackets=${socketPacketsSent}, livekitPackets=${livekitPacketsSent}, errors=${publishErrors}, avgHz=${(socketPacketsSent / Math.max(1, bots.length) / elapsedSec).toFixed(1)}`,
    );
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  console.log(
    `[bots] Spawning ${config.count} bots in room "${config.room}" at ${config.hz}Hz (mode=${config.mode}, server=${config.server})`,
  );

  for (let i = 0; i < config.count; i += 1) {
    const bot = await spawnBot(config, i);
    bots.push(bot);
  }

  const livekitConnectedCount = bots.filter((bot) => bot.livekitRoom !== null).length;
  console.log(
    `[bots] Ready: ${bots.length} Socket.IO bots, ${livekitConnectedCount} LiveKit WebRTC bots connected.`,
  );

  const dtSeconds = intervalMs / 1000;
  tickTimer = setInterval(() => {
    const ts = Date.now();
    for (const bot of bots) {
      bot.angle += bot.angularSpeed * dtSeconds;
      bot.seq += 1;

      const x = Math.round((bot.orbitCenterX + Math.cos(bot.angle) * bot.orbitRadius) * 100) / 100;
      const y = Math.round((bot.orbitCenterY + Math.sin(bot.angle) * bot.orbitRadius) * 100) / 100;

      if (bot.socket.connected) {
        bot.socket.emit('room:event', {
          type: 'room:move',
          roomId: config.room,
          userId: bot.userId,
          transform: { position: { x, y } },
          sequence: bot.seq,
          timestamp: ts,
        });
        socketPacketsSent += 1;
      }

      const participant = bot.livekitRoom?.localParticipant;
      if (participant) {
        const bytes = TEXT_ENCODER.encode(JSON.stringify({ x, y, seq: bot.seq, ts }));
        void participant
          .publishData(bytes, { reliable: false })
          .then(() => {
            livekitPacketsSent += 1;
          })
          .catch(() => {
            publishErrors += 1;
          });
      }
    }
  }, intervalMs);

  let lastReportSocketPackets = 0;
  let lastReportLivekitPackets = 0;
  statsTimer = setInterval(() => {
    const socketRate = socketPacketsSent - lastReportSocketPackets;
    const lkRate = livekitPacketsSent - lastReportLivekitPackets;
    lastReportSocketPackets = socketPacketsSent;
    lastReportLivekitPackets = livekitPacketsSent;
    console.log(
      `[bots] active=${bots.length} socketRate=${socketRate}/s livekitRate=${lkRate}/s errors=${publishErrors}`,
    );
  }, 1000);

  if (config.durationMs > 0) {
    durationTimer = setTimeout(() => {
      void shutdown('DURATION_COMPLETE');
    }, config.durationMs);
  }
}

main().catch((error: unknown) => {
  console.error('[bots] Fatal error:', error);
  process.exit(1);
});
