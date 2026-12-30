import { assert, describe, test } from 'vitest'
import { cleanupScope, runs } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import type { BatchRecordDto } from '@invimport/contracts'
import { matchOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { recordsWithProcessing } from '#test/support/records-read.ts'
import { researchingLot } from '#test/support/research-lot.ts'
import { ruledJobs, shownJobs } from '#test/support/shown-outputs.ts'

useSystemClock()

const LIVE = ['queued', 'running', 'waiting_for_user', 'interrupted']
const NAMES = ['Red LED 0603', 'LED, red, 0603'] as const

type Lot = Awaited<ReturnType<typeof researchingLot>>

/** The output a record's name is credited to, or undefined when it is the operator's. */
function nameFrom(record: BatchRecordDto) {
  const { origin } = record.fields.find(({ name }) => name === 'name')!
  return origin.kind === 'step' ? origin.proposal_id : undefined
}

/** The outputs a batch's records offer a value from. */
const offering = (records: readonly BatchRecordDto[]) =>
  records.flatMap(({ proposed_values: values = [] }) =>
    values.flatMap((value) => value.proposal_id ?? []),
  )

const event = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant('publish' as const), name: fc.nat(1) }), weight: 5 },
  { arbitrary: fc.record({ kind: fc.constant('amend' as const), mpn: fc.nat(1) }), weight: 3 },
  { arbitrary: fc.constant({ kind: 'settle' as const }), weight: 4 },
  { arbitrary: fc.constant({ kind: 'finish' as const }), weight: 2 },
  {
    arbitrary: fc.record({ kind: fc.constant('fresh' as const), claimed: fc.boolean() }),
    weight: 5,
  },
  { arbitrary: fc.constant({ kind: 'cancel' as const }), weight: 2 },
  { arbitrary: fc.constant({ kind: 'start' as const }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant('identify' as const), mpn: fc.nat(1) }), weight: 2 },
  { arbitrary: fc.constant({ kind: 'count' as const }), weight: 2 },
  { arbitrary: fc.constant({ kind: 'regroup' as const }), weight: 1 },
)
type Event = (typeof event extends fc.Arbitrary<infer T> ? T : never) | { kind: 'retire' }

/** Every run has something to keep before it goes its own way. */
const OPENING: Event[] = [
  { kind: 'publish', name: 0 },
  { kind: 'fresh', claimed: true },
]

const MPNS = ['LTST-C190KRKT', 'LTST-C190KGKT'] as const
const STEPS = 12
/** A run forms its batch and takes its steps, each with a read of Processing and of Records. */
const RUN_MS = 40_000

/** What the runs reached, so a search that never published twice fails instead of passing. */
const seen = new Map<string, number>()
const saw = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1)

/** Does what the event says where it can, and says what became of it. */
async function act(lot: Lot, step: Event, count: number): Promise<string> {
  const { state, attempt } = await lot.now()
  const live = attempt !== null && LIVE.includes(state)
  switch (step.kind) {
    case 'publish':
      return live && (await lot.publish(NAMES[step.name])) ? 'published' : 'not published'
    case 'amend':
      return live && (await lot.amend(MPNS[step.mpn])) ? 'amended' : 'not amended'
    case 'settle':
      await lot.settle()
      return 'settled'
    case 'finish':
      if (live) {
        await lot.end('finished')
      }
      return live ? 'finished' : 'had no session'
    case 'fresh':
      if (!live && state !== 'ready') {
        return 'had no session'
      }
      await lot.end('failed')
      return `${await lot.fresh(step.claimed)} ${step.claimed ? 'claimed' : 'waiting'}`
    case 'cancel':
      return `${await lot.cancel()} ${state}`
    case 'start':
      return String(await lot.start())
    case 'identify':
      await lot.identify(MPNS[step.mpn])
      return 'identified'
    case 'count':
      await lot.count(count)
      return 'counted'
    case 'regroup':
      await lot.regroup()
      return 'regrouped'
    case 'retire':
      await lot.retire()
      return 'retired'
  }
}

/** Every job shows what the rule says, and only an output shown as current is offered from. */
async function holds(lot: Lot) {
  const shown = await shownJobs(lot.batch)
  for (const [id, ruled] of await ruledJobs(lot.batch)) {
    const job = shown.get(id)
    assert.deepEqual(job?.outputs, ruled?.outputs, `job ${id}`)
    if (ruled && job?.outputs.some(([, standing]) => standing === 'stale')) {
      saw('stale shown')
    }
  }
  const current = new Set(
    [...shown.values()].flatMap(({ outputs }) =>
      outputs.flatMap(([id, standing]) => (standing === 'current' ? [id] : [])),
    ),
  )
  const { records } = (
    await recordsWithProcessing(
      lot.batch.fixture.api.pool,
      lot.batch.fixture.config,
      lot.batch.batchId,
    )
  ).records
  for (const id of offering(records)) {
    assert.isTrue(current.has(id), `a value of ${id} is offered`)
  }
  const own = shown.get(lot.jobId)
  if (own && (await lot.now()).attempt === null && own.outputs.length) {
    saw(`${own.state} with outputs`)
  }
}

/** Takes the steps in turn, checking the rule after each. */
async function follow(lot: Lot, kind: string, steps: readonly Event[]) {
  const trace: string[] = []
  try {
    for (const [index, step] of steps.entries()) {
      const outcome = await act(lot, step, 20 + index)
      trace.push(`${JSON.stringify(step)} ${outcome}`)
      saw(`${kind} ${step.kind} ${outcome}`)
      await holds(lot)
    }
  } catch (error) {
    throw new Error(`${String(error)}\ntrace:\n${trace.join('\n')}`, { cause: error })
  }
}

describe('counting-outputs', () => {
  test('a lot started fresh keeps its output until the new session publishes one', async (t) => {
    const lot = await researchingLot(t)
    const first = await lot.publish(NAMES[0])
    assert.ok(first)
    await lot.name(NAMES[0])
    assert.strictEqual(nameFrom((await lot.records()).part), first)

    await lot.end('failed')
    assert.strictEqual(await lot.fresh(false), 'accepted')
    assert.deepEqual(await lot.shown(), { state: 'unclaimed', outputs: [[first, 'current']] })
    assert.strictEqual(nameFrom((await lot.records()).part), first)

    await lot.settle()
    assert.deepEqual((await lot.shown())?.outputs, [[first, 'current']])
    const second = await lot.publish(NAMES[1])
    assert.ok(second)
    assert.deepEqual((await lot.shown())?.outputs, [[second, 'current']])
    const { all, part } = await lot.records()
    assert.notInclude(offering(all), first)
    // The accepted name is no output's now, so it is the operator's.
    assert.isUndefined(nameFrom(part))
  })

  test('a lot takes its own newest session, not the one numbered highest on its group’s first lot', async (t) => {
    const lot = await researchingLot(t, { grouped: true })
    // Two outputs, so the group's message sequence passes the next session's too.
    await lot.publish(NAMES[1])
    const first = await lot.publish(NAMES[0])
    assert.ok(first)
    await lot.end('failed')
    assert.strictEqual(await lot.fresh(true), 'accepted')
    assert.deepEqual((await lot.shown())?.outputs, [[first, 'current']])

    const second = await lot.publish(NAMES[1])
    assert.deepEqual((await lot.shown())?.outputs, [[second, 'current']])
  })

  test('a session that finishes without publishing a kind leaves the lot’s earlier one', async (t) => {
    const lot = await researchingLot(t)
    const first = await lot.publish(NAMES[0])
    assert.ok(first)
    await lot.end('failed')
    assert.strictEqual(await lot.fresh(true), 'accepted')
    const amended = await lot.amend(MPNS[0])
    assert.ok(amended)
    await lot.end('finished')

    assert.deepEqual((await lot.shown())?.outputs, [
      [amended, 'current'],
      [first, 'current'],
    ])
  })

  test('a lot whose wait is cancelled stays listed with its output', async (t) => {
    const lot = await researchingLot(t)
    const first = await lot.publish(NAMES[0])
    assert.ok(first)
    await lot.end('failed')
    await lot.fresh(false)
    assert.strictEqual(await lot.cancel(), 200)

    assert.deepEqual(await lot.shown(), { state: 'cancelled', outputs: [[first, 'current']] })
  })

  test('a stale output still credits the name it gave, and offers nothing', async (t) => {
    const lot = await researchingLot(t)
    const first = await lot.publish(NAMES[0])
    assert.ok(first)
    await lot.name(NAMES[0])
    await lot.end('failed')
    await lot.fresh(false)
    await lot.count(12)

    assert.deepEqual((await lot.shown())?.outputs, [[first, 'stale']])
    const { all, part } = await lot.records()
    assert.strictEqual(nameFrom(part), first)
    assert.notInclude(offering(all), first)
  })

  test('an amendment keeps its level through Start fresh, and never comes back once Match drops it', async (t) => {
    const lot = await researchingLot(t)
    const amended = await lot.amend(MPNS[0])
    assert.ok(amended)
    await lot.settle()
    await lot.end('failed')
    await lot.fresh(false)

    assert.deepEqual((await lot.shown())?.outputs, [[amended, 'current']])
    const { all } = await lot.records()
    const offered = all.flatMap(({ proposed_values: values = [] }) => values)
    assert.deepInclude(
      offered.find(({ field }) => field === 'mpn')!,
      {
        value: MPNS[0],
        proposal_id: amended,
        confidence: 'medium',
      },
    )

    // Examine's new identity replaces what the amendment was merged into.
    await lot.identify(MPNS[1])
    await lot.settle()
    const { fixture, batchId } = lot.batch
    const match = (await matchOf(fixture, batchId)).lots.find(({ lot_id: id }) => id === lot.lotId)!
    assert.notInclude(JSON.stringify(match.merged), amended)
    assert.notInclude(JSON.stringify(await lot.shown()), amended)
  })

  test(
    'random orders of publishing, restarts, Cancel, regroups and corrections show what the rule says',
    { timeout: 2 * runs('intake/counting-outputs') * RUN_MS + 60_000 },
    async (t) => {
      for (const grouped of [false, true]) {
        const variant = grouped ? 'grouped lot' : 'lot'
        await check(
          'intake/counting-outputs',
          variant,
          [fc.array(event, { minLength: STEPS, maxLength: STEPS }), fc.boolean()],
          // Each run drops its database, so a long search holds one at a time.
          (events, retires) =>
            cleanupScope(async (scope) => {
              const lot = await researchingLot(scope, { grouped })
              await follow(lot, variant, [
                ...OPENING,
                ...events,
                ...(retires ? [{ kind: 'retire' as const }] : []),
              ])
            }, t),
        )
      }
      console.log(`counting-outputs: ${JSON.stringify(Object.fromEntries(seen))}`)
      const wanted = process.env.SEQUENCE_REPLAY
        ? []
        : ['grouped lot publish published', 'stale shown']
      for (const what of wanted) {
        assert.isAbove(seen.get(what) ?? 0, 0, `${what}: ${JSON.stringify([...seen])}`)
      }
    },
  )
})
