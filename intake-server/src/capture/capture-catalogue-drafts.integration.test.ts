import { settingsSave } from '@invimport/contracts/testing'
import { useSystemClock } from '#test/support/clocks.ts'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  catalogueDraftUpdate,
  checkCatalogueDrafts,
  checkPartSpecDrafts,
  partSpecDraftIds,
  validate,
  type CaptureCatalogueDraftRecordDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
  type RestructureDto,
} from '@invimport/contracts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { captureService, lockCaptureForOperatorCommand } from '#/capture/capture.service.ts'
import { applyRestructure } from '#/capture/operator-commands.service.ts'
import { transaction } from '#/db/database.ts'
import { CaptureError } from '#/capture/model.ts'

useSystemClock()

describe('capture-catalogue-drafts', () => {
  type Repo = ReturnType<typeof captureService>
  type Snapshot = CaptureSnapshotDto
  type Draft = CaptureCatalogueDraftRecordDto

  async function checked(value: Promise<unknown>): Promise<Snapshot> {
    const result = await value
    validate('CaptureSnapshot', result)
    return result as Snapshot
  }

  const mappings = {
    category: { kind: 'category' as const },
    parameter_template: {
      kind: 'parameter_template' as const,
      model_type: 'part.part' as const,
      enabled: true,
    },
    category_parameter: {
      kind: 'category_parameter' as const,
      category_id: '81',
      template_id: '201',
    },
    company: { kind: 'company' as const, manufacturer: true, supplier: true },
  }
  type Model = keyof typeof mappings

  /**
   * One Part created in category 81 with template 201 (linked by 301) and maker 12, on two lots.
   * Observations are retained as `repo.observe` stores a completed catalogue read
   * (`src/capture/capture.service.ts` `observe`), with InvenTree's mapping shapes.
   */
  async function setup() {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const binding = {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    }
    const repo = captureService(db.pool, binding)
    let batch = await checked(repo.create(randomUUID(), { title: 'Catalogue drafts', note: '' }))
    const refs = {} as Record<
      Model,
      { observation_id: string; target_context_id: string; model: Model; pk: string }
    >
    const pks: Record<Model, string> = {
      category: '81',
      parameter_template: '201',
      category_parameter: '301',
      company: '12',
    }
    for (const model of Object.keys(mappings) as Model[]) {
      const observation = {
        id: randomUUID(),
        model,
        pk: pks[model],
        label: `${model} ${pks[model]}`,
        target_context_id: identity.context,
        observed_at: '2026-12-11T00:00:00.000Z',
        mapping: mappings[model],
      }
      await repo.observe(batch.id, randomUUID(), observation as never)
      refs[model] = {
        observation_id: observation.id,
        target_context_id: identity.context,
        model,
        pk: pks[model],
      }
    }
    batch = await checked(repo.read(batch.id))
    batch = await edit(repo, batch, { kind: 'add_part', label: 'Thin film resistor' })
    const partId = batch.parts[0].id
    const spec: CapturePartSpecDto = {
      name: 'Thin film resistor',
      category: refs.category as never,
      parameters: [
        {
          template: refs.parameter_template as never,
          category_mapping: refs.category_parameter as never,
          value: '1%',
        },
      ],
      manufacturer: { company: refs.company as never, mpn: 'R-10' },
      supplier: null,
      tags: [],
    }
    batch = await edit(repo, batch, { kind: 'part', id: partId, choice: { mode: 'create', spec } })
    for (const label of ['Reel A', 'Reel B']) {
      batch = await edit(repo, batch, { kind: 'add_lot', label, note: '', part_subject_id: partId })
    }
    return { db, binding, repo, batch, partId, refs }
  }

  function edit(repo: Repo, batch: Snapshot, change: unknown, revision = batch.revision) {
    return checked(
      repo.edit(batch.id, randomUUID(), {
        expected_revision: revision,
        change: change as CaptureEditDto['change'],
      }),
    )
  }

  async function refused(work: Promise<unknown>, code: string, status: number, fields?: string[]) {
    await expect(work).rejects.toSatisfy(
      (value) =>
        ((error) => {
          assert.ok(error instanceof CaptureError, String(error))
          assert.strictEqual(error.code, code)
          assert.strictEqual(error.statusCode, status)
          if (fields) {
            assert.deepEqual(error.fields, fields)
          }
          return true
        })(value) === true,
    )
  }

  const draftRef = (draftId: string, kind: string) => ({ draft_id: draftId, kind }) as never
  const specOf = (batch: Snapshot, partId: string) =>
    (batch.parts.find((part) => part.id === partId)!.choice as { spec: CapturePartSpecDto }).spec
  const draftOf = (batch: Snapshot, draftId: string) =>
    batch.catalogue_drafts.find((draft) => draft.draft_id === draftId)

  async function draftRows(pool: { query: Function }, batchId: string) {
    const rows = await pool.query(
      `SELECT draft_id, kind, version::text AS version, retired, value
     FROM capture_catalogue_draft WHERE batch_id=$1 ORDER BY version, draft_id`,
      [batchId],
    )
    return rows.rows as { draft_id: string; version: string; retired: boolean; value: unknown }[]
  }

  test('drafts are created in one revision, a category may sit under another draft, and the snapshot reads them back', async () => {
    const { db, repo, batch, refs } = await setup()
    try {
      const parent = randomUUID()
      const child = randomUUID()
      const saved = await edit(repo, batch, {
        kind: 'catalogue_draft',
        op: 'create',
        drafts: [
          { draft_id: parent, kind: 'category', value: { name: 'Film', parent: refs.category } },
          {
            draft_id: child,
            kind: 'category',
            value: { name: 'Thin film', parent: draftRef(parent, 'category') },
          },
        ],
      })
      assert.strictEqual(saved.revision, (BigInt(batch.revision) + 1n).toString())
      assert.deepEqual(
        saved.catalogue_drafts.map((draft) => [draft.draft_id, draft.version, draft.value]),
        [
          [parent, saved.revision, { name: 'Film', parent: refs.category }],
          [child, saved.revision, { name: 'Thin film', parent: draftRef(parent, 'category') }],
        ].sort(([left], [right]) => (String(left) < String(right) ? -1 : 1)),
      )
      assert.deepEqual(await repo.read(saved.id), saved)
      // Draft history is immutable.
      await expect(
        db.pool.query('DELETE FROM capture_catalogue_draft WHERE batch_id=$1', [saved.id]),
      ).rejects.toThrow()
    } finally {
      await db.dispose()
    }
  })

  test('a cycle, a checkbox with units, a twin and an unknown parent are refused and write nothing', async () => {
    const { db, repo, batch } = await setup()
    try {
      const a = randomUUID()
      const b = randomUUID()
      let saved = await edit(repo, batch, {
        kind: 'catalogue_draft',
        op: 'create',
        drafts: [
          { draft_id: a, kind: 'category', value: { name: 'A', parent: null } },
          { draft_id: b, kind: 'category', value: { name: 'B', parent: draftRef(a, 'category') } },
        ],
      })
      const before = await draftRows(db.pool, saved.id)
      await refused(
        edit(repo, saved, {
          kind: 'catalogue_draft',
          op: 'update',
          draft_id: a,
          update: {
            kind: 'category',
            set: { parent: draftRef(b, 'category') },
            base: { parent: null },
          },
        }),
        'category_draft_cycle',
        422,
      )
      await refused(
        edit(repo, saved, {
          kind: 'catalogue_draft',
          op: 'create',
          drafts: [
            {
              draft_id: randomUUID(),
              kind: 'parameter_template',
              value: { name: 'Fitted', units: 'V', choices: [], checkbox: true },
            },
          ],
        }),
        'template_checkbox_units',
        422,
      )
      await refused(
        edit(repo, saved, {
          kind: 'catalogue_draft',
          op: 'create',
          drafts: [
            {
              draft_id: randomUUID(),
              kind: 'category',
              value: { name: 'B', parent: draftRef(a, 'category') },
            },
          ],
        }),
        'catalogue_draft_duplicate',
        422,
      )
      await refused(
        edit(repo, saved, {
          kind: 'catalogue_draft',
          op: 'create',
          drafts: [
            {
              draft_id: randomUUID(),
              kind: 'category',
              value: { name: 'C', parent: draftRef(randomUUID(), 'category') },
            },
          ],
        }),
        'catalogue_draft_reference_invalid',
        422,
      )
      const template = randomUUID()
      saved = await edit(repo, saved, {
        kind: 'catalogue_draft',
        op: 'create',
        drafts: [
          {
            draft_id: template,
            kind: 'parameter_template',
            value: { name: 'Fitted', units: null, choices: [], checkbox: false },
          },
        ],
      })
      // Making an existing template a checkbox while it keeps its units is refused too.
      saved = await edit(repo, saved, {
        kind: 'catalogue_draft',
        op: 'update',
        draft_id: template,
        update: { kind: 'parameter_template', set: { units: 'V' }, base: { units: null } },
      })
      await refused(
        edit(repo, saved, {
          kind: 'catalogue_draft',
          op: 'update',
          draft_id: template,
          update: {
            kind: 'parameter_template',
            set: { checkbox: true },
            base: { checkbox: false },
          },
        }),
        'template_checkbox_units',
        422,
      )
      assert.deepEqual((await draftRows(db.pool, saved.id)).slice(0, before.length), before)
      assert.strictEqual((await repo.read(saved.id)).revision, saved.revision)
    } finally {
      await db.dispose()
    }
  })

  test('an edit from an earlier read is refused by field, a stale revision by revision, and a retire by version', async () => {
    const { db, repo, batch } = await setup()
    try {
      const template = randomUUID()
      const read = await edit(repo, batch, {
        kind: 'catalogue_draft',
        op: 'create',
        drafts: [
          {
            draft_id: template,
            kind: 'parameter_template',
            value: { name: 'Tolerance', units: '%', choices: [], checkbox: false },
          },
        ],
      })
      const readDraft = draftOf(read, template)!
      // Another editor renames it.
      const renamed = await edit(repo, read, {
        kind: 'catalogue_draft',
        op: 'update',
        draft_id: template,
        update: catalogueDraftUpdate(readDraft, { name: 'Tol.' }),
      })
      await refused(
        edit(repo, read, {
          kind: 'catalogue_draft',
          op: 'update',
          draft_id: template,
          update: catalogueDraftUpdate(readDraft, { units: 'ppm' }),
        }),
        'revision_conflict',
        412,
      )
      // At the current revision, a different field still applies; the renamed one is refused.
      const units = await edit(repo, renamed, {
        kind: 'catalogue_draft',
        op: 'update',
        draft_id: template,
        update: catalogueDraftUpdate(readDraft, { units: 'ppm' }),
      })
      assert.deepEqual(draftOf(units, template)!.value, {
        name: 'Tol.',
        units: 'ppm',
        choices: [],
        checkbox: false,
      })
      await refused(
        edit(repo, units, {
          kind: 'catalogue_draft',
          op: 'update',
          draft_id: template,
          update: catalogueDraftUpdate(readDraft, { name: 'Tolerance band', units: 'ppm' }),
        }),
        'catalogue_draft_changed',
        409,
        ['name'],
      )
      await refused(
        edit(repo, units, {
          kind: 'catalogue_draft',
          op: 'update',
          draft_id: template,
          update: { kind: 'parameter_template', set: { units: 'V' }, base: {} },
        }),
        'catalogue_draft_base_missing',
        422,
      )
      await refused(
        edit(repo, units, {
          kind: 'catalogue_draft',
          op: 'retire',
          draft_id: template,
          base: readDraft.version,
        }),
        'catalogue_draft_changed',
        409,
      )
      const retired = await edit(repo, units, {
        kind: 'catalogue_draft',
        op: 'retire',
        draft_id: template,
        base: draftOf(units, template)!.version,
      })
      assert.strictEqual(draftOf(retired, template), undefined)
      // A retired identity is never revived.
      await refused(
        edit(repo, retired, {
          kind: 'catalogue_draft',
          op: 'create',
          drafts: [{ draft_id: template, kind: 'parameter_template', value: readDraft.value }],
        }),
        'catalogue_draft_exists',
        409,
      )
    } finally {
      await db.dispose()
    }
  })

  test('Review creates a manufacturer and chooses it for a Part in one revision; a draft in use is not retired', async () => {
    const { db, repo, batch, partId, refs } = await setup()
    try {
      const maker = randomUUID()
      const read = batch
      const base = specOf(read, partId).manufacturer
      const saved = await edit(repo, read, {
        kind: 'catalogue_draft',
        op: 'create',
        drafts: [{ draft_id: maker, kind: 'manufacturer', value: { name: 'GCT' } }],
        then: {
          kind: 'record',
          target: { kind: 'manufacturer_part', part_subject_id: partId },
          operation: { op: 'set_mpn', company: draftRef(maker, 'manufacturer'), mpn: 'R-10', base },
        },
      })
      assert.strictEqual(saved.revision, (BigInt(read.revision) + 1n).toString())
      assert.deepEqual(specOf(saved, partId).manufacturer, {
        company: draftRef(maker, 'manufacturer'),
        mpn: 'R-10',
      })
      await refused(
        edit(repo, saved, {
          kind: 'catalogue_draft',
          op: 'retire',
          draft_id: maker,
          base: draftOf(saved, maker)!.version,
        }),
        'catalogue_draft_in_use',
        409,
      )
      // Choosing from a read whose MPN has since changed is refused rather than overwriting it.
      const changed = await edit(repo, saved, {
        kind: 'record',
        target: { kind: 'manufacturer_part', part_subject_id: partId },
        operation: {
          op: 'set_mpn',
          company: refs.company,
          mpn: 'R-11',
          base: specOf(saved, partId).manufacturer,
        },
      })
      await refused(
        edit(repo, changed, {
          kind: 'record',
          target: { kind: 'manufacturer_part', part_subject_id: partId },
          operation: { op: 'set_mpn', company: draftRef(maker, 'manufacturer'), mpn: 'R-10', base },
        }),
        'record_field_changed',
        409,
      )
      // A create whose follow-on edit is refused writes no draft either.
      const unused = randomUUID()
      await refused(
        edit(repo, changed, {
          kind: 'catalogue_draft',
          op: 'create',
          drafts: [{ draft_id: unused, kind: 'manufacturer', value: { name: 'Yageo' } }],
          then: {
            kind: 'record',
            target: { kind: 'manufacturer_part', part_subject_id: partId },
            operation: {
              op: 'set_mpn',
              company: draftRef(unused, 'manufacturer'),
              mpn: 'R-10',
              base,
            },
          },
        }),
        'record_field_changed',
        409,
      )
      assert.strictEqual(draftOf(await checked(repo.read(saved.id)), unused), undefined)
      const unchosen = await edit(repo, changed, {
        kind: 'catalogue_draft',
        op: 'retire',
        draft_id: maker,
        base: draftOf(changed, maker)!.version,
      })
      assert.strictEqual(draftOf(unchosen, maker), undefined)
    } finally {
      await db.dispose()
    }
  })

  test('a Part moves into a draft category with a draft template linked by a draft, and split and merge keep it', async () => {
    const { db, binding, repo, batch, partId, refs } = await setup()
    try {
      const category = randomUUID()
      const template = randomUUID()
      const link = randomUUID()
      let saved = await edit(repo, batch, {
        kind: 'catalogue_draft',
        op: 'create',
        drafts: [
          {
            draft_id: category,
            kind: 'category',
            value: { name: 'Thin film', parent: refs.category },
          },
          {
            draft_id: template,
            kind: 'parameter_template',
            value: { name: 'TCR', units: 'ppm/K', choices: [], checkbox: false },
          },
          {
            draft_id: link,
            kind: 'category_parameter',
            value: {
              category: draftRef(category, 'category'),
              template: draftRef(template, 'parameter_template'),
            },
          },
        ],
      })
      // The mapped template has no link in the draft category, so it is dropped.
      await refused(
        edit(repo, saved, {
          kind: 'record',
          target: { kind: 'part', part_subject_id: partId },
          operation: {
            op: 'set_category',
            reference: draftRef(category, 'category'),
            parameter_mappings: [],
            drop_parameters: [],
            base: specOf(saved, partId).category,
          },
        }),
        'parameter_mapping_required',
        422,
      )
      saved = await edit(repo, saved, {
        kind: 'record',
        target: { kind: 'part', part_subject_id: partId },
        operation: {
          op: 'set_category',
          reference: draftRef(category, 'category'),
          parameter_mappings: [],
          drop_parameters: ['201'],
          base: specOf(saved, partId).category,
          base_dropped: specOf(saved, partId).parameters,
        },
      })
      saved = await edit(repo, saved, {
        kind: 'record',
        target: { kind: 'parameter', part_subject_id: partId, template_draft_id: template },
        operation: {
          op: 'set_parameter',
          template: draftRef(template, 'parameter_template'),
          category_mapping: draftRef(link, 'category_parameter'),
          value: '25',
          base: null,
        },
      })
      const spec = specOf(saved, partId)
      assert.deepEqual(partSpecDraftIds(spec).sort(), [category, template, link].sort())
      for (const draftId of [category, template, link]) {
        await refused(
          edit(repo, saved, {
            kind: 'catalogue_draft',
            op: 'retire',
            draft_id: draftId,
            base: draftOf(saved, draftId)!.version,
          }),
          'catalogue_draft_in_use',
          409,
        )
      }
      const lots = saved.lots.map((lot) => lot.id)
      saved = await restructure(db.pool, binding, saved, {
        kind: 'split_lot',
        lot_id: lots[0],
        children: [
          { label: 'Split A', quantity: '2' },
          { label: 'Split B', quantity: '3' },
        ],
      })
      saved = await restructure(db.pool, binding, saved, {
        kind: 'merge_lots',
        lot_ids: saved.lots
          .filter((lot) => !lot.retired && lot.id !== lots[1])
          .map((lot) => lot.id),
        label: 'Merged',
        quantity: '5',
        part_subject_id: partId,
        confirm_same_physical_contribution: true,
      })
      assert.deepEqual(specOf(saved, partId), spec)
      assert.strictEqual(saved.catalogue_drafts.length, 3)
    } finally {
      await db.dispose()
    }
  })

  /** A batch settings save that chooses a new supplier. */
  function supplierDraft(batch: CaptureSnapshotDto, name: string) {
    const draftId = randomUUID()
    return settingsSave(batch, {
      title: 'Catalogue drafts',
      default_location: { mode: 'unset' },
      intent: {
        supplier: { absent: false, selection: { mode: 'draft', draft_id: draftId } },
        order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
        shared_tags: { manual: [], auto: true },
      },
      notes: { batch: null, order: null },
      drafts: [
        {
          draft_id: draftId,
          kind: 'company',
          value: { name, description: '', also_manufacturer: false, logo: null },
        },
      ],
    })
  }

  test('a manufacturer draft and a supplier draft can’t share a name, whichever is drafted first', async () => {
    const { db, repo, batch } = await setup()
    try {
      // Recorded in tests/fixtures/inventree-1.5.0/manufacturer_create_clashes_with_supplier.json.
      let current = await edit(repo, batch, supplierDraft(batch, 'Acme'))
      await refused(
        edit(repo, current, {
          kind: 'catalogue_draft',
          op: 'create',
          drafts: [{ draft_id: randomUUID(), kind: 'manufacturer', value: { name: 'Acme' } }],
        }),
        'company_draft_name_taken',
        422,
      )
      current = await edit(repo, current, {
        kind: 'catalogue_draft',
        op: 'create',
        drafts: [{ draft_id: randomUUID(), kind: 'manufacturer', value: { name: 'Bolt' } }],
      })
      await refused(
        edit(repo, current, supplierDraft(current, 'Bolt')),
        'company_draft_name_taken',
        422,
      )
      // Renaming a manufacturer draft onto the supplier's name is refused too.
      const bolt = current.catalogue_drafts.find((item) => item.kind === 'manufacturer')!
      await refused(
        edit(repo, current, {
          kind: 'catalogue_draft',
          op: 'update',
          draft_id: bolt.draft_id,
          update: { kind: 'manufacturer', set: { name: 'Acme' }, base: { name: 'Bolt' } },
        }),
        'company_draft_name_taken',
        422,
      )
      const after = await checked(repo.read(current.id))
      assert.strictEqual(after.revision, current.revision)
    } finally {
      await db.dispose()
    }
  })

  async function restructure(
    pool: Parameters<typeof transaction>[0],
    binding: Awaited<ReturnType<typeof setup>>['binding'],
    batch: Snapshot,
    change: RestructureDto['change'],
  ) {
    return checked(
      transaction(pool, async (client) => {
        const scope = await lockCaptureForOperatorCommand(client, binding, batch.id, batch.revision)
        const input = { expected_revision: batch.revision, preview: false as const, change }
        await applyRestructure(client, scope, input)
        return scope.commit(input)
      }),
    )
  }

  /** A small deterministic generator, so a failing sequence can be replayed from its seed. */
  function generator(seed: number) {
    let state = seed >>> 0
    return () => {
      state = (state + 0x6d2b79f5) >>> 0
      let value = Math.imul(state ^ (state >>> 15), 1 | state)
      value ^= value + Math.imul(value ^ (value >>> 7), 61 | value)
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
  }
  const pick = <T>(random: () => number, values: readonly T[]) =>
    values[Math.floor(random() * values.length)]

  const NAMES = ['Film', 'Thin film', 'Metal', 'Wirewound']
  // Template names InvenTree compares in upper case, and company names it compares exactly.
  const TEMPLATE_NAMES = ['Tolerance', 'TOLERANCE', 'Power']
  const MAKER_NAMES = ['GCT', 'Acme']

  /** Pinned, so the drafts' order, which the snapshot sorts by ID, replays with the seed. */
  const pinnedId = (index: number) =>
    `0b6f9a52-4e1d-4c1a-9f65-${index.toString(16).padStart(12, '0')}`

  /** The parameter target for a template, by PK or by draft. */
  function parameterTarget(partId: string, template: { pk: string } | { draft_id: string }) {
    return 'pk' in template
      ? { kind: 'parameter', part_subject_id: partId, template_pk: template.pk }
      : { kind: 'parameter', part_subject_id: partId, template_draft_id: template.draft_id }
  }
  const UNITS = [null, '%', 'ppm', 'V']

  type Event =
    | { kind: 'read' }
    | { kind: 'create'; draftKind: 'category' | 'parameter_template' | 'manufacturer' }
    | { kind: 'rename' | 'units' | 'reparent' | 'checkbox' | 'retire' }
    | { kind: 'choose_maker' | 'unchoose_maker' | 'choose_category' | 'unchoose_category' }
    | { kind: 'create_link' | 'set_param' | 'remove_param' | 'create_then' }
    | { kind: 'confirm' | 'split' | 'merge' | 'save' }

  function nextEvent(random: () => number): Event {
    const roll = random()
    if (roll < 0.06) {
      return { kind: 'read' }
    }
    if (roll < 0.25) {
      return {
        kind: 'create',
        draftKind: pick(random, ['category', 'parameter_template', 'manufacturer'] as const),
      }
    }
    if (roll < 0.75) {
      return {
        kind: pick(random, [
          'rename',
          'units',
          'reparent',
          'checkbox',
          'retire',
          'choose_maker',
          'unchoose_maker',
          'choose_category',
          'unchoose_category',
          'create_link',
          'set_param',
          'set_param',
          'remove_param',
          'create_then',
        ] as const),
      }
    }
    if (roll < 0.82) {
      return { kind: 'save' }
    }
    if (roll < 0.9) {
      return { kind: 'confirm' }
    }
    return { kind: random() < 0.5 ? 'split' : 'merge' }
  }

  /**
   * The outcome a draft update must have against the draft as it stands: fields already holding the
   * value sent are skipped; a field that would change must still hold its base. Written out here
   * rather than taken from the planner, so the test does not grade the server by its own rule.
   */
  function expectedUpdate(
    now: Record<string, unknown>,
    set: Record<string, unknown>,
    base: Record<string, unknown>,
  ) {
    const same = (left: unknown, right: unknown) => canon(left) === canon(right)
    return Object.keys(set).filter(
      (field) => !same(set[field], now[field]) && !same(base[field], now[field]),
    )
  }

  /** JSON with sorted keys, since jsonb returns keys in its own order. */
  function canon(value: unknown): string {
    if (Array.isArray(value)) {
      return `[${value.map(canon).join(',')}]`
    }
    if (value !== null && typeof value === 'object') {
      return `{${Object.keys(value)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canon((value as Record<string, unknown>)[key])}`)
        .join(',')}}`
    }
    return JSON.stringify(value ?? null)
  }

  test('seeded sequences of draft edits, choices, Confirms, splits and merges never overwrite a value their writer didn’t read', async () => {
    const baseSeed = Number(process.env.DRAFT_SEQUENCE_SEED ?? 3)
    // A single batch caps at 100 subjects and 200 active drafts, so Deep splits its 3000 steps
    // across fresh batches of at most 300 steps each; explicit env overrides replay one sequence.
    const MAX_BATCH_STEPS = 300
    const seedOverride = process.env.DRAFT_SEQUENCE_SEED !== undefined
    const stepsOverride = process.env.DRAFT_SEQUENCE_STEPS !== undefined
    const totalSteps = Number(
      process.env.DRAFT_SEQUENCE_STEPS ??
        (seedOverride ? MAX_BATCH_STEPS : runs('intake/capture-catalogue-drafts')),
    )
    const replaySingle = seedOverride || stepsOverride
    const batchCount = replaySingle ? 1 : Math.max(1, Math.ceil(totalSteps / MAX_BATCH_STEPS))
    const executed = executedTuples('intake/capture-catalogue-drafts', 'drafts')
    const tally = new Map<string, number>()
    const seen = {
      refusedByField: 0,
      staleDraftUpdate: 0,
      refusedInUse: 0,
      acceptedFromOlderRead: 0,
      cycle: 0,
      duplicate: 0,
      refusedThen: 0,
      linkCreated: 0,
      draftParameterSet: 0,
      draftParameterRemoved: 0,
    }

    const runBatch = async (seed: number, steps: number) => {
      let reached = 0
      const random = generator(seed)
      const { db, binding, repo, batch, partId, refs } = await setup()
      const trace: unknown[] = []
      try {
        let current = batch
        // Three editors, each holding the snapshot it last read; a write uses its editor's read.
        const reads: Snapshot[] = [batch, batch, batch]
        // A draft each editor has open: the draft as it read it, and what it has typed since.
        const editing: ({ draft: Draft; edited: Record<string, unknown> } | null)[] = [
          null,
          null,
          null,
        ]
        const retiredIds = new Set<string>()
        const versions = new Map<string, bigint>()
        for (let index = 0; index < steps; index += 1) {
          reached = index + 1
          const event = nextEvent(random)
          const editor = Math.floor(random() * 3)
          const read = reads[editor]
          trace.push({ index, editor, event })
          const drafts = read.catalogue_drafts
          const ofKind = (kind: string) => drafts.filter((draft) => draft.kind === kind)
          // Retiring a draft the Part uses is the case the in-use refusal is for.
          const named = drafts.filter((draft) =>
            partSpecDraftIds(specOf(read, partId)).includes(draft.draft_id),
          )
          // Each write is sent at the current revision with the bases of its editor's read.
          const send = async (change: unknown) => {
            try {
              const saved = await edit(repo, current, change, current.revision)
              if (read.revision !== current.revision) {
                seen.acceptedFromOlderRead += 1
              }
              current = saved
              reads[editor] = saved
              return 'accepted' as const
            } catch (error) {
              if (!(error instanceof CaptureError)) {
                throw error
              }
              trace.push({ refused: error.code, fields: error.fields })
              if (
                error.code === 'catalogue_draft_changed' ||
                error.code === 'record_field_changed'
              ) {
                seen.refusedByField += 1
              }
              if (error.code === 'catalogue_draft_in_use') {
                seen.refusedInUse += 1
              }
              if (error.code === 'category_draft_cycle') {
                seen.cycle += 1
              }
              if (error.code === 'catalogue_draft_duplicate') {
                seen.duplicate += 1
              }
              return error
            }
          }
          const before = current
          const spec = specOf(read, partId)
          let outcome: 'accepted' | CaptureError | 'skipped' = 'skipped'
          // The template of a parameter set or removed, to check it held what its writer read.
          let parameterTemplate: CapturePartSpecDto['parameters'][number]['template'] | null = null
          // The value sent by a choice write, to distinguish a no-op write from a stale overwrite.
          let sentChoice: unknown = undefined
          let checkUpdate: {
            draft: Draft
            set: Record<string, unknown>
            base: Record<string, unknown>
          } | null = null

          if (event.kind === 'read') {
            reads[editor] = current
          } else if (event.kind === 'create') {
            const draftId = pinnedId(index)
            const repeated = random() < 0.4
            const value =
              event.draftKind === 'category'
                ? {
                    name: repeated ? pick(random, NAMES) : `${pick(random, NAMES)} ${index}`,
                    parent:
                      random() < 0.5 && ofKind('category').length
                        ? draftRef(pick(random, ofKind('category')).draft_id, 'category')
                        : refs.category,
                  }
                : event.draftKind === 'parameter_template'
                  ? {
                      name: repeated ? pick(random, TEMPLATE_NAMES) : `Template ${index}`,
                      units: pick(random, UNITS),
                      choices: [],
                      checkbox: false,
                    }
                  : { name: repeated ? pick(random, MAKER_NAMES) : `Maker ${index}` }
            outcome = await send({
              kind: 'catalogue_draft',
              op: 'create',
              drafts: [{ draft_id: draftId, kind: event.draftKind, value }],
            })
          } else if (
            ['rename', 'units', 'reparent', 'checkbox', 'retire'].includes(event.kind) &&
            drafts.length
          ) {
            const draft =
              event.kind === 'units' || event.kind === 'checkbox'
                ? ofKind('parameter_template')[0]
                : event.kind === 'reparent'
                  ? pick(random, ofKind('category').length ? ofKind('category') : [undefined])
                  : event.kind === 'retire' && named.length && random() < 0.6
                    ? pick(random, named)
                    : // Both editors renaming the oldest draft is how one comes to rename from a stale read.
                      event.kind === 'rename' && random() < 0.5
                      ? drafts.find((item) => item.kind !== 'category_parameter')
                      : pick(
                          random,
                          drafts.filter((item) => item.kind !== 'category_parameter'),
                        )
            if (draft) {
              if (event.kind === 'retire') {
                outcome = await send({
                  kind: 'catalogue_draft',
                  op: 'retire',
                  draft_id: draft.draft_id,
                  base: draft.version,
                })
              } else {
                const edited: Record<string, unknown> =
                  event.kind === 'rename'
                    ? { name: `${pick(random, NAMES)} ${index}` }
                    : event.kind === 'units'
                      ? { units: pick(random, UNITS) }
                      : event.kind === 'checkbox'
                        ? { checkbox: !(draft.value as { checkbox: boolean }).checkbox }
                        : {
                            parent:
                              random() < 0.3
                                ? refs.category
                                : draftRef(pick(random, ofKind('category')).draft_id, 'category'),
                          }
                if (!editing[editor] && random() < 0.8) {
                  // The editor opens the draft now and saves at a later `save`, with events between.
                  editing[editor] = { draft, edited }
                } else {
                  const update = catalogueDraftUpdate(draft, edited)
                  if (update) {
                    checkUpdate = { draft, set: update.set as never, base: update.base as never }
                    outcome = await send({
                      kind: 'catalogue_draft',
                      op: 'update',
                      draft_id: draft.draft_id,
                      update,
                    })
                  }
                }
              }
            }
          } else if (event.kind === 'save' && editing[editor]) {
            const { draft, edited } = editing[editor]!
            editing[editor] = null
            const update = catalogueDraftUpdate(draft, edited)
            if (update) {
              checkUpdate = { draft, set: update.set as never, base: update.base as never }
              outcome = await send({
                kind: 'catalogue_draft',
                op: 'update',
                draft_id: draft.draft_id,
                update,
              })
            }
          } else if (event.kind === 'choose_maker' && ofKind('manufacturer').length) {
            const company = draftRef(pick(random, ofKind('manufacturer')).draft_id, 'manufacturer')
            const mpn = spec.manufacturer?.mpn ?? 'R-10'
            sentChoice = { company, mpn }
            outcome = await send({
              kind: 'record',
              target: { kind: 'manufacturer_part', part_subject_id: partId },
              operation: {
                op: 'set_mpn',
                company,
                mpn,
                base: spec.manufacturer,
              },
            })
          } else if (event.kind === 'unchoose_maker') {
            const mpn = `R-${index}`
            sentChoice = { company: refs.company, mpn }
            outcome = await send({
              kind: 'record',
              target: { kind: 'manufacturer_part', part_subject_id: partId },
              operation: {
                op: 'set_mpn',
                company: refs.company,
                mpn,
                base: spec.manufacturer,
              },
            })
          } else if (
            (event.kind === 'choose_category' && ofKind('category').length) ||
            event.kind === 'unchoose_category'
          ) {
            // A move drops every parameter, so no link has to be found in the new category.
            const dropped = spec.parameters.flatMap((item) =>
              'pk' in item.template ? [item.template.pk] : [],
            )
            const droppedDrafts = spec.parameters.flatMap((item) =>
              'draft_id' in item.template ? [item.template.draft_id] : [],
            )
            const reference =
              event.kind === 'choose_category'
                ? draftRef(pick(random, ofKind('category')).draft_id, 'category')
                : refs.category
            sentChoice = reference
            outcome = await send({
              kind: 'record',
              target: { kind: 'part', part_subject_id: partId },
              operation: {
                op: 'set_category',
                reference,
                parameter_mappings: [],
                drop_parameters: dropped,
                ...(droppedDrafts.length ? { drop_draft_parameters: droppedDrafts } : {}),
                base: spec.category,
                base_dropped: spec.parameters,
              },
            })
          } else if (event.kind === 'create_link') {
            // A link in the Part's category as read, to an existing or drafted template.
            const templates = [
              refs.parameter_template,
              ...ofKind('parameter_template').map((item) =>
                draftRef(item.draft_id, 'parameter_template'),
              ),
            ]
            outcome = await send({
              kind: 'catalogue_draft',
              op: 'create',
              drafts: [
                {
                  draft_id: pinnedId(index),
                  kind: 'category_parameter',
                  value: { category: spec.category, template: pick(random, templates) },
                },
              ],
            })
            if (outcome === 'accepted') {
              seen.linkCreated += 1
            }
          } else if (event.kind === 'set_param') {
            type Link = { category: unknown; template: { pk: string } | { draft_id: string } }
            const links = ofKind('category_parameter').filter(
              (item) => canon((item.value as Link).category) === canon(spec.category),
            )
            if (links.length) {
              const link = pick(random, links)
              const template = (link.value as Link).template
              parameterTemplate = template as never
              const existing = spec.parameters.find(
                (item) => canon(item.template) === canon(template),
              )
              outcome = await send({
                kind: 'record',
                target: parameterTarget(partId, template),
                operation: {
                  op: 'set_parameter',
                  template,
                  category_mapping: draftRef(link.draft_id, 'category_parameter'),
                  value: `V${index}`,
                  base: existing ?? null,
                },
              })
              if (outcome === 'accepted') {
                seen.draftParameterSet += 1
              }
            }
          } else if (event.kind === 'remove_param') {
            const drafted = spec.parameters.filter(
              (item) => 'draft_id' in item.template || 'draft_id' in item.category_mapping,
            )
            if (drafted.length) {
              const parameter = pick(random, drafted)
              parameterTemplate = parameter.template
              outcome = await send({
                kind: 'record',
                target: parameterTarget(partId, parameter.template as never),
                operation: { op: 'remove_parameter', base: parameter },
              })
              if (outcome === 'accepted') {
                seen.draftParameterRemoved += 1
              }
            }
          } else if (event.kind === 'create_then') {
            // A create applying a maker edit; one sent from a maker the Part never had is refused whole.
            const draftId = pinnedId(index)
            const stale = random() < 0.5
            outcome = await send({
              kind: 'catalogue_draft',
              op: 'create',
              drafts: [
                { draft_id: draftId, kind: 'manufacturer', value: { name: `Maker ${index}` } },
              ],
              then: {
                kind: 'record',
                target: { kind: 'manufacturer_part', part_subject_id: partId },
                operation: {
                  op: 'set_mpn',
                  company: draftRef(draftId, 'manufacturer'),
                  mpn: 'R-10',
                  base: stale
                    ? { company: refs.company, mpn: `Never ${index}` }
                    : spec.manufacturer,
                },
              },
            })
            if (stale) {
              assert.ok(
                outcome instanceof CaptureError && outcome.code === 'record_field_changed',
                `step ${index}: a create applied an edit from a maker the Part never had`,
              )
              seen.refusedThen += 1
            }
          } else if (event.kind === 'confirm') {
            // Confirm sends the name it was shown beside, as Review's Confirm does.
            outcome = await send({
              kind: 'record',
              target: { kind: 'part', part_subject_id: partId },
              operation: { op: 'set_name', value: `Resistor ${index}`, base: spec.name },
            })
          } else if (event.kind === 'split') {
            const lot = current.lots.find((item) => !item.retired)
            if (lot) {
              current = await restructure(db.pool, binding, current, {
                kind: 'split_lot',
                lot_id: lot.id,
                children: [
                  { label: `Split ${index} A`, quantity: '1' },
                  { label: `Split ${index} B`, quantity: '1' },
                ],
              })
              outcome = 'accepted'
            }
          } else if (event.kind === 'merge') {
            const live = current.lots.filter((item) => !item.retired)
            if (live.length >= 2) {
              current = await restructure(db.pool, binding, current, {
                kind: 'merge_lots',
                lot_ids: live.slice(0, 2).map((lot) => lot.id),
                label: `Merged ${index}`,
                quantity: '2',
                part_subject_id: partId,
                confirm_same_physical_contribution: true,
              })
              outcome = 'accepted'
            }
          }

          // Invariants, checked against a fresh read after every step.
          const now = await checked(repo.read(current.id))
          assert.strictEqual(now.revision, current.revision)
          const active = now.catalogue_drafts
          checkCatalogueDrafts(
            active,
            now.target_context_id,
            now.observations,
            now.reference_drafts.flatMap((item) =>
              item.kind === 'company' ? [item.value.name] : [],
            ),
          )
          const nowSpec = specOf(now, partId)
          checkPartSpecDrafts(nowSpec, active, now)
          for (const draft of active) {
            assert.ok(!retiredIds.has(draft.draft_id), 'a retired draft came back')
            const was = versions.get(draft.draft_id) ?? 0n
            assert.ok(BigInt(draft.version) >= was, 'a draft version went back')
            versions.set(draft.draft_id, BigInt(draft.version))
          }
          for (const draft of before.catalogue_drafts) {
            if (!active.some((item) => item.draft_id === draft.draft_id)) {
              retiredIds.add(draft.draft_id)
            }
          }
          tally.set(
            `${event.kind}:${outcome instanceof CaptureError ? outcome.code : outcome}`,
            (tally.get(
              `${event.kind}:${outcome instanceof CaptureError ? outcome.code : outcome}`,
            ) ?? 0) + 1,
          )
          if (checkUpdate) {
            const at = before.catalogue_drafts.find(
              (item) => item.draft_id === checkUpdate!.draft.draft_id,
            )
            const stale = at
              ? expectedUpdate(at.value as never, checkUpdate.set, checkUpdate.base)
              : []
            if (stale.length) {
              seen.staleDraftUpdate += 1
              assert.ok(
                outcome instanceof CaptureError && outcome.code === 'catalogue_draft_changed',
                `step ${index}`,
              )
              assert.deepEqual(outcome.fields, stale)
              assert.deepEqual(
                active.find((item) => item.draft_id === at!.draft_id)?.value,
                at!.value,
              )
            } else if (outcome === 'accepted') {
              const after = active.find((item) => item.draft_id === checkUpdate!.draft.draft_id)!
              // Every field the writer didn't send keeps the value it had before the write.
              const sent: Record<string, unknown> = checkUpdate.set
              for (const [field, value] of Object.entries(at!.value)) {
                const expected: unknown = field in sent ? sent[field] : value
                assert.strictEqual(
                  canon((after.value as Record<string, unknown>)[field]),
                  canon(expected),
                  `step ${index} ${field}`,
                )
              }
            }
          }
          // A refused write changes nothing.
          if (outcome instanceof CaptureError) {
            assert.strictEqual(now.revision, before.revision)
            assert.deepEqual(now.catalogue_drafts, before.catalogue_drafts)
            assert.deepEqual(nowSpec, specOf(before, partId))
          }
          // A choice lands only when the field still held what its writer read, or already held
          // the value sent (a no-op write replaces nothing; see requireBase in contracts/src/records.ts).
          const choice = event.kind.startsWith('choose') || event.kind.startsWith('unchoose')
          if (choice && outcome === 'accepted') {
            const field = event.kind.endsWith('maker') ? 'manufacturer' : 'category'
            if (canon(specOf(before, partId)[field]) !== canon(sentChoice)) {
              assert.strictEqual(
                canon(specOf(before, partId)[field]),
                canon(spec[field]),
                `step ${index}: chose over a newer ${field}`,
              )
            }
          }
          if (parameterTemplate && outcome === 'accepted') {
            const held = (part: CapturePartSpecDto) =>
              canon(
                part.parameters.find((item) => canon(item.template) === canon(parameterTemplate)),
              )
            assert.strictEqual(
              held(specOf(before, partId)),
              held(spec),
              `step ${index}: wrote over a parameter its writer didn’t read`,
            )
          }
          // The Part names only drafts that are active.
          for (const draftId of partSpecDraftIds(nowSpec)) {
            assert.ok(
              active.some((draft) => draft.draft_id === draftId),
              'the Part names a retired draft',
            )
          }
        }
      } catch (error) {
        console.error(`draft sequence seed ${seed}@${steps}: ${JSON.stringify(trace)}`)
        throw error
      } finally {
        executed.add(seed, reached)
        await db.dispose()
      }
    }

    try {
      for (let batchIndex = 0; batchIndex < batchCount; batchIndex += 1) {
        const batchSteps = replaySingle
          ? totalSteps
          : Math.min(MAX_BATCH_STEPS, totalSteps - batchIndex * MAX_BATCH_STEPS)
        await runBatch(baseSeed + batchIndex, batchSteps)
      }
      process.stdout.write(
        `draft sequence seed ${baseSeed} (${batchCount} batch${batchCount === 1 ? '' : 'es'}, ${totalSteps} steps): ${JSON.stringify(seen)}\n`,
      )
      process.stdout.write(`draft sequence outcomes: ${JSON.stringify([...tally].sort())}\n`)
      if (fullCorpus() && !replaySingle) {
        assert.ok(seen.refusedByField > 1, 'no write was refused by a changed field')
        assert.ok(seen.staleDraftUpdate > 1, 'no draft update was sent from a stale base')
        assert.ok(seen.refusedInUse > 1, 'no retire was refused for a draft in use')
        assert.ok(seen.cycle > 0, 'no reparent made a cycle')
        assert.ok(seen.acceptedFromOlderRead > 1, 'no write from an older read was accepted')
        assert.ok(seen.duplicate > 0, 'no create asked for a twin')
        assert.ok(seen.refusedThen > 0, 'no create was refused for its edit')
        assert.ok(seen.linkCreated > 0, 'no link was drafted')
        assert.ok(seen.draftParameterSet > 0, 'no parameter was put on a draft')
        assert.ok(seen.draftParameterRemoved > 0, 'no parameter on a draft was removed')
      }
    } finally {
      executed.report()
    }
  })
})
