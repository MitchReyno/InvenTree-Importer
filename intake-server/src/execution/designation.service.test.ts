import type { Pool } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import type { TargetProfile } from '#/inventory/transport.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  bindDesignatedProfile,
  loadDesignation,
  requireDesignatedWriter,
  type Designation,
} from './designation.service.ts'

useSystemClock()

const DEPLOYMENT = testId('b', 2)
const TOKEN = 'synthetic-token-value'
const designation: Designation = {
  deploymentId: DEPLOYMENT,
  targetId: testId('b', 3),
  contextId: testId('b', 4),
  origin: 'http://127.0.0.1:4320',
  capability: 'inventree-effects/2',
  kind: 'local',
  label: 'Bench',
  writerUsername: 'writer',
  writerUserId: '7',
  apiVersion: 570,
}
const profile: TargetProfile = {
  kind: 'designated-inventree',
  targetId: designation.targetId,
  contextId: designation.contextId,
  origin: designation.origin,
  protectedOrigins: [],
  credential: TOKEN,
  effectsCapability: 'inventree-effects/2',
}

const pool = (held: Designation | null = designation) =>
  fakePool([
    {
      match: /from "deployment_designation" inner join/,
      reply: ([id]) => (held && id === held.deploymentId ? [Object.values(held)] : []),
    },
  ]).pool as unknown as Pool

describe('designation.service', () => {
  test('only the deployment that was designated has a designation', async () => {
    assert.deepEqual(await loadDesignation(pool(), DEPLOYMENT), designation)
    assert.isNull(await loadDesignation(pool(), testId('b', 9)))
  })

  test('a profile that names its designation exactly gains its origin', async () => {
    assert.deepEqual(await bindDesignatedProfile(pool(), DEPLOYMENT, profile), {
      ...profile,
      designatedOrigin: designation.origin,
    })
  })

  test('a profile that differs from its designation, or has none, is refused', async () => {
    for (const change of [
      { origin: 'https://inventree.example' },
      { targetId: testId('b', 9) },
      { contextId: testId('b', 9) },
      { effectsCapability: 'owned-fake-effects/5' as const },
    ]) {
      await expect(
        bindDesignatedProfile(pool(), DEPLOYMENT, { ...profile, ...change }),
        JSON.stringify(change),
      ).rejects.toThrow('apply_runner_profile_refused')
    }
    await expect(bindDesignatedProfile(pool(null), DEPLOYMENT, profile)).rejects.toThrow(
      'apply_runner_profile_refused',
    )
  })

  test('a profile of another kind is left alone', async () => {
    const fake: TargetProfile = { ...profile, kind: 'owned-disposable' }

    assert.strictEqual(await bindDesignatedProfile(pool(null), DEPLOYMENT, fake), fake)
    await requireDesignatedWriter(pool(null), DEPLOYMENT, fake, async () => assert.fail('sent'))
  })

  describe('the check before a dispatch', () => {
    const ROOT = { server: 'InvenTree', version: '1.7.8', apiVersion: 570 }
    const WRITER = { pk: 7, username: 'writer' }

    interface Answer {
      root?: unknown
      rootStatus?: number
      user?: unknown
      userStatus?: number
    }

    function server({
      root = ROOT,
      rootStatus = 200,
      user = WRITER,
      userStatus = 200,
    }: Answer = {}) {
      const sent: string[] = []
      const send = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const { pathname } = new URL(String(input))
        sent.push(`${init?.method} ${pathname}`)
        return pathname === '/api/'
          ? new Response(JSON.stringify(root), { status: rootStatus })
          : new Response(JSON.stringify(user), { status: userStatus })
      }) as typeof fetch
      return { sent, send }
    }

    const check = (send: typeof fetch, held: Designation | null = designation) =>
      requireDesignatedWriter(pool(held), DEPLOYMENT, profile, send)

    async function refused(answer: Answer) {
      const { sent, send } = server(answer)
      const failure = await check(send).catch((error: unknown) => error as Error)
      assert.instanceOf(failure, Error)
      assert.notInclude(`${failure.message} ${String(failure.cause)}`, TOKEN)
      return { reason: failure.message, sent }
    }

    const VERSION_ONLY = ['GET /api/']
    const BOTH = ['GET /api/', 'GET /api/user/me/']

    test('a supported server and its writer pass, with one read of each', async () => {
      const { sent, send } = server()
      await check(send)
      assert.deepEqual(sent, BOTH)
    })

    test('a server upgraded to an unsupported version is refused before the writer is read', async () => {
      assert.deepEqual(await refused({ root: { ...ROOT, version: '1.8.0', apiVersion: 590 } }), {
        reason: 'server_version_unsupported',
        sent: VERSION_ONLY,
      })
    })

    test('a version that cannot be read is not taken as supported', async () => {
      for (const answer of [
        { root: { ...ROOT, version: undefined } },
        { root: {}, rootStatus: 502 },
        { root: { ...ROOT, echo: TOKEN } },
      ]) {
        assert.deepEqual(await refused(answer), {
          reason: 'server_version_unreadable',
          sent: VERSION_ONLY,
        })
      }
    })

    test('a token the server refuses is a writer problem, though the version read meets it first', async () => {
      assert.deepEqual(await refused({ root: { detail: 'Invalid token.' }, rootStatus: 401 }), {
        reason: 'writer_identity_unreadable',
        sent: VERSION_ONLY,
      })
    })

    test('the token must still belong to the writer', async () => {
      for (const user of [
        { pk: 8, username: 'writer' },
        { pk: 7, username: 'renamed' },
      ]) {
        assert.deepEqual(await refused({ user }), { reason: 'writer_identity_changed', sent: BOTH })
      }
      for (const answer of [{ user: {}, userStatus: 401 }, { user: { ...WRITER, echo: TOKEN } }]) {
        assert.deepEqual(await refused(answer), {
          reason: 'writer_identity_unreadable',
          sent: BOTH,
        })
      }
    })

    test('a deployment without this designation is refused before any read', async () => {
      const { sent, send } = server()
      const moved = { ...designation, origin: 'https://inventree.example' }
      for (const held of [null, moved]) {
        await expect(check(send, held)).rejects.toThrow('apply_runner_profile_refused')
      }
      assert.deepEqual(sent, [])
    })
  })
})
