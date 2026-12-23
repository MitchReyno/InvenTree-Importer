import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { assert, describe, test, type TestContext } from 'vitest'
import { CaptureError } from '#/capture/model.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  FAKE_BATCH,
  FAKE_BINDING,
  FAKE_STREAM,
  fakeMediaBatch,
  insertsInto,
  photoIds,
} from '#test/support/fake-media-batch.ts'
import { captureLogs } from '#test/support/logs.ts'
import { triggerExamine } from './examine-trigger.service.ts'

useSystemClock()

const LEAD = testId('2', 1)
const PHOTOS = [1, 2].map((n) => ({
  evidence_id: photoIds(n).evidence,
  version_id: photoIds(n).original,
}))
const config = {
  ...FAKE_BINDING,
  channelSecret: 'c'.repeat(32),
  profileId: 'shared-vm-agent/4',
} as ProcessingConfig

/** A batch whose two photos no observation covers, with a lead session unless `lead` is false. */
function world(t: TestContext, { lead = true, archived = false } = {}) {
  const logs = captureLogs(t)
  const state = { signature: '2:now', failure: null as Error | null }
  const told: unknown[] = []
  const routes: Route[] = [
    // `selectExamineCandidates`: a batch skipped under its signature now is left out, and
    // one whose photos all have a notice
    {
      match: 'WITH candidate AS',
      reply: (values) => {
        const skipped = values[4] as string[]
        const candidate = {
          batch_id: FAKE_BATCH,
          stream_id: FAKE_STREAM,
          lead_job_id: lead ? LEAD : null,
        }
        const covered = told.length === PHOTOS.length
        return covered || skipped.includes(`${FAKE_BATCH}|${state.signature}`)
          ? []
          : [{ ...candidate, signature: state.signature }]
      },
    },
    // `selectBatchStream`
    { match: /^select "stream_id" from "capture_batch"/, reply: () => [[FAKE_STREAM]] },
    // `lockLeadJob`
    {
      match: `"processing_job"."stage"='examine'`,
      reply: () => {
        if (state.failure) {
          throw state.failure
        }
        return lead ? [[LEAD]] : []
      },
    },
    // `selectUncoveredVersions`: those no notice was sent for
    {
      match: 'SELECT v.evidence_id, v.id AS version_id',
      reply: () => PHOTOS.filter(({ version_id }) => !told.includes(version_id)),
    },
    // The lead's inbox: `selectLineageBatchId`, its locks, `selectLineageBatch` and the append
    {
      match: 'SELECT batch_id FROM public.agent_session_lineage',
      reply: () => [{ batch_id: FAKE_BATCH }],
    },
    { match: /^SELECT 1 FROM public\.\S+( l)? WHERE (l\.)?id=\$1.*FOR UPDATE$/, reply: () => [] },
    {
      match: 'SELECT b.id AS batch_id, b.stream_id',
      reply: () => [
        {
          batch_id: FAKE_BATCH,
          stream_id: FAKE_STREAM,
          actor_id: config.actorId,
          target_id: config.targetId,
          target_context_id: config.targetContextId,
          archived: false,
        },
      ],
    },
    { match: 'SELECT 1 FROM public.agent_session s', reply: () => [{}] },
    { match: 'from "agent_session_inbox"', reply: () => [] },
    {
      match: 'INSERT INTO public.agent_session_inbox(',
      reply: ([, lineage, , kind, payload, key]) => {
        assert.deepEqual([lineage, kind], [LEAD, 'evidence'])
        assert.strictEqual((payload as { version_id: string }).version_id, key)
        told.push(key)
        return []
      },
    },
    // `selectSettings`: nothing is saved, so no provider is on
    { match: 'from "agent_settings"', reply: () => [] },
  ]
  const fake = fakeMediaBatch({ photos: [{ n: 1 }, { n: 2 }], archived, routes })
  const skipped = new Map<string, string>()
  return {
    ...fake,
    told,
    state,
    skipped,
    sweep: () => triggerExamine(fake.pool, config, { skipped }),
    events: () => logs.records.map(({ event }) => event),
    published: () => insertsInto(fake.queries, 'ui_event').length,
  }
}

// How a failure is retried and recorded is in `sweep-failures.test.ts`.
describe('examine-trigger.service', () => {
  test('a lead session is told of each uncovered photo, keyed by its version', async (t) => {
    const { published, sweep, told } = world(t)
    const versions = PHOTOS.map(({ version_id }) => version_id)

    assert.deepEqual(await sweep(), { created: [], notified: versions, failed: [] })
    assert.strictEqual(published(), 1)

    assert.deepEqual(told, versions)
    assert.deepEqual((await sweep()).notified, [])
  })

  test('an archived batch, or one no provider can examine, waits without a word', async (t) => {
    for (const setup of [{ archived: true }, { lead: false }]) {
      const { events, published, sweep } = world(t, setup)

      assert.deepEqual(await sweep(), { created: [], notified: [], failed: [] })
      assert.strictEqual(published(), 0)
      assert.deepEqual(events(), [])
    }
  })

  test('a batch too large for one input is left until it changes', async (t) => {
    const { events, skipped, state, sweep } = world(t)
    // Stands in for the media lock of a lead being created, which refuses too much evidence;
    // the lead here lets the retry be seen
    state.failure = new CaptureError(422, 'media_input_capacity')

    assert.deepEqual((await sweep()).failed, [FAKE_BATCH])
    assert.deepEqual([...skipped], [[FAKE_BATCH, '2:now']])
    assert.deepEqual((await sweep()).failed, [])
    assert.deepEqual(events(), ['examine_trigger_skipped'])

    Object.assign(state, { signature: '1:later', failure: null })
    assert.lengthOf((await sweep()).notified, 2)
  })
})
