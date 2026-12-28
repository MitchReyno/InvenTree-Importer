import type { PoolClient } from 'pg'
import { valueRef } from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  examineFacts,
  nextCapture,
  testId,
} from '@invimport/contracts/testing'
import { fakePool, type Route } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { sealed } from './model.ts'
import { valueNotices } from './value-notices.service.ts'

useSystemClock()

const LOT = testId('a', 110)
const LEAD = testId('c', 1)
const FACTS = testId('b', 1)
const RESEARCH = testId('c', 2)
const OUTPUT = testId('b', 2)
const binding = {
  actorId: testId('d', 1),
  targetId: testId('d', 2),
  targetContextId: testId('d', 3),
}

/** A lot whose quantity the operator set. */
const capture = nextCapture(captureSnapshot(), { events: 1, batch: 1 }, (read) => ({
  ...read,
  lots: [captureLot({ id: LOT, quantity: { mode: 'set', value: '480' } })],
  notes: [...read.notes, captureNote({ id: testId('a', 412), subject_id: LOT })],
}))

/** The database as each read finds it, each part changeable: a `/7` lead that counted the lot. */
function world(
  changes: {
    visible?: boolean
    version?: string
    standing?: boolean
    live?: boolean
    /** The quantity an output of Research's named, if any. */
    used?: string
  } = {},
) {
  const {
    visible = true,
    version = 'bench-intake-input/7',
    standing = true,
    live = true,
    used,
  } = changes
  const base = examineFacts()
  const record = sealed({
    ...base,
    subject_id: LOT,
    relies_on: {
      ...base.relies_on,
      sources: base.relies_on.sources.map((source) =>
        source.kind === 'observation_set' ? { ...source, lot_id: LOT } : source,
      ),
    },
  })
  const lead = sealed({ schema_version: version })
  const facts = {
    id: FACTS,
    message_id: testId('b', 4),
    value_bytes: record.bytes,
    value_digest: record.digest,
  }
  const routes: Route[] = [
    { match: /^(BEGIN|COMMIT|ROLLBACK)$/, reply: () => [] },
    { match: 'visible', reply: () => [{ visible }] },
    { match: 'DISTINCT ON (v.subject_id)', reply: () => [facts] },
    {
      match: "jsonb_to_recordset(p.relies_on->'values')",
      reply: () =>
        used
          ? [
              {
                id: OUTPUT,
                lineage: RESEARCH,
                lot_id: LOT,
                field: 'quantity',
                ref: valueRef(LOT, 'quantity', used),
              },
            ]
          : [],
    },
    { match: 'INSERT INTO public.processing_proposal_stale', reply: () => [] },
    { match: 'unnest($2::uuid[]) AS stale(id)', reply: () => [] },
    {
      match: 'processing_input',
      reply: () => [{ manifest_bytes: lead.bytes, manifest_digest: lead.digest }],
    },
    { match: 'AS lead,', reply: () => [{ id: FACTS, lineage: LEAD, lead: true, facts: true }] },
    { match: 'FOR UPDATE', reply: () => [{}] },
    { match: "a.state NOT IN ('cancelled','superseded')", reply: () => (standing ? [{}] : []) },
    { match: 'FROM public.agent_session s WHERE', reply: () => (live ? [{}] : []) },
    { match: "c.change->>'pair'", reply: () => [] },
    { match: 'processing_match', reply: () => [] },
  ]
  return fakePool(routes)
}

/** What the call read last before it stopped, or the statement it went on to write. */
async function judged(
  fake: ReturnType<typeof world>,
  write: Partial<Parameters<typeof valueNotices>[2]> = {},
) {
  const failed = await transaction(fake.pool, (client: PoolClient) =>
    valueNotices(client, binding, { capture, lotIds: [LOT], ...write }),
  ).then(
    () => undefined,
    (error: unknown) => String(error),
  )
  return {
    /** The first statement of the append, which this database doesn't know. */
    appends: failed?.includes('fake_pool_unknown_sql') ?? false,
    reads: (text: string) => fake.queries.some((query) => query.text.includes(text)),
  }
}

describe('value-notices.service', () => {
  test('an override not told before goes on to be appended', async () => {
    const told = await judged(world())
    assert.isTrue(told.reads("c.change->>'pair'"))
    assert.isTrue(told.appends)
  })

  test('a write of no lot, or in an archived batch, reads nothing', async () => {
    for (const write of [{ lotIds: [] }, { capture: { ...capture, archived: true } }]) {
      const fake = world()
      assert.isFalse((await judged(fake, write)).appends)
      assert.deepEqual(
        fake.queries.map((query) => query.text),
        ['BEGIN', 'COMMIT'],
      )
    }
  })

  test('without Processing, or with an earlier lead, no value is judged', async () => {
    for (const changes of [{ visible: false }, { version: 'bench-intake-input/6' }]) {
      const none = await judged(world(changes))
      assert.isFalse(none.reads('DISTINCT ON (v.subject_id)'))
      assert.isFalse(none.appends)
    }
  })

  test('a lot whose values are the agent’s own tells nobody', async () => {
    const own = {
      ...capture,
      lots: capture.lots.map((lot) => ({
        ...lot,
        quantity: { mode: 'set' as const, value: '10' },
      })),
    }
    const none = await judged(world(), { capture: own })
    assert.isTrue(none.reads('DISTINCT ON (v.subject_id)'))
    assert.isFalse(none.reads('AS lead,'))
  })

  test('a session that stopped, or never started, is told nothing', async () => {
    for (const changes of [{ standing: false }, { live: false }]) {
      const none = await judged(world(changes))
      assert.isTrue(none.reads('FOR UPDATE'))
      assert.isFalse(none.reads("c.change->>'pair'"))
      assert.isFalse(none.appends)
    }
  })

  test('an output naming a value no longer in force goes stale, whatever lead the batch has', async () => {
    for (const version of ['bench-intake-input/7', 'bench-intake-input/6']) {
      const told = await judged(world({ version, used: '500' }))
      assert.isTrue(told.reads('INSERT INTO public.processing_proposal_stale'), version)
      const current = await judged(world({ version, used: '480' }))
      assert.isFalse(current.reads('INSERT INTO public.processing_proposal_stale'), version)
    }
  })
})
