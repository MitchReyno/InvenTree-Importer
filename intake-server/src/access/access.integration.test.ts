import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { afterAll, assert, beforeAll, beforeEach, describe, test } from 'vitest'
import WebSocket from 'ws'
import { LIVE_PROTOCOL, type ManualPreviewDto } from '@invimport/contracts'
import { deferred, testCleanup, type TestHooks } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'

useSystemClock()

const MINUTE_MS = 60 * 1000
const OPEN = ['/api/v1/health', '/api/v1/readiness', '/api/v1/bootstrap']

describe('the app in sign-in mode', () => {
  let fixture: Awaited<ReturnType<typeof manualFixture>>
  let everyRole: Record<string, string[] | null>
  const issuer = () => fixture.signIn!.issuer
  beforeAll(async () => {
    fixture = await manualFixture({ signIn: true })
    everyRole = structuredClone(issuer().roles)
  }, 60_000)
  afterAll(async () => {
    await fixture?.dispose()
  })
  beforeEach(async () => {
    delete issuer().faults.intercept
    Object.assign(issuer().roles, structuredClone(everyRole))
    await fixture.authenticate()
  })

  const removeRole = () => {
    issuer().roles.stock = ['view', 'change']
  }
  const stopInvenTree = () => {
    issuer().faults.intercept = (_path, res) => {
      res.destroy()
      return true
    }
  }
  /** Moves the clock past the stored check's fresh minute. */
  function later(t: TestHooks, ms: number) {
    useClock(t, {
      ...systemClock,
      wallNow: () => new Date(Date.now() + ms),
      epochMs: () => Date.now() + ms,
    })
  }

  const refusal = ({ status, value }: { status: number; value: { code?: string } }) => [
    status,
    value.code,
  ]
  const counts = async () => {
    const { rows } = await fixture.db.pool.query(
      `SELECT (SELECT count(*)::int FROM manual_approval) AS approvals,
        (SELECT count(*)::int FROM manual_dispatch) AS dispatches`,
    )
    return rows[0] as { approvals: number; dispatches: number }
  }

  async function prepared() {
    const { batch, a } = await fixture.seedCapture()
    const scope = { expected_batch_revision: batch.revision, selected_lot_ids: [a.id] }
    await fixture.http(`/batches/${batch.id}/reviews`, scope)
    const { value } = await fixture.http(`/batches/${batch.id}/preparations`, scope)
    assert.strictEqual(value.status, 'prepared', JSON.stringify(value))
    const preview = value.preparation as ManualPreviewDto
    const approval = {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    }
    return (key = randomUUID()) =>
      fixture.http(`/preparations/${preview.id}/approvals`, approval, key)
  }

  /** An approved run, and a way to send it commands at its current revision. */
  async function approved() {
    const approve = await prepared()
    const accepted = await approve()
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
    const path = `/runs/${accepted.value.run_id}`
    const { revision } = (await fixture.http(path)).value
    const command = (action: string, key = randomUUID(), selected = {}) =>
      fixture.http(`${path}/${action}`, { expected_run_revision: revision, ...selected }, key)
    return { command, path }
  }

  test('every route is refused without a session, and to a user without the permissions', async (t) => {
    const full = await manualFixture({
      signIn: true,
      media: true,
      processing: true,
      sessions: true,
    })
    testCleanup(t).after(() => full.dispose())
    const walked = full.routes.filter(
      ({ method, url }) =>
        method !== 'HEAD' &&
        url.startsWith('/api/v1/') &&
        !url.startsWith('/api/v1/session/') &&
        !OPEN.includes(url),
    )
    assert.isAbove(walked.length, 60)
    const ask = async (signedIn: boolean, { method, url }: (typeof walked)[number]) => {
      const path = url.replaceAll(/:[A-Za-z]+(\([^)]*\))?/g, randomUUID()).replaceAll('*', 'x')
      const reply = await fetch(`${full.config.origin}${path}`, {
        method,
        headers: {
          origin: full.config.origin,
          'x-intake-csrf': full.csrfToken(),
          ...(signedIn ? full.signIn!.headers() : {}),
        },
      })
      return [reply.status, ((await reply.json()) as { code: string }).code]
    }
    for (const route of walked) {
      const expected =
        route.url === '/api/v1/live' ? [403, 'live_unavailable'] : [401, 'sign_in_required']
      assert.deepStrictEqual(await ask(false, route), expected, `${route.method} ${route.url}`)
    }
    full.signIn!.issuer.roles.stock = ['view', 'change']
    later(t, MINUTE_MS)
    for (const route of walked) {
      const code = route.url === '/api/v1/live' ? 'live_unavailable' : 'access_denied'
      assert.deepStrictEqual(await ask(true, route), [403, code], `${route.method} ${route.url}`)
    }
  })

  test('a denied bootstrap names what is missing and nothing about the workspace', async (t) => {
    const { batch } = await fixture.seedCapture()
    removeRole()
    later(t, MINUTE_MS)
    const { value } = await fixture.http('/bootstrap')
    assert.strictEqual(value.status, 'access_denied')
    assert.deepStrictEqual(value.missing_permissions, ['stock.add'])
    const text = JSON.stringify(value)
    assert.notInclude(text, batch.id)
    assert.notInclude(text, 'http')
    Object.assign(issuer().roles, structuredClone(everyRole))
    assert.deepStrictEqual((await fixture.http('/session/check', {})).value, { status: 'checked' })
    assert.strictEqual((await fixture.http('/bootstrap')).value.status, 'configured')
  })

  test('an approval checks permissions itself, and records nothing when refused', async () => {
    const approve = await prepared()
    const before = await counts()
    removeRole()
    assert.deepStrictEqual(refusal(await approve()), [403, 'access_denied'])
    Object.assign(issuer().roles, structuredClone(everyRole))
    await fixture.http('/session/check', {})
    stopInvenTree()
    const key = randomUUID()
    assert.deepStrictEqual(refusal(await approve(key)), [403, 'access_unverified'])
    assert.deepStrictEqual(await counts(), before)
    delete issuer().faults.intercept
    const accepted = await approve(key)
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
    stopInvenTree()
    assert.deepStrictEqual(await approve(key), accepted)
    assert.deepStrictEqual(await approve(), accepted)
    assert.strictEqual((await counts()).approvals, before.approvals + 1)
  })

  test('a start checks permissions itself, unless the run was already started', async () => {
    const { command } = await approved()
    const before = await counts()
    removeRole()
    assert.deepStrictEqual(refusal(await command('start')), [403, 'access_denied'])
    Object.assign(issuer().roles, structuredClone(everyRole))
    await fixture.http('/session/check', {})
    stopInvenTree()
    assert.deepStrictEqual(refusal(await command('start')), [403, 'access_unverified'])
    assert.deepStrictEqual(await counts(), before)
    delete issuer().faults.intercept
    const key = randomUUID()
    const started = await command('start', key)
    assert.strictEqual(started.status, 200, JSON.stringify(started.value))
    stopInvenTree()
    assert.deepStrictEqual(await command('start', key), started)
    assert.strictEqual((await counts()).dispatches, before.dispatches + 1)
  })

  test('a start that finds its run damaged can’t say what became of an earlier one', async () => {
    const { command, path } = await approved()
    const before = await counts()
    await transaction(fixture.db.pool, async (client) => {
      await client.query('SET LOCAL session_replication_role = replica')
      const { rowCount } = await client.query(
        `UPDATE executor_approval SET plan_digest=sha256('other')
          WHERE id=(SELECT approval_id FROM executor_run WHERE id=$1)`,
        [path.split('/').at(-1)],
      )
      assert.strictEqual(rowCount, 1)
    })

    // Permissions are checked first, which reads the run before the command looks for its receipt.
    assert.deepStrictEqual(refusal(await command('start')), [500, 'internal_error'])
    assert.deepStrictEqual(await counts(), before)
  })

  test('during a short outage a run can be cancelled but not recovered', async (t) => {
    const { command } = await approved()
    stopInvenTree()
    later(t, 5 * MINUTE_MS)
    const recovery = await command('recover', randomUUID(), {
      operation_keys: [randomUUID()],
    })
    assert.deepStrictEqual(refusal(recovery), [403, 'access_unverified'])
    assert.strictEqual((await command('cancel')).status, 200)
  })

  /** A live connection opened with the owner's session. */
  async function connected() {
    const url = `${fixture.config.origin.replace('http:', 'ws:')}/api/v1/live`
    const socket = new WebSocket(url, {
      headers: { origin: fixture.config.origin, ...fixture.signIn!.headers() },
      handshakeTimeout: 5000,
    })
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    const subscribe = (token: string) =>
      socket.send(
        JSON.stringify({
          type: 'subscribe',
          protocol: LIVE_PROTOCOL,
          csrf_token: token,
          cursors: [],
        }),
      )
    return { socket, subscribe }
  }

  test('Fetch PDF keeps one copy when access or the session ends while it runs', async (t) => {
    const url = 'https://maker.example/a.pdf'
    const [asked, site] = [deferred<void>(), deferred<Buffer>()]
    let requests = 0
    const full = await manualFixture({
      signIn: true,
      media: true,
      datasheets: {
        researchUrl: async () => url,
        fetch: async (address) => {
          requests += 1
          asked.resolve()
          return { url: address, bytes: await site.promise }
        },
      },
    })
    testCleanup(t).after(() => full.dispose())
    const { batch, a } = await full.seedCapture()
    const key = randomUUID()
    const send = () =>
      full.http(`/batches/${batch.id}/media/datasheets`, { lot_id: a.id, url }, key)

    const first = send()
    await asked.promise
    const { stock } = full.signIn!.issuer.roles
    full.signIn!.issuer.roles.stock = ['view', 'change']
    later(t, MINUTE_MS)
    assert.deepEqual(refusal(await send()), [403, 'access_denied'])
    await full.db.pool.query('DELETE FROM access_session')
    assert.deepEqual(refusal(await send()), [401, 'sign_in_required'])
    site.resolve(Buffer.from('%PDF-1.7 fetched'))

    // Allowed when it was sent, so it finishes; the browser may no longer be there to hear it.
    const kept = await first
    assert.strictEqual(kept.status, 200, JSON.stringify(kept.value))
    full.signIn!.issuer.roles.stock = stock
    await full.authenticate()
    assert.deepEqual((await send()).value, kept.value)
    assert.strictEqual(requests, 1)
    const { evidence } = (await full.http(`/batches/${batch.id}/media`)).value
    assert.lengthOf(evidence, 1)
  })

  test('a live connection needs its own session’s token', async () => {
    const { socket, subscribe } = await connected()
    subscribe('b'.repeat(64))
    const [code] = (await once(socket, 'close', { signal: AbortSignal.timeout(5000) })) as [number]
    assert.strictEqual(code, 1008)
  })

  test('a session that ended before subscribing gets no workspace update', async () => {
    const { socket, subscribe } = await connected()
    const received: string[] = []
    socket.on('message', (bytes) => received.push(String(bytes)))
    const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) })
    const token = fixture.csrfToken()
    await fixture.http('/session/sign-out', {})
    subscribe(token)
    const [code, reason] = (await closed) as [number, Buffer]
    assert.deepStrictEqual([code, reason.toString()], [1012, 'access_changed'])
    assert.deepStrictEqual(received, [])
  })

  test(
    'live connections close soon after sign-out or a lost permission',
    { timeout: 60_000 },
    async (t) => {
      const lose = {
        'signing out': () => fixture.http('/session/sign-out', {}),
        'a lost permission': async () => {
          removeRole()
          later(t, MINUTE_MS)
        },
      }
      for (const [name, losing] of Object.entries(lose)) {
        await fixture.authenticate()
        const { socket, subscribe } = await connected()
        const closed = once(socket, 'close', { signal: AbortSignal.timeout(15_000) })
        const received = once(socket, 'message', { signal: AbortSignal.timeout(5000) })
        subscribe(fixture.csrfToken())
        await received
        await losing()
        const [code, reason] = (await closed) as [number, Buffer]
        assert.deepStrictEqual([code, reason.toString()], [1012, 'access_changed'], name)
      }
    },
  )
})
