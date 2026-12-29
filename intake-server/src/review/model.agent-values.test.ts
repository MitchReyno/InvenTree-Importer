import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  validate,
  type AgentValueSource,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
  type LotAgentUse,
} from '@invimport/contracts'
import { materialize, type LotStageInputs } from '#/review/model.ts'
import { EMPTY_REVIEW_CONTEXT } from '#/capture/review-context.service.ts'

describe('a lot’s agent values in its plan', () => {
  const context = randomUUID()

  function observation(model: string, pk: string, mapping?: object) {
    return {
      id: randomUUID(),
      model,
      pk,
      target_context_id: context,
      label: `${model} ${pk}`,
      observed_at: '2026-12-01T00:00:00.000Z',
      ...(mapping ? { mapping } : {}),
    }
  }
  const ref = (value: ReturnType<typeof observation>) => ({
    observation_id: value.id,
    target_context_id: context,
    model: value.model,
    pk: value.pk,
  })

  const category = observation('category', '81', { kind: 'category' })
  const template = observation('parameter_template', '201', {
    kind: 'parameter_template',
    model_type: 'part.part',
    enabled: true,
  })
  const link = observation('category_parameter', '301', {
    kind: 'category_parameter',
    category_id: '81',
    template_id: '201',
  })
  const location = observation('location', '43')

  /** An agent-made lot taking its estimate, on a Part the operator started. */
  function snapshot() {
    const partId = randomUUID()
    const lotId = randomUUID()
    const spec: CapturePartSpecDto = {
      name: 'Regulator',
      category: ref(category),
      parameters: [],
      manufacturer: null,
      supplier: null,
      tags: [],
    } as unknown as CapturePartSpecDto
    const value = {
      ...EMPTY_CAPTURE,
      id: randomUUID(),
      source_id: randomUUID(),
      title: 'Bench bag',
      revision: '9',
      archived: false,
      updated_at: '2026-12-01T00:00:00.000Z',
      actor_id: randomUUID(),
      target_context_id: context,
      defaults: { quantity: { mode: 'unset' }, location: { mode: 'set', value: ref(location) } },
      parts: [{ id: partId, label: 'Regulator', revision: '2', choice: { mode: 'create', spec } }],
      lots: [
        {
          ...OPERATOR_LOT,
          id: lotId,
          label: 'Regulator tube',
          revision: '2',
          contribution_key: randomUUID(),
          part_subject_id: partId,
          quantity: { mode: 'inherit' },
          location: { mode: 'inherit' },
          origin: 'agent',
          estimated_quantity: '50',
        },
      ],
      notes: [],
      observations: [category, template, link, location],
      cursor: { stream_id: randomUUID(), sequence: '4' },
    } as unknown as CaptureSnapshotDto
    validate('CaptureSnapshot', value)
    return { capture: value, partId, lotId, spec }
  }

  const stage = (lotId: string, agent: LotAgentUse, sources?: AgentValueSource[]) =>
    new Map<string, LotStageInputs>([
      [lotId, { images: [], fills: [], agent, ...(sources ? { sources } : {}) }],
    ])

  const agentValues = (material: ReturnType<typeof materialize>) =>
    (JSON.parse(material.bytes.toString('utf8')) as { agentValues?: unknown }).agentValues

  const facts = (material: ReturnType<typeof materialize>, subjectId: string) =>
    (
      JSON.parse(
        material.subjects.find((item) => item.subjectId === subjectId)!.bytes.toString('utf8'),
      ) as { facts: Record<string, unknown> }
    ).facts

  const codes = (material: ReturnType<typeof materialize>) =>
    material.issues.map((item) => item.code)

  test('without an accepted estimate the lot needs its quantity, as before', () => {
    const { capture, lotId } = snapshot()
    assert.include(codes(materialize(capture, [lotId])), 'quantity_required')
  })

  test('what sessions raised on a lot blocks it and leaves its review facts alone', () => {
    const { capture, lotId } = snapshot()
    const read = (blocks: object) =>
      materialize(
        capture,
        [lotId],
        new Map(),
        EMPTY_REVIEW_CONTEXT,
        new Set(),
        null,
        new Map(),
        new Map(),
        new Map(Object.entries(blocks)),
      )
    const plain = read({ [randomUUID()]: { question: true, problem: true } })
    const blocked = read({ [lotId]: { question: true, problem: true } })
    const added = blocked.issues.filter((item) => !codes(plain).includes(item.code))
    assert.deepEqual(
      added.map((item) => [item.code, item.lot_id]),
      [
        ['question_unanswered', lotId],
        ['agent_problem_open', lotId],
      ],
    )
    // Settling one needs no new review, so none is part of what a review binds.
    assert.deepEqual(blocked.bytes, plain.bytes)
    // A retired lot is never approved, so nothing is raised on it.
    const retired = materialize(
      capture,
      [lotId],
      new Map(),
      { ...EMPTY_REVIEW_CONTEXT, retiredLotIds: new Set([lotId]) },
      new Set(),
      null,
      new Map(),
      new Map(),
      new Map([[lotId, { question: true, problem: true }]]),
    )
    assert.deepEqual(codes(retired), ['lot_retired'])
  })

  test('an accepted estimate is planned as the quantity and bound, with nothing to accept', () => {
    const { capture, lotId } = snapshot()
    const agent: LotAgentUse = {
      values: [{ key: 'quantity', value: '50', used: 'accepted' }],
      quantity: '50',
      held: [],
      unconfirmed: [],
    }
    const material = materialize(
      capture,
      [lotId],
      new Map(),
      EMPTY_REVIEW_CONTEXT,
      new Set(),
      null,
      stage(lotId, agent),
    )
    assert.notInclude(codes(material), 'quantity_required')
    assert.deepEqual(facts(material, lotId).effectiveQuantity, { mode: 'set', value: '50' })
    // The review binds every part of the lot's use of its agent values.
    const digest = (used?: LotAgentUse) =>
      materialize(
        capture,
        [lotId],
        new Map(),
        EMPTY_REVIEW_CONTEXT,
        new Set(),
        null,
        used ? stage(lotId, used) : new Map(),
      )
        .subjects.find((item) => item.subjectId === lotId)!
        .digest.toString('hex')
    const uses = [
      agent,
      { ...agent, values: [{ key: 'quantity', value: '50', used: 'provisional' as const }] },
      { ...agent, values: [{ key: 'quantity', value: '51', used: 'accepted' as const }] },
      { ...agent, unconfirmed: ['packaging' as const] },
      undefined,
    ]
    assert.strictEqual(new Set(uses.map(digest)).size, uses.length)
    assert.strictEqual(digest({ ...agent }), digest(agent))
  })

  test('a held value and an unconfirmed one each block, the held one first', () => {
    const { capture, lotId } = snapshot()
    const held = materialize(
      capture,
      [lotId],
      new Map(),
      EMPTY_REVIEW_CONTEXT,
      new Set(),
      null,
      stage(lotId, {
        values: [],
        held: ['quantity'],
        unconfirmed: ['packaging'],
      }),
    )
    assert.deepEqual(
      codes(held).filter((code) => ['field_unanswered', 'value_unconfirmed'].includes(code)),
      ['field_unanswered', 'value_unconfirmed'],
    )
    // A held estimate leaves the lot with no quantity, which it still needs.
    assert.include(codes(held), 'quantity_required')

    const unconfirmed = materialize(
      capture,
      [lotId],
      new Map(),
      EMPTY_REVIEW_CONTEXT,
      new Set(),
      null,
      stage(lotId, {
        values: [{ key: 'packaging', value: 'Tube', used: 'provisional' }],
        quantity: '50',
        held: [],
        unconfirmed: ['packaging'],
      }),
    )
    assert.deepEqual(
      codes(unconfirmed).filter((code) => code !== 'location_required'),
      ['value_unconfirmed'],
    )
  })

  test('the plan keeps the output behind each accepted value, and the review does not', () => {
    const { capture, lotId } = snapshot()
    const agent: LotAgentUse = {
      values: [{ key: 'quantity', value: '50', used: 'accepted' }],
      quantity: '50',
      held: [],
      unconfirmed: [],
    }
    const from = (proposal: string) =>
      materialize(
        capture,
        [lotId],
        new Map(),
        EMPTY_REVIEW_CONTEXT,
        new Set(),
        null,
        stage(lotId, agent, [
          { field: 'quantity', step: 'examine', proposal_id: proposal },
          { field: 'packaging', step: 'examine', proposal_id: proposal },
        ]),
      )
    const first = from('facts-1')
    assert.deepEqual(agentValues(first), [
      {
        subjectId: lotId,
        proposalId: 'facts-1',
        stage: 'examine',
        fields: ['packaging', 'quantity'],
      },
    ])
    // A newer output giving the same values is another plan, and the same review.
    const second = from('facts-2')
    assert.isFalse(second.bytes.equals(first.bytes))
    assert.deepEqual(
      second.subjects.map((item) => item.digest.toString('hex')),
      first.subjects.map((item) => item.digest.toString('hex')),
    )
    assert.isUndefined(agentValues(materialize(capture, [lotId])))
  })

  test('a Part’s review binds its unconfirmed agent values, whichever output gives them', () => {
    const { capture, partId, lotId } = snapshot()
    const review = (value: string, used: 'accepted' | 'provisional' = 'provisional') =>
      materialize(
        capture,
        [lotId],
        new Map(),
        EMPTY_REVIEW_CONTEXT,
        new Set(),
        null,
        new Map(),
        new Map([[partId, { values: [{ key: 'parameter:template:201', value, used }] }]]),
      )
        .subjects.find((item) => item.subjectId === partId)!
        .digest.toString('hex')
    assert.notStrictEqual(review('20 MHz'), review('16 MHz'))
    assert.notStrictEqual(review('16 MHz', 'accepted'), review('16 MHz'))
    assert.strictEqual(review('16 MHz'), review('16 MHz'))
  })

  test('a created Part is planned and reviewed with its accepted values, and unchanged without', () => {
    const { capture, partId, lotId, spec } = snapshot()
    const plain = materialize(capture, [lotId])
    const parameters = [{ template: ref(template), category_mapping: ref(link), value: '-1.2 V' }]
    const description = 'Adjustable regulator'
    const accepted = {
      spec: { ...spec, description, parameters } as unknown as CapturePartSpecDto,
      sources: [{ field: 'description', step: 'research' as const, proposal_id: 'research-1' }],
    }
    const withAgent = materialize(
      capture,
      [lotId],
      new Map(),
      EMPTY_REVIEW_CONTEXT,
      new Set(),
      null,
      new Map(),
      new Map([[partId, { values: [], filled: accepted }]]),
    )
    const planned = withAgent.parts.find((part) => part.subjectId === partId)!
    assert.strictEqual(planned.spec.parameters.length, 1)
    assert.strictEqual(planned.spec.description, description)
    assert.deepEqual(agentValues(withAgent), [
      { subjectId: partId, proposalId: 'research-1', stage: 'research', fields: ['description'] },
    ])
    // The facts keep the Part as captured, with the accepted values by digest.
    const part = facts(withAgent, partId)
    assert.deepEqual(part.part, capture.parts[0])
    assert.isString(part.agentSha256)
    assert.notProperty(facts(plain, partId), 'agentSha256')
    assert.deepEqual(
      materialize(
        capture,
        [lotId],
        new Map(),
        EMPTY_REVIEW_CONTEXT,
        new Set(),
        null,
        new Map(),
        new Map(),
      ).subjects.map((item) => item.digest.toString('hex')),
      plain.subjects.map((item) => item.digest.toString('hex')),
    )
    assert.notDeepEqual(
      withAgent.subjects.map((item) => item.digest.toString('hex')),
      plain.subjects.map((item) => item.digest.toString('hex')),
    )
  })
})
