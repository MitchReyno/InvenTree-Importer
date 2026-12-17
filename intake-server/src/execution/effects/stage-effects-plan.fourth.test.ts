import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import { decodeEffectsPlan, effectsVersionFor } from '#/execution/effects/effects-plan.ts'
import { effectsManifestDigestFor } from '#/execution/effects/effects-capability.ts'
import {
  buildFourthEffectsPlan,
  buildStageEffectsPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import { linkEffectKey, stockAttachmentKey } from '#/execution/effects/fourth-effects-scope.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { planCapacityIssue } from '#/review/prepare-selection.service.ts'

useSystemClock()

describe('fourth-effects-plan', () => {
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

  test('a /4 plan derives one link per stock line and one upload per stock attachment', () => {
    const { plan } = buildFourthEffectsPlan(input(), 'owned-fake-effects/4')
    assert.strictEqual(plan.version, 'bench-effects-plan/4')
    assert.strictEqual(plan.build, 'bench-effects/4')
    assert.deepEqual(
      plan.effects.map((effect) => [effect.kind, effect.operationKey, effect.dependencies]),
      [
        ['link_stock_barcode', linkEffectKey(ids(101)), [ids(101)]],
        ['stock_attachment', stockAttachmentKey(ids(301)), [ids(101), linkEffectKey(ids(101))]],
        ['link_stock_barcode', linkEffectKey(ids(102)), [ids(102)]],
      ],
    )
  })

  test('both /4 capabilities share the build and keep their own manifests', () => {
    const owned = buildFourthEffectsPlan(input(), 'owned-fake-effects/4').plan
    const designated = buildFourthEffectsPlan(input(), 'inventree-effects/1').plan
    assert.strictEqual(designated.build, owned.build)
    assert.strictEqual(designated.capability, 'inventree-effects/1')
    assert.notStrictEqual(designated.manifestDigest, owned.manifestDigest)
    assert.strictEqual(effectsVersionFor('inventree-effects/1'), 'bench-effects-plan/4')
    assert.strictEqual(effectsVersionFor('owned-fake-effects/4'), 'bench-effects-plan/4')
    assert.strictEqual(owned.manifestDigest, effectsManifestDigestFor('owned-fake-effects/4'))
  })

  test('a /4 plan with a changed derived step or another capability digest is refused', () => {
    const { plan } = buildFourthEffectsPlan(input(), 'owned-fake-effects/4')
    const tampered = [
      { ...plan, effects: plan.effects.slice(1) },
      { ...plan, effects: plan.effects.map((effect) => ({ ...effect, dependencies: [] })) },
      { ...plan, manifestDigest: effectsManifestDigestFor('inventree-effects/1') },
      { ...plan, capability: 'owned-fake-effects/3' },
    ]
    for (const value of tampered) {
      const bytes = Buffer.from(canonical(value))
      assert.throws(() => decodeEffectsPlan(bytes, sha256(bytes)))
    }
  })

  // Taken from the build before `/4` existed, so a change to an earlier plan's bytes fails here.
  const EARLIER_MANIFEST_DIGESTS = {
    'bench-effects-plan/1': '0032564a91f4ee6fac1a630b72290079a7b8c447c0b26be49a55ae26082548ef',
    'bench-effects-plan/2': '900de23abbbf82ebff553f20ad1f500147cbb4e4c4d3bdb0d4f301835517436d',
    'bench-effects-plan/3': 'e4b265c44b72ff70936cf646bd4cfc9a710d4185fa0f55e8604bc87eb207351c',
  } as const
  const THIRD_PLAN_DIGEST = 'f6b5bf5d90b2f493aa75d4b4609292713ab2d2ede0082c3fe22338170e8ac301'

  test('/1–/3 manifests and /3 plan bytes are unchanged by /4', () => {
    for (const [version, digest] of Object.entries(EARLIER_MANIFEST_DIGESTS)) {
      assert.strictEqual(
        effectsManifestDigestFor(version as keyof typeof EARLIER_MANIFEST_DIGESTS),
        digest,
      )
    }
    const built = buildStageEffectsPlan(input())
    assert.strictEqual(built.plan.version, 'bench-effects-plan/3')
    assert.strictEqual(built.plan.effects.length, 0)
    assert.strictEqual(sha256(canonical(built.plan)).toString('hex'), THIRD_PLAN_DIGEST)
  })

  test('derived /4 steps do not use the catalogue effect budget', () => {
    const lines = Array.from({ length: 10 }, (_, n) => stock(n + 1))
    const { plan } = buildFourthEffectsPlan(input({ operations: lines }), 'owned-fake-effects/4')
    assert.strictEqual(plan.effects.length, 11)
    assert.strictEqual(planCapacityIssue(plan), null)
  })
})
