// Offline-First Reading Repository (SL-10, SL-11, SL-50, SL-51, architecture.md §10).
//
// Governed by: "Progress writes never block on the network."
// Optimistic local write to SQLite -> UI updates immediately -> queued for sync.

import type { OfflineDatabase } from './db';
import type { WantToReadOutcome } from '../lib/homeFeed';
import { MutationQueue, type MutationHandler } from './queue';
import type { LocalRead, LocalProgressEvent } from './schema';
import type { Read, ReadStatus } from '@/lib/api';
import { localDate, startsNewAttempt, type AttemptStatus } from '@/lib/readingRules';

function randomUUID(): string {
  if (typeof crypto !== 'undefined' && crypto?.randomUUID) {
    try {
      return crypto.randomUUID();
    } catch {
      // Fallback
    }
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// One user's view of the local store: reads are filtered to that user and
// every queued write is theirs (audit 07, A-07-002).
/** Finishing or stopping a read this phone does not have (LA-04 D5). */
export class ReadNotFoundError extends Error {
  constructor(readId: string) {
    super(`No read ${readId} on this phone`);
    this.name = 'ReadNotFoundError';
  }
}

export class OfflineRepository {
  private queue: MutationQueue;

  constructor(private db: OfflineDatabase, private userId: string, handler?: MutationHandler) {
    this.queue = new MutationQueue(db, userId, handler || {
      addProgress: async (readId, page, percent, minutes, clientEventId, note, audioSeconds) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { api } = require('@/lib/api');
        return api.client.addProgress(readId, {
          client_event_id: clientEventId,
          page,
          percent,
          minutes,
          note,
          audio_seconds: audioSeconds,
        });
      },
      upsertRead: async (workId, status, rating, hearted, extra) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { api } = require('@/lib/api');
        return api.setStatus(workId, status, rating, hearted, extra);
      },
      finishRead: async (readId, payload) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { api } = require('@/lib/api');
        return api.client.finishRead(readId, payload);
      },
      dnfRead: async (readId, payload) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { api } = require('@/lib/api');
        return api.client.dnfRead(readId, payload);
      },
      saveReview: async (readId, payload) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { api } = require('@/lib/api');
        return api.client.createReview(readId, payload);
      },
      setLiked: async (readId, liked) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { api } = require('@/lib/api');
        return api.client.setLiked(readId, liked);
      },
      setFollowing: async (userId, following) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { api } = require('@/lib/api');
        return following ? api.client.followUser(userId) : api.client.unfollowUser(userId);
      },
      deleteRead: async (readId) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { api } = require('@/lib/api');
        return api.client.deleteRead(readId);
      },
    });
  }

  getQueue(): MutationQueue {
    return this.queue;
  }

  /**
   * The server id for a read created offline, once the queue has learnt it.
   * Resolve inside the write's transaction, so a remap cannot land between
   * the lookup and the write.
   */
  private async resolveReadId(readId: string, db: OfflineDatabase = this.db): Promise<string> {
    const alias = await db.getFirst<{ server_id: string }>(
      `SELECT server_id FROM read_aliases WHERE local_id = ?`,
      [readId],
    );
    return alias?.server_id ?? readId;
  }

  /**
   * Another account's read on this phone is not this account's to change
   * (F19). A read this phone has not cached is left to the server to judge.
   */
  private async refuseOthersRead(readId: string, db: OfflineDatabase = this.db): Promise<void> {
    const row = await db.getFirst<{ user_id: string }>(`SELECT user_id FROM reads WHERE id = ?`, [readId]);
    if (row && row.user_id !== this.userId) throw new ReadNotFoundError(readId);
  }

  /**
   * Records progress with instant optimistic write to SQLite.
   * Never blocks on network roundtrip.
   */
  async saveProgress(
    readId: string,
    page: number | null,
    percent: number | null,
    minutes: number | null = null,
    note: string | null = null,
    audioSeconds: number | null = null,
  ): Promise<{ clientEventId: string }> {
    const clientEventId = randomUUID();
    const eventId = randomUUID();
    const now = new Date().toISOString();

    await this.db.transaction(async (tx) => {
      readId = await this.resolveReadId(readId, tx);
      await this.refuseOthersRead(readId, tx);
      // 1. Optimistic append to progress_events
      await tx.run(
        `INSERT INTO progress_events (id, read_id, at, page, percent, audio_seconds, minutes, note, client_event_id, synced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [eventId, readId, now, page, percent, audioSeconds, minutes, note, clientEventId],
      );

      // 2. Optimistic update to reads row
      await tx.run(
        `UPDATE reads SET
          page = COALESCE(?, page),
          percent = COALESCE(?, percent),
          started_at = COALESCE(started_at, ?),
          synced = 0,
          updated_at = ?
         WHERE id = ? AND user_id = ?`,
        [page, percent, localDate(), now, readId, this.userId],
      );

      // 3. Enqueue mutation
      await this.queue.enqueue(
        'progress_event',
        readId,
        'add_progress',
        { page, percent, minutes, note, audio_seconds: audioSeconds },
        clientEventId,
      );
    });

    // Attempt background flush asynchronously without blocking caller
    void this.queue.flush();

    return { clientEventId };
  }

  /**
   * Finishes a read attempt atomically in SQLite and enqueues sync (SL-54).
   */
  async finishRead(
    readId: string,
    opts: {
      finishedAt?: string;
      rating?: number | null;
      hearted?: boolean;
      formatOverride?: string | null;
      review?: string | null;
      visibility?: string;
    },
  ): Promise<void> {
    const now = new Date().toISOString();
    const finishedAt = opts.finishedAt ?? localDate();

    await this.db.transaction(async (tx) => {
      readId = await this.resolveReadId(readId, tx);
      const updated = await tx.run(
        `UPDATE reads SET
          status = 'finished',
          finished_at = ?,
          rating = COALESCE(?, rating),
          hearted = COALESCE(?, hearted),
          format_override = COALESCE(?, format_override),
          visibility = COALESCE(?, visibility),
          percent = 100,
          synced = 0,
          updated_at = ?
         WHERE id = ? AND user_id = ?`,
        [
          finishedAt,
          opts.rating ?? null,
          opts.hearted != null ? (opts.hearted ? 1 : 0) : null,
          opts.formatOverride ?? null,
          opts.visibility ?? null,
          now,
          readId,
          this.userId,
        ],
      );
      // No such read on this phone: queue nothing the server would refuse (LA-04 D5).
      if (updated.rowsAffected === 0) throw new ReadNotFoundError(readId);

      await this.queue.enqueue('read', readId, 'finish_read', {
        finished_at: finishedAt,
        rating: opts.rating ?? null,
        hearted: opts.hearted ?? null,
        format_override: opts.formatOverride ?? null,
        visibility: opts.visibility ?? null,
      });

      // POST /reads/:id/finish ignores `review` (A-07-006): the text is
      // published as a review of the same read, after the finish.
      const review = opts.review?.trim();
      if (review) {
        await this.queue.enqueue('review', readId, 'save_review', {
          body: review,
          ...(opts.visibility ? { visibility: opts.visibility } : {}),
        });
      }
    });

    void this.queue.flush();
  }

  /**
   * Marks a read as stopped/abandoned (DNF) in SQLite and enqueues sync (SL-55).
   */
  async dnfRead(
    readId: string,
    opts: {
      abandonedPage?: number | null;
      dnfReason?: string | null;
      note?: string | null;
      rating?: number | null;
      visibility?: string;
    },
  ): Promise<void> {
    const now = new Date().toISOString();
    const abandonedAt = localDate();

    await this.db.transaction(async (tx) => {
      readId = await this.resolveReadId(readId, tx);
      const updated = await tx.run(
        `UPDATE reads SET
          status = 'dnf',
          abandoned_at = ?,
          abandoned_page = COALESCE(?, page),
          dnf_reason = ?,
          rating = COALESCE(?, rating),
          visibility = COALESCE(?, visibility),
          synced = 0,
          updated_at = ?
         WHERE id = ? AND user_id = ?`,
        [
          abandonedAt,
          opts.abandonedPage ?? null,
          opts.dnfReason ?? null,
          opts.rating ?? null,
          opts.visibility ?? null,
          now,
          readId,
          this.userId,
        ],
      );
      // No such read on this phone: queue nothing the server would refuse (LA-04 D5).
      if (updated.rowsAffected === 0) throw new ReadNotFoundError(readId);

      await this.queue.enqueue('read', readId, 'dnf_read', {
        abandoned_page: opts.abandonedPage ?? null,
        dnf_reason: opts.dnfReason ?? null,
        note: opts.note ?? null,
        rating: opts.rating ?? null,
        visibility: opts.visibility ?? null,
      });
    });

    void this.queue.flush();
  }

  /**
   * Sets or changes reading status with optimistic local write.
   */
  async saveReadStatus(
    workId: string,
    status: string,
    rating: number | null = null,
    /** null keeps the heart as it is; changing status used to clear it (audit 08). */
    hearted: boolean | null = null,
    meta?: {
      title?: string;
      author_name?: string;
      cover_id?: number | null;
      page_count?: number | null;
      format_override?: string | null;
      edition_id?: string | null;
    },
  ): Promise<void> {
    const now = new Date().toISOString();
    const today = localDate();
    const readId = randomUUID();

    await this.db.transaction(async (tx) => {
      // Check existing read for this work
      const existing = await tx.getFirst<LocalRead>(
        `SELECT id, attempt_no, status FROM reads WHERE work_id = ? AND user_id = ? ORDER BY attempt_no DESC LIMIT 1`,
        [workId, this.userId],
      );

      // The server's rule, so the attempt shown here is the one the sync
      // writes to (a finished or DNF record is never overwritten).
      const newAttempt = startsNewAttempt(
        (existing?.status as AttemptStatus | undefined) ?? null, status as AttemptStatus);

      if (existing && !newAttempt) {
        await tx.run(
          `UPDATE reads SET
            status = ?,
            rating = COALESCE(?, rating),
            hearted = COALESCE(?, hearted),
            format_override = COALESCE(?, format_override),
            edition_id = COALESCE(?, edition_id),
            started_at = CASE WHEN ? = 'reading' THEN COALESCE(started_at, ?) ELSE started_at END,
            synced = 0,
            updated_at = ?
           WHERE id = ?`,
          [
            status,
            rating,
            hearted == null ? null : hearted ? 1 : 0,
            meta?.format_override ?? null,
            meta?.edition_id ?? null,
            status,
            today,
            now,
            existing.id,
          ],
        );
      } else {
        const nextAttempt = (existing?.attempt_no ?? 0) + 1;
        await tx.run(
          `INSERT INTO reads (
            id, user_id, work_id, edition_id, status, attempt_no, started_at, finished_at,
            rating, hearted, format_override, visibility,
            title, author_name, cover_id, page, percent, page_count, synced, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'public', ?, ?, ?, NULL, NULL, ?, 0, ?, ?)`,
          [
            readId,
            this.userId,
            workId,
            meta?.edition_id ?? null,
            status,
            nextAttempt,
            status === 'reading' ? today : null,
            rating,
            hearted ? 1 : 0,
            meta?.format_override ?? null,
            meta?.title ?? null,
            meta?.author_name ?? null,
            meta?.cover_id ?? null,
            meta?.page_count ?? null,
            now,
            now,
          ],
        );
      }

      // Keyed by the read, so its progress and finish replay after it; a new
      // attempt's local id is swapped for the server's on success (A-07-005).
      await this.queue.enqueue('read', existing && !newAttempt ? existing.id : readId, 'upsert_read', {
        work_id: workId,
        status,
        rating,
        hearted,
        extra: {
          edition_id: meta?.edition_id,
          format_override: meta?.format_override,
          started_at: status === 'reading' ? today : null,
        },
      });
    });

    void this.queue.flush();
  }

  /**
   * The feed's want-to-read swipe (audit D-11-1). Writes only when this
   * reader has no read of the book: setting `want` over a read in progress
   * would move it back, and over a finished one would start a re-read. The
   * local check covers what this device knows; `if_absent` makes the server
   * check too, so a replay or another device's read is never overwritten
   * (409 already_in_library; the queue then drops the local copy). Online,
   * the write is sent before this returns, so the toast tells the truth.
   * The returned readId is what Undo deletes: only the read this created.
   */
  async wantToRead(
    workId: string,
    meta?: { title?: string; author_name?: string | null; cover_id?: number | null },
  ): Promise<WantToReadOutcome> {
    const localId = randomUUID();
    const now = new Date().toISOString();
    let created = false;
    await this.db.transaction(async (tx) => {
      const existing = await tx.getFirst<{ id: string }>(
        `SELECT id FROM reads WHERE work_id = ? AND user_id = ? LIMIT 1`,
        [workId, this.userId],
      );
      if (existing) return;
      await tx.run(
        `INSERT INTO reads (
          id, user_id, work_id, edition_id, status, attempt_no, started_at, finished_at,
          rating, hearted, format_override, visibility,
          title, author_name, cover_id, page, percent, page_count, synced, created_at, updated_at
        ) VALUES (?, ?, ?, NULL, 'want', 1, NULL, NULL, NULL, 0, NULL, 'public', ?, ?, ?, NULL, NULL, NULL, 0, ?, ?)`,
        [localId, this.userId, workId, meta?.title ?? null, meta?.author_name ?? null, meta?.cover_id ?? null, now, now],
      );
      await this.queue.enqueue('read', localId, 'upsert_read', {
        work_id: workId,
        status: 'want',
        rating: null,
        hearted: null,
        extra: { if_absent: true },
      });
      created = true;
    });
    if (!created) return { kind: 'already' };

    try {
      await this.queue.flush();
    } catch {
      // Still queued; the outcome below says so.
    }
    const alias = await this.db.getFirst<{ server_id: string }>(
      `SELECT server_id FROM read_aliases WHERE local_id = ?`, [localId]);
    const readId = alias?.server_id ?? localId;
    const row = await this.db.getFirst<{ synced: number }>(
      `SELECT synced FROM reads WHERE id = ? AND user_id = ?`, [readId, this.userId]);
    if (!row) return { kind: 'already' };
    if (row.synced) return { kind: 'added', readId };
    const dead = await this.db.getFirst<{ id: string }>(
      `SELECT id FROM mutation_queue WHERE entity_id = ? AND status = 'dead_letter'`, [readId]);
    return dead ? { kind: 'failed' } : { kind: 'queued', readId };
  }

  /**
   * Removes the rating from the latest attempt at this work (PRD §9.3: a
   * rating is optional, so it must be possible to take one back). Queued like
   * any status write; the server needs clear_rating because rating: null
   * there means "unchanged" (audit 09).
   */
  async clearRating(workId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const existing = await tx.getFirst<LocalRead>(
        `SELECT id, status FROM reads WHERE work_id = ? AND user_id = ? ORDER BY attempt_no DESC LIMIT 1`,
        [workId, this.userId],
      );
      if (!existing) return;
      await tx.run(`UPDATE reads SET rating = NULL, synced = 0, updated_at = ? WHERE id = ?`, [
        new Date().toISOString(),
        existing.id,
      ]);
      await this.queue.enqueue('read', existing.id, 'upsert_read', {
        work_id: workId,
        status: existing.status,
        rating: null,
        hearted: null,
        extra: { clear_rating: true },
      });
    });
    void this.queue.flush();
  }

  /**
   * Deletes a read locally and queues the delete (PRD §34.2; SL-57 "remove
   * from want to read", which used to set the books to paused instead).
   * Earlier queued writes for the read still replay first, in order: a read
   * created offline is created, remapped, then deleted, so nothing is left
   * on the server.
   */
  async deleteRead(readId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      readId = await this.resolveReadId(readId, tx);
      await this.refuseOthersRead(readId, tx);
      await tx.run(`DELETE FROM progress_events WHERE read_id = ?`, [readId]);
      await tx.run(`DELETE FROM reads WHERE id = ? AND user_id = ?`, [readId, this.userId]);
      await this.queue.enqueue('read', readId, 'delete_read', {});
    });
    void this.queue.flush();
  }

  /**
   * Caches reads retrieved from the server into SQLite with synced = 1.
   */
  async cacheServerReads(serverReads: Read[]): Promise<void> {
    const now = new Date().toISOString();
    await this.db.transaction(async (tx) => {
      for (const r of serverReads) {
        // Do not overwrite un-synced dirty local writes
        const local = await tx.getFirst<LocalRead>(
          `SELECT synced FROM reads WHERE id = ?`,
          [r.id],
        );
        if (local && local.synced === 0) {
          continue;
        }
        // Deleted here, not yet on the server: a refresh must not bring it back.
        const deleting = await tx.getFirst<{ id: string }>(
          `SELECT id FROM mutation_queue WHERE entity_id = ? AND action = 'delete_read' AND status <> 'dead_letter'`,
          [r.id],
        );
        if (deleting) continue;

        await tx.run(
          `INSERT OR REPLACE INTO reads (
            id, user_id, work_id, edition_id, status, attempt_no,
            started_at, finished_at, abandoned_at, abandoned_page, dnf_reason,
            rating, hearted, format_override, visibility,
            title, author_name, cover_id, page, percent, page_count, synced, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [
            r.id,
            r.user_id,
            r.work_id,
            r.edition_id ?? null,
            r.status,
            r.attempt_no,
            r.started_at ?? null,
            r.finished_at ?? null,
            r.abandoned_at ?? null,
            r.abandoned_page ?? null,
            r.dnf_reason ?? null,
            r.rating,
            r.hearted ? 1 : 0,
            r.format_override ?? null,
            r.visibility,
            r.title ?? null,
            r.author_name ?? null,
            r.cover_id ?? null,
            r.page ?? null,
            r.percent ?? null,
            r.page_count ?? null,
            now,
            now,
          ],
        );
      }
    });
  }

  /**
   * Retrieves reads cached in SQLite.
   */
  async getLocalReads(status?: ReadStatus): Promise<LocalRead[]> {
    if (status) {
      return this.db.getAll<LocalRead>(
        `SELECT * FROM reads WHERE user_id = ? AND status = ? ORDER BY updated_at DESC`,
        [this.userId, status],
      );
    }
    return this.db.getAll<LocalRead>(
      `SELECT * FROM reads WHERE user_id = ? ORDER BY updated_at DESC`,
      [this.userId],
    );
  }

  /**
   * Retrieves progress events for a specific read.
   */
  async getProgressEvents(readId: string): Promise<LocalProgressEvent[]> {
    readId = await this.resolveReadId(readId);
    return this.db.getAll<LocalProgressEvent>(
      `SELECT * FROM progress_events WHERE read_id = ? ORDER BY at DESC`,
      [readId],
    );
  }

  /**
   * Like or unlike a read (D-07-2): queued as the wanted state and sent now if
   * online. Liking then unliking before it is sent sends nothing.
   */
  async setLiked(readId: string, liked: boolean): Promise<void> {
    await this.queue.enqueueDesiredState('set_like', readId, liked);
    void this.queue.flush();
  }

  /** Follow (or request to follow) or unfollow, queued like setLiked. */
  async setFollowing(userId: string, following: boolean): Promise<void> {
    await this.queue.enqueueDesiredState('set_follow', userId, following);
    void this.queue.flush();
  }

  async getUnsyncedCount(): Promise<number> {
    return this.queue.getPendingCount();
  }

  /**
   * Saves a review with local optimistic write and persistent queue replay (SL-63).
   */
  async saveReview(
    readId: string,
    data: {
      body: string;
      has_spoilers?: boolean;
      spoiler_after_page?: number | null;
      visibility?: 'public' | 'followers' | 'private';
      rating?: number | null;
      hearted?: boolean | null;
    },
  ): Promise<void> {
    readId = await this.resolveReadId(readId);
    await this.refuseOthersRead(readId);
    if (data.rating !== undefined || data.hearted !== undefined) {
      const updates: string[] = [];
      const params: any[] = [];
      if (data.rating !== undefined) {
        updates.push('rating = ?');
        params.push(data.rating);
      }
      if (data.hearted !== undefined && data.hearted !== null) {
        updates.push('hearted = ?');
        params.push(data.hearted ? 1 : 0);
      }
      if (updates.length > 0) {
        params.push(new Date().toISOString(), readId, this.userId);
        await this.db.run(
          `UPDATE reads SET ${updates.join(', ')}, updated_at = ? WHERE id = ? AND user_id = ?`,
          params,
        );
      }
    }

    await this.queue.enqueue('read', readId, 'save_review', data);
    void this.queue.flush();
  }
}
