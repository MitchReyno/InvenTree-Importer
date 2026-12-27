import { assert, describe, expect, test } from 'vitest'
import { inventreeSupported } from '@invimport/contracts'
import { DESIGNATED_FIFTH_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { behindStandIn, standIn } from './front-door.ts'

useSystemClock()

describe('front-door', () => {
  test('the stand-in names a version /5 doesn’t support and keeps what could write', async () => {
    const server = await standIn(0)
    try {
      const at = `http://127.0.0.1:${server.port}`
      const { version, apiVersion } = await (await fetch(`${at}/api/`)).json()
      assert.isFalse(
        inventreeSupported(DESIGNATED_FIFTH_EFFECTS_CAPABILITY, { version, apiVersion }),
      )
      assert.strictEqual((await fetch(`${at}/api/user/me/`)).status, 503)
      assert.deepEqual(server.writes, [])
      await fetch(`${at}/api/stock/`, { method: 'POST', body: '{}' })
      assert.deepEqual(server.writes, ['POST /api/stock/'])
    } finally {
      await server.close()
    }
  })

  const docker = (listed: string) => {
    const did: string[][] = []
    const run = async (...args: string[]) => {
      did.push(args)
      return args[0] === 'ps' ? listed : ''
    }
    return { did, run }
  }

  test('the proxy goes back when the check fails, or the stand-in can’t open', async () => {
    for (const open of [
      async () => ({ port: 1, writes: [], close: async () => undefined }),
      async () => {
        throw new Error('address in use')
      },
    ]) {
      const { did, run } = docker('proxy1\n')
      const given = { run, open, answering: async () => true, say: () => undefined }
      await expect(
        behindStandIn(given, async () => {
          throw new Error('stopped')
        }),
      ).rejects.toThrow(/stopped|address in use/)
      assert.deepEqual(did.slice(1), [
        ['stop', 'proxy1'],
        ['start', 'proxy1'],
      ])
    }
  })

  test('the proxy goes back though the stand-in can’t be closed', async () => {
    const { did, run } = docker('proxy1\n')
    const close = async () => {
      throw new Error('still open')
    }
    const open = async () => ({ port: 1, writes: [], close })
    const given = { run, open, answering: async () => true, say: () => undefined }
    await expect(behindStandIn(given, async () => undefined)).rejects.toThrow('still open')
    assert.deepEqual(did.at(-1), ['start', 'proxy1'])
  })

  test('nothing is stopped unless exactly one proxy is listed', async () => {
    for (const listed of ['', 'one\ntwo']) {
      const { did, run } = docker(listed)
      await expect(
        behindStandIn({ run, say: () => undefined }, async () => undefined),
      ).rejects.toThrow('local_inventree_proxy_not_found')
      assert.strictEqual(did.length, 1)
      assert.include(did[0], 'label=com.docker.compose.project=bench-inventree-dev')
    }
  })
})
