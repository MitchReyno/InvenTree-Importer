import { ownedResources } from '@invimport/test-kit/owned'
import { useSystemClock } from '#test/support/clocks.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { assert, test, describe, vi } from 'vitest'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'
import { researchOutput, stageJob } from '#test/support/stage-outputs.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { generator } from '#test/support/continuation.ts'
import {
  cutReply,
  onResponse,
  post,
  lotPhoto,
  releasedVersions,
  restartedSession,
  steeredReleases,
  type ReleaseFate,
  type ToolReply,
} from '#test/support/host-releases.ts'
import { grantMedia } from '#/media/grants.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'

useSystemClock()

/**
 * What a host session and its worker may do between, and during, the tool calls of its turns:
 * - `fetch`: one or two photos in one request, read by the client or cut off while written;
 * - `propose`: cites one photo for one lot, alone or beside another event in flight;
 * - `let_go`: releases held up reach the database;
 * - `review`: the operator removes a photo, or restores one removed;
 * - `restart`: a new worker serves the same attempt; releases still held up are lost with the old.
 */
type Event =
  | {
      kind: 'fetch'
      photos: number[]
      reply: 'read' | 'cut_none' | 'cut_some'
      fates: ReleaseFate[]
    }
  | {
      kind: 'propose'
      lot: number
      photo: number
      beside: 'nothing' | 'fetch' | 'let_go' | 'review'
    }
  | { kind: 'review'; photo: number }
  | { kind: 'let_go' }
  | { kind: 'restart' }

const SEEDS = Number(process.env.HOST_RELEASE_SEEDS ?? 3)
const FIRST_SEED = Number(process.env.HOST_RELEASE_FIRST_SEED ?? 1)
const EVENTS = 30
/** Well over a call's own time, so an answer before it shows that the call did not wait. */
const HOLD_MS = 400
/** How long a call must be seen waiting before what it waits for is let go. */
const WAITING_MS = 200
/** Two photos each: lot 0 has the first two, lot 1 the others. */
const PHOTOS = [0, 1, 2, 3]
const LOTS = ['16 mhz crystal', 'led 0603 red']
/**
 * Review touches only lot 1's photos. A removal makes that lot's identity stale for good, Undo or
 * not (`evidenceRemoved` in `src/processing/currentness.service.ts`), so lot 0 stays clear of it
 * and keeps testing accepted citations.
 */
const REVIEWED = [2, 3]
const ownerOf = (photo: number) => (photo < 2 ? 0 : 1)

function nextEvent(random: ReturnType<typeof generator>): Event {
  const kind = random.pick([
    'fetch',
    'fetch',
    'propose',
    'propose',
    'propose',
    'let_go',
    'let_go',
    'review',
    'restart',
  ])
  if (kind === 'fetch') {
    const first = random.pick(PHOTOS)
    const photos = random.chance(0.3) ? [first, random.pick(PHOTOS)] : [first]
    return {
      kind,
      photos,
      reply: random.pick(['read', 'read', 'read', 'cut_none', 'cut_some']),
      fates: photos.map(() =>
        random.pick(['committed', 'committed', 'held', 'held', 'failed', 'acknowledgement_lost']),
      ),
    }
  }
  if (kind === 'propose') {
    const photo = random.pick(PHOTOS)
    const beside = random.pick(['nothing', 'nothing', 'fetch', 'let_go', 'review'] as const)
    return {
      kind,
      photo,
      lot: random.chance(0.8) ? ownerOf(photo) : 1 - ownerOf(photo),
      beside: beside === 'review' && !REVIEWED.includes(photo) ? 'nothing' : beside,
    }
  }

  if (kind === 'review') {
    return { kind, photo: random.pick(REVIEWED) }
  }
  return { kind } as Event
}

describe('host-releases-sequence', () => {
  for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
    test(
      `seed ${seed}: releases follow finished replies, and citations follow persisted releases`,
      { timeout: 120_000 },
      async (t) => {
        const photos: Awaited<ReturnType<typeof lotPhoto>>[] = []
        // Registered before the batch, so the server and its writes end before the database goes.
        const own = ownedResources(t)
        const batch = await formedBatch(t, {
          images: true,
          profileId: 'native-agent/3',
          lotsPerSession: { research: 2, images: 2 },
          beforeMatch: async (formed, batchId, store) => {
            for (const photo of PHOTOS) {
              const lot = LOTS[ownerOf(photo)]
              photos.push(await lotPhoto(formed, batchId, store!, lot, `Bag${'.'.repeat(photo)}`))
            }
          },
        })
        const { fixture } = batch
        const lots = [
          await stageJob(batch, LOTS[0], 'research'),
          await stageJob(batch, LOTS[1], 'research'),
        ]
        const { attemptId } = lots[0]
        assert.strictEqual(lots[1].attemptId, attemptId)
        const { manifest } = await inputOf(fixture, attemptId)
        const manifests = await Promise.all(
          lots.map(async ({ lot, jobId }) => {
            const rows = await fixture.db.pool.query<{ id: string }>(
              `SELECT i.id FROM processing_attempt_lot m JOIN processing_input i ON i.id=m.input_id
             WHERE m.attempt_id=$1 AND m.job_id=$2`,
              [attemptId, jobId],
            )
            const pinned = await fixture.db.pool.query<{ ids: string[] }>(
              `SELECT ARRAY(SELECT jsonb_array_elements_text(
               convert_from(manifest_bytes,'UTF8')::jsonb->'pinned_proposal_ids')) AS ids
             FROM processing_input WHERE id=$1`,
              [rows.rows[0].id],
            )
            return { lot, manifest: { ...manifest, pinned_proposal_ids: pinned.rows[0].ids } }
          }),
        )
        const digests = await fixture.db.pool.query<{ id: string; sha256: string }>(
          "SELECT id, encode(blob_digest,'hex') AS sha256 FROM media_version WHERE batch_id=$1",
          [batch.batchId],
        )
        const sources = photos.map(
          (photo) =>
            ({
              kind: 'media_version',
              ...photo,
              sha256: digests.rows.find((row) => row.id === photo.version_id)!.sha256,
            }) as NonNullable<ToolReply['source']>,
        )
        let token = await running(fixture, attemptId)

        const releases = steeredReleases()
        const start = () =>
          startSessionToolServer({
            ...batch.serverOptions,
            recordRelease: releases.record,
            releaseHoldMs: HOLD_MS,
          })
        let server = await start()
        own(async () => {
          await server.close()
          await releases.stop()
        })

        const views = async () =>
          (
            await fixture.db.pool.query<{ seq: string }>(
              "SELECT seq FROM agent_session_outbox WHERE session_id=$1 AND kind='photo_view' ORDER BY seq",
              [attemptId],
            )
          ).rows.map((row) => row.seq)

        await grantMedia(fixture.db.pool, fixture.api.name, 'api')
        const media = mediaEditor(fixture.api.pool, fixture.config, batch.batchId)
        const removed = new Set<number>()
        let identityStale = false

        /** Removes the photo in Review, or restores it. */
        const review = async (photo: number) => {
          const kind = removed.has(photo) ? 'restore' : 'remove'
          await media.applied({ kind, evidence_ids: [photos[photo].evidence_id] })
          if (!removed.delete(photo)) {
            removed.add(photo)
            identityStale = true
          }
        }

        /** The views whose reply's response finished: the only ones a release may name. */
        const finished: string[] = []
        const fetchPhotos = async (event: Extract<Event, { kind: 'fetch' }>) => {
          const before = new Set(await views())
          // A removed photo's fetch is refused, so it has no view to release.
          const live = event.photos.map((photo) => !removed.has(photo))
          releases.fates.push(...event.fates.filter((_, index) => live[index]))
          let done = false
          let closed: Promise<unknown> | undefined
          // A propose sent beside this one is a request too; only the first response is this one's.
          const stop = onResponse(server.url, (response) => {
            if (closed) {
              return
            }
            response.once('finish', () => {
              done = true
            })
            closed = new Promise((resolve) => response.once('close', resolve))
            if (event.reply !== 'read') {
              cutReply(response, event.reply === 'cut_none' ? 'none' : 'some')
            }
          })
          const replies = await post(
            server.url,
            token,
            event.photos.map((photo) => ({ name: 'fetch_evidence', args: { ...photos[photo] } })),
          ).catch(() => undefined)
          stop()
          await closed
          assert.strictEqual(replies !== undefined, event.reply === 'read')
          assert.strictEqual(done, event.reply === 'read')
          const recorded = (await views()).filter((seq) => !before.has(seq))
          assert.strictEqual(recorded.length, live.filter(Boolean).length)
          if (done) {
            finished.push(...recorded)
          } else {
            releases.fates.length = 0
          }
        }

        const propose = async (event: Extract<Event, { kind: 'propose' }>) => {
          const { lot, manifest: input } = manifests[event.lot]
          const before = await releasedVersions(fixture, attemptId)
          const pending = releases.held()
          const wasRemoved = removed.has(event.photo)
          const wasStale = identityStale && event.lot === 1
          const asked = performance.now()
          let answeredAfter: number | undefined
          const call = post(server.url, token, [
            {
              name: 'propose',
              args: {
                proposal: researchOutput(lot.id, input, {
                  description: {
                    text: 'A part.',
                    sources: [sources[event.photo]],
                    confidence: 'high',
                  },
                }),
              },
            },
          ]).then((replies) => {
            answeredAfter = performance.now() - asked
            return replies
          })
          let storedInTime = false
          if (event.beside === 'fetch') {
            await Promise.all([
              call,
              post(server.url, token, [
                { name: 'fetch_evidence', args: { ...photos[event.photo] } },
              ]).then(([reply]) => {
                assert.strictEqual(reply.ok, !wasRemoved, JSON.stringify(reply))
                if (reply.view_seq) {
                  finished.push(reply.view_seq)
                }
              }),
            ])
          } else if (event.beside === 'review') {
            await Promise.all([call, review(event.photo)])
          } else if (event.beside === 'let_go') {
            if (pending) {
              await sleep(WAITING_MS)
              // A slow machine may reach the bound first, where the call may answer.
              const inTime = performance.now() - asked < HOLD_MS
              assert.ok(!inTime || answeredAfter === undefined, `not held for ${pending}`)
            }
            releases.letGo()
            // Seen stored before the bound could pass, a release is there when the call goes on.
            while (!storedInTime && performance.now() - asked < HOLD_MS) {
              const stored = await releasedVersions(fixture, attemptId)
              storedInTime =
                stored.has(photos[event.photo].version_id) && performance.now() - asked < HOLD_MS
            }
          }
          const [reply] = await call
          if (pending && event.beside !== 'let_go') {
            // Nothing lets the held releases go, so the call waits the whole bound for them. A
            // timer may fire up to a millisecond early.
            assert.ok(answeredAfter! >= HOLD_MS - 1, `not held for ${pending}`)
          }
          const after = await releasedVersions(fixture, attemptId)
          const version = photos[event.photo].version_id
          const inScope = event.lot === ownerOf(event.photo)
          const shown = JSON.stringify({ reply, pending })
          const isStale = identityStale && event.lot === 1

          if (isStale) {
            // `publish` checks the identity, then delivery.
            const allowed = ['stale']
            if (!wasStale) {
              // The removal landed beside the call. Both take the batch's lock, so it came wholly
              // before or wholly after, never between the checks (`captureInTransaction`,
              // `lockMediaBatch`).
              const delivered = inScope && after.has(version)
              if (delivered) {
                allowed.push('accepted')
              }
              if (!delivered || (!before.has(version) && !storedInTime)) {
                // Not released, or while the call ran: its check may have come first.
                allowed.push('source_not_delivered')
              }
            }
            assert.ok(allowed.includes(reply.ok ? 'accepted' : reply.error!), shown)
          } else if (!inScope || !after.has(version)) {
            assert.strictEqual(reply.error, 'source_not_delivered', shown)
          } else if (before.has(version) || storedInTime) {
            assert.strictEqual(reply.ok, true, shown)
          } else {
            // Persisted while the call ran: either side of its validation read.
            assert.ok(reply.ok || reply.error === 'source_not_delivered', shown)
          }
        }

        const random = generator(seed)
        const trail: Event[] = []
        try {
          for (let step = 0; step < EVENTS; step += 1) {
            const event = nextEvent(random)
            trail.push(event)
            if (event.kind === 'fetch') {
              await fetchPhotos(event)
            } else if (event.kind === 'propose') {
              await propose(event)
            } else if (event.kind === 'let_go') {
              releases.letGo()
            } else if (event.kind === 'review') {
              await review(event.photo)
            } else {
              await server.close()
              releases.lose()
              token = await restartedSession(fixture, attemptId)
              server = await start()
            }
            await vi.waitFor(() =>
              assert.deepEqual([...releases.attempts].sort(), [...finished].sort()),
            )
            assert.strictEqual(new Set(releases.attempts).size, releases.attempts.length)
          }
        } catch (error) {
          throw new Error(`seed ${seed} after ${JSON.stringify(trail)}`, { cause: error })
        }
      },
    )
  }
})
