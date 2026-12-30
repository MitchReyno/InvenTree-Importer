import { assert, describe, expect, test } from 'vitest'
import { inventreeSupported } from '@invimport/contracts'
import { DESIGNATED_FIFTH_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { behindStandIn, losingReplies, standIn } from './front-door.ts'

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

  test('a second proxy reaches InvenTree while the relay has its address, and both go back', async () => {
    const did: string[] = []
    const run = async (...args: string[]) => {
      const named = args.join(' ').replace(/(-proxy)-[0-9a-f]{8}/, '$1')
      did.push([args[0], named.split(' ').at(-1)].join(' '))
      if (args[0] === 'run') {
        assert.include(named, '--name bench-qualification-proxy ')
      }
      const replies = { ps: 'proxy1', inspect: 'caddy@sha256:a net\n', port: '127.0.0.1:54321\n' }
      return replies[args[0] as keyof typeof replies] ?? ''
    }
    const reached: unknown[] = []
    const given = {
      run,
      openRelay: async (port: number, upstream: string) => {
        reached.push([port, upstream])
        return { port, lost: [], close: async () => void did.push('close') }
      },
      answering: async (origin?: string) => Boolean(did.push(`ask ${origin}`)),
      say: () => undefined,
    }
    await expect(
      losingReplies(given, [], async () => {
        throw new Error('stopped')
      }),
    ).rejects.toThrow('stopped')
    assert.deepEqual(reached, [[4320, 'http://127.0.0.1:54321']])
    assert.deepEqual(did.slice(1), [
      'inspect proxy1',
      'run caddy@sha256:a',
      'port 80',
      'ask http://127.0.0.1:54321',
      'stop proxy1',
      'close',
      'start proxy1',
      'ask undefined',
      'stop bench-qualification-proxy',
    ])
  })

  test('a second proxy that fails to start is stopped, and the stack’s is left alone', async () => {
    const did: string[] = []
    const run = async (...args: string[]) => {
      did.push(args[0]!)
      if (args[0] === 'run' || args[0] === 'stop') {
        assert.include(args.join(' '), 'bench-qualification-proxy-')
        throw new Error(`${args[0]} failed`)
      }
      return args[0] === 'ps' ? 'proxy1' : 'caddy@sha256:a net\n'
    }
    await expect(
      losingReplies({ run, say: () => undefined }, [], async () => undefined),
    ).rejects.toThrow('run failed')
    assert.deepEqual(did, ['ps', 'inspect', 'run', 'stop'])
  })
})
