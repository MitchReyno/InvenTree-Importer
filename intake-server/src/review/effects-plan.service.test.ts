import { assert, describe, test } from 'vitest'
import { batchContextFromIntent, validate, type CaptureSnapshotDto } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { captureNote, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/db/authority.ts'
import { suppliedSpec } from '#test/support/new-supplier.ts'
import {
  decodeEffectsPlan,
  partSpecDigest,
  type PartBinding,
} from '#/execution/effects/effects-plan.ts'
import type { EffectsDeployment } from '#/execution/effects/effects-source.service.ts'
import type { MediaInputVersion } from '#/media/inputs.service.ts'
import { reviewVectorSnapshot, VECTOR_LOT_A } from '#test/support/review-vectors.ts'
import { knownRecordBindings, supportedPlan } from './effects-plan.service.ts'
import { namingFiles } from './record-basis.service.ts'
import { materialize, type ManualMaterial } from './model.ts'

describe('effects plan', () => {
  const LOCATION_DRAFT = testId('a', 1)
  const COMPANY_DRAFT = testId('a', 2)
  const TARGET = testId('a', 3)
  const LOGO_DIGEST = 'ab'.repeat(32)
  const SOURCE = { targetId: TARGET, originalSourceKey: reviewVectorSnapshot.source_id }

  const logo: MediaInputVersion = {
    versionId: testId('b', 1),
    evidenceId: testId('b', 2),
    kind: 'original',
    digest: LOGO_DIGEST,
    byteSize: '512',
    mediaType: 'image/png',
    recipe: null,
  }

  /** The vector batch with the note every batch is created with, which the frozen vector lacks. */
  function plainSnapshot(): CaptureSnapshotDto {
    const snapshot = structuredClone(reviewVectorSnapshot)
    snapshot.notes.unshift(captureNote({ actor_id: snapshot.actor_id }))
    return snapshot
  }

  /** The plain batch with a new location and a new supplier chosen in its settings. */
  function draftSnapshot(): CaptureSnapshotDto {
    const snapshot = plainSnapshot()
    const parent = snapshot.defaults.location
    assert.ok(parent.mode === 'set')
    const saved = {
      version: snapshot.revision,
      actor_id: snapshot.actor_id,
      created_at: snapshot.updated_at,
    }
    snapshot.reference_drafts = [
      {
        draft_id: LOCATION_DRAFT,
        kind: 'location',
        value: {
          name: 'Drawer 4',
          description: '',
          parent: { ...parent.value, model: 'location' },
        },
        ...saved,
      },
      {
        draft_id: COMPANY_DRAFT,
        kind: 'company',
        value: {
          name: 'Bench Supplies',
          description: '',
          also_manufacturer: false,
          logo: { evidence_id: logo.evidenceId, version_id: logo.versionId },
        },
        ...saved,
      },
    ]
    snapshot.settings_intent = {
      value: {
        supplier: { absent: false, selection: { mode: 'draft', draft_id: COMPANY_DRAFT } },
        order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
        shared_tags: { manual: [], auto: false },
      },
      default_location_draft: LOCATION_DRAFT,
      ...saved,
    }
    snapshot.defaults.location = { mode: 'unset' }
    // A settings save keeps the context it implies (`applyIntent` in `capture/settings-intent.service.ts`).
    snapshot.context = [
      {
        id: testId('a', 6),
        subject_id: null,
        value: batchContextFromIntent(snapshot.settings_intent.value),
        ...saved,
      },
    ]
    validate('CaptureSnapshot', snapshot)
    return snapshot
  }

  /** Lot A's material with media on, as `materializeWithMedia` completes it. */
  function material(snapshot: CaptureSnapshotDto): ManualMaterial {
    const base = materialize(snapshot, [VECTOR_LOT_A])
    assert.deepEqual(base.issues, [])
    return {
      ...base,
      companies: base.companies.map((company) => ({ ...company, logoVersions: [logo] })),
      mediaConfigured: true,
      mediaInputs: new Map(),
    }
  }

  function deployment(version: 1 | 2 | 4 | 5): EffectsDeployment {
    return {
      deploymentId: testId('a', 4),
      epoch: testId('a', 5),
      targetId: TARGET,
      contextId: reviewVectorSnapshot.target_context_id,
      continuity: 'owned-fake',
      build: `bench-effects/${version}`,
      capability: `owned-fake-effects/${version}`,
      targetRevision: '1',
    }
  }

  /** Bindings on a target where no earlier run created a record. */
  async function bindings(value: ManualMaterial, parts: PartBinding[] = []) {
    const database = fakePool([{ match: /^select /, reply: () => [] }])
    return knownRecordBindings(await database.pool.connect(), SOURCE, value, parts)
  }

  async function planned(version: 1 | 2 | 4 | 5, value: ManualMaterial, parts: PartBinding[] = []) {
    return supportedPlan(
      deployment(version),
      reviewVectorSnapshot.source_id,
      SOURCE.originalSourceKey,
      value,
      parts,
      [],
      await bindings(value, parts),
    )
  }

  /** The plan for one lot, read back as the executor reads it. */
  async function decodedPlan(version: 1 | 2 | 4 | 5, value: ManualMaterial) {
    const plan = await planned(version, value)
    const bytes = Buffer.from(canonical(namingFiles(plan, { basisDigest: 'b'.repeat(64) })))
    return decodeEffectsPlan(bytes, sha256(bytes))
  }

  test('a draft no earlier run created has no prior, and a supplier binds its logo version', async () => {
    const records = await bindings(material(draftSnapshot()))

    assert.deepEqual(
      records.locations.map(({ draftId, spec, prior }) => [draftId, spec, prior]),
      [[LOCATION_DRAFT, { name: 'Drawer 4', description: '', parent: '43' }, null]],
    )
    const [company] = records.companies
    assert.deepEqual([company.draftId, company.prior], [COMPANY_DRAFT, null])
    assert.strictEqual(company.spec.logo?.versionId, logo.versionId)
    assert.strictEqual(company.spec.logo?.originalDigest, LOGO_DIGEST)
  })

  test('a plan that creates records creates each draft and retains the supplier logo', async () => {
    const plan = await decodedPlan(2, material(draftSnapshot()))

    assert.deepEqual(
      plan.effects.map((effect) => effect.kind),
      ['create_location', 'create_company'],
    )
    assert.deepEqual(
      plan.evidence.map((version) => version.versionId),
      [logo.versionId],
    )
  })

  test('a supplier only Parts name is planned while one still to be made names it', async () => {
    const chosen = material(draftSnapshot())
    const [company] = chosen.companies
    const named = { ...chosen, companies: [{ ...company!, onlyForParts: true as const }] }
    const supplied = (prior: PartBinding['prior']) => {
      const spec = suppliedSpec(COMPANY_DRAFT)
      return [{ subjectId: testId('a', 7), spec, specDigest: partSpecDigest(spec), prior }]
    }
    const first = await planned(5, named, supplied(null))
    assert.deepInclude(first.companies![0], { draftId: COMPANY_DRAFT, onlyForParts: true })
    assert.deepEqual(
      first.evidence.map((version) => version.versionId),
      [logo.versionId],
    )
    // A Part an earlier run made has its supplier part, so neither supplier nor logo is needed.
    const made = { runId: testId('b', 8), intentId: testId('b', 9), pk: '900' }
    const later = await planned(5, named, supplied(made))
    assert.isEmpty([...later.companies!, ...later.evidence])
  })

  test('a deployment that cannot create records plans a lot at an existing location', async () => {
    const plan = await decodedPlan(1, material(plainSnapshot()))

    assert.deepEqual([plan.effects, plan.evidence], [[], []])
    assert.strictEqual(plan.operations[0].location, '43')
    assert.notProperty(plan, 'locations')
    assert.notProperty(plan, 'companies')
  })

  test('a /5 plan adds each lot with its details, and sets its tags after its link', async () => {
    const snapshot = plainSnapshot()
    snapshot.stock = {
      defaults: { tags: { mode: 'set', value: ['NOS'] } },
      lots: [
        {
          lot_id: VECTOR_LOT_A,
          packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
          price: { mode: 'unknown' },
        },
      ],
    }
    validate('CaptureSnapshot', snapshot)
    const plan = await decodedPlan(5, material(snapshot))

    assert(plan.version === 'bench-effects-plan/5')
    assert.deepEqual(plan.operations[0].details, { packaging: 'Tube, sealed' })
    assert.deepEqual(plan.operations[0].tags, ['NOS'])
    assert.deepEqual(
      plan.effects.map((effect) => effect.kind),
      ['link_stock_barcode', 'stock_tags'],
    )
  })

  test('a lot without details is planned with none on /5, and without the fields on /4', async () => {
    const fifth = await decodedPlan(5, material(plainSnapshot()))
    assert.deepInclude(fifth.operations[0], { details: {}, tags: [] })
    const fourth = await decodedPlan(4, material(plainSnapshot()))
    assert.notProperty(fourth.operations[0], 'details')
    for (const plan of [fifth, fourth]) {
      assert.deepEqual(
        plan.effects.map((effect) => effect.kind),
        ['link_stock_barcode'],
      )
    }
  })
})
