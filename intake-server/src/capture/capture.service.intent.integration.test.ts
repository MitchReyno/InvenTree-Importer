import { settingsSave, type SettingsOverrides } from '@invimport/contracts/testing'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID, createHash } from 'node:crypto'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { database } from '#/db/database.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { grantCapture } from '#/capture/grants.ts'
import { captureService } from '#/capture/capture.service.ts'
import {
  effectiveSettingsIntent,
  validate,
  type CaptureEditDto,
  type CaptureReferenceDraftDto,
  type CaptureSettingsIntentDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'

useSystemClock()

describe('capture-intent', () => {
  async function checked(value: Promise<unknown>): Promise<CaptureSnapshotDto> {
    const result = await value
    validate('CaptureSnapshot', result)
    return result as CaptureSnapshotDto
  }

  /** Restricted runtime role, so missing grants fail rather than pass as the test owner. */
  async function fixture() {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const role = `intake_${randomUUID().replaceAll('-', '')}`
    const password = randomUUID()
    await db.pool.query(
      `CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 4`,
    )
    await grantFoundation(db.pool, role)
    await grantCapture(db.pool, role)
    const runtimeUrl = new URL(db.url)
    runtimeUrl.username = role
    runtimeUrl.password = password
    let runtime = database(runtimeUrl.toString())
    const binding = {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    }
    return {
      db,
      identity,
      get repo() {
        return captureService(runtime.pool, binding)
      },
      runtime: () => runtime,
      async restart() {
        await runtime.close()
        runtime = database(runtimeUrl.toString())
      },
      async dispose() {
        await runtime.close()
        await db.pool.query(`DROP OWNED BY ${role}`)
        await db.pool.query(`DROP ROLE ${role}`)
        await db.dispose()
      },
    }
  }

  function observation<M extends 'company' | 'location'>(
    context: string,
    model: M,
    pk: string,
    supplier = true,
  ) {
    return {
      id: randomUUID(),
      model,
      pk,
      label: model === 'company' ? 'Mouser Electronics' : 'Incoming inspection drawer',
      target_context_id: context,
      observed_at: '2026-11-04T01:02:03.456Z',
      ...(model === 'company'
        ? { mapping: { kind: 'company' as const, manufacturer: false, supplier } }
        : {}),
    }
  }

  function ref<M extends 'company' | 'location'>(o: {
    id: string
    target_context_id: string
    model: M
    pk: string
  }) {
    return {
      observation_id: o.id,
      target_context_id: o.target_context_id,
      model: o.model,
      pk: o.pk,
    }
  }

  const settings = (snapshot: CaptureSnapshotDto, change: SettingsOverrides): CaptureEditDto => ({
    expected_revision: snapshot.revision,
    change: settingsSave(snapshot, change),
  })

  const autoIntent: CaptureSettingsIntentDto = {
    supplier: { absent: false, selection: { mode: 'unset' } },
    order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
    shared_tags: { manual: [], auto: false },
  }

  test('batch settings retain intent, derived context, distinct notes and Remove history across restart', async () => {
    const f = await fixture()
    try {
      let saved = await checked(
        f.repo.create(randomUUID(), { title: 'Bench order', note: 'first' }),
      )
      saved = await checked(
        f.repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'add_lot', label: 'Opened packet', note: '', part_subject_id: null },
        }),
      )
      const lot = saved.lots[0].id
      saved = await checked(
        f.repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: {
            kind: 'lot',
            id: lot,
            quantity: { mode: 'set', value: '0.000001' },
            context: {
              supplier: { mode: 'inherit' },
              purchase_date: { mode: 'clear' },
              tags: { mode: 'unknown' },
            },
          },
        }),
      )
      const lotContext = saved.context.find((record) => record.subject_id === lot)

      const supplier = observation(f.identity.context, 'company', '9007199254740993')
      const location = observation(f.identity.context, 'location', '9007199254740994')
      await f.repo.observe(saved.id, randomUUID(), supplier)
      await f.repo.observe(saved.id, randomUUID(), location)
      saved = await checked(f.repo.read(saved.id))
      const intent: CaptureSettingsIntentDto = {
        supplier: { absent: false, selection: { mode: 'existing', reference: ref(supplier) } },
        order: {
          reference: { mode: 'manual', value: 'PO-0042 ' },
          purchase_date: { mode: 'manual', value: '2026-11-03' },
        },
        shared_tags: { manual: ['incoming', 'reel'], auto: true },
      }
      const appendedNotes = saved.notes.length
      const key = randomUUID()
      const input = settings(saved, {
        title: 'Reel intake',
        default_location: { mode: 'set', value: ref(location) },
        intent,
        notes: { batch: 'Line one\nLine two', order: 'Order-scoped text' },
        drafts: [],
      })
      saved = await checked(f.repo.edit(saved.id, key, input))
      assert.strictEqual(saved.title, 'Reel intake')
      assert.deepEqual(saved.settings_intent?.value, intent)
      assert.strictEqual(saved.settings_intent?.version, saved.revision)
      assert.strictEqual(saved.settings_intent?.actor_id, f.identity.actor)
      assert.deepEqual(saved.defaults.location, { mode: 'set', value: ref(location) })
      assert.deepEqual(
        saved.setting_notes.map((record) => [record.scope, record.text]),
        [
          ['batch', 'Line one\nLine two'],
          ['order', 'Order-scoped text'],
        ],
      )
      const batchContext = saved.context.find((record) => record.subject_id === null)
      assert.deepEqual(batchContext?.value, {
        supplier: { mode: 'set', value: ref(supplier) },
        purchase_date: { mode: 'set', value: '2026-11-03' },
        tags: { mode: 'set', value: ['incoming', 'reel'] },
      })
      assert.deepEqual(
        saved.context.find((record) => record.subject_id === lot),
        lotContext,
        'explicit lot overrides survive the batch change unchanged',
      )
      assert.strictEqual(
        saved.notes.length,
        appendedNotes,
        'setting notes never append to immutable human notes',
      )
      assert.deepEqual(await f.repo.edit(saved.id, key, input), saved, 'exact replay')
      await expect(
        f.repo.edit(saved.id, key, {
          ...input,
          change: settingsSave(saved, { title: 'Other' }),
        }),
      ).rejects.toThrow()

      // Remove retires current batch text; history and the separate order note remain.
      const removedBatch = await checked(
        f.repo.edit(
          saved.id,
          randomUUID(),
          settings(saved, {
            title: 'Reel intake',
            default_location: { mode: 'set', value: ref(location) },
            intent,
            notes: { batch: null, order: 'Order-scoped text' },
            drafts: [],
          }),
        ),
      )
      assert.deepEqual(
        removedBatch.setting_notes.map((record) => [record.scope, record.text, record.version]),
        [
          ['batch', null, removedBatch.revision],
          ['order', 'Order-scoped text', saved.revision],
        ],
      )
      const history = await f.db.pool.query(
        `SELECT scope,text FROM capture_setting_note WHERE batch_id=$1 ORDER BY scope,version`,
        [saved.id],
      )
      assert.deepEqual(
        history.rows.map((row) => [row.scope, row.text]),
        [
          ['batch', 'Line one\nLine two'],
          ['batch', null],
          ['order', 'Order-scoped text'],
        ],
      )
      const intentRows = await f.db.pool.query(
        'SELECT count(*)::int AS count FROM capture_settings_intent WHERE batch_id=$1',
        [saved.id],
      )
      assert.strictEqual(intentRows.rows[0].count, 1, 'unchanged intent is not re-versioned')

      await f.restart()
      assert.deepEqual(await f.repo.read(saved.id), removedBatch)
      await expect(
        f
          .runtime()
          .pool.query('UPDATE capture_setting_note SET text=$1 WHERE batch_id=$2', [
            'rewritten',
            saved.id,
          ]),
      ).rejects.toThrow()
      await expect(
        f.db.pool.query('DELETE FROM capture_settings_intent WHERE batch_id=$1', [saved.id]),
      ).rejects.toThrow(/immutable|authority/)
    } finally {
      await f.dispose()
    }
  })

  test('reference drafts keep stable identity, fixed kind, validated references and retirement history', async () => {
    const f = await fixture()
    try {
      let saved = await checked(f.repo.create(randomUUID(), { title: 'Drafts', note: '' }))
      const parent = observation(f.identity.context, 'location', '41')
      const nonSupplier = observation(f.identity.context, 'company', '42', false)
      await f.repo.observe(saved.id, randomUUID(), parent)
      await f.repo.observe(saved.id, randomUUID(), nonSupplier)
      saved = await checked(f.repo.read(saved.id))
      const company = randomUUID()
      const drawer = randomUUID()
      const drafts: CaptureReferenceDraftDto[] = [
        {
          draft_id: company,
          kind: 'company',
          value: { name: 'New Supplier Pty', description: '', also_manufacturer: true, logo: null },
        },
        {
          draft_id: drawer,
          kind: 'location',
          value: { name: 'Incoming drawer', description: 'Top', parent: ref(parent) },
        },
      ]
      const intent: CaptureSettingsIntentDto = {
        ...autoIntent,
        supplier: { absent: false, selection: { mode: 'draft', draft_id: company } },
      }
      const base = {
        title: 'Drafts',
        default_location: { mode: 'draft' as const, draft_id: drawer },
        intent,
        notes: { batch: null, order: null },
        drafts,
      }
      saved = await checked(f.repo.edit(saved.id, randomUUID(), settings(saved, base)))
      assert.deepEqual(
        saved.reference_drafts.map((draft) => [draft.draft_id, draft.kind, draft.value]),
        drafts
          .map((draft) => [draft.draft_id, draft.kind, draft.value])
          .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
        'active drafts in stable draft-ID order',
      )
      assert.deepEqual(saved.defaults.location, { mode: 'unset' })
      assert.deepEqual(saved.settings_intent?.value, intent)
      assert.strictEqual(saved.settings_intent?.default_location_draft, drawer)
      assert.deepEqual(
        saved.context.find((record) => record.subject_id === null)?.value.supplier,
        { mode: 'unknown' },
        'a pending new supplier is not an observed company',
      )
      assert.strictEqual(effectiveSettingsIntent(saved).supplier.selection.mode, 'draft')

      const invalid: Array<[string, SettingsOverrides]> = [
        [
          'supplier references location draft',
          {
            ...base,
            intent: {
              ...intent,
              supplier: { absent: false, selection: { mode: 'draft', draft_id: drawer } },
            },
          },
        ],
        [
          'default references company draft',
          { ...base, default_location: { mode: 'draft', draft_id: company } },
        ],
        ['missing referenced draft', { ...base, drafts: [drafts[1]] }],
        [
          'foreign parent',
          {
            ...base,
            drafts: [
              drafts[0],
              {
                ...drafts[1],
                value: {
                  ...drafts[1].value,
                  parent: { ...ref(parent), observation_id: randomUUID() },
                },
              } as CaptureReferenceDraftDto,
            ],
          },
        ],
        [
          'non-supplier company',
          {
            ...base,
            intent: {
              ...intent,
              supplier: {
                absent: false,
                selection: { mode: 'existing', reference: ref(nonSupplier) as never },
              },
            },
          },
        ],
        [
          'missing logo media',
          {
            ...base,
            drafts: [
              {
                ...drafts[0],
                value: {
                  ...drafts[0].value,
                  logo: { evidence_id: randomUUID(), version_id: randomUUID() },
                },
              } as CaptureReferenceDraftDto,
              drafts[1],
            ],
          },
        ],
      ]
      const [supplierDraft, locationDraft] = drafts
      const repeated = { ...supplierDraft, base: supplierDraft!.value }
      const named = (...changed: object[]): CaptureEditDto => ({
        expected_revision: saved.revision,
        change: { kind: 'batch_settings', settings: {}, drafts: changed as never },
      })
      const edits: Array<[string, CaptureEditDto]> = [
        ['kind change', named({ ...locationDraft, draft_id: company, base: null })],
        ['duplicate draft id', named(repeated, repeated)],
        ...invalid.map(
          ([label, change]) => [label, settings(saved, change)] as [string, CaptureEditDto],
        ),
      ]
      for (const [label, input] of edits) {
        await expect(f.repo.edit(saved.id, randomUUID(), input), label).rejects.toThrow()
        assert.deepEqual(await f.repo.read(saved.id), saved, `${label} rolls back`)
      }

      // Retained PNG logos are accepted; PDFs are not image logos.
      const media = async (mediaType: string) => {
        const digest = createHash('sha256').update(randomUUID()).digest()
        const evidence = randomUUID()
        const version = randomUUID()
        await f.db.pool.query(
          'INSERT INTO media_batch(batch_id) VALUES($1) ON CONFLICT DO NOTHING',
          [saved.id],
        )
        await f.db.pool.query('INSERT INTO media_blob(digest,byte_size) VALUES($1,10)', [digest])
        await f.db.pool.query(
          'INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
          [evidence, saved.id, 'logo.png', f.identity.actor],
        )
        await f.db.pool.query(
          `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
         VALUES($1,$2,$3,'original',$4,$5,$6)`,
          [version, saved.id, evidence, digest, mediaType, f.identity.actor],
        )
        return { evidence_id: evidence, version_id: version }
      }
      const withLogo = (logo: { evidence_id: string; version_id: string }) => ({
        ...base,
        drafts: [
          {
            ...drafts[0],
            value: { ...drafts[0].value, logo },
          } as CaptureReferenceDraftDto,
          drafts[1],
        ],
      })
      const pdf = await media('application/pdf')
      await expect(
        f.repo.edit(saved.id, randomUUID(), settings(saved, withLogo(pdf))),
      ).rejects.toThrow()
      const png = await media('image/png')
      saved = await checked(f.repo.edit(saved.id, randomUUID(), settings(saved, withLogo(png))))
      const logoDraft = saved.reference_drafts.find((draft) => draft.draft_id === company)
      assert.deepEqual(logoDraft?.kind === 'company' ? logoDraft.value.logo : null, png)

      // A draft the settings stop using is retired; history stays.
      saved = await checked(
        f.repo.edit(
          saved.id,
          randomUUID(),
          settings(saved, {
            ...base,
            intent: autoIntent,
            drafts: [drafts[1]],
          }),
        ),
      )
      assert.deepEqual(
        saved.reference_drafts.map((draft) => draft.draft_id),
        [drawer],
      )
      const rows = await f.db.pool.query(
        `SELECT draft_id,retired FROM capture_reference_draft WHERE batch_id=$1 AND draft_id=$2 ORDER BY version`,
        [saved.id, company],
      )
      assert.deepEqual(
        rows.rows.map((row) => row.retired),
        [false, false, true],
      )
    } finally {
      await f.dispose()
    }
  })

  test('archived batches and stale saves are refused, and a save with no text writes no note', async () => {
    const f = await fixture()
    try {
      let saved = await checked(f.repo.create(randomUUID(), { title: 'Guard', note: '' }))
      saved = await checked(
        f.repo.edit(
          saved.id,
          randomUUID(),
          settings(saved, {
            title: 'Guard',
            default_location: { mode: 'unset' },
            intent: { ...autoIntent, shared_tags: { manual: [], auto: true } },
            notes: { batch: null, order: null },
            drafts: [],
          }),
        ),
      )
      assert.deepEqual(saved.setting_notes, [], 'no note version without text')
      saved = await checked(
        f.repo.edit(saved.id, randomUUID(), {
          expected_revision: saved.revision,
          change: { kind: 'batch', archived: true },
        }),
      )
      await expect(
        f.repo.edit(
          saved.id,
          randomUUID(),
          settings(saved, {
            title: 'Archived',
            default_location: { mode: 'unset' },
            intent: autoIntent,
            notes: { batch: 'x', order: null },
            drafts: [],
          }),
        ),
      ).rejects.toThrow(/batch_archived/)
      await expect(
        f.repo.edit(
          saved.id,
          randomUUID(),
          settings(
            { ...saved, revision: (BigInt(saved.revision) - 1n).toString() },
            {
              title: 'Stale',
              default_location: { mode: 'unset' },
              intent: autoIntent,
              notes: { batch: null, order: null },
              drafts: [],
            },
          ),
        ),
      ).rejects.toThrow(/revision_conflict/)
    } finally {
      await f.dispose()
    }
  })

  test('a save that leaves the intent as it was, its keys in any order, writes no context', async () => {
    const f = await fixture()
    try {
      let saved = await checked(f.repo.create(randomUUID(), { title: 'Modes', note: '' }))
      const save = async (title: string, intent: CaptureSettingsIntentDto) =>
        checked(
          f.repo.edit(saved.id, randomUUID(), {
            expected_revision: saved.revision,
            change: settingsSave(saved, { title, intent }),
          }),
        )
      saved = await save('Untouched', autoIntent)
      assert.deepEqual(saved.context, [], 'the empty intent has no context to keep')

      saved = await save('Dated', {
        ...autoIntent,
        order: { ...autoIntent.order, purchase_date: { mode: 'none' } },
      })
      const [before] = saved.context
      assert.deepEqual(before.value.purchase_date, { mode: 'clear' })
      const { supplier, order, shared_tags } = saved.settings_intent!.value
      saved = await save('Renamed only', {
        shared_tags: { auto: shared_tags.auto, manual: shared_tags.manual },
        order: { purchase_date: order.purchase_date, reference: order.reference },
        supplier: { selection: supplier.selection, absent: supplier.absent },
      })
      assert.deepEqual(saved.context, [before])

      saved = await save('Tagged', {
        ...autoIntent,
        order,
        shared_tags: { manual: ['reel'], auto: false },
      })
      assert.deepEqual(saved.context[0].value, {
        ...before.value,
        tags: { mode: 'set', value: ['reel'] },
      })
    } finally {
      await f.dispose()
    }
  })
})
