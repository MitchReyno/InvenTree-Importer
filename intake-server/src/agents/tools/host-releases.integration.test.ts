import { ownedResources } from '@invimport/test-kit/owned'
import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import sharp from 'sharp'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe, vi } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'
import type { StageProfileId } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { inputOf, researchOutput, stageJob } from '#test/support/stage-outputs.ts'
import {
  cutReply,
  onResponse,
  post,
  lotPhoto,
  releasedVersions,
  steeredReleases,
  type ToolReply,
} from '#test/support/host-releases.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'

useSystemClock()

describe('host-releases', () => {
  /** A Research session with three photos of its own, on a server whose releases can be steered. */
  async function researchSession(
    t: TestHooks,
    profileId: StageProfileId,
    { releaseHoldMs, bytes }: { releaseHoldMs?: number; bytes?: () => Promise<Buffer> } = {},
  ) {
    const photos: Awaited<ReturnType<typeof lotPhoto>>[] = []
    // Registered before the batch, so the server and its writes end before the database goes.
    const own = ownedResources(t)
    const batch = await formedBatch(t, {
      stageInputs: true,
      images: true,
      profileId,
      beforeMatch: async (fixture, batchId, store) => {
        for (const label of ['Bag 1', 'Box two', 'Reel three']) {
          photos.push(
            await lotPhoto(fixture, batchId, store!, '16 mhz crystal', label, await bytes?.()),
          )
        }
      },
    })
    const { fixture } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { manifest } = await inputOf(fixture, research.attemptId)
    const token = await running(fixture, research.attemptId)
    const releases = steeredReleases()
    const server = await startSessionToolServer({
      ...batch.serverOptions,
      recordRelease: releases.record,
      releaseHoldMs,
    })
    own(async () => {
      await server.close()
      await releases.stop()
    })
    const fetchCall = (photo: object) => ({ name: 'fetch_evidence', args: { ...photo } })
    const citing = (source: ToolReply['source']) => ({
      name: 'propose',
      args: {
        proposal: researchOutput(research.lot.id, manifest, {
          description: { text: 'A crystal.', sources: [source], confidence: 'high' },
        }),
      },
    })
    const send = (...calls: Parameters<typeof post>[2]) => post(server.url, token, calls)
    return {
      batch,
      attemptId: research.attemptId,
      photos,
      releases,
      server,
      fetchCall,
      citing,
      send,
    }
  }

  test('a host fetch is citable by the next call, and its one release names its view', async (t) => {
    const { batch, attemptId, photos, releases, fetchCall, citing, send } = await researchSession(
      t,
      'native-agent/3',
    )
    const [fetched] = await send(fetchCall(photos[0]))
    assert.ok(fetched.view_seq && fetched.source, JSON.stringify(fetched))
    const [cited] = await send(citing(fetched.source))
    assert.strictEqual(cited.ok, true, JSON.stringify(cited))
    assert.deepEqual(releases.attempts, [fetched.view_seq])
    assert.deepEqual(
      await releasedVersions(batch.fixture, attemptId),
      new Set([photos[0].version_id]),
    )
  })

  test('one response carrying two images releases both views, and no other call’s', async (t) => {
    const { photos, releases, fetchCall, citing, send } = await researchSession(t, 'native-agent/3')
    const [first, status, second] = await send(
      fetchCall(photos[0]),
      { name: 'status', args: { text: 'Reading both labels' } },
      fetchCall(photos[1]),
    )
    assert.strictEqual(status.ok, true, JSON.stringify(status))
    const [cited] = await send(citing(second.source))
    assert.strictEqual(cited.ok, true, JSON.stringify(cited))
    assert.deepEqual([...releases.attempts].sort(), [first.view_seq!, second.view_seq!].sort())
  })

  for (const sent of ['none', 'some'] as const) {
    test(`a client gone after ${sent} of the reply releases nothing, until it fetches again`, async (t) => {
      const { batch, attemptId, photos, releases, server, fetchCall, citing, send } =
        await researchSession(t, 'native-agent/3')
      let closed: Promise<unknown> | undefined
      const stop = onResponse(server.url, (response) => {
        closed = new Promise((resolve) => response.once('close', resolve))
        cutReply(response, sent)
      })
      await send(fetchCall(photos[0])).then(
        () => assert.fail('the reply arrived'),
        () => undefined,
      )
      stop()
      await closed
      const views = await batch.fixture.db.pool.query(
        "SELECT 1 FROM agent_session_outbox WHERE session_id=$1 AND kind='photo_view'",
        [attemptId],
      )
      assert.strictEqual(views.rowCount, 1)
      const source = {
        kind: 'media_version',
        ...photos[0],
        sha256: (
          await batch.fixture.db.pool.query<{ sha256: string }>(
            "SELECT encode(blob_digest,'hex') AS sha256 FROM media_version WHERE id=$1",
            [photos[0].version_id],
          )
        ).rows[0].sha256,
      } as ToolReply['source']
      const [refused] = await send(citing(source))
      assert.strictEqual(refused.error, 'source_not_delivered')
      assert.deepEqual(releases.attempts, [])

      await send(fetchCall(photos[0]))
      const [cited] = await send(citing(source))
      assert.strictEqual(cited.ok, true, JSON.stringify(cited))
    })
  }

  test('the next call waits for a slow release, but not past the bound', async (t) => {
    const { photos, releases, fetchCall, citing, send } = await researchSession(
      t,
      'native-agent/3',
      { releaseHoldMs: 1_000 },
    )
    releases.fates.push('held')
    const [slow] = await send(fetchCall(photos[0]))
    await vi.waitFor(() => assert.strictEqual(releases.held(), 1))
    let answered = false
    const waiting = send(citing(slow.source)).then((replies) => {
      answered = true
      return replies
    })
    await sleep(300)
    assert.strictEqual(answered, false, 'the call did not wait')
    releases.letGo()
    const [cited] = await waiting
    assert.strictEqual(cited.ok, true, JSON.stringify(cited))

    releases.fates.push('held')
    const [stuck] = await send(fetchCall(photos[1]))
    await vi.waitFor(() => assert.strictEqual(releases.held(), 1))
    const asked = performance.now()
    const [refused] = await send(citing(stuck.source))
    assert.strictEqual(refused.error, 'source_not_delivered')
    // A timer may fire up to a millisecond early.
    assert.ok(performance.now() - asked >= 999, 'the call did not wait for the bound')
    assert.strictEqual(releases.held(), 1)
    releases.letGo()
  })

  test('a reply whose image was withheld releases nothing', async (t) => {
    // Seven of these fit the 8 MiB a host run may be sent inline; the eighth does not.
    const noise = () =>
      sharp(randomBytes(768 * 512 * 3), { raw: { width: 768, height: 512, channels: 3 } })
        .png()
        .toBuffer()
    const { photos, releases, fetchCall, send } = await researchSession(t, 'native-agent/3', {
      bytes: noise,
    })
    for (let sent = 0; sent < 7; sent += 1) {
      const [fetched] = await send(fetchCall(photos[0]))
      assert.ok(fetched.view_seq, JSON.stringify(fetched))
    }
    const [withheld] = await send(fetchCall(photos[1]))
    assert.strictEqual(withheld.ok, true, JSON.stringify(withheld))
    assert.strictEqual(withheld.view_seq, undefined)
    assert.strictEqual(withheld.source, undefined)
    assert.strictEqual(releases.attempts.length, 7)
  })

  test('a failed release leaves the photo uncitable; one that lost only its reply counts', async (t) => {
    const { photos, releases, fetchCall, citing, send } = await researchSession(t, 'native-agent/3')
    releases.fates.push('failed', 'acknowledgement_lost')
    const [failed] = await send(fetchCall(photos[0]))
    const [refused] = await send(citing(failed.source))
    assert.strictEqual(refused.error, 'source_not_delivered')
    const [lost] = await send(fetchCall(photos[1]))
    const [cited] = await send(citing(lost.source))
    assert.strictEqual(cited.ok, true, JSON.stringify(cited))
  })

  for (const profileId of ['shared-vm-agent/4', 'synthetic-session/1'] as const) {
    test(`the server records no release for ${profileId}, whose driver does`, async (t) => {
      const { photos, releases, fetchCall, citing, send } = await researchSession(t, profileId)
      const [fetched] = await send(fetchCall(photos[0]))
      assert.ok(fetched.view_seq, JSON.stringify(fetched))
      const [refused] = await send(citing(fetched.source))
      assert.strictEqual(refused.error, 'source_not_delivered')
      assert.deepEqual(releases.attempts, [])
    })
  }
})
