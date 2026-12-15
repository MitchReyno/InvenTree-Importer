import { expect, onTestFinished, test, vi } from 'vitest'

import {
  CLIENT_LEVEL,
  CLIENT_LEVEL_HEADER,
  HISTORY_HEADER,
  UPDATE_REQUIRED_HEADER,
} from '@invimport/contracts'
import { captureClient, intakeClient, IntakeRequestError } from '@invimport/contracts/client'
import {
  bootstrapReply,
  captureSnapshot,
  clientOperation,
  clientRoutes,
  healthReply,
  TEST_IDS,
} from '@invimport/contracts/testing'

import { fail, fakeIntake, networkFailure, raw, updateRequired } from './fake-intake'

const origin = 'http://intake.test'
const csrf = 'c'.repeat(64)
const EDIT = `${origin}/api/v1/batches/${TEST_IDS.batch}/edits`

test('a routed read reaches the real client, with its path parameters recorded', async () => {
  const intake = fakeIntake()
  const snapshot = captureSnapshot()
  intake.on('GET /api/v1/batches/{id}', ({ params }) => ({ ...snapshot, id: params.id }))

  const read = await captureClient(origin, csrf, intake.fetch).read(TEST_IDS.batch)

  expect(read).toEqual(snapshot)
  expect(intake.requests).toEqual([
    expect.objectContaining({
      method: 'GET',
      template: '/api/v1/batches/{id}',
      params: { id: TEST_IDS.batch },
    }),
  ])
})

test('an unrouted request rejects and fails the check, naming the request', async () => {
  const intake = fakeIntake({ check: 'manual' })

  await expect(captureClient(origin, csrf, intake.fetch).list()).rejects.toThrow(
    /fake_intake_unrouted/,
  )
  expect(() => intake.check()).toThrow(/unrouted: GET \/api\/v1\/batches/)
})

test.fails(
  'a test that leaves an unrouted request fails, even when the app swallows the error',
  async () => {
    const intake = fakeIntake()
    await captureClient(origin, csrf, intake.fetch)
      .list()
      .catch(() => undefined)
  },
)

test('a reply its contract refuses rejects and fails the check, naming the field', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('GET /api/v1/batches/{id}', () => ({ ...captureSnapshot(), title: '' }))

  await expect(captureClient(origin, csrf, intake.fetch).read(TEST_IDS.batch)).rejects.toThrow(
    /fake_intake_invalid_reply/,
  )
  expect(() => intake.check()).toThrow(/CaptureSnapshot.*\/title/)
})

test('an error reply must be an ErrorDto, and reaches the client as its typed error', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('GET /api/v1/batches/{id}', () => fail(409, 'stale_revision', 'refresh'))

  const refused = await captureClient(origin, csrf, intake.fetch)
    .read(TEST_IDS.batch)
    .catch((error: unknown) => error)
  expect(refused).toBeInstanceOf(IntakeRequestError)
  expect(refused).toMatchObject({ status: 409, code: 'stale_revision' })
  intake.check()
})

test('an invalid error reply fails the test even when the app catches the rejection', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('GET /api/v1/batches/{id}', () => fail(409, 'Not A Code', 'refresh'))
  intake.on('GET /api/v1/batches', () => fail(200, 'stale_revision', 'refresh'))
  const client = captureClient(origin, csrf, intake.fetch)

  await client.read(TEST_IDS.batch).catch(() => undefined)
  expect(() => intake.check()).toThrow(/invalid reply: GET \/api\/v1\/batches\/\{id\} 409 ErrorDto/)
  await client.list().catch(() => undefined)
  expect(() => intake.check()).toThrow(/invalid reply: GET \/api\/v1\/batches 200 CaptureList/)
})

test('a raw reply reaches the client unvalidated, and the failure output lists it', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('GET /api/v1/batches/{id}', () => raw({ ...captureSnapshot(), title: '' }))

  // The client's own decoder refuses it: the malformed body reached the real boundary.
  await expect(captureClient(origin, csrf, intake.fetch).read(TEST_IDS.batch)).rejects.toThrow(
    'invalid_contract',
  )
  expect(intake.raws).toEqual(['GET /api/v1/batches/{id} 200'])
  intake.check()

  await intake.fetch(`${origin}/api/v1/unknown`).catch(() => undefined)
  expect(() => intake.check()).toThrow(/raw replies: GET \/api\/v1\/batches\/\{id\} 200/)
})

test('a builder refusing inside a handler fails the test even when the app catches it', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('GET /api/v1/batches/{id}', () => captureSnapshot({ title: '' }))

  await captureClient(origin, csrf, intake.fetch)
    .read(TEST_IDS.batch)
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(
    /handler threw: GET \/api\/v1\/batches\/\{id\}: .*CaptureSnapshot/,
  )
})

test('networkFailure rejects the fetch as a transport failure, and records nothing', async () => {
  const intake = fakeIntake()
  intake.on('GET /api/v1/batches/{id}', () => networkFailure())

  await expect(intake.fetch(`${origin}/api/v1/batches/${TEST_IDS.batch}`)).rejects.toThrow(
    TypeError,
  )
})

test('a request keeps the history of the server it reached, even before its handler runs', async () => {
  const historyC = '10000000-0000-4000-8000-0000000000c0'
  const intake = fakeIntake()
  const pending = intake.fetch(`${origin}/api/v1/health`)
  intake.setPhase('online', { history: historyC })
  expect((await pending).headers.get(HISTORY_HEADER)).toBe(TEST_IDS.history)
})

test('a raw Response is returned untouched, so its clones behave as the test built them', async () => {
  const intake = fakeIntake()
  const built = new Response('{"mode":', { status: 200, headers: { 'x-built': 'yes' } })
  intake.on('GET /api/v1/bootstrap', () => raw(built))

  const reply = await intake.fetch(`${origin}/api/v1/bootstrap`)
  expect(reply).toBe(built)
  expect(intake.raws).toEqual(['GET /api/v1/bootstrap 200'])
})

test('a request body its contract refuses fails the check', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches/{id}/edits', () => captureSnapshot())

  await intake
    .fetch(`${origin}/api/v1/batches/${TEST_IDS.batch}/edits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'not_an_edit' }),
    })
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(/invalid request: POST .*CaptureEdit/)
})

test('a command that arrives without its body fails the check', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches/{id}/edits', () => captureSnapshot())

  await intake
    .fetch(`${origin}/api/v1/batches/${TEST_IDS.batch}/edits`, { method: 'POST' })
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(/invalid request: POST .*CaptureEdit body missing/)
})

test('a handler that returns nothing fails the check even when the app catches the rejection', async () => {
  const intake = fakeIntake({ check: 'manual' })
  const once = vi.fn().mockReturnValueOnce(captureSnapshot())
  intake.on('GET /api/v1/batches/{id}', once)
  const client = captureClient(origin, csrf, intake.fetch)

  await client.read(TEST_IDS.batch)
  intake.check()
  await client.read(TEST_IDS.batch).catch(() => undefined)
  expect(() => intake.check()).toThrow(/invalid reply: GET .*handler returned undefined/)
})

test('a handler sees the headers the client sent', async () => {
  const intake = fakeIntake()
  const sent: (string | null)[] = []
  intake.on('GET /api/v1/batches/{id}', ({ headers }) => {
    sent.push(headers.get(HISTORY_HEADER))
    return captureSnapshot()
  })

  await intake.fetch(`${origin}/api/v1/batches/${TEST_IDS.batch}`, {
    headers: { [HISTORY_HEADER]: 'h-1' },
  })
  expect(sent).toEqual(['h-1'])
})

const editBody = {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ expected_revision: '1', change: { kind: 'settings', title: 'Renamed' } }),
}

test('an update-required refusal goes out as the server sends it, and never replaces its history', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches/{id}/edits', () => updateRequired())

  const refused = await intake.fetch(EDIT, editBody)
  expect(refused.status).toBe(409)
  expect(refused.headers.get(UPDATE_REQUIRED_HEADER)).toBe('1')
  expect(refused.headers.get(HISTORY_HEADER)).toBe(TEST_IDS.history)
  await expect(refused.json()).resolves.toMatchObject({
    code: 'update_required',
    recovery: 'refresh',
  })
  intake.check()

  intake.on('POST /api/v1/batches/{id}/edits', () =>
    fail(409, 'update_required', 'refresh', 'Reload.', { [HISTORY_HEADER]: 'other' }),
  )
  await intake.fetch(EDIT, editBody).catch(() => undefined)
  expect(() => intake.check()).toThrow(/invalid reply: .*header x-intake-history/)
})

test.each([
  [
    'a mark on another refusal',
    'POST',
    () => fail(500, 'access_denied', 'none', 'No.', { [UPDATE_REQUIRED_HEADER]: '1' }),
  ],
  ['the refusal without its mark', 'POST', () => fail(409, 'update_required', 'refresh')],
  [
    'the refusal with the wrong recovery',
    'POST',
    () => fail(409, 'update_required', 'none', 'Reload.', { [UPDATE_REQUIRED_HEADER]: '1' }),
  ],
  ['the refusal on a read', 'GET', () => updateRequired()],
] as const)(
  'an update-required reply the server would not send fails the check: %s',
  async (_, method, reply) => {
    const intake = fakeIntake({ check: 'manual' })
    if (method === 'GET') {
      intake.on('GET /api/v1/batches/{id}', reply)
      await intake.fetch(`${origin}/api/v1/batches/${TEST_IDS.batch}`).catch(() => undefined)
    } else {
      intake.on('POST /api/v1/batches/{id}/edits', reply)
      await intake.fetch(EDIT, editBody).catch(() => undefined)
    }
    expect(() => intake.check()).toThrow(/update_required needs updateRequired\(\) on a write/)
  },
)

test('a request still in flight fails the check unless the test abandons it', async () => {
  const intake = fakeIntake({ check: 'manual' })

  let answer: (value: never) => void = () => undefined

  intake.on('GET /api/v1/batches/{id}', () => new Promise((resolve) => (answer = resolve)))

  const first = intake.fetch(`${origin}/api/v1/batches/${TEST_IDS.batch}`).catch(() => undefined)
  await vi.waitFor(() => expect(intake.requests).toHaveLength(1))
  expect(() => intake.check()).toThrow(/still in flight: #1 GET \/api\/v1\/batches\//)
  intake.abandon()
  intake.check()

  // A reply checked after the check had passed would otherwise go unseen.
  answer(undefined as never)
  await first
  expect(() => intake.check()).toThrow(/handler returned undefined/)
})

test('an abort rejects the fetch as a browser does, but the server reply is still checked', async () => {
  const intake = fakeIntake({ check: 'manual' })

  let release: (value: never) => void = () => undefined

  intake.on('GET /api/v1/batches/{id}', () => new Promise((resolve) => (release = resolve)))
  const controller = new AbortController()

  const pending = intake.fetch(`${origin}/api/v1/batches/${TEST_IDS.batch}`, {
    signal: controller.signal,
  })
  await vi.waitFor(() => expect(intake.requests).toHaveLength(1))
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(() => intake.check()).toThrow(/still in flight/)

  release({ ...captureSnapshot(), revision: '0' } as never)
  await vi.waitFor(() =>
    expect(() => intake.check()).toThrow(/invalid reply: GET .*CaptureSnapshot/),
  )
})

test('the read-only records lookup is never refused as update-required', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches/{id}/records/existing/lookup', () => updateRequired())

  await intake
    .fetch(`${origin}/api/v1/batches/${TEST_IDS.batch}/records/existing/lookup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revision: '2', keys: ['part:1'] }),
    })
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(/update_required needs updateRequired\(\) on a write/)
})

test('a checked reply goes out under the success status its route declares, and no other', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches', () => captureSnapshot())
  const created = await intake.fetch(`${origin}/api/v1/batches`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Packets', note: '' }),
  })
  // `POST /api/v1/batches` answers 201 on creation and on replay (`capture/routes.ts`).
  expect(created.status).toBe(201)
  expect(() => intake.check()).not.toThrow()

  intake.on('POST /api/v1/batches', () => ({
    kind: 'reply' as const,
    status: 200,
    body: captureSnapshot(),
    raw: false as const,
  }))
  await intake
    .fetch(`${origin}/api/v1/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Packets', note: '' }),
    })
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(/status 200, not the route's 201/)
})

test('a route the client never calls cannot be registered', () => {
  const intake = fakeIntake()
  expect(() => intake.on('GET /api/v1/nowhere', () => ({}))).toThrow(/fake_intake_unknown_route/)
})

test('online, every reply names the history the server serves', async () => {
  const intake = fakeIntake()
  const reply = await intake.fetch(`${origin}/api/v1/health`)
  expect(reply.headers.get(HISTORY_HEADER)).toBe(TEST_IDS.history)
  const bootstrap = await intakeClient(origin, intake.fetch).bootstrap()
  expect(bootstrap.history_id).toBe(TEST_IDS.history)
})

test('each phase names its own history, and a reply keeps the one its request arrived under', async () => {
  const historyB = '10000000-0000-4000-8000-0000000000b0'
  const historyC = '10000000-0000-4000-8000-0000000000c0'
  const intake = fakeIntake({ history: historyB })

  let release = () => {}

  let reached = () => {}

  const arrived = new Promise<void>((resolve) => (reached = resolve))
  intake.on('GET /api/v1/bootstrap', async (request) => {
    reached()
    await new Promise<void>((resolve) => (release = resolve))
    return bootstrapReply({ history_id: request.history ?? undefined })
  })

  const pending = intake.fetch(`${origin}/api/v1/bootstrap`)
  await arrived
  intake.setPhase('online', { history: historyC })
  release()
  const reply = await pending
  expect(reply.headers.get(HISTORY_HEADER)).toBe(historyB)
  expect(await reply.json()).toMatchObject({ history_id: historyB })

  const later = await intake.fetch(`${origin}/api/v1/health`)
  expect(later.headers.get(HISTORY_HEADER)).toBe(historyC)
})

test('without a database, the server answers health and bootstrap only, and 404 elsewhere', async () => {
  const intake = fakeIntake({ phase: 'no_database' })
  // A routed read is expected but not served: the server registers no such route without a database.
  intake.on('GET /api/v1/batches', () => ({ batches: [], truncated: false }))
  const client = intakeClient(origin, intake.fetch)

  await expect(client.health()).resolves.toEqual({
    status: 'ok',
    api_version: 'bench-intake-app/1',
  })
  const bootstrap = await client.bootstrap()
  expect(bootstrap).not.toHaveProperty('history_id')
  await expect(client.readiness()).rejects.toThrow('intake_request_failed')

  const missing = await captureClient(origin, csrf, intake.fetch)
    .list()
    .catch((error: unknown) => error)
  expect(missing).toMatchObject({ status: 404, code: 'not_found' })

  const reply = await intake.fetch(`${origin}/api/v1/batches`)
  expect(reply.headers.get(HISTORY_HEADER)).toBe('none')
  expect(intake.requests.map((request) => request.template ?? request.path)).toEqual([
    '/api/v1/health',
    '/api/v1/bootstrap',
    '/api/v1/readiness',
    '/api/v1/batches',
    '/api/v1/batches',
  ])
})

test('without a database, an unexpected request gets the 404 and fails the check', async () => {
  const intake = fakeIntake({ phase: 'no_database', check: 'manual' })
  await captureClient(origin, csrf, intake.fetch)
    .read(TEST_IDS.batch)
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(/unrouted with no database: GET \/api\/v1\/batches\//)
})

test('without a database, a deferred bootstrap may report setup required, but readiness stays refused', async () => {
  const intake = fakeIntake({ phase: 'no_database' })
  let deferred = false
  intake.on('GET /api/v1/bootstrap', async (request) => {
    expect(request.history).toBeNull()
    await Promise.resolve()
    deferred = true
    return bootstrapReply({ status: 'setup_required', csrf_token: null }, { database: false })
  })
  intake.on('GET /api/v1/readiness', () => ({ status: 'ready' }))

  const reply = await intake.fetch(`${origin}/api/v1/bootstrap`)
  expect(deferred).toBe(true)
  expect(reply.headers.get(HISTORY_HEADER)).toBe('none')
  expect(await reply.json()).toMatchObject({ status: 'setup_required', csrf_token: null })
  expect(await (await intake.fetch(`${origin}/api/v1/bootstrap`)).json()).not.toHaveProperty(
    'history_id',
  )
  expect((await intake.fetch(`${origin}/api/v1/readiness`)).status).toBe(503)
})

test('a bootstrap naming another history than its server fails the check, online or not', async () => {
  const intake = fakeIntake({ history: '10000000-0000-4000-8000-0000000000b0', check: 'manual' })
  intake.on('GET /api/v1/bootstrap', () => bootstrapReply())
  await intakeClient(origin, intake.fetch)
    .bootstrap()
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(
    /Bootstrap history_id .* not the server's 10000000-0000-4000-8000-0000000000b0/,
  )

  const offline = fakeIntake({ phase: 'no_database', check: 'manual' })
  offline.on('GET /api/v1/bootstrap', () => bootstrapReply())
  await intakeClient(origin, offline.fetch)
    .bootstrap()
    .catch(() => undefined)
  expect(() => offline.check()).toThrow(/not the server's none/)
})

test('a bootstrap no server could send fails the check', async () => {
  const intake = fakeIntake({ check: 'manual' })
  // Configured credentials always come with a token (`createServer` in `api/server.ts`).
  intake.on('GET /api/v1/bootstrap', (request) => ({
    ...bootstrapReply({ history_id: request.history ?? undefined }),
    csrf_token: null,
  }))
  await intakeClient(origin, intake.fetch)
    .bootstrap()
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(/csrf_token null with status configured/)

  const offline = fakeIntake({ phase: 'no_database', check: 'manual' })
  // Media needs the database (`configuredMediaStore` in `main.ts`).
  offline.on('GET /api/v1/bootstrap', () => ({
    ...bootstrapReply({}, { database: false }),
    media_enabled: true,
  }))
  await intakeClient(origin, offline.fetch)
    .bootstrap()
    .catch(() => undefined)
  expect(() => offline.check()).toThrow(/media_enabled with no database/)
})

test('without a database, a write meets the server guards before its 404', async () => {
  const intake = fakeIntake({ phase: 'no_database', check: 'manual' })
  intake.on('POST /api/v1/batches/{id}/edits', () => captureSnapshot())

  const send = (headers: Record<string, string>) =>
    intake
      .fetch(EDIT, { ...editBody, headers: { ...editBody.headers, ...headers } })
      .then(async (reply) => ({
        status: reply.status,
        code: ((await reply.json()) as { code: string }).code,
        marked: reply.headers.get(UPDATE_REQUIRED_HEADER),
      }))

  await expect(send({})).resolves.toEqual({ status: 403, code: 'access_denied', marked: null })
  await expect(send({ 'x-intake-csrf': csrf })).resolves.toEqual({
    status: 409,
    code: 'update_required',
    marked: '1',
  })
  await expect(
    send({ 'x-intake-csrf': csrf, [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL) }),
  ).resolves.toEqual({ status: 404, code: 'not_found', marked: null })
  intake.check()
})

test('without a database, a write is refused once bootstrap reports setup required', async () => {
  const intake = fakeIntake({ phase: 'no_database', check: 'manual' })
  intake.on('GET /api/v1/bootstrap', () =>
    bootstrapReply({ status: 'setup_required', csrf_token: null }, { database: false }),
  )
  intake.on('POST /api/v1/batches/{id}/edits', () => captureSnapshot())

  await intake.fetch(`${origin}/api/v1/bootstrap`)
  const refused = await intake.fetch(EDIT, {
    ...editBody,
    headers: {
      ...editBody.headers,
      'x-intake-csrf': csrf,
      [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL),
    },
  })
  expect(refused.status).toBe(403)
  intake.check()
})

test('a bootstrap released after a restart cannot change the CSRF token of the server that replaced it', async () => {
  const intake = fakeIntake({ phase: 'no_database', check: 'manual' })

  let release: (value: never) => void = () => undefined

  intake.on('GET /api/v1/bootstrap', () => new Promise((resolve) => (release = resolve)))
  intake.on('POST /api/v1/batches/{id}/edits', () => captureSnapshot())

  const stale = intake.fetch(`${origin}/api/v1/bootstrap`)
  await vi.waitFor(() => expect(intake.requests).toHaveLength(1))
  intake.setPhase('no_database')
  const headers = {
    ...editBody.headers,
    'x-intake-csrf': csrf,
    [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL),
  }
  // The restarted server has issued this client no token yet.
  expect((await intake.fetch(EDIT, { ...editBody, headers })).status).toBe(403)

  intake.on('GET /api/v1/bootstrap', () => bootstrapReply({}, { database: false }))
  await intake.fetch(`${origin}/api/v1/bootstrap`)
  release(
    bootstrapReply({ status: 'setup_required', csrf_token: null }, { database: false }) as never,
  )
  await stale

  expect((await intake.fetch(EDIT, { ...editBody, headers })).status).toBe(404)
  intake.check()
})

test('an update-required mark with an empty value still fails the check', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches/{id}/edits', () =>
    fail(409, 'revision_conflict', 'refresh', 'Changed.', { [UPDATE_REQUIRED_HEADER]: '' }),
  )

  await intake.fetch(EDIT, editBody).catch(() => undefined)
  expect(() => intake.check()).toThrow(/update_required needs updateRequired\(\) on a write/)
})

test('a reply header that cannot be sent fails the check', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches/{id}/edits', () =>
    fail(409, 'revision_conflict', 'refresh', 'Changed.', { 'x-intake-note ': 'x' }),
  )

  await expect(intake.fetch(EDIT, editBody)).rejects.toThrow()
  expect(() => intake.check()).toThrow(/cannot be sent/)
})

test('fetch(request, init) is checked with the body it sends', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches/{id}/edits', () => captureSnapshot())
  const original = new Request(EDIT, editBody)

  await intake
    .fetch(original, { ...editBody, body: JSON.stringify({ change: 5 }) })
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(/invalid request: POST \/api\/v1\/batches\/\{id\}\/edits/)
})

test('a binary upload route cannot be registered', () => {
  const intake = fakeIntake()
  const upload = clientRoutes().find(
    ({ method, template }) => clientOperation(method, template)?.requestMediaType,
  )
  expect(upload).toBeDefined()
  expect(() => intake.on(`${upload?.method} ${upload?.template}`, () => ({}))).toThrow(
    /fake_intake_binary_route/,
  )
})

test('a header given twice in different case fails the check', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches/{id}/edits', () => ({
    ...updateRequired(),
    headers: { [UPDATE_REQUIRED_HEADER]: '1', 'X-Intake-Update-Required': '0' },
  }))

  await intake.fetch(EDIT, editBody).catch(() => undefined)
  expect(() => intake.check()).toThrow(/header x-intake-update-required given twice/)
})

test('a request keeps the route it reached when the route is replaced in flight', async () => {
  const intake = fakeIntake()
  intake.on('GET /api/v1/health', () => healthReply())
  const pending = intake.fetch(`${origin}/api/v1/health`)
  intake.on('GET /api/v1/health', () => networkFailure())
  await expect(pending).resolves.toMatchObject({ status: 200 })
})

test('the phase can change mid-test, as a restore or a database loss does', async () => {
  const intake = fakeIntake()
  intake.on('GET /api/v1/batches', () => ({ batches: [], truncated: false }))
  const client = captureClient(origin, csrf, intake.fetch)
  await expect(client.list()).resolves.toEqual({ batches: [], truncated: false })

  intake.setPhase('no_database')
  await expect(client.list()).rejects.toMatchObject({ status: 404 })
})

test('a failure inside the fake fails the check even when the app swallows it', async () => {
  const undecodable = fakeIntake({ check: 'manual' })
  undecodable.on('GET /api/v1/batches/{id}', () => captureSnapshot())
  await expect(undecodable.fetch(`${origin}/api/v1/batches/%ZZ`)).rejects.toThrow()
  expect(() => undecodable.check()).toThrow(/fake failed: URIError/)
})

test('a history the server could not hold is refused when the fake is set up', () => {
  expect(() => fakeIntake({ history: 'before-restore', check: 'manual' })).toThrow(
    /fake_intake_history_invalid/,
  )
  const intake = fakeIntake({ check: 'manual' })
  expect(() => intake.setPhase('online', { history: 'after-restore' })).toThrow(
    /fake_intake_history_invalid/,
  )
  intake.check()
})

test('a URL the fake cannot parse fails the check even when the app swallows it', async () => {
  const intake = fakeIntake({ check: 'manual' })
  await expect(intake.fetch('http://[bad')).rejects.toThrow()
  expect(() => intake.check()).toThrow(/fake failed: TypeError/)
})

test('a relative URL resolves against the page for reads and commands', async () => {
  vi.stubGlobal('location', new URL(`${origin}/batches`))
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const intake = fakeIntake()
  intake.on('POST /api/v1/batches/{id}/edits', () => captureSnapshot())
  const relative = `/api/v1/batches/${TEST_IDS.batch}/edits`
  expect((await intake.fetch('/api/v1/health')).status).toBe(200)
  await intake.fetch(relative, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expected_revision: '1', change: { kind: 'settings', title: 'A' } }),
  })
  expect(intake.requests.at(-1)?.body).toEqual({
    expected_revision: '1',
    change: { kind: 'settings', title: 'A' },
  })
})

test('a command body sent without the JSON content type fails the check, as the server refuses it', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches', () => captureSnapshot())
  await intake
    .fetch(`${origin}/api/v1/batches`, {
      method: 'POST',
      body: JSON.stringify({ title: 'Packets', note: '' }),
    })
    .catch(() => undefined)
  expect(() => intake.check()).toThrow(
    /invalid request: POST \/api\/v1\/batches BatchCreate content-type text\/plain/,
  )
})

test('in either phase, a bootstrap reply other than a 200 body fails the check', async () => {
  for (const phase of ['online', 'no_database'] as const) {
    const intake = fakeIntake({ phase, check: 'manual' })
    intake.on('GET /api/v1/bootstrap', () => fail(503, 'readiness_unavailable', 'wait'))
    await intake.fetch(`${origin}/api/v1/bootstrap`).catch(() => undefined)
    expect(() => intake.check()).toThrow(/bootstrap 503 .*bootstrap is always a 200 Bootstrap/)

    const adverse = fakeIntake({ phase })
    adverse.on('GET /api/v1/bootstrap', () => raw({ code: 'down' }, 503))
    expect((await adverse.fetch(`${origin}/api/v1/bootstrap`)).status).toBe(503)
  }
})

test('without a database, a write meets the guards before its body is read, then the 404', async () => {
  const intake = fakeIntake({ phase: 'no_database', check: 'manual' })
  intake.on('POST /api/v1/batches', () => captureSnapshot())

  const send = (headers: Record<string, string>, body?: string) =>
    intake.fetch(`${origin}/api/v1/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    })

  expect((await send({})).status).toBe(403)
  const guarded = { 'x-intake-csrf': csrf, [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL) }
  expect((await send({ 'x-intake-csrf': csrf })).status).toBe(409)
  expect((await send(guarded, '{}')).status).toBe(404)
  expect(problemsOf(intake)).not.toMatch(/invalid request/)
  const form = { ...guarded, 'content-type': 'application/x-www-form-urlencoded' }
  expect((await send(form, 'a=1')).status).toBe(404)
  expect(problemsOf(intake)).not.toMatch(/invalid request/)
  await send(guarded, '{"title":"a","title":"b"}').catch(() => undefined)
  expect(problemsOf(intake)).toMatch(/invalid request: POST \/api\/v1\/batches invalid_json/)
})

test('a write whose media type has no server parser is refused before its handler', async () => {
  const intake = fakeIntake({ check: 'manual' })
  let handled = 0
  intake.on('POST /api/v1/connection-status/check', () => {
    handled += 1
    return raw({}, 200)
  })

  const send = (headers: Record<string, string>, body?: string) =>
    intake.fetch(`${origin}/api/v1/connection-status/check`, {
      method: 'POST',
      headers: { 'x-intake-csrf': csrf, [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL), ...headers },
      body,
    })

  await send({})
  expect(handled).toBe(1)
  await send({ 'content-type': 'application/x-www-form-urlencoded' }, 'a=1').catch(() => undefined)
  expect(handled).toBe(1)
  expect(problemsOf(intake)).toMatch(/application\/x-www-form-urlencoded has no parser \(415\)/)
})

test('online, health stays a 200 body unless the handler sends raw', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('GET /api/v1/health', () => fail(503, 'readiness_unavailable', 'wait'))
  expect((await intake.fetch(`${origin}/api/v1/health`)).status).toBe(200)
  intake.on('GET /api/v1/health', () => raw({ code: 'down' }, 503))
  expect((await intake.fetch(`${origin}/api/v1/health`)).status).toBe(503)
  expect(() => intake.check()).not.toThrow()
})

test('a text/plain body reaches the handler as the string sent, within the byte limit', async () => {
  const intake = fakeIntake({ check: 'manual' })
  const bodies: unknown[] = []
  intake.on('POST /api/v1/connection-status/check', (request) => {
    bodies.push(request.body)
    return raw({}, 200)
  })

  const send = (body: string) =>
    intake.fetch(`${origin}/api/v1/connection-status/check`, {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        'x-intake-csrf': csrf,
        [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL),
      },
      body,
    })

  await send('true')
  await send('')
  await send('\uFEFFhi')
  expect(bodies).toEqual(['true', '', '\uFEFFhi'])
  await send('a'.repeat(262145)).catch(() => undefined)
  expect(bodies).toHaveLength(3)
  expect(problemsOf(intake)).toMatch(/text_too_large \(262145 bytes\)/)
})

test('a read with a JSON content type and no body is not parsed, as the server reads none', async () => {
  const intake = fakeIntake()
  const health = await intake.fetch(`${origin}/api/v1/health`, {
    headers: { 'content-type': 'application/json' },
  })
  expect(health.status).toBe(200)
  const bodies: unknown[] = []
  intake.on('GET /api/v1/bootstrap', (request) => {
    bodies.push(request.body)
    return bootstrapReply()
  })
  await intake.fetch(`${origin}/api/v1/bootstrap`, { headers: { 'content-type': 'text/plain' } })
  expect(bodies).toEqual([undefined])
})

test('a JSON body the server parser refuses fails the check, as a repeated key does', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches', () => captureSnapshot())

  const send = (body: string) =>
    intake.fetch(`${origin}/api/v1/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })

  await send('{"title":"Packets","note":""}')
  expect(() => intake.check()).not.toThrow()
  await send('{"title":"Packets","title":"Again","note":""}').catch(() => undefined)
  expect(() => intake.check()).toThrow(
    /invalid request: POST \/api\/v1\/batches BatchCreate invalid_json/,
  )
})

test('a consumed Request can be sent again with a replacement body, as fetch allows', async () => {
  const intake = fakeIntake()
  intake.on('POST /api/v1/batches/{id}/edits', () => captureSnapshot())
  const original = new Request(EDIT, editBody)
  await original.text()
  expect((await intake.fetch(original, { body: editBody.body })).status).toBe(200)
})

test('a Request sent once cannot be sent again unchanged, as fetch consumes its body', async () => {
  const intake = fakeIntake()
  intake.on('POST /api/v1/batches/{id}/edits', () => captureSnapshot())
  const original = new Request(EDIT, editBody)
  expect((await intake.fetch(original)).status).toBe(200)
  await expect(intake.fetch(original)).rejects.toThrow(TypeError)
})

test('a JSON body over the server limit on the wire fails the check, even when it decodes smaller', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('POST /api/v1/batches', () => captureSnapshot())

  const json = (length: number) => {
    const body = JSON.stringify({ title: 'Packets', note: '' })
    return `${body.slice(0, -1)}${' '.repeat(length - body.length)}}`
  }

  const send = (body: Blob | string) =>
    intake.fetch(`${origin}/api/v1/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })

  await send(json(262144))
  expect(() => intake.check()).not.toThrow()
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(json(262144))])
  await send(new Blob([bom])).catch(() => undefined)
  expect(() => intake.check()).toThrow(/BatchCreate json_too_large \(262147 bytes\)/)
})

const problemsOf = (intake: { check: () => void }) => {
  try {
    intake.check()
    return ''
  } catch (error) {
    return String(error)
  }
}

test('a JSON body the server parser refuses fails before the handler, on a route with no body schema', async () => {
  const intake = fakeIntake({ check: 'manual' })
  let handled = 0
  intake.on('POST /api/v1/connection-status/check', () => {
    handled += 1
    return networkFailure()
  })

  const check = (init: RequestInit) =>
    intake
      .fetch(`${origin}/api/v1/connection-status/check`, { method: 'POST', ...init })
      .catch(() => undefined)

  await check({})
  expect(handled).toBe(1)
  expect(problemsOf(intake)).toBe('')
  const json = { 'content-type': 'application/json' }
  await check({ headers: json })
  expect(problemsOf(intake)).toMatch(/connection-status\/check invalid_json \(empty body\)/)
  await check({ headers: json, body: '{"a":1,"a":2}' })
  expect(problemsOf(intake)).toMatch(
    /connection-status\/check invalid_json \(Error: duplicate_json_key/,
  )
  expect(handled).toBe(1)
})

test('two requests failing together each record their own failure', async () => {
  const intake = fakeIntake({ check: 'manual' })
  intake.on('GET /api/v1/batches/{id}', () => captureSnapshot())
  await Promise.all([
    intake.fetch(`${origin}/api/v1/batches/%ZZ`).catch(() => undefined),
    intake.fetch(`${origin}/api/v1/unrouted`).catch(() => undefined),
  ])
  const problems = problemsOf(intake)
  expect(problems).toMatch(/fake failed: URIError/)
  expect(problems).toMatch(/\/api\/v1\/unrouted/)
})

test('an explicit null signal replaces an aborted Request signal, as fetch does', async () => {
  const intake = fakeIntake()
  const controller = new AbortController()
  controller.abort()
  const aborted = new Request(`${origin}/api/v1/health`, { signal: controller.signal })
  expect((await intake.fetch(aborted, { signal: null })).status).toBe(200)
  await expect(intake.fetch(aborted, { signal: undefined })).rejects.toThrow()
})
