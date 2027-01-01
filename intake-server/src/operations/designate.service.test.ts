import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testId } from '@invimport/contracts/testing'
import { afterEach, assert, beforeEach, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { LOCAL_DESIGNATED_ORIGIN } from '#/inventory/transport.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { designate, type DesignationInput } from './designate.service.ts'

useSystemClock()

const TARGET = testId('a', 1)
const CONTEXT = testId('a', 2)
const WRITER = 'inv-synthetic0writer-20261211'
const READER = 'inv-synthetic0reader-20261211'
const ROLES = {
  part: ['view', 'add', 'change'],
  stock: ['view', 'add', 'change'],
  stock_location: ['view', 'add', 'change'],
  purchase_order: ['view', 'add', 'change'],
  part_category: ['view', 'add'],
}

/** InvenTree's identity reads: the root, the token's user and that user's roles. */
function server({
  version = '1.7.8',
  apiVersion = 570,
  readerPk = 2,
  roles = ROLES as Record<string, string[] | null>,
  username = 'intake',
} = {}) {
  const paths: string[] = []
  const send = (async (url: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(url)
    const reader = new Headers(init?.headers).get('authorization') === `Token ${READER}`
    paths.push(`${init?.method ?? 'GET'} ${pathname} ${reader ? 'reader' : 'writer'}`)
    const replies: Record<string, unknown> = {
      '/api/': { server: 'InvenTree', version, apiVersion },
      '/api/user/me/': reader ? { pk: readerPk, username: 'reader' } : { pk: 1, username },
      '/api/user/me/roles/': { roles },
    }
    return new Response(JSON.stringify(replies[pathname]), {
      status: pathname in replies ? 200 : 404,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  return { send, paths }
}

interface Recorded {
  deployment: string
  origin: string
  label: string
  gate: string
  capability: string
  identity: { epoch: unknown; continuity: unknown; build: unknown }
}

/** One target, and the designation recorded for it. */
function database(target: Record<string, unknown> | null = {}, claims: object = {}) {
  let recorded: Recorded | undefined
  const row = {
    profile: 'inventree',
    current_context_id: CONTEXT,
    deployed: false,
    ...target,
  }
  const fake = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK)/, reply: () => [] },
    {
      match: 'FOR UPDATE',
      reply: () => [{ ...row, designated: recorded !== undefined }],
    },
    {
      match: 'LEFT JOIN deployment_designation',
      reply: () => (target ? [{ ...row, deployment_id: recorded?.deployment ?? null }] : []),
    },
    {
      match: 'AS origin_in_use',
      reply: () => [{ origin_in_use: false, gate_in_use: false, ...claims }],
    },
    { match: /^UPDATE target/, reply: () => [] },
    {
      match: 'INSERT INTO executor_deployment',
      reply: ([deployment, epoch, , , origin, continuity, build, capability]) => {
        const identity = { epoch, continuity, build }
        recorded = { deployment, origin, label: '', gate: '', capability, identity } as Recorded
        return []
      },
    },
    {
      match: 'INSERT INTO deployment_designation',
      reply: ([, , , , label]) => {
        recorded!.label = label as string
        return []
      },
    },
    {
      match: 'INSERT INTO executor_target_claim',
      reply: ([, gate]) => {
        recorded!.gate = gate as string
        return []
      },
    },
    {
      match: 'SELECT epoch, continuity, build',
      reply: () => [recorded!.identity],
    },
    {
      match: 'from "deployment_designation"',
      reply: () => [
        [
          recorded!.deployment,
          TARGET,
          CONTEXT,
          recorded!.origin,
          recorded!.capability,
          'local',
          recorded!.label,
          'intake',
          '1',
          570,
        ],
      ],
    },
    { match: 'executor_target_claim', reply: () => [{ claim_root: recorded!.gate }] },
  ])
  const wrote = () => fake.queries.some((query) => /^(INSERT|UPDATE)/.test(query.text))
  return {
    ...fake,
    wrote,
    identity: () => recorded!.identity,
    capability: () => recorded!.capability,
    /** The same designation, as an earlier build recorded it. */
    madeBefore: () => {
      recorded!.capability = 'inventree-effects/1'
    },
  }
}

describe('designate.service', () => {
  let root: string
  let input: DesignationInput

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'designate-')))
    input = {
      targetId: TARGET,
      origin: LOCAL_DESIGNATED_ORIGIN,
      label: 'Workshop',
      gateRoot: join(root, 'gate'),
      writerToken: WRITER,
      readerToken: READER,
    }
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  async function refused(
    code: string,
    {
      change = {},
      db = database(),
      inventree = server(),
    }: {
      change?: Partial<DesignationInput>
      db?: ReturnType<typeof database>
      inventree?: ReturnType<typeof server>
    },
  ) {
    await expect(
      designate(db.pool, { ...input, ...change }, inventree.send),
      code,
    ).rejects.toMatchObject({ code })
    assert.isFalse(db.wrote(), code)
    assert.isFalse(existsSync(join(input.gateRoot, 'activation.json')), code)
    return inventree
  }

  test('a designation is recorded, then activated in a private gate', async () => {
    const db = database()
    const { send, paths } = server()
    const result = await designate(db.pool, input, send)
    const file = join(input.gateRoot, 'activation.json')

    assert.include(result, {
      outcome: 'designated',
      origin: LOCAL_DESIGNATED_ORIGIN,
      writerUsername: 'intake',
      apiVersion: 570,
    })
    assert.strictEqual(db.capability(), 'inventree-effects/2')
    assert.strictEqual(db.identity().build, 'bench-effects/5')
    assert.deepEqual(paths, [
      'GET /api/ writer',
      'GET /api/user/me/ writer',
      'GET /api/user/me/ reader',
      'GET /api/user/me/roles/ writer',
    ])
    assert.deepInclude(JSON.parse(readFileSync(file, 'utf8')), {
      enabled: true,
      deploymentId: result.deploymentId,
      targetId: TARGET,
      contextId: CONTEXT,
      targetClass: 'designated',
      ...db.identity(),
    })
    assert.match(String(db.identity().epoch), /^[0-9a-f-]{36}$/)
    assert.deepEqual(
      [input.gateRoot, join(input.gateRoot, 'witnesses'), file].map(
        (path) => statSync(path).mode & 0o777,
      ),
      [0o700, 0o700, 0o600],
    )
    assert.notInclude(readFileSync(file, 'utf8'), WRITER)
  })

  test('one whose activation was never published is finished by the same request', async () => {
    const db = database()
    const first = await designate(db.pool, input, server().send)
    rmSync(join(input.gateRoot, 'activation.json'))

    await expect(
      designate(db.pool, { ...input, label: 'Other' }, server().send),
    ).rejects.toMatchObject({ code: 'designation_exists' })
    await expect(
      designate(db.pool, { ...input, gateRoot: join(root, 'second') }, server().send),
    ).rejects.toMatchObject({ code: 'designation_exists' })
    await expect(
      designate(db.pool, input, server({ username: 'someone' }).send),
    ).rejects.toMatchObject({ code: 'designation_exists' })
    const second = await designate(db.pool, input, server().send)
    assert.deepEqual(second, { ...first, outcome: 'activation_completed' })
    await expect(designate(db.pool, input, server().send)).rejects.toMatchObject({
      code: 'designation_exists',
    })
  })

  test('a target designated on the fourth effects version is refused, activated or not', async () => {
    const db = database()
    await designate(db.pool, input, server().send)
    db.madeBefore()
    for (const activated of [true, false]) {
      if (!activated) {
        rmSync(join(input.gateRoot, 'activation.json'))
      }
      const { send, paths } = server()
      await expect(designate(db.pool, input, send)).rejects.toMatchObject({
        code: 'designation_exists',
      })
      assert.deepEqual(paths, [], 'refused before any read')
      assert.strictEqual(existsSync(join(input.gateRoot, 'activation.json')), activated)
      assert.strictEqual(db.capability(), 'inventree-effects/1', 'and not moved')
    }
  })

  test('a request that is not exact is refused before any read', async () => {
    const external = 'https://inventree.example'
    const cases: [string, Partial<DesignationInput>][] = [
      ['designation_origin_refused', { origin: 'http://inventree.example' }],
      ['designation_origin_refused', { origin: `${external}/` }],
      ['designation_not_confirmed', { origin: external }],
      ['designation_not_confirmed', { origin: external, confirmOrigin: `${external}:443` }],
      ['designation_label_invalid', { label: '' }],
      ['designation_label_invalid', { label: ' Workshop' }],
      ['designation_label_invalid', { label: 'a\nb' }],
      ['designation_label_invalid', { label: 'x'.repeat(101) }],
    ]
    for (const [code, change] of cases) {
      const { paths } = await refused(code, { change })
      assert.deepEqual(paths, [])
    }
  })

  test('only an unused target with a context can be designated', async () => {
    await refused('designation_target_unknown', { db: database(null) })
    for (const target of [
      { profile: 'owned-disposable' },
      { deployed: true },
      { current_context_id: null },
    ]) {
      await refused('designation_target_refused', { db: database(target) })
    }
  })

  test('an unsupported server gets no request after its version', async () => {
    for (const other of [{ version: '1.7.7' }, { version: '1.5.0', apiVersion: 530 }]) {
      const inventree = server(other)
      await refused('designation_version_unsupported', { inventree })

      assert.deepEqual(inventree.paths, ['GET /api/ writer'])
    }
  })

  test('the writer must be its own user with every role it needs', async () => {
    await refused('designation_writer_not_separate', { inventree: server({ readerPk: 1 }) })
    const roles = {
      ...ROLES,
      stock: ['view', 'add'],
      purchase_order: null,
      part_category: ['view'],
    }

    await expect(designate(database().pool, input, server({ roles }).send)).rejects.toMatchObject({
      code: 'designation_permission_missing',
      missing: ['stock.change', 'purchase_order.add', 'purchase_order.change', 'part_category.add'],
    })
  })

  test('a reply that echoes the token, or cannot be read, is refused by code alone', async () => {
    await refused('designation_token_echoed', { inventree: server({ username: WRITER }) })
    const send = (async () => new Response('down', { status: 502 })) as typeof fetch
    await refused('designation_server_unreadable', { inventree: { send, paths: [] } })
  })

  test('an origin or gate another target holds is refused', async () => {
    await refused('designation_origin_in_use', { db: database({}, { origin_in_use: true }) })
    await refused('designation_gate_in_use', { db: database({}, { gate_in_use: true }) })
  })

  test('a gate must be new, or a private directory holding nothing but empty witnesses', async () => {
    mkdirSync(join(input.gateRoot, 'witnesses'), { recursive: true, mode: 0o700 })
    writeFileSync(join(input.gateRoot, 'witnesses', 'one.json'), '')
    await refused('designation_gate_refused', {})
    rmSync(join(input.gateRoot, 'witnesses', 'one.json'))
    writeFileSync(join(input.gateRoot, 'writer'), '')
    await refused('designation_gate_refused', {})
    rmSync(join(input.gateRoot, 'writer'))
    chmodSync(input.gateRoot, 0o750)
    await refused('designation_gate_refused', {})
    chmodSync(input.gateRoot, 0o700)

    const { outcome } = await designate(database().pool, input, server().send)
    assert.strictEqual(outcome, 'designated')
  })
})
