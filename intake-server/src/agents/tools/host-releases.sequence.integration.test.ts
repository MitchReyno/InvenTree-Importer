import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe, vi } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { inputOf, researchOutput, stageJob } from '#test/support/stage-outputs.ts'
import { generator } from '#test/support/continuation.ts'
import {
  cutReply,
  onResponse,
  post,
  privatePhoto,
  releasedVersions,
  steeredReleases,
  type ReleaseFate,
  type ToolReply,
} from '#test/support/host-releases.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'

useSystemClock()

/**
 * What a host session and its worker may do between, and during, the tool calls of its turns:
 * - `fetch`: one or two photos in one request, read by the client or cut off while written;
 * - `propose`: cites one photo for one lot, alone or beside another event in flight;
 * - `let_go`: releases held up reach the database;
 * - `restart`: a new worker serves the same attempt.
 */
type Event =
  | {
      kind: 'fetch'
      photos: number[]
      reply: 'read' | 'cut_none' | 'cut_some'
      fates: ReleaseFate[]
    }
  | { kind: 'propose'; lot: number; photo: number; beside: 'nothing' | 'fetch' | 'let_go' }
  | { kind: 'let_go' }
  | { kind: 'restart' }

const SEEDS = Number(process.env.HOST_RELEASE_SEEDS ?? 3)
const FIRST_SEED = Number(process.env.HOST_RELEASE_FIRST_SEED ?? 1)
const EVENTS = 30
const HOLD_MS = 120
/** Two photos each: lot 0 has the first two, lot 1 the others. */
const PHOTOS = [0, 1, 2, 3]
const ownerOf = (photo: number) => (photo < 2 ? 0 : 1)

function nextEvent(random: ReturnType<typeof generator>): Event {
  const kind = random.pick(['fetch', 'fetch', 'propose', 'propose', 'propose', 'let_go', 'restart'])
  if (kind === 'fetch') {
    const first = random.pick(PHOTOS)
    const photos = random.chance(0.3) ? [first, random.pick(PHOTOS)] : [first]
    return {
      kind,
      photos,
      reply: random.pick(['read', 'read', 'read', 'cut_none', 'cut_some']),
      fates: photos.map(() =>
        random.pick(['committed', 'committed', 'held', 'failed', 'acknowledgement_lost']),
      ),
    }
  }
  if (kind === 'propose') {
    const photo = random.pick(PHOTOS)
    return {
      kind,
      photo,
      lot: random.chance(0.8) ? ownerOf(photo) : 1 - ownerOf(photo),
      beside: random.pick(['nothing', 'nothing', 'fetch', 'let_go']),
    }
  }
  return { kind } as Event
}

describe('host-releases-sequence', () => {
  for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
    test(`seed ${seed}: releases follow finished replies, and citations follow persisted releases`, async (t) => {
      const batch = await formedBatch(t, {
        stageInputs: true,
        images: true,
        profileId: 'native-agent/3',
        lotsPerSession: { research: 2, images: 2 },
      })
      const { fixture } = batch
      const lots = [
        await stageJob(batch, '16 mhz crystal', 'research'),
        await stageJob(batch, 'led 0603 red', 'research'),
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
      const photos: Awaited<ReturnType<typeof privatePhoto>>[] = []
      for (const photo of PHOTOS) {
        photos.push(await privatePhoto(batch, lots[ownerOf(photo)].jobId, `Bag ${photo}`))
      }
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
      const token = await running(fixture, attemptId)

      const releases = steeredReleases()
      const start = () =>
        startSessionToolServer({
          ...batch.serverOptions,
          recordRelease: releases.record,
          releaseHoldMs: HOLD_MS,
        })
      let server = await start()
      testCleanup(t).after(async () => {
        releases.letGo()
        await server.close()
      })

      const views = async () =>
        (
          await fixture.db.pool.query<{ seq: string }>(
            "SELECT seq FROM agent_session_outbox WHERE session_id=$1 AND kind='photo_view' ORDER BY seq",
            [attemptId],
          )
        ).rows.map((row) => row.seq)

      /** The views whose reply's response finished: the only ones a release may name. */
      const finished: string[] = []
      const fetchPhotos = async (event: Extract<Event, { kind: 'fetch' }>) => {
        const before = new Set(await views())
        releases.fates.push(...event.fates)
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
        assert.strictEqual(recorded.length, event.photos.length)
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
        ])
        if (event.beside === 'fetch') {
          await Promise.all([
            call,
            post(server.url, token, [
              { name: 'fetch_evidence', args: { ...photos[event.photo] } },
            ]).then(([reply]) => finished.push(reply.view_seq!)),
          ])
        } else if (event.beside === 'let_go') {
          releases.letGo()
        }
        const [reply] = await call
        const after = await releasedVersions(fixture, attemptId)
        const version = photos[event.photo].version_id
        const inScope = event.lot === ownerOf(event.photo)
        const shown = JSON.stringify({ reply, pending })
        if (!inScope || !after.has(version)) {
          assert.strictEqual(reply.error, 'source_not_delivered', shown)
        } else if (before.has(version)) {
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
          } else {
            const previous = server
            server = await start()
            await previous.close()
          }
          await vi.waitFor(() =>
            assert.deepEqual([...releases.attempts].sort(), [...finished].sort()),
          )
          assert.strictEqual(new Set(releases.attempts).size, releases.attempts.length)
        }
      } catch (error) {
        throw new Error(`seed ${seed} after ${JSON.stringify(trail)}`, { cause: error })
      }
    })
  }
})
