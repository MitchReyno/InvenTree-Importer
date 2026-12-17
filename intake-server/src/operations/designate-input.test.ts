import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { designationRefusalLine, readTokenFile } from '#/operations/designate-input.ts'
import { DesignationRefusal } from '#/operations/designate.service.ts'

useSystemClock()

describe('designation-input', () => {
  const TOKEN = 'inv-synthetic0writer-20261211'

  async function withDirectory(use: (root: string) => Promise<void>) {
    const root = await mkdtemp(join(tmpdir(), 'designation-input-'))
    try {
      await use(root)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  test('a private token file yields its one token; any other file is refused without naming it', async () => {
    await withDirectory(async (root) => {
      const good = join(root, 'writer-token')
      await writeFile(good, `${TOKEN}\n`, { mode: 0o600 })
      assert.strictEqual(await readTokenFile(good), TOKEN)

      const shared = join(root, 'shared-token')
      await writeFile(shared, TOKEN, { mode: 0o600 })
      await chmod(shared, 0o644)
      const empty = join(root, 'empty-token')
      await writeFile(empty, '\n', { mode: 0o600 })
      const spaced = join(root, 'spaced-token')
      await writeFile(spaced, `${TOKEN} second`, { mode: 0o600 })
      const linked = join(root, 'linked-token')
      await symlink(good, linked)
      for (const path of [shared, empty, spaced, linked, join(root, 'missing-token'), root]) {
        const error = await readTokenFile(path).then(
          () => assert.fail(`${path} was accepted`),
          (refusal: unknown) => refusal,
        )
        assert.strictEqual((error as Error).message, 'designation_token_file_refused')
        const line = designationRefusalLine(error)
        assert.strictEqual(
          line,
          '{"event":"designation_refused","code":"designation_token_file_refused"}',
        )
        assert.ok(!line.includes(root) && !line.includes(TOKEN))
      }
    })
  })

  test('a refusal line carries only a fixed code and missing ruleset names', () => {
    const missing = new DesignationRefusal('designation_permission_missing', ['stock.add'])
    assert.strictEqual(
      designationRefusalLine(missing),
      '{"event":"designation_refused","code":"designation_permission_missing","missing":["stock.add"]}',
    )
    const leaking = new Error(`connect ECONNREFUSED with Token ${TOKEN} from /private/writer-token`)
    assert.strictEqual(
      designationRefusalLine(leaking),
      '{"event":"designation_refused","code":"designation_failed"}',
    )
    assert.strictEqual(
      designationRefusalLine('not an error'),
      '{"event":"designation_refused","code":"designation_failed"}',
    )
  })
})
