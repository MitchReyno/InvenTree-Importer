import { assert, describe, test } from 'vitest'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import type { inventoryTransport } from '#/inventory/transport.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  EMPTY_PARAMETER,
  EXISTING_PART,
  existingPartPlan,
  supportedState,
} from '#test/support/effects-run-plan.ts'
import {
  ACTOR,
  RUN,
  fakeJournalledRun,
  type Journalled,
} from '#test/support/fake-supported-journal.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import type { SupportedRecovery } from './effects-journal.service.ts'
import type { EffectOperation } from './effects-plan.ts'
import { applyStageEffect, isStageStep } from './stage-effects-apply.service.ts'

useSystemClock()

describe('stage-effects-apply', () => {
  const { plan, steps } = existingPartPlan()
  const WRITE = '00000000-0000-4000-8000-000000000901'
  const ATTACHMENT = '13001'

  type Reply = { status: number; body: unknown }
  const PART_READ: Reply = { status: 200, body: { pk: Number(EXISTING_PART), image: null } }
  const PART_GONE: Reply = caseNamed('part_read_deleted').response
  const ATTACHMENT_GONE: Reply = caseNamed('attachment_read_deleted').response
  /** Read from InvenTree 1.5.0's source (`ParameterDetail`, common/api.py) rather than recorded. */
  const PARAMETER_GONE: Reply = {
    status: 404,
    body: { detail: 'No Parameter matches the given query.' },
  }

  /** Answers each transport call by its method's name; `sent` lists them in order. */
  function fakeTransport(replies: Record<string, Reply>) {
    const sent: string[] = []
    const transport = new Proxy({} as ReturnType<typeof inventoryTransport>, {
      get: (_target, method: string) => async () => {
        sent.push(method)
        const { status, body } = replies[method]
        return new Response(JSON.stringify(body), { status })
      },
    })
    return { sent, transport }
  }

  async function apply(
    step: EffectOperation,
    replies: Record<string, Reply>,
    /** The PK an earlier write may have reached, which makes this run a check of it. */
    verifies: string | null = null,
  ) {
    assert.ok(isStageStep(step))
    const { operationKey, kind } = step
    const sentBefore = {
      operationKey,
      certainty: 'unknown' as const,
      remotePks: [verifies ?? ''],
    }
    const journalled: Journalled =
      verifies === null ? {} : { creates: [{ ...sentBefore, intentId: WRITE, reply: null }] }
    const run = fakeJournalledRun(plan, journalled)
    const recovery: SupportedRecovery | undefined =
      verifies === null
        ? undefined
        : {
            id: '00000000-0000-4000-8000-000000000902',
            runId: RUN,
            operationKey,
            actorId: ACTOR,
            cancelVersion: 0n,
            kind: 'verify_effect',
          }
    const current =
      verifies === null
        ? supportedState({ operationKey, kind })
        : supportedState({ ...sentBefore, kind, createIntentId: WRITE })
    const { sent, transport } = fakeTransport(replies)
    const next = await applyStageEffect(
      {
        pool: run.pool,
        gate: { witness: async () => {} },
      } as unknown as ApplyDependencies,
      { pool: run.pool, runId: RUN, plan, health: async () => {} },
      transport,
      step,
      recovery,
      current,
      [current],
    )
    assert.deepEqual(run.unknown, [])
    assert.ok(run.releases.every(({ discarded }) => !discarded))
    return {
      next,
      sent,
      intents: run
        .rowsOf('executor_supported_intent')
        .map(({ kind, request_bytes: bytes }) => [kind, JSON.parse(String(bytes))]),
      outcomes: run.rowsOf('executor_supported_assessment').map(({ outcome }) => outcome),
      conflicts: run.rowsOf('executor_supported_conflict').map((row) => ({
        reason: row.reason,
        // The read whose reply is the proof.
        provenBy: run
          .rowsOf('executor_supported_intent')
          .findIndex(({ id }) => id === row.intent_id),
      })),
      certainties: run.rowsOf('executor_supported_effect').map(({ certainty }) => certainty),
    }
  }

  const parentRead = ['verify', { kind: 'get_part', step: 'effect_parent', pk: EXISTING_PART }]

  test('checking a parameter gone with its Part settles it on the Part’s own reply', async () => {
    const checked = await apply(
      steps.emptyParameter,
      { readSupported: PARAMETER_GONE, read: PART_GONE },
      EMPTY_PARAMETER,
    )
    assert.strictEqual(checked.next, 'continue')
    assert.deepEqual(checked.sent, ['readSupported', 'read'])
    assert.deepEqual(checked.intents[1], parentRead)
    assert.deepEqual(checked.outcomes, ['missing_or_changed'])
    assert.deepEqual(checked.conflicts, [{ reason: 'part_missing', provenBy: 1 }])
  })

  test('checking a datasheet gone with its Part settles it on the Part’s own reply', async () => {
    const checked = await apply(
      steps.datasheet,
      { readPartAttachmentMetadata: ATTACHMENT_GONE, read: PART_GONE },
      ATTACHMENT,
    )
    assert.strictEqual(checked.next, 'continue')
    assert.deepEqual(checked.sent, ['readPartAttachmentMetadata', 'read'])
    assert.deepEqual(checked.intents[1], parentRead)
    assert.deepEqual(checked.conflicts, [{ reason: 'attachment_parent_missing', provenBy: 1 }])
  })

  test('a deleted parameter on a Part that still exists stays open for another check', async () => {
    const checked = await apply(
      steps.emptyParameter,
      { readSupported: PARAMETER_GONE, read: PART_READ },
      EMPTY_PARAMETER,
    )
    assert.deepEqual(checked.sent, ['readSupported', 'read'])
    assert.deepEqual(checked.conflicts, [])
  })

  test('a parameter that reads back as sent is confirmed without reading its Part', async () => {
    const row = {
      pk: Number(EMPTY_PARAMETER),
      template: 202,
      model_type: 'part.part',
      model_id: Number(EXISTING_PART),
      data: '1%',
    }
    const checked = await apply(
      steps.emptyParameter,
      { readSupported: { status: 200, body: row }, read: PART_GONE },
      EMPTY_PARAMETER,
    )
    assert.deepEqual(checked.sent, ['readSupported'])
    assert.deepEqual(checked.outcomes, ['matches'])
    assert.deepEqual(checked.conflicts, [])
  })

  test('a parameter is written once its Part shows it empty, and the write needs no check', async () => {
    const list = (rows: unknown[]) => ({
      status: 200,
      body: { count: rows.length, next: null, previous: null, results: rows },
    })
    const parameter = (pk: number, template: number, data: string) => ({
      pk,
      template,
      model_type: 'part.part',
      model_id: Number(EXISTING_PART),
      data,
    })
    for (const [step, listed, status] of [
      [steps.newParameter, [], 201],
      [steps.emptyParameter, [parameter(Number(EMPTY_PARAMETER), 202, '')], 200],
    ] as const) {
      const written =
        status === 201
          ? parameter(5502, 201, '4.7 kΩ')
          : parameter(Number(EMPTY_PARAMETER), 202, '1%')
      const applied = await apply(step, {
        read: PART_READ,
        matchList: list([...listed]),
        sendParameterFill: { status, body: written },
      })
      assert.strictEqual(applied.next, 'continue')
      assert.deepEqual(applied.sent, ['read', 'matchList', 'sendParameterFill'])
      assert.deepEqual(applied.certainties, ['confirmed'])
      assert.deepEqual(applied.conflicts, [])
    }
  })

  test('nothing is written to a Part that InvenTree says is deleted', async () => {
    const applied = await apply(steps.newParameter, { read: PART_GONE })
    assert.strictEqual(applied.next, 'stop')
    assert.deepEqual(applied.sent, ['read'])
    assert.deepEqual(applied.certainties, [])
  })
})
