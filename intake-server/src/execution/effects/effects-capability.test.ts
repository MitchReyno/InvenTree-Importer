import { assert, describe, test } from 'vitest'
import {
  CAPABILITY_HOLDERS,
  DESIGNATED_EFFECTS_MANIFEST,
  EFFECTS_MANIFEST,
  capabilityHeldBy,
  effectsCapable,
  effectsManifestDigestFor,
  templateCreationAdmitted,
} from './effects-capability.ts'

const PROFILES = ['owned-disposable', 'designated-inventree', 'protected-read-only']

describe('effects-capability', () => {
  /** The spec's "Target effect capability gating" table, written out independently. */
  const HOLDERS: Record<string, string> = {
    'owned-fake-effects/5': 'owned-disposable',
    'inventree-effects/2': 'designated-inventree',
  }

  test('a capability is held only by its profile kind', () => {
    assert.sameMembers(Object.keys(CAPABILITY_HOLDERS), Object.keys(HOLDERS))
    for (const [capability, holder] of Object.entries(HOLDERS)) {
      assert.isTrue(effectsCapable(capability))
      for (const profile of PROFILES) {
        assert.strictEqual(
          capabilityHeldBy(capability, profile),
          holder === profile,
          `${capability} on ${profile}`,
        )
      }
    }
  })

  test('an unknown or earlier capability is no capability, and no profile holds it', () => {
    for (const capability of [
      undefined,
      '',
      'toString',
      'owned-fake-effects/4',
      'inventree-effects/1',
      'inventree-effects/3',
    ]) {
      assert.isFalse(effectsCapable(capability), capability)
      for (const profile of PROFILES) {
        assert.isFalse(capabilityHeldBy(capability, profile), `${capability} on ${profile}`)
      }
    }
  })

  test('only the owned target takes a new parameter template', () => {
    assert.isTrue(templateCreationAdmitted('owned-fake-effects/5'))
    assert.isFalse(templateCreationAdmitted('inventree-effects/2'))
  })

  test('the designated manifest is the owned one’s scope under its own name', () => {
    assert.deepEqual<object>(DESIGNATED_EFFECTS_MANIFEST, {
      ...EFFECTS_MANIFEST,
      capability: 'inventree-effects/2',
      qualification: 'designated_server',
    })
    assert.notStrictEqual(
      effectsManifestDigestFor('owned-fake-effects/5'),
      effectsManifestDigestFor('inventree-effects/2'),
    )
  })
})
