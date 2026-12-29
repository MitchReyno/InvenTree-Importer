import type { PoolClient } from 'pg'
import { valueRef } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { factsRoute, LOT, lotCapture } from '#test/support/lot-facts.ts'
import { lotValues } from './lot-values.ts'
import type { ValueWrite } from './value-notices.ts'
import { relianceNotice, staleBrokenReliance } from './value-reliance.service.ts'

const [RESEARCH, OTHER] = [testId('c', 1), testId('c', 2)]
const [OUTPUT, BUILT_ON_IT] = [testId('b', 2), testId('b', 3)]

/** An answer whose number step set 480. */
const ANSWERED = {
  answered: ['quantity'],
  answer: {
    fields: ['quantity', 'markings'],
    change: {
      kind: 'answer',
      question_id: testId('5', 1),
      answer_id: testId('5', 2),
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'reel', label: 'Reel' } },
      ],
    },
  },
} satisfies Partial<ValueWrite>

/** What one call does once the operator set 480, by the count an output of Research's named. */
async function told(named: string, write: Partial<ValueWrite> = {}) {
  let cascaded = false
  const { pool, queries } = fakePool([
    { match: /^(BEGIN|COMMIT)$/, reply: () => [] },
    factsRoute(),
    {
      match: "jsonb_to_recordset(p.relies_on->'values')",
      reply: () => [
        {
          id: OUTPUT,
          lineage: RESEARCH,
          lot_id: LOT,
          field: 'quantity',
          ref: valueRef(LOT, 'quantity', named),
        },
      ],
    },
    { match: 'INSERT INTO public.processing_proposal_stale', reply: () => [] },
    {
      // `selectProposalsCitingProposals`: one of another session's, which cites that output.
      match: 'unnest($2::uuid[]) AS stale(id)',
      reply: () => {
        const rows = cascaded ? [] : [{ id: BUILT_ON_IT, lineage: OTHER, fields: ['identity'] }]
        cascaded = true
        return rows
      },
    },
    { match: "jsonb->'pinned_proposal_ids'", reply: () => [] },
    {
      match: "->>'schema_version' AS kind",
      reply: ([ids]) => (ids as string[]).map((id) => ({ id, kind: 'research/1' })),
    },
    { match: 'from "agent_session_inbox"', reply: () => [] },
    // `selectLineageFacts`, the append's first read. It finds nobody, so the append ends there.
    { match: 'FROM public.agent_session_lineage l', reply: () => [] },
  ])
  const capture = lotCapture({ mode: 'set', value: '480' })
  const result = await transaction(pool, (client: PoolClient) =>
    staleBrokenReliance(client, {
      capture,
      lotIds: [LOT],
      origin: { by: 'operator' },
      ...write,
    }),
  )
  return {
    ...result,
    reasons: queries
      .filter(({ text }) => text.includes('INSERT INTO public.processing_proposal_stale'))
      .map(({ values }) => values[1]),
    lineages: queries
      .filter(({ text }) => text.includes('FROM public.agent_session_lineage l'))
      .map(({ values }) => values[0]),
  }
}

describe('value-reliance.service', () => {
  test('an output on a changed value goes stale with what cites it, and each session is told', async () => {
    assert.deepEqual(await told('10'), {
      stale: true,
      answered: [],
      reasons: ['operator_correction', 'operator_correction'],
      lineages: [RESEARCH, OTHER],
    })
  })

  test('an output on the value in force stays, and nobody is told', async () => {
    assert.deepEqual(await told('480'), {
      stale: false,
      answered: [],
      reasons: [],
      lineages: [],
    })
  })

  test('the session that asked isn’t told of what the answer gave', async () => {
    const answered = await told('10', { ...ANSWERED, asker: RESEARCH })
    assert.deepEqual(answered.reasons, ['answer_received', 'answer_received'])
    assert.deepEqual(answered.lineages, [OTHER])
    assert.deepEqual(answered.answered, [OTHER])
  })

  test('an answer goes with the value it set, to every session but the one that asked', async () => {
    assert.deepEqual((await told('10', ANSWERED)).answered, [RESEARCH, OTHER])

    const capture = lotCapture({ mode: 'set', value: '480' })
    const { quantity, packaging } = lotValues(capture, LOT, undefined)
    const kinds = (now: typeof quantity, lineage: string, asker?: string) =>
      relianceNotice(
        { capture, lotIds: [LOT], ...ANSWERED, asker },
        [{ id: OUTPUT, lineage: RESEARCH, lotId: LOT, now }],
        lineage,
      )?.changes.map(({ kind }) => kind)
    assert.deepEqual(kinds(quantity, RESEARCH), ['answer', 'value'])
    assert.deepEqual(kinds(quantity, OTHER), ['answer'])
    assert.isUndefined(kinds(quantity, RESEARCH, RESEARCH))
    assert.deepEqual(kinds(packaging, RESEARCH), ['value'], 'the answer set another')
  })

  test('a session that named no changed value is told only that what it relied on is stale', () => {
    const capture = lotCapture({ mode: 'set', value: '480' })
    const { quantity } = lotValues(capture, LOT, undefined)
    const broken = [{ id: OUTPUT, lineage: RESEARCH, lotId: LOT, now: quantity }]
    const write = { capture, lotIds: [LOT] }

    const own = relianceNotice(write, broken, RESEARCH)
    assert.deepEqual(
      own?.changes.map((change) => change.kind),
      ['value'],
    )
    assert.match(own!.reason, /^This lot's quantity is now 480/)

    const other = relianceNotice(write, broken, OTHER)
    assert.deepEqual(other?.changes, [])
    assert.notInclude(other!.reason, 'relies_on.values')
  })

  test('a call that can’t say who changed the value blames nobody', async () => {
    assert.deepEqual((await told('10', { origin: undefined })).reasons, [
      'source_superseded',
      'source_superseded',
    ])
  })
})
