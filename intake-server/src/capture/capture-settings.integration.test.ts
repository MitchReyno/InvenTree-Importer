import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { observe, snapshotOf } from '#test/support/batch-routes.ts'
import { existingPartBatch, PART_144 } from '#test/support/existing-part-batch.ts'
import { supplierSettings } from '#test/support/new-supplier.ts'
import { orderedSettings, orderSetting } from '#test/support/order-settings.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { captureService } from '#/capture/capture.service.ts'
import {
  emptySettingsIntent,
  validate,
  type CaptureContextDto,
  type CaptureSettingsIntentDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { settingsSave } from '@invimport/contracts/testing'

useSystemClock()

const SHELF = '00000000-0000-4000-8000-0000000000d1'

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

  /** The settings intent whose batch context is `context`, with these parts replaced. */
  const intentOf = (change: Partial<CaptureSettingsIntentDto> = {}): CaptureSettingsIntentDto => ({
    ...emptySettingsIntent(),
    order: {
      reference: { mode: 'auto' },
      purchase_date: { mode: 'manual', value: '2026-11-03' },
    },
    shared_tags: { manual: ['incoming', 'packet A'], auto: false },
    ...change,
  })

  const existing = (supplier: { id: string; pk: string }, targetContextId: string) => ({
    absent: false,
    selection: {
      mode: 'existing' as const,
      reference: {
        model: 'company' as const,
        pk: supplier.pk,
        observation_id: supplier.id,
        target_context_id: targetContextId,
      },
    },
  })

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
        change: settingsSave(saved, {
          title: 'New title',
          default_location: { mode: 'clear' },
          intent: intentOf(),
          notes: { batch: 'Counted exactly', order: null },
        }),
      }
      saved = await checked(repo.edit(saved.id, key, input))
      assert.strictEqual(saved.title, 'New title')
      assert.deepEqual(saved.defaults, { location: { mode: 'clear' } })
      assert.deepEqual(saved.context[0].value, context)
      assert.strictEqual(saved.context[0].actor_id, identity.actor)
      assert.strictEqual(saved.setting_notes[0].text, 'Counted exactly')
      assert.deepEqual(await repo.read(saved.id), saved)
      assert.deepEqual(await repo.edit(saved.id, key, input), saved)
      await expect(
        repo.edit(saved.id, key, { ...input, change: settingsSave(saved, { title: 'Other' }) }),
      ).rejects.toThrow()
      const undated = { mode: 'manual' as const, value: '2026-02-30' }
      const unread = { id: randomUUID(), pk: '9007199254740993' }
      for (const invalid of [
        intentOf({ order: { reference: { mode: 'auto' }, purchase_date: undated } }),
        intentOf({ supplier: existing(unread, identity.context) }),
      ]) {
        await expect(
          repo.edit(saved.id, randomUUID(), {
            expected_revision: saved.revision,
            change: settingsSave(saved, {
              title: 'Must roll back',
              intent: invalid,
              notes: { batch: 'Must not append', order: null },
            }),
          }),
        ).rejects.toThrow()
        assert.deepEqual(await repo.read(saved.id), saved)
      }
      await expect(repo.edit(saved.id, randomUUID(), input)).rejects.toThrow()
      await expect(
        db.pool.query('UPDATE capture_context SET value=$1 WHERE batch_id=$2', [{}, saved.id]),
      ).rejects.toThrow(/immutable/)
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
          change: settingsSave(saved, {
            intent: intentOf({ supplier: existing(observation, identity.context) }),
          }),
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
          change: settingsSave(saved, {
            intent: intentOf({ supplier: existing(notSupplier, identity.context) }),
          }),
        }),
      ).rejects.toThrow(/invalid_supplier_reference/)
      await expect(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: settingsSave(saved, {
            intent: intentOf({ supplier: existing(observation, randomUUID()) }),
          }),
        }),
      ).rejects.toThrow(/invalid_reference/)
      const defaultRecord = saved.context[0]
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
        saved.context.find((record) => record.subject_id === saved.lots[0].id)!.value,
        lotContext,
      )
      assert.deepEqual(
        saved.context.find((record) => record.subject_id === null),
        defaultRecord,
      )
      const overrideRecord = saved.context.find((record) => record.subject_id === saved.lots[0].id)
      saved = await checked(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: settingsSave(saved, {
            intent: intentOf({ shared_tags: { manual: ['changed default'], auto: false } }),
          }),
        }),
      )
      assert.deepEqual(
        saved.context.find((record) => record.subject_id === saved.lots[0].id),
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
          change: settingsSave(saved, { title: 'Blocked' }),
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
          change: { kind: 'note', subject_id: originalId, text: 'Retired lot' },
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

  test('public settings HTTP keeps every setting, and refuses unknown intent and the retired edit kinds', async () => {
    const { manualFixture } = await import('#test/support/manual.ts')
    const fixture = await manualFixture()
    try {
      const created = await fixture.http('/batches', { title: 'HTTP context', note: '' })
      assert.strictEqual(created.status, 201)
      const batch = created.value as CaptureSnapshotDto
      const payload = {
        expected_revision: batch.revision,
        change: settingsSave(batch, { title: 'Saved HTTP', intent: intentOf() }),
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
      for (const kind of ['settings', 'defaults']) {
        const retired = await fixture.http(`/batches/${batch.id}/edits`, {
          expected_revision: response.value.revision,
          change: { kind, title: 'Retired kind', location: { mode: 'clear' } },
        })
        assert.strictEqual(retired.status, 400, kind)
      }
      assert.deepEqual((await fixture.http(`/batches/${batch.id}`)).value, response.value)
    } finally {
      await fixture.dispose()
    }
  })

  test('a setting another client saved first is refused by name, at the newest revision too', async () => {
    const { manualFixture } = await import('#test/support/manual.ts')
    const fixture = await manualFixture()
    try {
      const { value: opened } = await fixture.http('/batches', { title: 'Two tabs', note: '' })
      const send = async (change: object) =>
        fixture.http(`/batches/${opened.id}/edits`, {
          expected_revision: (await snapshotOf(fixture, opened.id)).revision,
          change,
        })
      const shelf = (name: string) => ({
        default_location: { mode: 'draft' as const, draft_id: SHELF },
        drafts: [
          {
            draft_id: SHELF,
            kind: 'location' as const,
            value: { name, description: '', parent: null },
          },
        ],
      })
      const first = (
        await send(
          settingsSave(opened, {
            ...shelf('Shelf'),
            title: 'Theirs',
            notes: { batch: 'Count them', order: null },
          }),
        )
      ).value as CaptureSnapshotDto
      const renamed = (await send(settingsSave(first, shelf('Top shelf'))))
        .value as CaptureSnapshotDto
      assert.strictEqual(renamed.revision, String(BigInt(first.revision) + 1n))

      const stale: [object, string[]][] = [
        [settingsSave(opened, { title: 'Mine' }), ['title']],
        [
          settingsSave(opened, { title: 'Mine', notes: { batch: 'Mine', order: 'Mine' } }),
          ['title', 'batch_note'],
        ],
        [settingsSave(first, shelf('Drawer')), ['drafts']],
        [settingsSave(first, { default_location: { mode: 'unset' }, drafts: [] }), ['drafts']],
      ]
      for (const [change, fields] of stale) {
        const { status, value } = await send(change)
        assert.deepEqual(
          [status, value.code, value.fields, value.recovery],
          [412, 'setting_changed', fields, 'refresh'],
        )
        assert.deepEqual(await snapshotOf(fixture, opened.id), renamed)
      }

      // The same page's other settings, and a value both clients chose, still save.
      const kept = await send(
        settingsSave(opened, { title: 'Theirs', notes: { batch: null, order: 'Late' } }),
      )
      assert.strictEqual(kept.status, 200, JSON.stringify(kept.value))
      assert.deepEqual(
        kept.value.setting_notes.map(({ scope, text }: { scope: string; text: string }) => [
          scope,
          text,
        ]),
        [
          ['batch', 'Count them'],
          ['order', 'Late'],
        ],
      )
      assert.deepEqual(kept.value.reference_drafts, renamed.reference_drafts)
    } finally {
      await fixture.dispose()
    }
  })

  test('a new supplier a Part keeps is not edited once another client chose another one', async (t) => {
    const { accepted, fixture, batchId, settings, companyPart } = await existingPartBatch(t)
    const rockby = { draft_id: randomUUID(), name: 'Rockby' }
    const company = { draft_id: rockby.draft_id, kind: 'company' as const }
    await accepted(await settings(supplierSettings([rockby])))
    await accepted(companyPart('supplier', { company, number: 'R-1' }))
    const shown = await snapshotOf(fixture, batchId)
    await accepted(
      await settings(supplierSettings([{ draft_id: randomUUID(), name: 'Mouser' }, rockby])),
    )
    const theirs = await snapshotOf(fixture, batchId)
    assert.lengthOf(theirs.reference_drafts, 2)

    const change = settingsSave(shown, supplierSettings([{ ...rockby, description: 'Mine' }]))
    const recordAlone = { ...change, settings: {} }
    for (const [edit, fields] of [
      [change, ['supplier', 'drafts']],
      [recordAlone, ['drafts']],
    ]) {
      const { status, value } = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: theirs.revision,
        change: edit,
      })
      assert.deepEqual([status, value.code, value.fields], [412, 'setting_changed', fields])
      assert.deepEqual(await snapshotOf(fixture, batchId), theirs)
    }
  })

  test('a batch keeps its purchase order settings, off or on, and no number too long', async (t) => {
    const { accepted, fixture, batchId, refused, settings } = await existingPartBatch(t)
    const mouser = await observe(fixture, batchId, 'company', String(PART_144.supplier.pk))
    const setting = orderSetting({ receiving: 'link', missing_sku: 'placeholder' })
    const save = (enabled: boolean, number = 'SO-77') =>
      settings(
        orderedSettings(
          mouser,
          { ...setting, enabled },
          { reference: { mode: 'manual', value: number } },
        ),
      )
    for (const enabled of [true, false, true]) {
      await accepted(await save(enabled))
      const { settings_intent: kept } = (await fixture.http(`/batches/${batchId}`)).value
      assert.deepEqual(kept.value.purchase_order, { ...setting, enabled })
      assert.strictEqual(kept.value.order.reference.value, 'SO-77')
    }
    assert.strictEqual(await refused(await save(true, 'S'.repeat(65))), 'order_number_too_long')
  })

  test('a note is kept for its own subject, and one for a foreign subject changes nothing', async () => {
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
          change: { kind: 'note', subject_id: partId, text: 'Check marking' },
        }),
      )
      assert.strictEqual(saved.notes.at(-1)?.subject_id, partId)
      assert.strictEqual(saved.notes.at(-1)?.producer, 'human')
      await expect(
        repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'note', subject_id: randomUUID(), text: 'Foreign note' },
        }),
      ).rejects.toThrow()
      assert.deepEqual(await repo.read(saved.id), saved)
    } finally {
      await db.dispose()
    }
  })
})
