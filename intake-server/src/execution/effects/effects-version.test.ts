import { assert, describe, test } from 'vitest'
import {
  FIFTH_EFFECTS_VERSION,
  FOURTH_EFFECTS_VERSION,
  isRealServerVersion,
} from './effects-version.ts'

describe('effects-version', () => {
  test('only the fourth and fifth plan versions run against a real server', () => {
    assert.isTrue(isRealServerVersion(FOURTH_EFFECTS_VERSION))
    assert.isTrue(isRealServerVersion(FIFTH_EFFECTS_VERSION))
    for (const version of ['bench-effects-plan/3', 'bench-effects-plan/6', 'bench-stock-plan/1']) {
      assert.isFalse(isRealServerVersion(version), version)
    }
  })
})
