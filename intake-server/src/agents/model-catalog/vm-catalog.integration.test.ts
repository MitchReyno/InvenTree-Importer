import { modelCatalogWorker } from './worker.ts'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { processingFixture } from '#test/support/processing.ts'
import { observeDefault } from '../credential-holds.repository.ts'
import { readModelCatalog } from './api.ts'
import { beginVersionRead, settleVersionRead } from './vm-catalog.repository.ts'

describe('vm-catalog', () => {
  test('the worker reads all selected methods even with a fresh list for a different version', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    t.after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const kind = { provider: 'claude', authentication: 'api_key' } as const
    const calls: string[] = []
    const worker = modelCatalogWorker({
      versioned: true,
      pool,
      scope: fixture.config,
      providers: async () => assert.fail('scope settings were read'),
      reader: () => ({
        readIn: 'vm',
        source: 'api',
        fenced: true,
        generation: async () => assert.fail('read default twice'),
        async read(_signal, version) {
          assert.ok(version)
          calls.push(version)
          return {
            generation: version,
            cliVersion: null,
            models: [
              {
                id: 'claude-opus-5-5',
                name: 'Opus',
                older: false,
                default: true,
                efforts: [],
                default_effort: null,
                usable: null,
              },
            ],
          }
        },
      }),
    })
    t.after(() => worker.close())
    for (const [index, version_id] of [a, b].entries()) {
      await observeDefault(pool, kind, { epoch: a, generation: index, version_id }, BigInt(index))
      await worker.pass()
      await worker.idle()
    }
    await worker.pass()
    await worker.idle()
    assert.deepEqual(calls, [a, b])
  })

  test('late results stay on their version, with earlier lists only until the selected version answers', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    t.after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const current = async () => (await readModelCatalog(fixture.api.pool, fixture.config)).claude
    const select = (version_id: string, generation: number) =>
      observeDefault(pool, kind, { epoch: a, generation, version_id }, BigInt(generation))
    const model = {
      id: 'claude-opus-5-5',
      name: 'Opus 5.5',
      older: false,
      default: true,
      efforts: [],
      default_effort: null,
      usable: null,
    }
    const start = (version_id: string) =>
      beginVersionRead(pool, { ...kind, version_id }, new Date())
    const good = { source: 'cli', models: [model], cliVersion: '1.0.0', failure: null } as const
    await select(a, 1)
    const first = await start(a)
    await settleVersionRead(pool, first, { ...good, models: [model] }, new Date())
    assert.equal((await current()).state, 'current')
    const late = await start(a)
    await select(b, 2)
    assert.equal((await current()).state, 'stale_sign_in')
    await settleVersionRead(pool, await start(b), { failure: 'timeout' }, new Date())
    assert.equal((await current()).failure, 'timeout')
    assert.deepEqual((await current()).models, [model])
    await settleVersionRead(pool, await start(b), { failure: 'not_listed' }, new Date())
    await settleVersionRead(pool, late, { failure: 'unavailable' }, new Date())
    assert.equal((await current()).state, 'not_listed')
    assert.equal((await current()).builtin, true)
    await settleVersionRead(
      pool,
      await start(b),
      { ...good, models: [{ ...model, id: 'claude-sonnet-5-5' }] },
      new Date(),
    )
    await settleVersionRead(pool, await start(b), { failure: 'timeout' }, new Date())
    assert.equal((await current()).models[0]?.id, 'claude-sonnet-5-5')
    assert.equal((await current()).state, 'failed')
  })
})
