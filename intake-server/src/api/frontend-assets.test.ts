import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, assert, beforeEach, describe, test } from 'vitest'
import { registerFrontendAssets } from './frontend-assets.ts'

describe('frontend-assets', () => {
  let root: string
  let app: FastifyInstance

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'frontend-assets-')))
    mkdirSync(join(root, 'secrets'))
    mkdirSync(join(root, 'public', 'assets'), { recursive: true })
    writeFileSync(join(root, 'secrets', 'token'), 'planted-token')
    writeFileSync(join(root, 'public', 'index.html'), '<p>app</p>')
    writeFileSync(join(root, 'public', 'assets', 'app.js'), 'app()')
    writeFileSync(join(root, 'public', '.env'), 'planted-env')
    symlinkSync(join(root, 'secrets', 'token'), join(root, 'public', 'assets', 'link.js'))
    app = Fastify()
    await registerFrontendAssets(app, join(root, 'public'), join(root, 'secrets'))
  })

  afterEach(async () => {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })

  test('the index and built files are served', async () => {
    assert.strictEqual((await app.inject('/')).body, '<p>app</p>')
    assert.strictEqual((await app.inject('/assets/app.js')).body, 'app()')
  })

  test('a link into the secrets directory and a dotfile are not', async () => {
    for (const url of ['/assets/link.js', '/.env', '/assets/%2e%2e/%2e%2e/secrets/token']) {
      const response = await app.inject(url)

      assert.isAtLeast(response.statusCode, 400, url)
      assert.notInclude(response.body, 'planted', url)
    }
  })
})
