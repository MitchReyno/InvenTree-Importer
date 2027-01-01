import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import { decodeEffectsPlan } from '#/execution/effects/effects-plan.ts'
import { effectsManifestDigestFor } from '#/execution/effects/effects-capability.ts'
import {
  buildRealServerPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import { linkEffectKey, stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { planCapacityIssue } from '#/review/prepare-selection.service.ts'

useSystemClock()

describe('the steps of an effects plan', () => {
  const SOURCE = '00000000-0000-4000-8000-000000000031'
  const ids = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const version = {
    versionId: ids(901),
    evidenceId: ids(902),
    blobDigest: 'a'.repeat(64),
    byteSize: '12',
    mediaType: 'image/png' as const,
    kind: 'original' as const,
    originalVersionId: ids(901),
    originalDigest: 'a'.repeat(64),
    recipeDigest: null,
  }

  function stock(n: number) {
    return {
      operationKey: ids(100 + n),
      contributionKey: ids(200 + n),
      part: '144',
      partOperationKey: null,
      location: '43',
      locationOperationKey: null,
      quantity: '2.5',
      barcode: contributionBarcode(SOURCE, ids(200 + n)),
    }
  }

  function input(fields: Partial<StageEffectsPlanInput> = {}): StageEffectsPlanInput {
    return {
      deploymentId: ids(1),
      targetId: ids(2),
      contextId: ids(3),
      epoch: ids(4),
      continuity: 'continuity',
      sourceId: ids(5),
      originalSourceKey: SOURCE,
      mediaConfigured: true,
      mediaInputsDigest: 'e'.repeat(64),
      parts: [],
      partAttachments: [],
      locations: [],
      companies: [],
      operations: [stock(1), stock(2)],
      evidence: [version],
      attachments: [
        {
          ...version,
          artifactKey: ids(301),
          stockOperationKey: ids(101),
          destination: 'stock_attachment',
        },
      ],
      partImages: [],
      gapsFills: [],
      ...fields,
    }
  }

  test('a plan derives one link per stock line and one upload per stock attachment', () => {
    const { plan } = buildRealServerPlan(input(), 'owned-fake-effects/5')
    assert.strictEqual(plan.version, 'bench-effects-plan/5')
    assert.strictEqual(plan.build, 'bench-effects/5')
    assert.deepEqual(
      plan.effects.map((effect) => [effect.kind, effect.operationKey, effect.dependencies]),
      [
        ['link_stock_barcode', linkEffectKey(ids(101)), [ids(101)]],
        ['stock_attachment', stockAttachmentKey(ids(301)), [ids(101), linkEffectKey(ids(101))]],
        ['link_stock_barcode', linkEffectKey(ids(102)), [ids(102)]],
      ],
    )
  })

  test('both capabilities share the build and keep their own manifests', () => {
    const owned = buildRealServerPlan(input(), 'owned-fake-effects/5').plan
    const designated = buildRealServerPlan(input(), 'inventree-effects/2').plan
    assert.strictEqual(designated.build, owned.build)
    assert.strictEqual(designated.capability, 'inventree-effects/2')
    assert.notStrictEqual(designated.manifestDigest, owned.manifestDigest)
    assert.strictEqual(owned.manifestDigest, effectsManifestDigestFor('owned-fake-effects/5'))
  })

  test('a plan with a changed derived step or another capability digest is refused', () => {
    const { plan } = buildRealServerPlan(input(), 'owned-fake-effects/5')
    const tampered = [
      { ...plan, effects: plan.effects.slice(1) },
      { ...plan, effects: plan.effects.map((effect) => ({ ...effect, dependencies: [] })) },
      { ...plan, manifestDigest: effectsManifestDigestFor('inventree-effects/2') },
      { ...plan, capability: 'owned-fake-effects/3' },
    ]
    for (const value of tampered) {
      const bytes = Buffer.from(canonical(value))
      assert.throws(() => decodeEffectsPlan(bytes, sha256(bytes)))
    }
  })

  test('derived steps do not use the catalogue effect budget', () => {
    const lines = Array.from({ length: 10 }, (_, n) => stock(n + 1))
    const { plan } = buildRealServerPlan(input({ operations: lines }), 'owned-fake-effects/5')
    assert.strictEqual(plan.effects.length, 11)
    assert.strictEqual(planCapacityIssue(plan), null)
  })
})
