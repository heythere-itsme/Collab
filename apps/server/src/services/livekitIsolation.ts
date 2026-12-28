/**
 * @fileoverview Server-side LiveKit SFU media-enforcement service using
 * `livekit-server-sdk@2.20.2` (`RoomServiceClient.updateSubscriptions()`,
 * `mutePublishedTrack()`, `updateParticipant()`, and `removeParticipant()`).
 * Enforces strict private-room isolation (F1.2 / R1.2), bidirectional mutual
 * mute/block isolation (R1.5), server mute (R1.4), and kick/ban disconnects (R1.4).
 * @module @collab/server/services/livekitIsolation
 * @see F1.2 — Invite-only private rooms with strict access & acoustic isolation
 * @see R1.2 — Dynamic isolated private chat & audio rooms
 * @see R1.4 — Kick, ban & server mute enforcement
 * @see R1.5 — Bidirectional mutual mute/block isolation
 */

import { RoomServiceClient } from 'livekit-server-sdk';

/** Minimal participant view used to compute SFU subscription isolation matrices. */
export interface IsolationParticipant {
  readonly identity: string;
  readonly privateZoneId: string | null;
  readonly isAuthorizedInZone: boolean;
  readonly publishedTrackSids: readonly string[];
}

/** Single SFU subscription grant/revoke instruction. */
export interface SubscriptionUpdate {
  readonly subscriberIdentity: string;
  readonly trackSids: readonly string[];
  readonly subscribe: boolean;
}

/**
 * Pure policy function computing which remote track SIDs each subscriber should
 * subscribe or unsubscribe from, enforcing BOTH private-room boundaries AND
 * bidirectional mutual block pairs (`areMutuallyBlocked`).
 *
 * WHY (F1.2 / R1.2 / R1.5): Client-side muting (`GainNode = 0`) still transmits
 * RTP packets over WebRTC where modified clients or DevTools can inspect them.
 * Revoking subscriptions at the LiveKit SFU drops packets before leaving the SFU.
 */
export function computeSubscriptionUpdates(
  participants: readonly IsolationParticipant[],
  areMutuallyBlocked?: (userA: string, userB: string) => boolean,
): readonly SubscriptionUpdate[] {
  const updates: SubscriptionUpdate[] = [];

  for (const subscriber of participants) {
    const allowTracks: string[] = [];
    const denyTracks: string[] = [];

    for (const publisher of participants) {
      if (publisher.identity === subscriber.identity || publisher.publishedTrackSids.length === 0) {
        continue;
      }

      if (areMutuallyBlocked?.(subscriber.identity, publisher.identity)) {
        denyTracks.push(...publisher.publishedTrackSids);
        continue;
      }

      const publisherLockedPrivate = publisher.privateZoneId !== null;
      const subscriberLockedPrivate = subscriber.privateZoneId !== null;

      let canReceive = true;
      if (publisherLockedPrivate || subscriberLockedPrivate) {
        canReceive =
          publisher.privateZoneId === subscriber.privateZoneId &&
          subscriber.isAuthorizedInZone &&
          publisher.isAuthorizedInZone;
      }

      if (canReceive) {
        allowTracks.push(...publisher.publishedTrackSids);
      } else {
        denyTracks.push(...publisher.publishedTrackSids);
      }
    }

    if (denyTracks.length > 0) {
      updates.push({
        subscriberIdentity: subscriber.identity,
        trackSids: denyTracks,
        subscribe: false,
      });
    }
    if (allowTracks.length > 0) {
      updates.push({
        subscriberIdentity: subscriber.identity,
        trackSids: allowTracks,
        subscribe: true,
      });
    }
  }

  return updates;
}

function toHttpLiveKitUrl(rawUrl: string): string {
  if (rawUrl.startsWith('ws://')) {
    return `http://${rawUrl.slice('ws://'.length)}`;
  }
  if (rawUrl.startsWith('wss://')) {
    return `https://${rawUrl.slice('wss://'.length)}`;
  }
  return rawUrl;
}

export class LiveKitIsolationService {
  private readonly client: RoomServiceClient | null;

  constructor(livekitUrl?: string, apiKey?: string, apiSecret?: string) {
    if (livekitUrl && apiKey && apiSecret) {
      this.client = new RoomServiceClient(toHttpLiveKitUrl(livekitUrl), apiKey, apiSecret);
    } else {
      this.client = null;
    }
  }

  /**
   * Reconciles LiveKit SFU track subscriptions for a room based on private-room
   * membership/authorization AND bidirectional mutual block pairs.
   */
  async syncRoomIsolation(
    roomName: string,
    getUserZoneAndAuth: (userId: string) => { privateZoneId: string | null; authorized: boolean },
    areMutuallyBlocked?: (userA: string, userB: string) => boolean,
  ): Promise<void> {
    if (!this.client) return;

    try {
      const liveParticipants = await this.client.listParticipants(roomName);
      if (liveParticipants.length < 2) return;

      const mapped: IsolationParticipant[] = liveParticipants.map((p) => {
        const info = getUserZoneAndAuth(p.identity);
        return {
          identity: p.identity,
          privateZoneId: info.privateZoneId,
          isAuthorizedInZone: info.authorized,
          publishedTrackSids: p.tracks.map((t) => t.sid),
        };
      });

      const updates = computeSubscriptionUpdates(mapped, areMutuallyBlocked);
      await Promise.allSettled(
        updates.map((u) =>
          this.client!.updateSubscriptions(
            roomName,
            u.subscriberIdentity,
            [...u.trackSids],
            u.subscribe,
          ),
        ),
      );
    } catch {
      // SFU may be offline during Socket.IO-only local dev or tests.
    }
  }

  /**
   * Immediately kicks/removes a participant from the LiveKit SFU room (R1.4).
   */
  async removeParticipant(roomName: string, identity: string): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.removeParticipant(roomName, identity);
    } catch {
      // Participant may already be disconnected or SFU offline.
    }
  }

  /**
   * Server-mutes or unmutes all published audio tracks of `identity` and updates
   * their `canPublish` SFU grant so client bypasses cannot publish audio (R1.4).
   */
  async setParticipantServerMuted(
    roomName: string,
    identity: string,
    muted: boolean,
  ): Promise<void> {
    if (!this.client) return;
    try {
      const participants = await this.client.listParticipants(roomName);
      const target = participants.find((p) => p.identity === identity);
      if (target && muted) {
        await Promise.allSettled(
          target.tracks.map((t) =>
            this.client!.mutePublishedTrack(roomName, identity, t.sid, true),
          ),
        );
      }
      await this.client.updateParticipant(roomName, identity, {
        permission: {
          canPublish: !muted,
          canSubscribe: true,
          canPublishData: true,
        },
      });
    } catch {
      // Graceful no-op if SFU is offline.
    }
  }
}
