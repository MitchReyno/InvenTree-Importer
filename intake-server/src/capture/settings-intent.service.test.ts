import { MAX_REFERENCE_DRAFTS, type CaptureBatchSettingsChangeDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { driverRow, keepInserted } from '#test/support/driver-rows.ts'
import {
  captureCatalogueDrafts,
  captureContexts,
  captureReferenceDrafts,
  captureSettingNotes,
  captureSettingsIntents,
} from './schema.ts'
import {
  applyBatchSettingsIntent,
  readReferenceDrafts,
  readSettingNotes,
  readSettingsIntent,
} from './settings-intent.service.ts'

const BATCH = testId('b', 1)
const ACTOR = testId('b', 2)
const CONTEXT = testId('b', 3)
const owner = {
  batchId: BATCH,
  actorId: ACTOR,
  targetId: testId('b', 4),
  targetContextId: CONTEXT,
}
const COMPANY = testId('d', 1)
const LOCATION = testId('d', 2)

type Change = CaptureBatchSettingsChangeDto
type Draft = Change['drafts'][number]
type Stored = Record<string, unknown>

const company = (name: string, logo: { evidence_id: string; version_id: string } | null = null) =>
  ({
    draft_id: COMPANY,
    kind: 'company',
    value: { name, description: '', also_manufacturer: false, logo },
  }) satisfies Draft

const location = (parent: string | null = null) =>
  ({
    draft_id: LOCATION,
    kind: 'location',
    value: {
      name: 'Drawer',
      description: '',
      parent:
        parent === null
          ? null
          : {
              model: 'location',
              pk: parent,
              observation_id: testId('f', 1),
              target_context_id: CONTEXT,
            },
    },
  }) as Draft

const supplier = (pk: string) => ({
  mode: 'existing' as const,
  reference: {
    model: 'company' as const,
    pk,
    observation_id: testId('f', Number(pk)),
    target_context_id: CONTEXT,
  },
})

function change(fields: Partial<Change> = {}): Change {
  return {
    kind: 'batch_settings',
    title: 'Batch',
    default_location: { mode: 'unset' },
    intent: {
      supplier: { absent: false, selection: { mode: 'unset' } },
      order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
      shared_tags: { manual: [], auto: false },
    },
    notes: { batch: null, order: null },
    drafts: [],
    ...fields,
  }
}

const withSupplier = (
  selection: Change['intent']['supplier']['selection'],
  drafts: Draft[] = [],
) => {
  const base = change({ drafts })
  return { ...base, intent: { ...base.intent, supplier: { absent: false, selection } } }
}

/** Whether an observation read names this batch, target and context, and observation `id`. */
const owned = (values: readonly unknown[], id: string) =>
  [BATCH, owner.targetId, CONTEXT, id].every((value) => values.includes(value))

/** The batch's settings tables: inserts add versions, and each read gives the latest per key. */
function settings({ manufacturer }: { manufacturer?: string } = {}) {
  const intents: Stored[] = []
  const notes: Stored[] = []
  const drafts: Stored[] = []
  const contexts: Stored[] = []
  const latest = (rows: Stored[], key: string) => [
    ...new Map(rows.map((row) => [row[key], row])).values(),
  ]
  const { pool } = fakePool([
    {
      match: 'insert into "capture_settings_intent"',
      reply: keepInserted(captureSettingsIntents, intents),
    },
    {
      match: 'insert into "capture_setting_note"',
      reply: keepInserted(captureSettingNotes, notes),
    },
    { match: 'insert into "capture_reference_draft_identity"', reply: () => [] },
    {
      match: 'insert into "capture_reference_draft"',
      reply: keepInserted(captureReferenceDrafts, drafts),
    },
    {
      match: 'insert into "capture_context"',
      reply: keepInserted(captureContexts, contexts),
    },
    {
      match: 'from "capture_settings_intent"',
      reply: () => intents.slice(-1).map((row) => driverRow(captureSettingsIntents, row)),
    },
    {
      match: 'from "capture_setting_note"',
      reply: () => latest(notes, 'scope').map((row) => driverRow(captureSettingNotes, row)),
    },
    {
      match: 'from "capture_reference_draft"',
      reply: () => latest(drafts, 'draftId').map((row) => driverRow(captureReferenceDrafts, row)),
    },
    {
      match: 'from "capture_catalogue_draft"',
      reply: () =>
        manufacturer === undefined
          ? []
          : [
              driverRow(captureCatalogueDrafts, {
                id: testId('a', 1),
                batchId: BATCH,
                draftId: testId('a', 2),
                kind: 'manufacturer',
                version: '1',
                value: { name: manufacturer },
                retired: false,
                actorId: ACTOR,
                createdAt: '2026-01-01 00:00:00+00',
              }),
            ],
    },
    // Location 5 was observed here; company 7 is a supplier and company 8 is not.
    {
      match: /select "id" from "capture_observation"/,
      reply: (values) =>
        owned(values, testId('f', 1)) && values.includes('5') ? [[testId('f', 1)]] : [],
    },
    {
      match: /select "mapping" from "capture_observation"/,
      reply: (values) =>
        ['7', '8']
          .filter((pk) => owned(values, testId('f', Number(pk))) && values.includes(pk))
          .map((pk) => [{ kind: 'company', supplier: pk === '7', manufacturer: true }]),
    },
    // Only version c1 of evidence c9 is a retained image.
    {
      match: 'from "media_version"',
      reply: (values) =>
        [BATCH, testId('c', 9), testId('c', 1)].every((id) => values.includes(id))
          ? [[testId('c', 1)]]
          : [],
    },
  ])
  const client = pool as unknown as PoolClient
  return {
    client,
    drafts,
    notes,
    intents,
    contexts,
    apply: (value: Change, version: string, namedByParts: string[] = []) =>
      applyBatchSettingsIntent(
        client,
        owner,
        value,
        { batchContext: undefined, namedByParts: new Set(namedByParts) },
        version,
      ),
  }
}

describe('settings-intent.service', () => {
  test('a first save keeps the intent, drafts and notes, all at its version', async () => {
    const store = settings()
    await store.apply(
      {
        ...withSupplier({ mode: 'draft', draft_id: COMPANY }, [company('Acme'), location('5')]),
        default_location: { mode: 'draft', draft_id: LOCATION },
        notes: { batch: 'Check', order: null },
      },
      '2',
    )
    const intent = (await readSettingsIntent(store.client, BATCH))!

    assert.deepEqual(intent.value.supplier.selection, { mode: 'draft', draft_id: COMPANY })
    assert.deepEqual([intent.default_location_draft, intent.version], [LOCATION, '2'])
    assert.deepEqual(
      (await readReferenceDrafts(store.client, BATCH)).map((draft) => [draft.kind, draft.version]),
      [
        ['company', '2'],
        ['location', '2'],
      ],
    )
    assert.deepEqual(
      (await readSettingNotes(store.client, BATCH)).map((note) => [note.scope, note.text]),
      [['batch', 'Check']],
    )
  })

  test('saving the same settings again writes nothing', async () => {
    const store = settings()
    const value = change({ drafts: [company('Acme')], notes: { batch: 'Check', order: null } })
    await store.apply(value, '2')
    const counts = () => [store.intents, store.drafts, store.notes].map((rows) => rows.length)
    const before = counts()
    await store.apply(value, '3')

    assert.deepEqual(counts(), before)
  })

  test('a draft left out is retired, and one sent again comes back', async () => {
    const store = settings()
    await store.apply(change({ drafts: [company('Acme')] }), '2')
    await store.apply(change(), '3')
    assert.deepEqual(await readReferenceDrafts(store.client, BATCH), [])
    await store.apply(change({ drafts: [company('Acme')] }), '4')

    const [draft] = await readReferenceDrafts(store.client, BATCH)
    assert.strictEqual(draft!.version, '4')
    assert.deepEqual(
      store.drafts.map((row) => row.retired),
      [false, true, false],
    )
  })

  test('a supplier a Part names is kept while the settings leave it out, and retired after', async () => {
    const store = settings()
    await store.apply(change({ drafts: [company('Acme')] }), '2')
    await store.apply(change(), '3', [COMPANY])
    assert.deepEqual(
      (await readReferenceDrafts(store.client, BATCH)).map((draft) => [draft.kind, draft.version]),
      [['company', '2']],
    )
    // Those kept count towards the drafts a batch can hold.
    const full = Array.from({ length: MAX_REFERENCE_DRAFTS }, (_, n) => ({
      ...company(`Supplier ${n}`),
      draft_id: testId('d', 100 + n),
    }))
    await expect(store.apply(change({ drafts: full }), '4', [COMPANY])).rejects.toMatchObject({
      code: 'capture_capacity',
    })
    await store.apply(change({ drafts: full.slice(1) }), '4', [COMPANY])
    assert.lengthOf(await readReferenceDrafts(store.client, BATCH), MAX_REFERENCE_DRAFTS)
    await store.apply(change(), '5')
    assert.isEmpty(await readReferenceDrafts(store.client, BATCH))
  })

  test('a removed note is a new version with no text', async () => {
    const store = settings()
    await store.apply(change({ notes: { batch: 'Check', order: 'Late' } }), '2')
    await store.apply(change({ notes: { batch: null, order: 'Late' } }), '3')

    assert.deepEqual(
      (await readSettingNotes(store.client, BATCH)).map((note) => [
        note.scope,
        note.text,
        note.version,
      ]),
      [
        ['batch', null, '3'],
        ['order', 'Late', '2'],
      ],
    )
  })

  test('a changed supplier also moves the batch context that older readers use', async () => {
    const store = settings()
    await store.apply(change(), '2')
    assert.deepEqual(store.contexts, [])
    await store.apply(withSupplier(supplier('7')), '3')

    const { subjectId, value } = store.contexts.at(-1)!
    assert.isNull(subjectId)
    assert.deepEqual((value as { supplier: unknown }).supplier, {
      mode: 'set',
      value: supplier('7').reference,
    })
  })

  test('drafts that cannot be kept are refused', async () => {
    const twin = { ...company('Beta'), kind: 'location', value: location().value } as Draft
    const logo = { evidence_id: testId('c', 9), version_id: testId('c', 2) }
    const elsewhere = { evidence_id: testId('c', 8), version_id: testId('c', 1) }
    const unseen = supplier('7')
    unseen.reference.observation_id = testId('f', 10)
    const cases: [Change, string][] = [
      [withSupplier(unseen), 'invalid_supplier_reference'],
      [change({ drafts: [company('Acme'), company('Beta')] }), 'duplicate_reference_draft'],
      [change({ drafts: [location('6')] }), 'invalid_reference'],
      [change({ drafts: [company('Acme', logo)] }), 'invalid_logo_reference'],
      [change({ drafts: [company('Acme', elsewhere)] }), 'invalid_logo_reference'],
      [change({ drafts: [company('Maker')] }), 'company_draft_name_taken'],
    ]
    for (const [value, code] of cases) {
      await expect(settings({ manufacturer: 'Maker' }).apply(value, '2')).rejects.toMatchObject({
        code,
      })
    }
    const store = settings()
    await store.apply(change({ drafts: [company('Acme')] }), '2')
    await expect(store.apply(change({ drafts: [twin] }), '3')).rejects.toMatchObject({
      code: 'reference_draft_kind_changed',
      statusCode: 409,
    })
  })

  test("a logo must be one of the batch's retained images", async () => {
    const logo = { evidence_id: testId('c', 9), version_id: testId('c', 1) }
    const store = settings()
    await store.apply(change({ drafts: [company('Acme', logo)] }), '2')

    assert.include(store.drafts[0], {
      logoEvidenceId: logo.evidence_id,
      logoVersionId: logo.version_id,
    })
  })

  test('the intent may name only a supplier and drafts of the right kind', async () => {
    const unknownDraft = { mode: 'draft' as const, draft_id: testId('d', 9) }
    const cases: [Change, string][] = [
      [withSupplier(supplier('8')), 'invalid_supplier_reference'],
      [withSupplier(supplier('9')), 'invalid_supplier_reference'],
      [withSupplier(unknownDraft), 'invalid_supplier_draft'],
      [withSupplier({ mode: 'draft', draft_id: LOCATION }, [location()]), 'invalid_supplier_draft'],
      [change({ default_location: unknownDraft }), 'invalid_location_draft'],
      [
        change({
          default_location: { mode: 'draft', draft_id: COMPANY },
          drafts: [company('Acme')],
        }),
        'invalid_location_draft',
      ],
    ]
    for (const [value, code] of cases) {
      const store = settings()
      await expect(store.apply(value, '2'), code).rejects.toMatchObject({ code })
      assert.deepEqual(store.intents, [])
    }
  })
})
