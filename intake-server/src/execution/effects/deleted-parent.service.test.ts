import { assert, test, describe, vi } from 'vitest'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { settleDeletedParent, type EffectParent } from './deleted-parent.service.ts'
import type { SupportedJournalContext } from './effects-journal.service.ts'
import type { EffectOperation } from './effects-plan.ts'
import type { SupportedState } from './effects-state.service.ts'

describe('deleted-parent', () => {
  const KEY = '00000000-0000-4000-8000-000000000001'
  type Reply = { status: number; bytes: Buffer } | null

  function recorded(name: string) {
    const { status, body } = caseNamed(name).response
    return { status, bytes: Buffer.from(JSON.stringify(body)) }
  }

  function state(fields: Partial<SupportedState> = {}): SupportedState {
    return {
      operationKey: KEY,
      kind: 'part_attachment',
      certainty: 'unknown',
      remotePks: ['13001'],
      createIntentId: '00000000-0000-4000-8000-000000000002',
      verification: 'missing_or_changed',
      rejected: false,
      conflict: null,
      keyOwner: null,
      attributionUnreadable: false,
      linkFacts: null,
      dependencyUnconfirmed: false,
      ...fields,
    }
  }

  /** Runs the rule on one effect, whose parent read gets `reply`; returns what it did. */
  async function settle(
    effect: SupportedState,
    reply: Reply,
    kind: EffectParent['kind'] = 'get_part',
  ) {
    const request = vi.fn(async () => (reply ? { ...reply, intentId: 'read' } : null))
    const record = vi.fn(async () => {})
    await settleDeletedParent(
      { pool: 'apply' } as unknown as ApplyDependencies,
      { runId: 'run' } as unknown as SupportedJournalContext,
      { operationKey: KEY, kind: effect.kind } as EffectOperation,
      undefined,
      { kind, pk: '144', read: () => Promise.reject(new Error('sent outside the journal')) },
      { states: async () => [effect], request, record },
    )
    return { reads: request.mock.calls.length, recorded: record.mock.calls }
  }

  test('a deleted Part or stock item settles the effect with the reason its kind has', async () => {
    const part = recorded('part_read_deleted')
    for (const [kind, reason] of [
      ['part_attachment', 'attachment_parent_missing'],
      ['datasheet_fill', 'attachment_parent_missing'],
      ['part_image', 'part_missing'],
      ['parameter_fill', 'part_missing'],
    ] as const) {
      const settled = await settle(state({ kind }), part)
      assert.deepEqual(settled.recorded, [['apply', 'run', KEY, 'read', reason]] as never, kind)
    }
    const stock = await settle(
      state({ kind: 'stock_attachment' }),
      recorded('stock_read_deleted'),
      'get_stock',
    )
    assert.deepEqual(stock.recorded, [
      ['apply', 'run', KEY, 'read', 'attachment_parent_missing'],
    ] as never)
  })

  test('any other answer about the parent settles nothing', async () => {
    const answers: Reply[] = [
      null,
      recorded('legacy_stock_attachment_route'),
      recorded('stock_read_deleted'),
      recorded('attachment_read_deleted'),
      { status: 404, bytes: Buffer.from('{}') },
      { status: 404, bytes: Buffer.from('<html>Not Found</html>') },
      { status: 401, bytes: recorded('part_read_deleted').bytes },
      { status: 403, bytes: recorded('part_read_deleted').bytes },
      { status: 503, bytes: Buffer.alloc(0) },
      { status: 200, bytes: Buffer.from('{"pk":144}') },
    ]
    for (const answer of answers) {
      const { reads, recorded: conflicts } = await settle(state(), answer)
      assert.strictEqual(reads, 1)
      assert.deepEqual(conflicts, [], `${answer?.status} ${answer?.bytes}`)
    }
  })

  test('only an unknown effect its verification did not find reads the parent', async () => {
    for (const settledState of [
      state({ certainty: 'confirmed', verification: 'missing_or_changed' }),
      state({ certainty: 'none', conflict: 'part_missing' }),
      state({ verification: null }),
      state({ verification: 'matches' }),
    ]) {
      const { reads } = await settle(settledState, recorded('part_read_deleted'))
      assert.strictEqual(reads, 0, `${settledState.certainty}/${settledState.verification}`)
    }
    const unavailable = await settle(
      state({ verification: 'unavailable' }),
      recorded('part_read_deleted'),
    )
    assert.strictEqual(unavailable.recorded.length, 1)
  })
})
