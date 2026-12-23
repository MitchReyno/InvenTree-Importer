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
  capability: 'inventree-effects/1',
  kind: 'local',
  label: 'Bench',
  writerUsername: 'writer',
  writerUserId: '7',
  apiVersion: 530,
}
const profile: TargetProfile = {
  kind: 'designated-inventree',
  targetId: designation.targetId,
  contextId: designation.contextId,
  origin: designation.origin,
  protectedOrigins: [],
  credential: TOKEN,
  effectsCapability: 'inventree-effects/1',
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
      { effectsCapability: 'owned-fake-effects/4' as const },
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

  test('the token must still belong to the writer, asked with one read', async () => {
    const sent: string[] = []
    const answer = (body: unknown, status = 200) =>
      (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        sent.push(`${init?.method} ${new URL(String(input)).pathname}`)
        return new Response(JSON.stringify(body), { status })
      }) as typeof fetch
    const check = (send: typeof fetch, held: Designation | null = designation) =>
      requireDesignatedWriter(pool(held), DEPLOYMENT, profile, send)

    await check(answer({ pk: 7, username: 'writer' }))
    assert.deepEqual(sent, ['GET /api/user/me/'])
    await expect(check(answer({ pk: 8, username: 'writer' }))).rejects.toThrow(
      'writer_identity_changed',
    )
    await expect(check(answer({ pk: 7, username: 'renamed' }))).rejects.toThrow(
      'writer_identity_changed',
    )
    for (const send of [answer({}, 401), answer({ pk: 7, username: 'writer', echo: TOKEN })]) {
      const failure = await check(send).catch((error: unknown) => error as Error)
      assert.instanceOf(failure, Error)
      assert.strictEqual(failure.message, 'writer_identity_unreadable')
      assert.notInclude(String(failure.cause), TOKEN)
    }
    sent.length = 0
    const moved = { ...designation, origin: 'https://inventree.example' }
    for (const held of [null, moved]) {
      await expect(check(answer({}), held)).rejects.toThrow('apply_runner_profile_refused')
    }
    assert.deepEqual(sent, [])
  })
})
