import { assert, describe, test } from 'vitest'
import { inventreeSupported, supportedInventreeText } from './inventree-versions.ts'

describe('inventree-versions', () => {
  const on = (apiVersion: number, version: string) => ({ apiVersion, version })

  test.each([
    ['the tested patch', on(570, '1.7.8'), true],
    ['a later patch', on(570, '1.7.12'), true],
    ['an older patch with the same API version', on(570, '1.7.3'), false],
    ['another API version', on(571, '1.7.9'), false],
    ['another series', on(570, '1.8.9'), false],
    ['a longer series', on(570, '1.70.9'), false],
    ['a development build', on(570, '1.7.9 dev'), false],
    ['a pre-release', on(570, '1.7.9rc1'), false],
    ['a version with no patch', on(570, '1.7'), false],
    ['a version with more after the patch', on(570, '1.7.9.1'), false],
    ['a padded version', on(570, ' 1.7.8'), false],
    ['no version text', on(570, ''), false],
  ])('%s', (_, server, supported) => {
    assert.strictEqual(inventreeSupported('inventree-effects/2', server), supported)
  })

  test('the first designated capability supports 1.5 and not 1.7', () => {
    assert.isTrue(inventreeSupported('inventree-effects/1', on(530, '1.5.0')))
    assert.isFalse(inventreeSupported('inventree-effects/1', on(570, '1.7.8')))
  })

  test('a capability that names no server supports none', () => {
    assert.isFalse(inventreeSupported('owned-fake-effects/5', on(570, '1.7.8')))
    assert.isNull(supportedInventreeText('owned-fake-effects/5'))
  })

  test('the supported versions read as one phrase', () => {
    assert.strictEqual(
      supportedInventreeText('inventree-effects/1'),
      'InvenTree 1.5.0 or later in 1.5 (API 530)',
    )
    assert.strictEqual(
      supportedInventreeText('inventree-effects/2'),
      'InvenTree 1.7.8 or later in 1.7 (API 570)',
    )
  })
})
