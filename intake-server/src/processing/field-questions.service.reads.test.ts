import type { CaptureSnapshotDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { captureLot, captureSnapshot, TEST_IDS, testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { FAKE_BATCH, FAKE_BINDING, fakeMediaBatch } from '#test/support/fake-media-batch.ts'
import { FieldQuestionChangedError } from '#/capture/model.ts'
import { sha256 } from '#/digest.ts'
import {
  fieldQuestionHooks,
  fieldQuestionsRead,
  identityHoldsStages,
  lotAgentOutcomes,
  lotFieldState,
  proposalFigureStates,
  readStageHolds,
} from './field-questions.service.ts'

const CONFIG = { ...FAKE_BINDING, profileId: 'shared-vm-agent/4' as const, channelSecret: '' }
const NO_FILLS = { fillConfirmations: [] }

/** The lead's sealed input, which says which pipeline the batch runs. */
function leadInput(version: string) {
  const bytes = Buffer.from(
    canonicalRecord({ schema_version: version, profile_id: 'shared-vm-agent/4' }),
  )
  return { manifest_bytes: bytes, manifest_digest: sha256(bytes) }
}

/** A batch no agent has published to: `first` is answered before its empty Processing tables. */
async function client(version = 'bench-intake-input/7', first: readonly Route[] = []) {
  const fake = fakeMediaBatch({
    lots: [TEST_IDS.lot],
    routes: [
      ...first,
      { match: 'SELECT i.manifest_bytes', reply: () => [leadInput(version)] },
      {
        match: /^\s*(select|with)\b[^]*(processing_|agent_settings|agent_batch_pause)/i,
        reply: () => [],
      },
    ],
  })
  return { client: await fake.pool.connect(), queries: fake.queries }
}

/** One agent lot whose quantity the operator set. */
const counted = (lot: object = {}): CaptureSnapshotDto =>
  captureSnapshot({
    id: FAKE_BATCH,
    revision: '2',
    lots: [
      captureLot({ origin: 'agent', revision: '2', quantity: { mode: 'set', value: '7' }, ...lot }),
    ],
  })

async function refusal(act: Promise<unknown>) {
  try {
    await act
  } catch (error) {
    return error
  }
  return undefined
}

const readsSettings = (queries: readonly { text: string }[]) =>
  queries.some(({ text }) => text.includes('agent_settings'))

describe('field questions service reads', () => {
  test('an answer or identity edit from a question no longer asked is refused with those that are', async () => {
    const hooks = fieldQuestionHooks(CONFIG)
    const reader = await client()
    const answer = {
      lot_id: TEST_IDS.lot,
      field: 'quantity' as const,
      basis: 'a'.repeat(64),
      answer: { kind: 'number' as const, value: '50' },
      expected_capture_revision: '2',
    }
    const refused = await refusal(hooks.fieldAnswerChange(reader.client, counted(), answer))
    assert.instanceOf(refused, FieldQuestionChangedError)
    assert.deepEqual((refused as FieldQuestionChangedError).questions, [])

    const basis = { lot_id: TEST_IDS.lot, basis: 'a'.repeat(64) }
    const edit = await refusal(hooks.checkFieldBasis(reader.client, counted(), basis))
    assert.instanceOf(edit, FieldQuestionChangedError)
  })

  test('the operator’s quantity is what a lot was given, and a retired or unknown lot has nothing', async () => {
    const reader = await client()
    const state = await lotFieldState(reader.client, CONFIG, counted(), TEST_IDS.lot)
    assert.deepEqual(state.given, { identity: false, quantity: true })
    assert.deepEqual(state.asked, [])

    const { client: untouched, queries } = await client()
    for (const [capture, lotId] of [
      [counted({ retired: true }), TEST_IDS.lot],
      [counted(), testId('9', 9)],
    ] as const) {
      const none = await lotFieldState(untouched, CONFIG, capture, lotId)
      assert.deepEqual(none.given, { identity: false, quantity: false })
    }
    assert.isEmpty(queries, 'nothing is read for a lot that takes no answer')
  })

  test('review reads each selected lot’s outcomes, and a Part takes nothing when no agent gave a value', async () => {
    const { client: reader, queries } = await client()
    const { outcomes, parts } = await lotAgentOutcomes(
      reader,
      FAKE_BINDING,
      counted(),
      [TEST_IDS.lot],
      {
        lock: true,
        ...NO_FILLS,
      },
    )
    assert.deepEqual([...outcomes.keys()], [TEST_IDS.lot])
    assert.isEmpty(parts)
    // A plan's read holds the settings, so a save waits for it.
    const settings = queries.filter(({ text }) => text.includes('agent_settings'))
    assert.match(settings[0].text, /for share/)
  })

  test('a batch without Match’s pipeline, or that no session has worked on, has no agent outcomes but keeps its blocks', async () => {
    const lots = [TEST_IDS.lot]
    const options = { lock: false, ...NO_FILLS }
    const flagged = [
      { match: /^select "id" from "processing_job"/, reply: () => [{ id: 'job' }] },
      { match: "kind='problem' AND state='open'", reply: () => [{ lot_id: TEST_IDS.lot }] },
    ]
    const unworked = await client('bench-intake-input/7', [
      ...flagged,
      { match: 'SELECT i.manifest_bytes', reply: () => [] },
    ])
    for (const reader of [await client('bench-intake-input/6', flagged), unworked]) {
      const read = await lotAgentOutcomes(reader.client, FAKE_BINDING, counted(), lots, options)
      assert.isEmpty(read.outcomes)
      assert.isFalse(readsSettings(reader.queries))
      assert.deepEqual(Object.fromEntries(read.blocks), {
        [TEST_IDS.lot]: { question: false, problem: true },
      })
    }
  })

  test('the read names its batch and revision', async () => {
    const reader = await client()
    const capture = counted()
    assert.deepEqual(await fieldQuestionsRead(reader.client, CONFIG, capture), {
      batch_id: capture.id,
      capture_revision: '2',
      questions: [],
    })
  })

  test('a stored figure reads as preparing, ready or removed, by its record, field and place', async () => {
    const row = (index: number, render_state: string, removed = false) => ({
      proposal_id: testId('4', 1),
      field: 'quantity',
      figure_index: index,
      render_state,
      removed,
      document: false,
      label: index === 1 ? 'reel.jpg' : null,
      page_width: 100,
      page_height: 200,
    })
    const rows = [row(1, 'ready'), row(2, 'queued'), row(3, 'ready', true)]
    const reader = await client(undefined, [
      { match: 'processing_proposal_figure', reply: () => rows },
    ])
    const states = await proposalFigureStates(reader.client, FAKE_BATCH)
    assert.deepEqual(
      [...states].map(([key, { state }]) => [key.split(':').slice(1).join(':'), state]),
      [
        ['quantity:1', 'ready'],
        ['quantity:2', 'preparing'],
        ['quantity:3', 'removed'],
      ],
    )
    assert.strictEqual(states.get(`${testId('4', 1)}:quantity:1`)?.evidence_label, 'reel.jpg')
  })

  test('only a doubtful identity can hold later stages, and a Low one only while Low values hold', async () => {
    const holds = async (doubt: { undetermined: boolean; low: boolean } | undefined) => {
      const row = {
        ...doubt,
        batch_id: FAKE_BATCH,
        actor_id: FAKE_BINDING.actorId,
        target_id: FAKE_BINDING.targetId,
        target_context_id: FAKE_BINDING.targetContextId,
      }
      const reader = await client(undefined, [
        { match: 'AS undetermined', reply: () => (doubt ? [row] : []) },
        { match: 'SELECT i.manifest_bytes', reply: () => [] },
      ])
      const held = await identityHoldsStages(reader.client, TEST_IDS.lot)
      return { held, settings: readsSettings(reader.queries) }
    }

    assert.deepEqual(await holds(undefined), { held: false, settings: false })
    assert.deepEqual(await holds({ undetermined: false, low: false }), {
      held: false,
      settings: false,
    })
    // Nothing saved, so Low values are provisional: the setting alone decides.
    assert.deepEqual(await holds({ undetermined: false, low: true }), {
      held: false,
      settings: true,
    })
    // An undetermined one holds whatever the setting; with no session's input there is nothing to hold.
    assert.deepEqual(await holds({ undetermined: true, low: false }), {
      held: false,
      settings: false,
    })
  })

  test('holds shared by one read ask about each lot once and read their batch once', async () => {
    const row = {
      undetermined: true,
      low: false,
      batch_id: FAKE_BATCH,
      actor_id: FAKE_BINDING.actorId,
      target_id: FAKE_BINDING.targetId,
      target_context_id: FAKE_BINDING.targetContextId,
    }
    const reader = await client(undefined, [{ match: 'AS undetermined', reply: () => [row] }])
    const holds = readStageHolds(reader.client)
    for (const lotId of [TEST_IDS.lot, testId('9', 9), TEST_IDS.lot]) {
      assert.isFalse(await holds(lotId))
    }
    const asked = (part: string) => reader.queries.filter(({ text }) => text.includes(part)).length
    assert.strictEqual(asked('AS undetermined'), 2, 'one per lot')
    assert.strictEqual(asked('agent_settings'), 1, 'one per batch')
  })
})
