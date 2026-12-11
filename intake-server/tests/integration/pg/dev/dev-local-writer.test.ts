import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ensureLocalWriter, removeLocalRunnerConfig } from '#/dev/local-writer.ts'
import type { LocalDevState } from '#/dev/state.ts'
import { applyTarget } from '#/operations/apply-target.ts'
import { readRunnerConfig } from '#/review/runner-config.ts'
import { isolatedDatabase, seedAuthority } from '../../../support/database.ts'

const LOCAL = 'http://127.0.0.1:4320'
const WRITER = 'inv-synthetic0writer0aaaa-20261211'
const ROTATED = 'inv-synthetic0writer0bbbb-20261211'
const READER = 'inv-synthetic0reader0aaaa-20261211'

/**
 * The local stack's identity reads as task 1 recorded them (`inventree-1.5.0/api_root.json`,
 * `user_me_writer.json`, `user_me_reader.json`, `user_me_roles_writer.json`, and 401 "Invalid
 * token." for any other token, `sequence_invalid_token.json`). A rotated writer token is the same
 * user, as `pnpm inventree:dev up` reissues it.
 */
function localStack() {
  const calls: string[] = []
  const users: Record<string, { pk: number; username: string }> = {
    [WRITER]: { pk: 3, username: 'intake-writer' },
    [ROTATED]: { pk: 3, username: 'intake-writer' },
    [READER]: { pk: 2, username: 'intake-reader' },
  }
  const roles = {
    admin: ['view'],
    part_category: ['view', 'add', 'change', 'delete'],
    part: ['view', 'add', 'change', 'delete'],
    stock_location: ['view', 'add', 'change', 'delete'],
    stock: ['view', 'add', 'change', 'delete'],
    purchase_order: ['view', 'add', 'change', 'delete'],
    build: null,
  }
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const token = new Headers(init?.headers).get('authorization')?.replace(/^Token /, '') ?? ''
    const who = users[token]
    calls.push(`${init?.method} ${url.pathname}`)
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
    if (!who) {
      return new Response('{"detail":"Invalid token."}', { status: 401 })
    }
    if (url.pathname === '/api/') {
      return json({ server: 'InvenTree', version: '1.5.0', apiVersion: 530 })
    }
    if (url.pathname === '/api/user/me/') {
      return json({ pk: who.pk, username: who.username, is_staff: false })
    }
    if (url.pathname === '/api/user/me/roles/') {
      return json({ user: who.pk, username: who.username, roles })
    }
    return new Response('{}', { status: 404 })
  }
  return { calls, send }
}

async function exists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  )
}

test('a writable local start designates the stack once and gives only the runner the writer token', async () => {
  const db = await isolatedDatabase()
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bench-local-writer-')))
  const roles: string[] = []
  try {
    await mkdir(join(root, 'retained'), { mode: 0o700 })
    const identity = await seedAuthority(db.pool, { profile: 'protected-read-only' })
    const scheduler = `intake_${randomUUID().replaceAll('-', '')}`
    roles.push(scheduler)
    await db.pool.query(`CREATE ROLE ${scheduler} LOGIN PASSWORD '${randomUUID()}'`)
    const schedulerUrl = new URL(db.url)
    schedulerUrl.username = scheduler
    const state = {
      version: 3,
      instanceId: '1'.repeat(32),
      databaseName: db.name,
      identity,
      target: { kind: 'local-inventree', origin: LOCAL, credentialRef: 'local_inventree_dev' },
      apiUrl: db.url,
      processingUrl: db.url,
      mediaUrl: db.url,
      schedulerUrl: schedulerUrl.toString(),
      blobRoot: join(root, 'retained/blobs'),
      channelSecret: 'f'.repeat(64),
    } as LocalDevState
    const input = {
      writerToken: WRITER,
      readerToken: READER,
      publicOrigin: 'http://127.0.0.1:4310',
    }

    const stack = localStack()
    const writable = await ensureLocalWriter(db.pool, root, state, { ...input, send: stack.send })
    assert.ok(writable.writer)
    roles.push(
      new URL(writable.writer.runnerUrl).username,
      new URL(writable.writer.applyUrl).username,
    )
    assert.deepEqual(stack.calls, [
      'GET /api/',
      'GET /api/user/me/',
      'GET /api/user/me/',
      'GET /api/user/me/roles/',
    ])
    assert.ok(await exists(join(root, 'retained/gate/activation.json')))
    // The app state keeps the runner's roles and deployment, never a token.
    for (const token of [WRITER, READER]) {
      assert.equal(JSON.stringify(writable).includes(token), false)
    }
    const configPath = writable.writer.runnerConfigPath
    assert.equal(configPath, join(root, 'retained/runner.json'))
    assert.equal((await stat(configPath)).mode & 0o777, 0o600)
    const config = await readRunnerConfig(configPath)
    assert.equal(config.deploymentId, writable.writer.deploymentId)
    assert.equal(config.profile.kind, 'designated-inventree')
    assert.equal(config.profile.credential, WRITER)
    assert.deepEqual(config.profile.protectedOrigins, [input.publicOrigin])
    assert.equal((await readFile(configPath, 'utf8')).includes(READER), false)
    assert.deepEqual(await applyTarget(db.pool, writable.writer.deploymentId, identity.target), {
      writes: 'local_inventree',
      label: 'Local development InvenTree',
      writer: 'intake-writer',
    })

    // The next start reuses the designation and roles, and writes the reissued token.
    const again = localStack()
    const next = await ensureLocalWriter(db.pool, root, writable, {
      ...input,
      writerToken: ROTATED,
      send: again.send,
    })
    assert.deepEqual(again.calls, [], 'a designated stack is not designated again')
    assert.deepEqual(next.writer, writable.writer)
    const rewritten = await readFile(configPath, 'utf8')
    assert.ok(rewritten.includes(ROTATED))
    assert.equal(rewritten.includes(WRITER), false)
    const designations = await db.pool.query(
      'SELECT count(*)::int AS count FROM deployment_designation WHERE target_id=$1',
      [identity.target],
    )
    assert.equal(designations.rows[0].count, 1)

    // A designation that stopped before its activation is finished by the next start.
    await rm(join(root, 'retained/gate/activation.json'))
    await ensureLocalWriter(db.pool, root, next, { ...input, send: localStack().send })
    assert.ok(await exists(join(root, 'retained/gate/activation.json')))

    // A read-only start leaves no writer token on disk.
    await removeLocalRunnerConfig(root)
    assert.equal(await exists(configPath), false)
  } finally {
    for (const name of roles) {
      await db.pool.query(`DROP OWNED BY ${name}`)
      await db.pool.query(`DROP ROLE ${name}`)
    }
    await db.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
