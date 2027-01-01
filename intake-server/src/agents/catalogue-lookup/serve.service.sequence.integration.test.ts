import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { cleanupScope, executedTuples, runs } from '@invimport/test-kit'
import { researchSession, type LookupRow } from '#test/support/catalogue-lookups.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { setAutoTags } from '#test/support/batch-routes.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { citations, researchOutput, result } from '#test/support/stage-outputs.ts'
import { OBSERVATION_CAPACITY } from '#/capture/capture.service.ts'
import { appendEvent } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import {
  CATALOGUE_LOOKUPS_PER_ATTEMPT,
  RESEARCH_OBSERVATION_CAPACITY,
  TEMPLATE_OBSERVATION_CAPACITY,
} from './lookup-model.ts'
import { inputOf } from '#test/support/stage-sessions.ts'

useSystemClock()

const SEEDS = Number(process.env.CATALOGUE_LOOKUP_SEEDS ?? runs('intake/catalogue-lookup'))
const STEPS = 30
const EVENTS = [
  'search',
  'search',
  'read',
  'read',
  'web',
  'web',
  'web',
  'hold',
  'release',
  'expire',
  'restart',
  'inventree_down',
  'inventree_up',
  'operator_reads',
  'operator_reads_template',
  'operator_fills',
  'propose',
  'propose',
  'read_tags',
  'read_tags',
  'auto_off',
  'auto_on',
  'propose_tags',
  'propose_tags',
] as const
const NAMES = ['Memory', 'Memory cards', 'Diodes', 'Crystals']
const TAGS = ['memory', 'Surface mount', 'Obsolete', 'Memory module']
const TAG_SEARCHES = ['memory', 'surface', 'obsolete', 'mem', '"surface mount"', undefined]
const SEARCHES = [
  ...['memory', 'diodes', 'crystals', 'cards', '"memory cards"', 'ics'].map((search) => ({
    kind: 'category',
    search,
  })),
  ...['National Semiconductor Corp', 'memory'].map((search) => ({ kind: 'company', search })),
  { kind: 'parameter_template', search: 'access' },
  ...['12', '99'].map((category) => ({ kind: 'category_parameter', category })),
]
const READS = [
  ...['12', '34', '40', '5', '99'].map((pk) => ({ kind: 'category', pk })),
  ...['62', '63', '99'].map((pk) => ({ kind: 'company', pk })),
  ...['71', '72', '73'].map((pk) => ({ kind: 'parameter_template', pk })),
  ...['81', '84', '99'].map((pk) => ({ kind: 'category_parameter', pk })),
]
/** What the operator reads here: this category, and companies above this ID. */
const OPERATOR_CATEGORY = '77'
const OPERATOR_COMPANIES = 1000
/** A template Research reads too, by itself and with link 81. */
const SHARED_TEMPLATE = '71'
const OPERATOR_LABEL = 'Read by the operator'

type T = Parameters<typeof formedBatch>[0]
type Settled = LookupRow & {
  template_observation_id: string | null
  query: string | null
  matches: { name: string }[] | null
  total: number
}

/**
 * One session's lookups against web processes that start, stall and restart, an InvenTree that
 * goes away, expiry, and an operator who reads records meanwhile. Each lands between the tool
 * call's own steps: its request, its wait and its answer. After every step no settled lookup
 * changes, the session stays within its limit, Research adds no record past its allowance, and
 * each published mark is what the answered searches say. The operator also turns Auto tags off and
 * on: only while it is on are tags read or suggested.
 */
async function run(t: T, seed: number, trace: string[]) {
  let random = seed
  const index = (length: number) => {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0
    return Math.floor((random / 4294967296) * length)
  }
  const pick = <V>(from: readonly V[]) => from[index(from.length)]!

  const batch = await formedBatch(t, { autoTags: true })
  const { fixture, batchId } = batch
  const db = fixture.db.pool
  const session = await researchSession(batch)
  const { manifest } = await inputOf(fixture, session.attemptId)
  const { note } = citations(manifest)

  let web = session.web()
  const webs = [web]
  let release = () => {}
  let companies = 0
  let made = 0
  let auto = true
  /** Tag reads, with whether Auto was on when each was asked, and from then on. */
  const tagReads: { asked: boolean; always: boolean; answer: ReturnType<typeof session.look> }[] =
    []
  const settled = new Map<string, string>()
  const calls: { args: { pk?: string }; answer: ReturnType<typeof session.look> }[] = []

  const lookups = async () =>
    (await db.query<Settled>('SELECT * FROM agent_catalogue_lookup ORDER BY created_at,id')).rows

  /**
   * The operator's reads as `saveObservations` (capture.service.ts) saves them: under the batch's
   * lock, each under its event, and none once the batch is full.
   */
  const observe = (rows: { model: string; pk: string; label: string; mapping: object }[]) =>
    transaction(db, async (client) => {
      const { rows: batches } = await client.query<{ stream_id: string }>(
        'SELECT stream_id FROM capture_batch WHERE id=$1 FOR UPDATE',
        [batchId],
      )
      const { rows: held } = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM capture_observation WHERE batch_id=$1',
        [batchId],
      )
      for (const row of rows.slice(0, OBSERVATION_CAPACITY - held[0]!.count)) {
        const id = randomUUID()
        await client.query(
          `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,mapping)
           SELECT $1,id,target_id,target_context_id,$3,$4,$5,$6 FROM capture_batch WHERE id=$2`,
          [id, batchId, row.model, row.pk, row.label, row.mapping],
        )
        const event = { batch_id: batchId, observation_id: id }
        await appendEvent(client, batches[0]!.stream_id, 'capture_observation', event)
      }
    })

  /** The batch's observations in the order they were saved, which its own list doesn't give. */
  const saves = async () => {
    const { rows } = await db.query<{ id: string }>(
      `SELECT convert_from(e.public_bytes,'UTF8')::jsonb->>'observation_id' AS id
       FROM ui_event e JOIN capture_batch b ON b.stream_id=e.stream_id
       WHERE b.id=$1 AND e.kind='capture_observation' ORDER BY e.sequence`,
      [batchId],
    )
    return rows.map(({ id }) => id)
  }

  const fill = async (length: number) => {
    const rows = Array.from({ length }, () => ({
      model: 'company',
      pk: String(OPERATOR_COMPANIES + ++companies),
      label: `Company ${companies}`,
      mapping: { kind: 'company', manufacturer: true, supplier: false },
    }))
    await observe(rows)
  }

  /** Leaves the session room for only a few more lookups, of any kind. */
  const nearLimit = async () => {
    await steps.search()
    await steps.expire()
    const { rowCount } = await db.query(
      `INSERT INTO agent_catalogue_lookup(id,attempt_id,batch_id,actor_id,target_id,
         target_context_id,model,query,expires_at,state,settled_at)
       SELECT gen_random_uuid(),attempt_id,batch_id,actor_id,target_id,target_context_id,
         (ARRAY['category','company','parameter_template'])[n%3+1],'x',now(),'expired',now()
       FROM agent_catalogue_lookup, generate_series(5,$1) AS n`,
      [CATALOGUE_LOOKUPS_PER_ATTEMPT],
    )
    made += rowCount!
  }

  /** A mark worked out here from the stored answers, apart from the code under test. */
  const expected = (rows: Settled[], name: string, model = 'category') => {
    // Only a list of every tag has no query; a record read by its ID has none either.
    const answered = rows.filter(
      (row) =>
        row.model === model && row.state === 'answered' && (row.query !== null || model === 'tag'),
    )
    const lower = name.toLowerCase()
    if (
      answered.some(({ matches }) => matches!.some((found) => found.name.toLowerCase() === lower))
    ) {
      return 'name_exists'
    }
    return answered.some(
      ({ query, matches, total }) =>
        total === matches!.length &&
        (query === null ||
          (!query.includes('"') && query.split(' ').every((word) => lower.includes(word)))),
    )
      ? 'checked'
      : 'unchecked'
  }

  const propose = async (name: string) => {
    const before = expected(await lookups(), name)
    const category = {
      choice: 'proposed_new',
      name,
      reason: 'None fits.',
      sources: [note],
      confidence: 'low',
    }
    const published = await result(
      session.session.propose(session.token, {
        proposal: researchOutput(session.lot.id, manifest, { category }),
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const { rows } = await db.query<{ category_check: string }>(
      `SELECT p.category_check FROM processing_proposal p
       JOIN agent_session_outbox o ON o.payload->>'proposal_id'=p.id::text
       WHERE p.attempt_id=$1 AND p.category_check IS NOT NULL ORDER BY o.seq DESC LIMIT 1`,
      [session.attemptId],
    )
    // A lookup may be answered while the proposal is published, so either reading is right.
    assert.include([before, expected(await lookups(), name)], rows[0]!.category_check, name)
  }

  const latestTagChecks = async () => {
    const { rows } = await db.query<{ id: string; tag_checks: string[] | null }>(
      `SELECT p.id,p.tag_checks FROM processing_proposal p
       JOIN agent_session_outbox o ON o.payload->>'proposal_id'=p.id::text
       WHERE p.attempt_id=$1 ORDER BY o.seq DESC LIMIT 1`,
      [session.attemptId],
    )
    return rows[0]
  }

  const proposeTags = async (names: string[]) => {
    const [before, latest] = [await lookups(), await latestTagChecks()]
    const tags = names.map((name) => ({ name, sources: [note], confidence: 'medium' }))
    const published = await result(
      session.session.propose(session.token, {
        proposal: researchOutput(session.lot.id, manifest, { tags }),
      }),
    )
    assert.strictEqual(published.ok, auto, JSON.stringify(published))
    const now = await latestTagChecks()
    if (!auto) {
      assert.strictEqual(published.error, 'validation_failed')
      assert.deepEqual(now, latest)
      return
    }
    const after = await lookups()
    assert.strictEqual(now!.tag_checks?.length, names.length)
    for (const [at, name] of names.entries()) {
      const marks = [expected(before, name, 'tag'), expected(after, name, 'tag')]
      assert.include(marks, now!.tag_checks![at], name)
    }
  }

  const turnAuto = async (on: boolean) => {
    if (!on) {
      for (const read of tagReads) {
        read.always = false
      }
    }
    await setAutoTags(fixture, batchId, on)
    auto = on
  }

  const check = async () => {
    const rows = await lookups()
    assert.isAtMost(rows.length, CATALOGUE_LOOKUPS_PER_ATTEMPT)
    for (const row of rows.filter(({ state }) => state !== 'pending')) {
      const value = JSON.stringify([
        row.state,
        row.matches,
        row.total,
        row.observation_id,
        row.template_observation_id,
      ])
      assert.strictEqual(settled.get(row.id) ?? value, value, `${row.id} changed once settled`)
      settled.set(row.id, value)
    }
    const observations = await session.observations()
    const operators = ({ model, pk, label }: { model: string; pk: string; label: string }) =>
      label === OPERATOR_LABEL ||
      (model === 'company' ? Number(pk) > OPERATOR_COMPANIES : pk === OPERATOR_CATEGORY)
    // Research saves nothing once the batch holds its allowance, which is lower for templates.
    assert.isAtMost(observations.length, OBSERVATION_CAPACITY)
    const order = await saves()
    const beyond = observations.filter((item) => {
      const ofTemplate = item.model === 'parameter_template' || item.model === 'category_parameter'
      const capacity = ofTemplate ? TEMPLATE_OBSERVATION_CAPACITY : RESEARCH_OBSERVATION_CAPACITY
      const place = order.indexOf(item.id)
      assert.notStrictEqual(place, -1)
      return !operators(item) && place >= capacity
    })
    assert.deepEqual(beyond, [])
    // Never half a pair: a link Research saved has its template in the batch.
    for (const { model, mapping } of observations) {
      if (model === 'category_parameter' && mapping?.kind === 'category_parameter') {
        const { template_id } = mapping
        assert.isTrue(
          observations.some(
            (item) => item.model === 'parameter_template' && item.pk === template_id,
          ),
        )
      }
    }
  }

  const steps: Record<(typeof EVENTS)[number], () => unknown> = {
    search: async () => {
      calls.push({ args: {}, ...(await session.asking(pick(SEARCHES))) })
      made += 1
    },
    read: async () => {
      const args = pick(READS)
      calls.push({ args, ...(await session.asking(args)) })
      made += 1
    },
    web: async () => {
      await web.pass()
      await new Promise((resolve) => setTimeout(resolve, index(30)))
    },
    hold: () => {
      release()
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      session.target.state.pause = () => held
    },
    release: () => {
      release()
      session.target.state.pause = async () => {}
    },
    expire: () =>
      db.query(
        `UPDATE agent_catalogue_lookup SET expires_at=clock_timestamp()-interval '1 second'
         WHERE state='pending'`,
      ),
    // The earlier process may still settle what it had started, as one draining would.
    restart: () => {
      web = session.web()
      webs.push(web)
    },
    inventree_down: () => {
      session.target.state.down = true
    },
    inventree_up: () => {
      session.target.state.down = false
    },
    operator_reads: () =>
      observe([
        {
          model: 'category',
          pk: OPERATOR_CATEGORY,
          label: 'Relays',
          mapping: { kind: 'category' },
        },
      ]),
    operator_reads_template: () =>
      observe([
        {
          model: 'parameter_template',
          pk: SHARED_TEMPLATE,
          label: OPERATOR_LABEL,
          mapping: { kind: 'parameter_template', model_type: null, enabled: true },
        },
      ]),
    operator_fills: async () => {
      const held = (await session.observations()).length
      if (held < 95) {
        await fill(Math.min(20, 95 - held))
      }
    },
    propose: () => propose(pick(NAMES)),
    read_tags: async () => {
      const asked = auto
      const search = pick(TAG_SEARCHES)
      const { answer } = await session.asking(search ? { search } : {}, 'read_tags')
      tagReads.push({ asked, always: asked, answer })
      made += 1
    },
    auto_off: () => turnAuto(false),
    auto_on: () => turnAuto(true),
    propose_tags: () => {
      const first = index(TAGS.length)
      return proposeTags([TAGS[first]!, ...(index(2) ? [TAGS[(first + 1) % TAGS.length]!] : [])])
    },
  }

  /** Ends every wait and joins every read, so none outlives the database. */
  const settle = async () => {
    await steps.release()
    await steps.expire()
    await Promise.allSettled([...calls, ...tagReads].map(({ answer }) => answer))
    await Promise.all(webs.map((server) => server.idle()))
  }

  try {
    if (index(3) === 0) {
      await fill(pick([TEMPLATE_OBSERVATION_CAPACITY, RESEARCH_OBSERVATION_CAPACITY]) - 1)
    }
    if (seed % 2 === 0) {
      await nearLimit()
    }
    for (let step = 0; step < STEPS; step += 1) {
      const event = pick(EVENTS)
      trace.push(event)
      await steps[event]()
      await check()
    }

    await settle()
    const rowsBefore = await lookups()
    for (const { args, answer } of calls) {
      const given = await answer
      if (given.ok && args.pk) {
        const observations = await session.observations()
        const cited = given.vocabulary!.entries.map(({ reference }) =>
          observations.find(({ id }) => id === reference.observation_id),
        )
        assert.notInclude(cited, undefined)
        // Each reference is to what the lookup read, never to an operator's read of the same record.
        assert.isFalse(cited.some((read) => read!.label === OPERATOR_LABEL))
      } else if (!given.ok) {
        assert.include(
          ['validation_failed', 'capacity_reached', 'tool_unavailable'],
          given.error as string,
        )
      }
    }
    for (const { asked, always, answer } of tagReads) {
      const given = await answer
      if (always || !asked) {
        assert.strictEqual(given.ok, asked, JSON.stringify(given))
      }
      assert.isTrue(given.ok || given.error === 'tool_not_allowed', JSON.stringify(given))
    }
    await check()
    assert.isAtMost(rowsBefore.length, made)
    assert.isEmpty((await lookups()).filter(({ state }) => state === 'pending'))
  } finally {
    await settle()
  }
}

describe('catalogue-lookup-sequence', () => {
  test(
    'a lookup settles once, within its limits, whatever lands during it',
    { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 300_000 },
    async (t) => {
      const trace: string[] = []
      const executed = executedTuples('intake/catalogue-lookup', 'one-session')
      let seed = 0
      try {
        for (seed = 1; seed <= SEEDS; seed += 1) {
          trace.length = 0
          executed.add(seed, STEPS)
          // Each seed drops its database before the next, so a deep run holds one at a time.
          await cleanupScope((step) => run(step, seed, trace), t)
        }
      } catch (cause) {
        throw new Error(`seed ${seed}: ${trace.join(', ')}`, { cause })
      } finally {
        executed.report()
      }
    },
  )
})
