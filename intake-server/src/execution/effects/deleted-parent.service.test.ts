import { assert, test, describe, vi } from 'vitest'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { supportedState } from '#test/support/effects-run-plan.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import {
  settleDeletedCreate,
  settleDeletedParent,
  type EffectParent,
} from './deleted-parent.service.ts'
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

  function state(fields: Partial<SupportedState> = {}) {
    return supportedState({
      operationKey: KEY,
      kind: 'part_attachment',
      certainty: 'unknown',
      remotePks: ['13001'],
      createIntentId: '00000000-0000-4000-8000-000000000002',
      verification: 'missing_or_changed',
      // An image has no record of its own: its write is attributed to its Part.
      ...(fields.kind === 'part_image' ? { remotePks: ['144'] } : {}),
      ...fields,
    })
  }

  /** A parameter's deleted-record 404, read from InvenTree 1.5.0's source rather than recorded. */
  const PARAMETER_GONE = {
    status: 404,
    bytes: Buffer.from('{"detail":"No Parameter matches the given query."}'),
  }
  const ATTACHMENT_GONE = recorded('attachment_read_deleted')

  /** Runs the rule on one effect whose own read answered `own` and whose parent read `reply`. */
  async function settle(
    effect: SupportedState,
    own: Reply,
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
      own && { ...own, intentId: 'own' },
      { kind, pk: '144', read: () => Promise.reject(new Error('sent outside the journal')) },
      { states: async () => [effect], request, record },
    )
    return { reads: request.mock.calls.length, recorded: record.mock.calls }
  }

  /** Answers to a read of `gone`'s record that don't say it was deleted. */
  function unproving(gone: { status: number; bytes: Buffer }): Reply[] {
    return [
      null,
      recorded('legacy_stock_attachment_route'),
      recorded('stock_read_deleted'),
      { status: 404, bytes: Buffer.from('{}') },
      { status: 404, bytes: Buffer.from('<html>Not Found</html>') },
      { status: 401, bytes: gone.bytes },
      { status: 403, bytes: gone.bytes },
      { status: 503, bytes: Buffer.alloc(0) },
      { status: 200, bytes: Buffer.from('{"pk":144}') },
    ]
  }

  test('an effect settles, with its kind’s reason, once it and its parent are both gone', async () => {
    const part = recorded('part_read_deleted')
    for (const [kind, own, reason] of [
      ['part_attachment', ATTACHMENT_GONE, 'attachment_parent_missing'],
      ['datasheet_fill', ATTACHMENT_GONE, 'attachment_parent_missing'],
      ['part_image', null, 'part_missing'],
      ['parameter_fill', PARAMETER_GONE, 'part_missing'],
    ] as const) {
      const settled = await settle(state({ kind }), own, part)
      assert.deepEqual(settled.recorded, [['apply', 'run', KEY, 'read', reason]] as never, kind)
    }
    const stock = await settle(
      state({ kind: 'stock_attachment' }),
      ATTACHMENT_GONE,
      recorded('stock_read_deleted'),
      'get_stock',
    )
    assert.deepEqual(stock.recorded, [
      ['apply', 'run', KEY, 'read', 'attachment_parent_missing'],
    ] as never)
  })

  test('with any other answer about the parent, only a record of its own settles', async () => {
    for (const answer of [...unproving(recorded('part_read_deleted')), ATTACHMENT_GONE]) {
      for (const [kind, own] of [
        ['part_attachment', ATTACHMENT_GONE],
        ['datasheet_fill', ATTACHMENT_GONE],
        ['stock_attachment', ATTACHMENT_GONE],
        ['parameter_fill', PARAMETER_GONE],
      ] as const) {
        const { reads, recorded: conflicts } = await settle(state({ kind }), own, answer)
        assert.strictEqual(reads, 1)
        assert.deepEqual(conflicts, [['apply', 'run', KEY, 'own', 'own_record_missing']] as never)
      }
      const image = await settle(state({ kind: 'part_image' }), null, answer)
      assert.deepEqual([image.reads, image.recorded], [1, []], `${answer?.status}`)
    }
  })

  test('a create or tags update settles on its own model’s 404 alone, and only while unknown', async () => {
    const gone = (model: string) => ({
      intentId: 'own',
      status: 404,
      bytes: Buffer.from(`{"detail":"No ${model} matches the given query."}`),
    })
    const settled = async (effect: SupportedState, own: ReturnType<typeof gone>) => {
      const record = vi.fn(async () => {})
      const deps = { pool: 'apply' } as unknown as ApplyDependencies
      await settleDeletedCreate(deps, { runId: 'run' }, effect, own, record)
      return record.mock.calls
    }
    const models = {
      create_part: 'Part',
      create_stock: 'StockItem',
      create_location: 'StockLocation',
      create_company: 'Company',
      parameter: 'Parameter',
      manufacturer: 'ManufacturerPart',
      supplier: 'SupplierPart',
      stock_tags: 'StockItem',
    }
    for (const [kind, model] of Object.entries(models)) {
      assert.deepEqual(
        await settled(state({ kind }), gone(model)),
        [['apply', 'run', KEY, 'own', 'own_record_missing']] as never,
        kind,
      )
      assert.lengthOf(await settled(state({ kind, certainty: 'confirmed' }), gone(model)), 0)
      assert.lengthOf(await settled(state({ kind }), gone('Attachment')), 0)
      assert.lengthOf(await settled(state({ kind }), { ...gone(model), status: 403 }), 0)
    }
    assert.lengthOf(await settled(state({ kind: 'part_image' }), gone('Part')), 0)
  })

  test('any other answer about the effect’s own record settles nothing, its parent deleted', async () => {
    const part = recorded('part_read_deleted')
    for (const [kind, gone, other] of [
      ['part_attachment', ATTACHMENT_GONE, PARAMETER_GONE],
      ['datasheet_fill', ATTACHMENT_GONE, PARAMETER_GONE],
      ['stock_attachment', ATTACHMENT_GONE, PARAMETER_GONE],
      ['parameter_fill', PARAMETER_GONE, ATTACHMENT_GONE],
    ] as const) {
      for (const own of [...unproving(gone), other, part]) {
        const { reads, recorded: conflicts } = await settle(state({ kind }), own, part)
        assert.deepEqual([reads, conflicts], [0, []], `${kind} ${own?.status} ${own?.bytes}`)
      }
    }
  })

  test('only an unknown effect reads the parent, and an image only after an unmatched check', async () => {
    const part = recorded('part_read_deleted')
    for (const settledState of [
      state({ certainty: 'confirmed' }),
      state({ certainty: 'none', conflict: 'attachment_parent_missing' }),
      state({ kind: 'part_image', verification: null }),
      state({ kind: 'part_image', certainty: 'confirmed', verification: 'matches' }),
    ]) {
      const { reads } = await settle(settledState, ATTACHMENT_GONE, part)
      assert.strictEqual(reads, 0, `${settledState.certainty}/${settledState.verification}`)
    }
    const unavailable = state({ kind: 'part_image', verification: 'unavailable' })
    assert.strictEqual((await settle(unavailable, null, part)).recorded.length, 1)
  })
})
