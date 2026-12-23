import { assert, describe, test } from 'vitest'
import { MAX_RETURN_PATH_LENGTH } from '@invimport/contracts'
import { appPath } from './return-path.ts'

describe('return path', () => {
  test('a page of this app is kept, with its query and fragment', () => {
    for (const path of ['/', '/batches/1/review?tab=lots&q=a%20b#lot-3', '/?next=//evil.example']) {
      assert.strictEqual(appPath(path), path)
    }
  })

  test('anything a browser would take to another site is refused', () => {
    for (const path of [
      '//evil.example',
      '/\\evil.example',
      '/\t/evil.example',
      '/.//evil.example',
      '/x/..//evil.example',
      'https://evil.example/',
      'javascript:alert(1)',
      'batches',
      '',
    ]) {
      assert.isUndefined(appPath(path), JSON.stringify(path))
    }
  })

  test('an API address isn’t a page', () => {
    for (const path of ['/api/v1/session/callback', '/API/v1/x', '/api', '/x/../api/v1/x']) {
      assert.isUndefined(appPath(path), path)
    }
    assert.strictEqual(appPath('/apiary'), '/apiary')
  })

  test('an address is measured as it will be stored, after encoding', () => {
    assert.isDefined(appPath(`/${'x'.repeat(MAX_RETURN_PATH_LENGTH - 1)}`))
    assert.isUndefined(appPath(`/${'x'.repeat(MAX_RETURN_PATH_LENGTH)}`))
    assert.isUndefined(appPath(`/${'é'.repeat(MAX_RETURN_PATH_LENGTH / 2)}`))
  })
})
