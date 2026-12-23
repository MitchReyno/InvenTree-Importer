import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, test } from 'vitest'
import {
  claimStore,
  deleteCredential,
  loadSavedCredential,
  openSecretsDir,
  requireStableAncestors,
  requireUnpublished,
  saveCredential,
  servesOutside,
} from './credential-store.ts'

// Reading and writing a real store asks macOS for access lists through `ls`, which a unit test may
// not start; `inventory-credential.functional.test.ts` covers it.
describe('credential-store', () => {
  let root: string
  const binding = { origin: 'https://parts.example', targetContextId: 'context' }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'credential-store-')))
    for (const name of ['secrets', 'public', 'secrets-public']) {
      mkdirSync(join(root, name))
    }
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  test('without a secrets directory nothing is stored, and only saving is refused', async () => {
    assert.isUndefined(await openSecretsDir(undefined))
    assert.isNull(await loadSavedCredential(undefined, binding))
    await requireStableAncestors(undefined)
    await requireUnpublished(undefined, ['/'])
    await deleteCredential(undefined)
    const release = await claimStore(undefined)
    await release()
    await expect(saveCredential(undefined, 'token', binding)).rejects.toMatchObject({
      code: 'secret_store_unavailable',
    })
  })

  test('a directory not made yet holds nothing to load or delete', async () => {
    const missing = join(root, 'missing')

    assert.isNull(await loadSavedCredential(missing, binding))
    await deleteCredential(missing)
  })

  test('a store that overlaps a published directory either way is refused', async () => {
    const secrets = join(root, 'secrets')
    symlinkSync(secrets, join(root, 'alias'))
    const overlapping: [string, string][] = [
      [secrets, secrets],
      [secrets, root],
      [join(root, 'public', 'inner', 'not-made'), join(root, 'public')],
      [root, join(root, 'public')],
      [join(root, 'alias'), secrets],
      [secrets, join(root, 'alias')],
    ]
    for (const [directory, published] of overlapping) {
      await expect(
        requireUnpublished(directory, [join(root, 'public', 'other'), published]),
        `${directory} against ${published}`,
      ).rejects.toMatchObject({ code: 'invalid_secrets_directory' })
    }
  })

  test('a sibling whose name begins the same is not an overlap', async () => {
    await requireUnpublished(join(root, 'secrets'), [
      join(root, 'secrets-public'),
      join(root, 'public'),
    ])
  })

  test('a file is served only when it is outside the store after links are followed', async () => {
    const secrets = join(root, 'secrets')
    writeFileSync(join(secrets, 'token'), 'x')
    writeFileSync(join(root, 'public', 'index.html'), 'x')
    writeFileSync(join(root, 'secrets-public', 'page'), 'x')
    symlinkSync(join(secrets, 'token'), join(root, 'public', 'link'))
    symlinkSync(secrets, join(root, 'public', 'directory'))
    const outside = await servesOutside(secrets)

    assert.isTrue(outside(join(root, 'public', 'index.html')))
    assert.isTrue(outside(join(root, 'secrets-public', 'page')))
    assert.isTrue(outside(join(root, 'public', 'missing')))
    assert.isFalse(outside(join(root, 'public', 'link')))
    assert.isFalse(outside(join(root, 'public', 'directory', 'token')))
    assert.isFalse(outside(join(secrets, 'token')))
    assert.isFalse(outside(secrets))
    assert.isTrue((await servesOutside(undefined))(join(secrets, 'token')))
  })
})
