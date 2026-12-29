import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { observe } from '#test/support/batch-routes.ts'
import { existingPartBatch, PART_144 } from '#test/support/existing-part-batch.ts'
import { orderedSettings, orderSetting } from '#test/support/order-settings.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { captureService } from '#/capture/capture.service.ts'
import { validate, type CaptureSnapshotDto, type CaptureContextDto } from '@invimport/contracts'

useSystemClock()

describe('capture-settings', () => {
  async function checked(value: Promise<unknown>): Promise<CaptureSnapshotDto> {
    const result = await value
    validate('CaptureSnapshot', result)
    return result as CaptureSnapshotDto
  }

  const context: CaptureContextDto = {
    supplier: { mode: 'unset' },
    purchase_date: { mode: 'set', value: '2026-11-03' },
    tags: { mode: 'set', value: ['incoming', 'packet A'] },
  }

  test('settings save is atomic and preserves context, exact values and request identity', async () => {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const repo = captureService(db.pool, {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    })
    try {
      let saved = await checked(
        repo.create(randomUUID(), { title: 'Original', note: 'Keep packets separate' }),
      )
      // A batch with nothing saved still carries every field.
      assert.deepInclude(saved, {
        context: [],
        settings_intent: null,
        setting_notes: [],
        reference_drafts: [],
        catalogue_drafts: [],
        creation_notices: [],
        group_locations: [],
        stock: { defaults: {}, lots: [] },
        evidence_observations: [],
      })
      const key = randomUUID()
      const input = {
        expected_revision: saved.revision,
        change: {
          kind: 'settings' as const,
          title: 'New title',
          quantity: { mode: 'set' as const, value: '9007199254740.123456' },
          location: { mode: 'clear' as const },
          context,
          note: 'Counted exactly',
        },
      }
      saved = await checked(repo.edit(saved.id, key, input))
      assert.strictEqual(saved.title, 'New title')
      assert.deepEqual(saved.defaults.quantity, input.change.quantity)
      assert.deepEqual(saved.context[0].value, context)
      assert.strictEqual(saved.context[0].actor_id, identity.actor)
      assert.strictEqual(saved.notes.at(-1)?.text, 'Counted exactly')
      assert.deepEqual(await repo.read(saved.id), saved)
      assert.deepEqual(await repo.edit(saved.id, key, input), saved)
      await expect(
        repo.edit(saved.id, key, { ...input, change: { ...input.change, title: 'Other' } }),
      ).rejects.toThrow()
      for (const invalid of [
        { ...context, purchase_date: { mode: 'set' as const, value: '2026-02-30' } },
        {
          ...context,
          supplier: {
            mode: 'set' as const,
            value: {
              model: 'company' as const,
              pk: '9007199254740993',
              observation_id: randomUUID(),
              target_context_id: identity.context,
            },
          },
        },
      ]) {
        await expect(
          repo.edit(saved.id, randomUUID(), {
            expected_revision: saved.revision,
            change: {
              kind: 'settings',
              title: 'Must roll back',
              context: invalid,
              note: 'Must not append',
            },
          }),
        ).rejects.toThrow()
        assert.deepEqual(await repo.read(saved.id), saved)
      }
      await expect(repo.edit(saved.id, randomUUID(), input)).rejects.toThrow()
    } finally {
      await db.dispose()
    }
  })

  test('supplier observations and explicit lot context are target-bound, inherited defaults retain independent versions', async () => {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const repo = captureService(db.pool, {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    })
    try {
      let saved = await checked(repo.create(randomUUID(), { title: 'Context', note: '' }))
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: {
            kind: 'add_lot',
            label: 'Packet',
            note: '',
            part_subject_id: null,
          },
        }),
      )
      const observation = {
        id: randomUUID(),
        model: 'company' as const,
        pk: '9007199254740993',
        label: 'Supplier',
        target_context_id: identity.context,
        observed_at: '2026-11-03T00:00:00.000Z',
        mapping: { kind: 'company' as const, manufacturer: false, supplier: true },
      }
      await repo.observe(saved.id, randomUUID(), observation)
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: {
            kind: 'settings',
            context: {
              ...context,
              supplier: {
                mode: 'set',
                value: {
                  model: 'company',
                  pk: observation.pk,
                  observation_id: observation.id,
                  target_context_id: identity.context,
                },
              },
            },
          },
        }),
      )
      const notSupplier = {
        ...observation,
        id: randomUUID(),
        pk: '9007199254740994',
        mapping: { kind: 'company' as const, manufacturer: true, supplier: false },
      }
      await repo.observe(saved.id, randomUUID(), notSupplier)
      await expect(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: {
            kind: 'settings',
            context: {
              ...context,
              supplier: {
                mode: 'set',
                value: {
                  model: 'company',
                  pk: notSupplier.pk,
                  observation_id: notSupplier.id,
                  target_context_id: identity.context,
                },
              },
            },
          },
        }),
      ).rejects.toThrow(/invalid_supplier_reference/)
      await expect(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: {
            kind: 'settings',
            context: {
              ...context,
              supplier: {
                mode: 'set',
                value: {
                  model: 'company',
                  pk: observation.pk,
                  observation_id: observation.id,
                  target_context_id: randomUUID(),
                },
              },
            },
          },
        }),
      ).rejects.toThrow(/invalid_reference/)
      const defaultRecord = saved.context![0]
      const lotContext = {
        supplier: { mode: 'clear' as const },
        purchase_date: { mode: 'inherit' as const },
        tags: { mode: 'unknown' as const },
      }
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'lot', id: saved.lots[0].id, context: lotContext },
        }),
      )
      assert.deepEqual(
        saved.context!.find((record) => record.subject_id === saved.lots[0].id)!.value,
        lotContext,
      )
      assert.deepEqual(
        saved.context!.find((record) => record.subject_id === null),
        defaultRecord,
      )
      const overrideRecord = saved.context!.find((record) => record.subject_id === saved.lots[0].id)
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: {
            kind: 'settings',
            context: { ...context, tags: { mode: 'set', value: ['changed default'] } },
          },
        }),
      )
      assert.deepEqual(
        saved.context!.find((record) => record.subject_id === saved.lots[0].id),
        overrideRecord,
      )
      const retained = saved
      await expect(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'lot', id: randomUUID(), context: lotContext },
        }),
      ).rejects.toThrow()
      assert.deepEqual(await repo.read(saved.id), retained)
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'batch', archived: true },
        }),
      )
      await expect(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'settings', title: 'Blocked' },
        }),
      ).rejects.toThrow()
    } finally {
      await db.dispose()
    }
  })

  test('splitting physical lots preserves explicit human context on the new children', async () => {
    const { transaction } = await import('#/db/database.ts')
    const { lockCaptureForOperatorCommand } = await import('#/capture/capture.service.ts')
    const { applyRestructure } = await import('#/capture/operator-commands.service.ts')
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const binding = {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    }
    const repo = captureService(db.pool, binding)
    try {
      let saved = await checked(repo.create(randomUUID(), { title: 'Packets', note: '' }))
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'add_lot', label: 'Packet', note: '', part_subject_id: null },
        }),
      )
      const originalId = saved.lots[0].id
      const value = {
        supplier: { mode: 'clear' as const },
        purchase_date: { mode: 'inherit' as const },
        tags: { mode: 'set' as const, value: ['opened'] },
      }
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'lot', id: originalId, context: value },
        }),
      )
      saved = await transaction(db.pool, async (client) => {
        const scope = await lockCaptureForOperatorCommand(client, binding, saved.id, saved.revision)
        const input = {
          expected_revision: saved.revision,
          preview: false,
          change: {
            kind: 'split_lot' as const,
            lot_id: originalId,
            children: [
              { label: 'A', quantity: '2' },
              { label: 'B', quantity: '3' },
            ],
          },
        }
        await applyRestructure(client, scope, input)
        return scope.commit(input)
      })
      await expect(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: {
            kind: 'settings',
            title: 'Must not change',
            note: 'Retired lot',
            note_subject_id: originalId,
          },
        }),
      ).rejects.toThrow(/lot_retired/)
      assert.deepEqual(await repo.read(saved.id), saved)
      for (const lot of saved.lots.filter((lot) => lot.id !== originalId)) {
        assert.deepEqual(saved.context.find((record) => record.subject_id === lot.id)?.value, value)
      }
    } finally {
      await db.dispose()
    }
  })

  test('additive context migrations preserve legacy batches and old edit commands keep the new context', async () => {
    const { readFile, readdir } = await import('node:fs/promises')
    const { createHash } = await import('node:crypto')
    const { migrate } = await import('#/operations/migrate.service.ts')
    const db = await isolatedDatabase({ migrate: false })
    try {
      await db.pool.query(
        'CREATE TABLE schema_migration(name text PRIMARY KEY,sha256 text NOT NULL)',
      )
      const directory = new URL('../../migrations/', import.meta.url)
      for (const name of (await readdir(directory))
        .filter((name) => /^\d{4}_.*\.sql$/.test(name) && name < '0012')
        .sort()) {
        const sql = await readFile(new URL(name, directory), 'utf8')
        await db.pool.query(sql)
        await db.pool.query('INSERT INTO schema_migration VALUES($1,$2)', [
          name,
          createHash('sha256').update(sql).digest('hex'),
        ])
      }
      const identity = await seedAuthority(db.pool)
      const sourceId = randomUUID()
      const streamId = randomUUID()
      const batchId = randomUUID()
      await db.pool.query(
        'INSERT INTO capture_source(id,namespace_key,created_by) VALUES($1,$2,$3)',
        [sourceId, `native_batch:${sourceId}`, identity.actor],
      )
      await db.pool.query('INSERT INTO ui_stream(id,stream_key) VALUES($1,$2)', [
        streamId,
        `capture:${batchId}`,
      ])
      await db.pool.query(
        'INSERT INTO capture_batch(id,source_id,actor_id,target_id,target_context_id,stream_id,title) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          batchId,
          sourceId,
          identity.actor,
          identity.target,
          identity.context,
          streamId,
          'Legacy title',
        ],
      )
      await migrate(db.pool)
      const repo = captureService(db.pool, {
        actorId: identity.actor,
        targetId: identity.target,
        targetContextId: identity.context,
      })
      let saved = await repo.read(batchId)
      assert.deepEqual(saved.context, [])
      assert.strictEqual(saved.title, 'Legacy title')
      assert.strictEqual(saved.source_id, sourceId)
      saved = await checked(
        repo.edit(batchId, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'settings', context },
        }),
      )
      const retainedContext = saved.context
      saved = await checked(
        repo.edit(batchId, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'batch', title: 'Legacy edit kind' },
        }),
      )
      assert.deepEqual(saved.context, retainedContext)
      await expect(
        db.pool.query('UPDATE capture_context SET value=$1 WHERE batch_id=$2', [{}, batchId]),
      ).rejects.toThrow(/immutable/)
    } finally {
      await db.dispose()
    }
  })

  test('public settings HTTP preserves new response fields and rejects active PO intent', async () => {
    const { manualFixture } = await import('#test/support/manual.ts')
    const fixture = await manualFixture()
    try {
      const created = await fixture.http('/batches', { title: 'HTTP context', note: '' })
      assert.strictEqual(created.status, 201)
      const batch = created.value as CaptureSnapshotDto
      const payload = {
        expected_revision: batch.revision,
        change: { kind: 'settings', title: 'Saved HTTP', context },
      }
      const response = await fixture.http(`/batches/${batch.id}/edits`, payload)
      assert.strictEqual(response.status, 200)
      validate('CaptureSnapshot', response.value)
      assert.strictEqual(response.value.title, 'Saved HTTP')
      assert.deepEqual(response.value.context[0].value, context)
      const rejected = await fixture.http(`/batches/${batch.id}/edits`, {
        expected_revision: response.value.revision,
        change: { ...payload.change, create_purchase_order: true },
      })
      assert.strictEqual(rejected.status, 400)
    } finally {
      await fixture.dispose()
    }
  })

  test('a batch keeps its purchase order settings, off or on, and no number too long', async (t) => {
    const { accepted, fixture, batchId, refused } = await existingPartBatch(t)
    const mouser = await observe(fixture, batchId, 'company', String(PART_144.supplier.pk))
    const setting = orderSetting({ receiving: 'link', missing_sku: 'placeholder' })
    const save = (enabled: boolean, number = 'SO-77') =>
      orderedSettings(
        mouser,
        { ...setting, enabled },
        { reference: { mode: 'manual', value: number } },
      )
    for (const enabled of [true, false, true]) {
      await accepted(save(enabled))
      const { settings_intent: kept } = (await fixture.http(`/batches/${batchId}`)).value
      assert.deepEqual(kept.value.purchase_order, { ...setting, enabled })
      assert.strictEqual(kept.value.order.reference.value, 'SO-77')
    }
    assert.strictEqual(await refused(save(true, 'S'.repeat(65))), 'order_number_too_long')
  })

  test('composite settings preserve scoped human notes and roll back foreign subjects', async () => {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const repo = captureService(db.pool, {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    })
    try {
      let saved = await checked(repo.create(randomUUID(), { title: 'Scoped notes', note: '' }))
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'add_part', label: 'Shared Part' },
        }),
      )
      const partId = saved.parts[0].id
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: {
            kind: 'settings',
            title: 'Same atomic save',
            note: 'Check marking',
            note_subject_id: partId,
          },
        }),
      )
      assert.strictEqual(saved.notes.at(-1)?.subject_id, partId)
      assert.strictEqual(saved.notes.at(-1)?.producer, 'human')
      await expect(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: {
            kind: 'settings',
            title: 'Must roll back',
            note: 'Foreign note',
            note_subject_id: randomUUID(),
          },
        }),
      ).rejects.toThrow()
      assert.deepEqual(await repo.read(saved.id), saved)
    } finally {
      await db.dispose()
    }
  })
})
