import { assert, describe, test } from 'vitest'
import {
  type CaptureSnapshotDto,
  type ExamineFactsV1Dto,
  type ExamineIdentityV2Dto,
} from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  examineFacts,
  examineIdentity,
  nextCapture,
  processingJob,
  processingSnapshot,
  testId,
} from '@invimport/contracts/testing'
import {
  changedLots,
  operatorFacts,
  operatorIdentityOf,
  overridesOf,
  placedFields,
  withLatestFacts,
  type DecidedPart,
  type OperatorIdentity,
} from './value-notices.ts'

const LOT = testId('a', 110)
const PART = testId('a', 120)
const COMPANY = testId('a', 130)

/** A batch whose one lot was added with these fields, on a Part with this choice. */
function captured(
  lot: object = {},
  more: { choice?: object; stock?: object; observations?: object[] } = {},
): CaptureSnapshotDto {
  const events = 1 + (more.observations?.length ?? 0)
  return nextCapture(captureSnapshot(), { events, batch: 1 }, (read) => ({
    ...read,
    lots: [captureLot({ id: LOT, ...(more.choice ? { part_subject_id: PART } : {}), ...lot })],
    notes: [...read.notes, captureNote({ id: testId('a', 412), subject_id: LOT })],
    ...(more.choice
      ? { parts: [{ id: PART, revision: '1', label: 'Part', choice: more.choice }] as never }
      : {}),
    ...(more.stock ? { stock: more.stock as never } : {}),
    ...(more.observations ? { observations: more.observations as never } : {}),
  }))
}

const observed = {
  id: COMPANY,
  target_context_id: testId('a', 3),
  observed_at: '2026-01-01T00:00:00.000Z',
}

const company = {
  ...observed,
  model: 'company',
  pk: '61',
  label: 'Lite-On',
  mapping: { kind: 'company', manufacturer: true, supplier: false },
}

const reference = { observation_id: COMPANY, target_context_id: testId('a', 3) }

const created = (mpn: string) => ({
  mode: 'create',
  spec: {
    name: 'LED',
    category: { ...reference, model: 'category', pk: '81' },
    parameters: [],
    manufacturer: {
      company: { ...reference, model: 'company', pk: '61' },
      mpn,
    },
    supplier: null,
    tags: [],
  },
})

/** A record about the lot, citing its own observation set. */
const about = <T extends { relies_on: { sources: readonly { kind: string }[] } }>(
  record: T,
): T => ({
  ...record,
  subject_id: LOT,
  relies_on: {
    ...record.relies_on,
    sources: record.relies_on.sources.map((source) =>
      source.kind === 'observation_set' ? { ...source, lot_id: LOT } : source,
    ),
  },
})

/** The fields the model places for Examine's facts and identity, and what is overridden in them. */
function overrides(
  read: CaptureSnapshotDto,
  given: {
    facts?: Partial<ExamineFactsV1Dto>
    candidate?: { mpn?: string; manufacturer?: string }
  },
  identity?: OperatorIdentity,
  answered: Parameters<typeof overridesOf>[5] = [],
) {
  const base = examineIdentity()
  const { mpn, manufacturer } = given.candidate ?? {}
  const [{ mpn: _mpn, manufacturer: _maker, ...first }] = base.candidates
  const identified = about({
    ...base,
    candidates: [{ ...first, ...(mpn ? { mpn } : {}), ...(manufacturer ? { manufacturer } : {}) }],
  } as ExamineIdentityV2Dto)
  const job = processingJob({
    subject_id: null,
    stage: 'examine',
    state: 'ready',
    can_cancel: false,
    proposals: given.candidate
      ? ([
          {
            id: testId('b', 2),
            message_id: testId('b', 3),
            value: identified,
            currentness: { state: 'current' },
          },
        ] as never)
      : [],
  })
  const facts = given.facts
    ? [
        {
          id: testId('b', 1),
          messageId: testId('b', 4),
          value: about(examineFacts(given.facts)),
        },
      ]
    : []
  const processing = withLatestFacts(processingSnapshot(read, { jobs: [job] }), facts)
  const outputs = new Map(
    processing.jobs.flatMap((job) => job.proposals.map((item) => [item.id, item.value] as const)),
  )
  const placed = placedFields({ capture: read, processing }, LOT)
  return overridesOf(read, LOT, placed, outputs, identity, answered)
}

const shown = (found: ReturnType<typeof overrides>) =>
  found.map((item) => [item.field, item.agentText, item.operatorText, item.via])

describe('value-notices', () => {
  describe('facts', () => {
    test('a value the operator set over Examine’s is an override, and the same value none', () => {
      const set = (value: string) => captured({ quantity: { mode: 'set', value } })
      assert.deepEqual(shown(overrides(set('480'), { facts: {} })), [
        ['quantity', '10', '480', 'edit'],
      ])
      assert.deepEqual(shown(overrides(set('480'), { facts: {} }, undefined, ['quantity'])), [
        ['quantity', '10', '480', 'answer'],
      ])
      assert.deepEqual(overrides(set('10'), { facts: {} }), [])
    })

    test('a quantity never given overrides nothing, and one cleared does', () => {
      assert.deepEqual(overrides(captured({ quantity: { mode: 'unset' } }), { facts: {} }), [])
      const cleared = captured({ quantity: { mode: 'clear' } })
      assert.lengthOf(overrides(cleared, { facts: {} }), 1)
      assert.deepEqual(operatorFacts(cleared, LOT), ['quantity'])
      assert.deepEqual(operatorFacts(captured(), LOT), [])
    })

    test('the latest record stands in for any the read holds', () => {
      const read = captured({ quantity: { mode: 'set', value: '480' } })
      const current = processingSnapshot(read, {
        jobs: [
          processingJob({
            subject_id: null,
            stage: 'examine',
            state: 'ready',
            can_cancel: false,
            proposals: [
              {
                id: testId('b', 9),
                message_id: testId('b', 8),
                value: about(examineFacts()),
                currentness: { state: 'current' },
              },
            ] as never,
          }),
        ],
      })
      const ids = withLatestFacts(current, [
        { id: testId('b', 1), messageId: testId('b', 4), value: about(examineFacts()) },
      ]).jobs.flatMap((job) => job.proposals.map((proposal) => proposal.id))
      assert.deepEqual(ids, [testId('b', 1)])
    })
  })

  describe('identity', () => {
    const candidate = { mpn: 'LTST-C191KRKT', manufacturer: 'Vishay' }

    test('the operator’s own Part gives its MPN and maker', () => {
      const read = captured({}, { choice: created('LTST-C190'), observations: [company] })
      const identity = operatorIdentityOf(read, LOT, undefined)
      const company61 = { value: { company_pk: '61' }, name: 'Lite-On' }
      assert.deepEqual(identity, {
        kind: 'edit',
        mpns: ['LTST-C190'],
        makers: [company61],
        shared: { mpn: 'LTST-C190', maker: company61 },
      })
      assert.deepEqual(shown(overrides(read, { candidate }, identity)), [
        ['mpn', 'LTST-C191KRKT', 'LTST-C190', 'edit'],
        ['manufacturer', 'Vishay', 'Lite-On', 'edit'],
      ])
    })

    const linked = captured(
      {},
      {
        choice: {
          mode: 'set',
          value: { ...reference, model: 'part', pk: '415' },
        },
        observations: [{ ...observed, model: 'part', pk: '415', label: 'LED' }],
      },
    )
    const listing = (
      rows: [mpn: string | undefined, pk: string, name: string][],
      complete = true,
    ): DecidedPart['identity'] => ({
      part_pk: '415',
      makers: rows.map(([mpn, pk, name]) => ({
        ...(mpn ? { mpn } : {}),
        manufacturer: { pk, name },
      })),
      complete,
    })
    const decided = (more: Partial<DecidedPart> = {}): DecidedPart => ({
      decision: 'add_stock',
      targetPartPk: '415',
      identity: listing([['LTST-C190', '61', 'Lite-On']]),
      ...more,
    })

    test('only a decision that adds to the lot’s Part gives that Part’s', () => {
      assert.strictEqual(operatorIdentityOf(linked, LOT, decided())?.kind, 'match')
      assert.strictEqual(
        operatorIdentityOf(linked, LOT, decided({ decision: 'fill_gaps' }))?.kind,
        'match',
      )
      for (const none of [
        undefined,
        decided({ decision: 'new_part' }),
        decided({ targetPartPk: '416' }),
        decided({ identity: undefined }),
      ]) {
        assert.strictEqual(operatorIdentityOf(linked, LOT, none), undefined)
      }
    })

    test('a decided Part replaces only what it lists and what differs', () => {
      const against = (identity: DecidedPart['identity']) =>
        shown(
          overrides(linked, { candidate }, operatorIdentityOf(linked, LOT, decided({ identity }))),
        ).map(([field, , operator, via]) => [field, operator, via])
      assert.deepEqual(against(decided().identity), [
        ['mpn', 'LTST-C190', 'match'],
        ['manufacturer', 'Lite-On', 'match'],
      ])
      // A spelling Match reads as the same part number, and a Part that lists no maker.
      assert.deepEqual(against(listing([['ltst-c191 krkt', '9', 'Vishay Semiconductors']])), [])
      assert.deepEqual(against(listing([])), [])
      assert.deepEqual(against(listing([[undefined, '61', 'Lite-On']])), [
        ['manufacturer', 'Lite-On', 'match'],
      ])
    })

    test('a Part that lists several replaces only what none of them is, with what they share', () => {
      const against = (rows: Parameters<typeof listing>[0], complete?: boolean) =>
        shown(
          overrides(
            linked,
            { candidate },
            operatorIdentityOf(linked, LOT, decided({ identity: listing(rows, complete) })),
          ),
        ).map(([field, , operator]) => [field, operator])
      const [liteOn, kingbright]: [string, string][] = [
        ['61', 'Lite-On'],
        ['8', 'Kingbright'],
      ]
      // The agent's MPN and maker are each one the Part lists, though not on one row.
      assert.deepEqual(
        against([
          ['LTST-C191KRKT', ...liteOn],
          ['VLMS1500', '9', 'Vishay'],
        ]),
        [],
      )
      assert.deepEqual(
        against([
          ['LTST-C190', ...liteOn],
          ['APT2012', ...kingbright],
        ]),
        [],
      )
      assert.deepEqual(
        against([
          ['LTST-C190', ...liteOn],
          ['ltst-c190', ...kingbright],
        ]),
        [['mpn', 'LTST-C190']],
      )
      // The same text whatever order they were read in, so the pair is told once.
      assert.deepEqual(
        against([
          ['ltst-c190', ...kingbright],
          ['LTST-C190', ...liteOn],
        ]),
        [['mpn', 'LTST-C190']],
      )
      assert.deepEqual(
        against([
          ['LTST-C190', ...liteOn],
          ['LTST-C150', ...liteOn],
        ]),
        [['manufacturer', 'Lite-On']],
      )
      // A row with no MPN doesn't share the other's.
      assert.deepEqual(
        against([
          ['LTST-C190', ...liteOn],
          [undefined, ...kingbright],
        ]),
        [],
      )
      // One of more than were read says nothing of the rest.
      assert.deepEqual(against([['LTST-C190', ...liteOn]], false), [])
    })
  })

  test('a write’s lots are those whose own rows, Part or inherited defaults it changed', () => {
    const before = captured({ quantity: { mode: 'set', value: '10' } })
    const lots = (change: Partial<CaptureSnapshotDto>) =>
      changedLots(before, { ...before, ...change })
    assert.deepEqual(lots({}), [])
    assert.deepEqual(lots({ revision: '99' }), [])
    const [lot] = before.lots
    const quantity = { mode: 'set' as const, value: '11' }
    assert.deepEqual(lots({ lots: [{ ...lot, quantity }] }), [LOT])
    assert.deepEqual(lots({ lots: [{ ...lot, quantity, retired: true }] }), [])
    assert.deepEqual(lots({ defaults: { ...before.defaults, quantity } }), [LOT])
  })
})
