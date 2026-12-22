import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { EffectsDeployment } from '#/execution/effects/effects-source.service.ts'
import type { MediaInputVersion } from '#/media/inputs.service.ts'
import { reviewVectorSnapshot, VECTOR_LOT_A } from '#test/support/review-vectors.ts'
import { knownRecordBindings, supportedPlan } from './effects-plan.service.ts'
import { materialize, type ManualMaterial } from './model.ts'

describe('effects plan', () => {
  const LOCATION_DRAFT = '10000000-0000-4000-8000-000000000001'
  const COMPANY_DRAFT = '20000000-0000-4000-8000-000000000002'
  const LOGO_VERSION = '30000000-0000-4000-8000-000000000003'
  const LOGO_EVIDENCE = '40000000-0000-4000-8000-000000000004'
  const LOGO_DIGEST = 'ab'.repeat(32)
  const SOURCE = { targetId: 'target', originalSourceKey: 'source' }

  const logo: MediaInputVersion = {
    versionId: LOGO_VERSION,
    evidenceId: LOGO_EVIDENCE,
    kind: 'original',
    digest: LOGO_DIGEST,
    byteSize: '512',
    mediaType: 'image/png',
    recipe: null,
  }

  /** One lot's material, with a new location and a new supplier that has a ready logo. */
  function draftMaterial(): ManualMaterial {
    return {
      ...materialize(reviewVectorSnapshot, [VECTOR_LOT_A]),
      locations: [
        { draftId: LOCATION_DRAFT, spec: { name: 'Drawer 4', description: '', parent: '43' } },
      ],
      companies: [
        {
          draftId: COMPANY_DRAFT,
          spec: { name: 'Bench Supplies', description: '', isManufacturer: false },
          logo: { evidence_id: LOGO_EVIDENCE, version_id: LOGO_VERSION },
          logoVersions: [logo],
        },
      ],
    }
  }

  function deployment(version: 1 | 2): EffectsDeployment {
    return {
      deploymentId: 'deployment',
      epoch: '1',
      targetId: SOURCE.targetId,
      contextId: reviewVectorSnapshot.target_context_id,
      continuity: 'continuity',
      build: `bench-effects/${version}`,
      capability: `owned-fake-effects/${version}`,
      targetRevision: '1',
    }
  }

  async function bindings(material: ManualMaterial) {
    const database = fakePool([{ match: /^select /, reply: () => [] }])
    const client = await database.pool.connect()
    return knownRecordBindings(client, SOURCE, material)
  }

  test('a draft no earlier run created has no prior, and a supplier binds its logo version', async () => {
    const records = await bindings(draftMaterial())

    assert.deepEqual(
      records.locations.map(({ draftId, spec, prior }) => [draftId, spec.name, prior]),
      [[LOCATION_DRAFT, 'Drawer 4', null]],
    )
    const [company] = records.companies
    assert.deepEqual([company.draftId, company.prior], [COMPANY_DRAFT, null])
    assert.strictEqual(company.spec.logo?.versionId, LOGO_VERSION)
    assert.strictEqual(company.spec.logo?.originalDigest, LOGO_DIGEST)
  })

  test('only a deployment that creates records plans them and retains the supplier logo', async () => {
    const material = draftMaterial()
    const records = await bindings(material)
    const plan = (version: 1 | 2) =>
      supportedPlan(
        deployment(version),
        'source-id',
        SOURCE.originalSourceKey,
        material,
        [],
        [],
        records,
      )

    const creating = plan(2)
    assert.deepEqual(
      creating.effects.map((effect) => effect.kind),
      ['create_location', 'create_company'],
    )
    assert.deepEqual(
      creating.evidence.map((version) => version.versionId),
      [LOGO_VERSION],
    )

    const earlier = plan(1)
    assert.deepEqual(earlier.effects, [])
    assert.deepEqual(earlier.evidence, [])
    assert.notProperty(earlier, 'companies')
  })
})
