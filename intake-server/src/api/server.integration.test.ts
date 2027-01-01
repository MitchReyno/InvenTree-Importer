import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, describe, test } from 'vitest'
import Fastify from 'fastify'
import {
  CLIENT_LEVEL_HEADER,
  HISTORY_HEADER,
  READ_LEVEL_HEADER,
  schemas,
  UPDATE_REQUIRED_HEADER,
} from '@invimport/contracts'
import { intakeClient } from '@invimport/contracts/client'
import type { Pool } from 'pg'
import { createServer, installContracts } from './server.ts'
import { registerProcessing } from '#/processing/routes.ts'
import type { LockCapture } from '#/processing/capture.ts'
import { devConfig, processingConfig } from '#/config.ts'
import { clientLevel, outdatedLevels } from '#test/support/client-level.ts'
import { olderBuildIssues } from '#test/support/read-level-zero.ts'

useSystemClock()

describe('server', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const secondId = '00000000-0000-4000-8000-000000000002'
  const thirdId = '00000000-0000-4000-8000-000000000003'
  const examples = {
    BatchCreate: { title: 'Two packets', note: 'human-entered, no inference' },
    LotCreate: {
      expected_batch_revision: '1',
      label: 'packet A',
      note: 'physical lot',
      part_subject_id: id,
    },
    PartSelection: {
      expected_revision: '7',
      choice: {
        target_context_id: secondId,
        model: 'part',
        pk: '9007199254740993',
        observation_id: thirdId,
      },
    },
    LotSelection: {
      expected_revision: '1',
      quantity: { mode: 'set', value: '9999999999999.999999' },
      location: { mode: 'inherit' },
    },
    Preparation: { expected_batch_revision: '1', selected_lot_ids: [id] },
    Approval: {
      preparation_id: secondId,
      expected_plan_sha256: 'a'.repeat(64),
      expected_review_fingerprint: 'b'.repeat(64),
      selected_lot_ids: [id, thirdId],
      expected_target_revision: '11',
    },
    Cancellation: { expected_run_revision: '9007199254740993' },
    RunSnapshot: {
      run_id: id,
      revision: '1',
      state: 'recovery_required',
      effect_certainty: 'unknown',
      confirmed_stock_ids: [],
      cursor: { stream_id: id, sequence: '9007199254740993' },
    },
    WorkerEnvelope: {
      schema_version: 'bench-intake-worker/1',
      command_id: secondId,
      attempt_id: thirdId,
      input_sha256: 'a'.repeat(64),
      handler_version: 'v1',
      sequence: '13',
      kind: 'terminal',
      payload: { state: 'interrupted' },
    },
  } as const

  async function echoFixture() {
    const app = Fastify()
    installContracts(app)
    for (const name of Object.keys(examples) as (keyof typeof examples)[])
      app.post(
        `/${name}`,
        { schema: { body: schemas[name], response: { 200: schemas[name] } } },
        async (req) => req.body,
      )
    app.get('/leak', { schema: { response: { 200: schemas.Health } } }, async () => ({
      status: 'ok',
      api_version: 'bench-intake-app/1',
      secret: 'must-not-leak',
    }))
    await app.listen({ host: '127.0.0.1', port: 0 })
    const address = app.server.address()
    assert(address && typeof address !== 'string')
    const base = `http://127.0.0.1:${address.port}`
    return { app, base }
  }
  test('first-slice examples traverse actual strict HTTP parser/serializer (fixture routes only)', async () => {
    const { app, base } = await echoFixture()
    try {
      for (const [name, example] of Object.entries(examples)) {
        const response = await fetch(`${base}/${name}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(example),
        })
        assert.strictEqual(response.status, 200, await response.clone().text())
        assert.deepEqual(await response.json(), example)
      }
      for (const body of [
        '{"expected_run_revision":1}',
        '{"expected_run_revision":"1","actor":"injected"}',
        '{"expected_run_revision":"1","expected_run_revision":"2"}',
        '{"expected_run_revision":1e999}',
        '{"expected_run_revision":"9223372036854775808"}',
      ]) {
        assert.strictEqual(
          (
            await fetch(`${base}/Cancellation`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body,
            })
          ).status,
          400,
        )
      }
      const leak = await fetch(`${base}/leak`)
      assert.strictEqual(leak.status, 500)
      assert(!(await leak.text()).includes('must-not-leak'))
    } finally {
      await app.close()
    }
  })
  test('HTTP adversarial parsing rejects equal duplicates, nested fields, wrong-model refs, bytes/depth and contradictory envelopes', async () => {
    const { app, base } = await echoFixture()
    const send = (name: string, body: string | Buffer) =>
      fetch(`${base}/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: typeof body === 'string' ? body : new Uint8Array(body),
      })
    try {
      const cases: [string, string | Buffer][] = [
        ['Cancellation', '{"expected_run_revision":"1","expected_run_revision":"1"}'],
        ['Cancellation', '{"expected_run_revision":"1","\\u0065xpected_run_revision":"1"}'],
        ['Cancellation', Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])],
        ['Cancellation', '['.repeat(65) + 'null' + ']'.repeat(65)],
        [
          'PartSelection',
          JSON.stringify({
            ...examples.PartSelection,
            choice: { ...examples.PartSelection.choice, model: 'location' },
          }),
        ],
        [
          'PartSelection',
          JSON.stringify({
            ...examples.PartSelection,
            choice: { ...examples.PartSelection.choice, raw_url: 'http://untrusted.invalid' },
          }),
        ],
        ['Approval', JSON.stringify({ ...examples.Approval, selected_lot_ids: [id, id] })],
        [
          'WorkerEnvelope',
          JSON.stringify({ ...examples.WorkerEnvelope, payload: { state: 'running' } }),
        ],
        [
          'LotSelection',
          JSON.stringify({ expected_revision: '1', quantity: { mode: 'set', value: '1.0000001' } }),
        ],
      ]
      for (const [name, body] of cases)
        assert.strictEqual(
          (await send(name, body)).status,
          400,
          `${name}: invalid boundary input accepted`,
        )
      assert.strictEqual(
        (await send('BatchCreate', JSON.stringify({ title: 'bounded', note: 'x'.repeat(262145) })))
          .status,
        413,
      )
      // Nearby valid controls: whitespace in human text, missing vs clear vs inherit and smallest quantity.
      for (const quantity of [
        undefined,
        { mode: 'clear' },
        { mode: 'inherit' },
        { mode: 'set', value: '0.000001' },
      ]) {
        const selection = {
          expected_revision: '9223372036854775807',
          ...(quantity ? { quantity } : {}),
        }
        const response = await send('LotSelection', JSON.stringify(selection))
        assert.strictEqual(response.status, 200)
        assert.deepEqual(await response.json(), selection)
      }
    } finally {
      await app.close()
    }
  })
  test('bootstrap stable attribution, safe missing-key state, redaction, Host/Origin and mutation refusal', async () => {
    const config = devConfig({
      INTAKE_DEV_API_KEY: 'fake-test-key-only',
      INTAKE_CREDENTIAL_REF: 'fixture-v1',
      INTAKE_ACTOR_ID: thirdId,
      INTAKE_TARGET_ID: secondId,
      INTAKE_TARGET_CONTEXT_ID: id,
    })
    const app = createServer(config)
    app.post(
      '/fixture',
      { schema: { body: schemas.BatchCreate, response: { 200: schemas.BatchCreate } } },
      async (req) => req.body,
    )
    try {
      const headers = { host: '127.0.0.1:4310' }
      const response = await app.inject({ url: '/api/v1/bootstrap', headers })
      assert.strictEqual(response.statusCode, 200)
      assert.strictEqual(response.json().status, 'configured')
      assert.strictEqual(response.json().media_enabled, false)
      assert.strictEqual(response.json().actor_id, thirdId)
      assert.strictEqual(response.json().target_id, secondId)
      assert.strictEqual(response.json().target_context_id, id)
      assert(!response.body.includes('fake-test-key-only'))
      for (const hostile of [
        { host: 'evil.example' },
        { ...headers, origin: 'http://evil.example' },
      ])
        assert.strictEqual(
          (await app.inject({ url: '/api/v1/bootstrap', headers: hostile })).statusCode,
          403,
        )
      assert.strictEqual(
        (await app.inject({ method: 'POST', url: '/api/v1/approvals', headers })).statusCode,
        403,
      )
      const commandHeaders = {
        ...headers,
        origin: config.origin,
        ...clientLevel,
        'x-intake-csrf': response.json().csrf_token,
      }
      assert.strictEqual(
        (
          await app.inject({
            method: 'POST',
            url: '/fixture',
            headers: commandHeaders,
            payload: examples.BatchCreate,
          })
        ).statusCode,
        200,
      )
      assert.strictEqual(
        (
          await app.inject({
            method: 'POST',
            url: '/fixture',
            headers: { ...commandHeaders, 'x-intake-csrf': '0'.repeat(64) },
            payload: examples.BatchCreate,
          })
        ).statusCode,
        403,
      )
      // A write from a browser build this server doesn't support, older or newer, is refused
      // before its route runs, and marked so the page latches update-required.
      const { [CLIENT_LEVEL_HEADER]: _level, ...unleveled } = commandHeaders
      for (const level of outdatedLevels) {
        const refused = await app.inject({
          method: 'POST',
          url: '/fixture',
          headers: { ...unleveled, ...level },
          payload: examples.BatchCreate,
        })
        assert.strictEqual(refused.statusCode, 409)
        assert.strictEqual(refused.headers[UPDATE_REQUIRED_HEADER], '1')
        assert.deepEqual(
          { code: refused.json().code, recovery: refused.json().recovery },
          { code: 'update_required', recovery: 'refresh' },
        )
      }
      // Reads need no level, and operator chat goes on to its route, which replays receipts only.
      assert.strictEqual(
        (await app.inject({ url: '/api/v1/bootstrap', headers: unleveled })).statusCode,
        200,
      )
      const chat = await app.inject({
        method: 'POST',
        url: `/api/v1/batches/${id}/processing/${id}/inbox`,
        headers: unleveled,
        payload: { idempotency_key: id, text: 'Hello' },
      })
      assert.strictEqual(chat.statusCode, 404)
    } finally {
      await app.close()
    }
    const missing = createServer(devConfig({}))
    try {
      assert.strictEqual(
        (
          await missing.inject({ url: '/api/v1/bootstrap', headers: { host: '127.0.0.1:4310' } })
        ).json().status,
        'setup_required',
      )
    } finally {
      await missing.close()
    }
  })
  test('every read reaches a tab from an older build in the shape that build accepts', async () => {
    const file = { evidence_id: secondId, version_id: thirdId }
    const sources = {
      count: 1,
      kinds: [{ kind: 'web_page', count: 1 }],
      entries: [{ kind: 'web_page', url: 'https://example.com/lm337.pdf', title: 'LM337' }],
      conflict: false,
      conflicting: 0,
      others: [],
    } as const
    const reads = {
      BatchRecords: {
        batch_id: id,
        revision: '1',
        counts: [],
        records: [
          {
            key: `manufacturer_part:${secondId}`,
            type: 'manufacturer_part',
            label: 'LM337T',
            state: 'new',
            target: null,
            fields: [
              {
                name: 'company',
                value: 'National Semiconductor',
                origin: {
                  kind: 'step',
                  step: 'research',
                  proposal_id: thirdId,
                  confidence: 'high',
                  sources,
                  stated_reason: 'The logo is theirs.',
                },
              },
              {
                name: 'mpn',
                value: 'LM337T',
                origin: {
                  kind: 'step',
                  step: 'research',
                  proposal_id: thirdId,
                  confidence: 'high',
                  sources,
                  source_kind: 'datasheet',
                },
              },
            ],
            // The edits confirming a name and a description, each made from a value.
            proposed_values: (
              [
                ['name', 'Name', { op: 'set_name', value: 'LM337T regulator', base: 'Regulator' }],
                ['description', 'Description', { op: 'set_description', value: '1', base: null }],
              ] as const
            ).map(([field, label, operation]) => ({
              field,
              label,
              value: operation.value,
              step: 'research' as const,
              proposal_id: thirdId,
              state: 'proposed' as const,
              confirm: {
                kind: 'record' as const,
                target: { kind: 'part' as const, part_subject_id: secondId },
                operation,
              },
            })),
            part_ids: [secondId],
            lot_ids: [id],
            decision: null,
          },
        ],
      },
      MediaSnapshot: {
        batch_id: id,
        revision: '1',
        evidence: [],
        removed: [
          {
            id: file.evidence_id,
            label: 'photo.jpg',
            preview_id: null,
            removed_revision: '1',
            removed_at: '2026-01-01T00:00:00.000Z',
            position: 0,
            removed_versions: [{ id: file.version_id, kind: 'original', media_type: 'image/jpeg' }],
          },
        ],
        attachments: [],
        groups: [],
        derivations: [],
      },
    } as const
    const app = createServer(devConfig({}))
    for (const name of ['BatchRecords', 'MediaSnapshot'] as const) {
      app.get(`/${name}`, { schema: { response: { 200: schemas[name] } } }, async () => reads[name])
    }
    try {
      for (const name of ['BatchRecords', 'MediaSnapshot'] as const) {
        const read = async (level?: string) => {
          const response = await app.inject({
            url: `/${name}`,
            headers: {
              host: '127.0.0.1:4310',
              ...(level ? { [READ_LEVEL_HEADER]: level } : {}),
            },
          })
          assert.strictEqual(response.statusCode, 200, response.body)
          return response.json() as object
        }
        assert.deepEqual(await read(clientLevel[READ_LEVEL_HEADER]), reads[name])
        assert.isNotEmpty(olderBuildIssues(name, reads[name], 5))
        assert.deepEqual(olderBuildIssues(name, await read('5'), 5), [])
        assert.deepEqual(olderBuildIssues(name, await read('7'), 7), [])
        assert.deepEqual(olderBuildIssues(name, await read(), 0), [])
      }
      assert.isNotEmpty(olderBuildIssues('BatchRecords', reads.BatchRecords, 7))
    } finally {
      await app.close()
    }
  })
  test('every response names its history, and a write naming no history or another is update-required', async () => {
    const history = '00000000-0000-4000-8000-0000000000aa'
    const config = devConfig({
      INTAKE_DEV_API_KEY: 'fake-test-key-only',
      INTAKE_CREDENTIAL_REF: 'fixture-v1',
    })
    const app = createServer(config, { mediaEnabled: false, historyId: history })
    app.post(
      '/fixture',
      { schema: { body: schemas.BatchCreate, response: { 200: schemas.BatchCreate } } },
      async (req) => req.body,
    )
    try {
      const host = { host: '127.0.0.1:4310' }
      const boot = await app.inject({ url: '/api/v1/bootstrap', headers: host })
      assert.strictEqual(boot.json().history_id, history)
      assert.strictEqual(boot.headers[HISTORY_HEADER], history)
      const headers = {
        ...host,
        origin: config.origin,
        ...clientLevel,
        'x-intake-csrf': boot.json().csrf_token,
      }
      const write = (extra: Record<string, string>) =>
        app.inject({
          method: 'POST',
          url: '/fixture',
          headers: { ...headers, ...extra },
          payload: examples.BatchCreate,
        })
      const current = await write({ [HISTORY_HEADER]: history })
      assert.strictEqual(current.statusCode, 200, current.body)
      assert.strictEqual(current.headers[HISTORY_HEADER], history)
      // A tab built on another history, or one that names none, may not write here.
      const elsewhere: Record<string, string>[] = [
        {},
        { [HISTORY_HEADER]: '00000000-0000-4000-8000-0000000000bb' },
      ]
      for (const named of elsewhere) {
        const refused = await write(named)
        assert.strictEqual(refused.statusCode, 409)
        assert.strictEqual(refused.headers[UPDATE_REQUIRED_HEADER], '1')
        assert.strictEqual(refused.json().code, 'update_required')
        assert.strictEqual(refused.headers[HISTORY_HEADER], history)
      }
    } finally {
      await app.close()
    }
  })

  test('a chat body an outdated tab shaped differently is update-required, not a validation error', async () => {
    const config = devConfig({
      INTAKE_DEV_API_KEY: 'fake-test-key-only',
      INTAKE_CREDENTIAL_REF: 'fixture-v1',
    })
    const app = createServer(config)
    // Schema validation refuses these bodies before any query, so no database is reached.
    registerProcessing(
      app,
      {} as Pool,
      processingConfig(config, {}),
      (async () => {
        throw new Error('not reached')
      }) as unknown as LockCapture,
      async () => null,
    )
    try {
      const host = { host: '127.0.0.1:4310' }
      const csrf = (await app.inject({ url: '/api/v1/bootstrap', headers: host })).json().csrf_token
      const headers = { ...host, origin: config.origin, 'x-intake-csrf': csrf }
      // `reply_to` is a field no build's chat schema accepts.
      const newer = { idempotency_key: id, text: 'Hello', reply_to: secondId }
      const url = `/api/v1/batches/${id}/processing/${thirdId}/inbox`
      for (const level of outdatedLevels) {
        const refused = await app.inject({
          method: 'POST',
          url,
          headers: { ...headers, ...level },
          payload: newer,
        })
        assert.strictEqual(refused.statusCode, 409, refused.body)
        assert.strictEqual(refused.headers[UPDATE_REQUIRED_HEADER], '1')
        assert.strictEqual(refused.json().code, 'update_required')
      }
      // A failed read, from any level, keeps its own refusal.
      const head = await app.inject({
        method: 'HEAD',
        url: '/api/v1/batches/not-an-id/processing',
        headers: host,
      })
      assert.strictEqual(head.statusCode, 400)
      assert.strictEqual(head.headers[UPDATE_REQUIRED_HEADER], undefined)
      // A current tab's malformed body is still an ordinary validation error.
      const invalid = await app.inject({
        method: 'POST',
        url,
        headers: { ...headers, ...clientLevel },
        payload: newer,
      })
      assert.strictEqual(invalid.statusCode, 400)
      assert.strictEqual(invalid.headers[UPDATE_REQUIRED_HEADER], undefined)
    } finally {
      await app.close()
    }
  })

  test('generated typed client consumes actual loopback bootstrap API', async () => {
    const app = createServer(devConfig({ INTAKE_ORIGIN: 'http://127.0.0.1:4319' }))
    try {
      await app.listen({ host: '127.0.0.1', port: 4319 })
      const response = await intakeClient('http://127.0.0.1:4319').bootstrap()
      assert.strictEqual(response.status, 'setup_required')
      assert.strictEqual(response.mutation_enabled, false)
    } finally {
      await app.close()
    }
  })

  test('a route schema is matched to its contract by content, and an unregistered one refuses startup', async () => {
    const copied = Fastify()
    installContracts(copied)
    copied.post(
      '/copy',
      { schema: { body: structuredClone(schemas.Cancellation) } },
      async (req) => ({ received: req.body }),
    )
    await copied.listen({ host: '127.0.0.1', port: 0 })
    try {
      const address = copied.server.address()
      assert(address && typeof address !== 'string')
      const valid = await fetch(`http://127.0.0.1:${address.port}/copy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(examples.Cancellation),
      })
      assert.strictEqual(valid.status, 200)
      const invalid = await fetch(`http://127.0.0.1:${address.port}/copy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"expected_run_revision":1}',
      })
      assert.strictEqual(invalid.status, 400)
    } finally {
      await copied.close()
    }

    const unregistered = Fastify()
    installContracts(unregistered)
    unregistered.post(
      '/unknown',
      { schema: { body: { type: 'object', properties: { unknown: { type: 'string' } } } } },
      async () => ({}),
    )
    await expect(async () => {
      await unregistered.ready()
    }).rejects.toThrow(/unregistered_contract/)
  })

  test('createServer defaults request and connection timeouts to 10 s and honours overrides', async () => {
    const config = devConfig({
      INTAKE_ORIGIN: 'http://127.0.0.1:4333',
      INTAKE_CREDENTIAL_REF: 'server-timeout-fixture',
      INTAKE_DEV_API_KEY: 'synthetic-only',
    })
    const defaulted = createServer(config)
    const shortened = createServer(config, undefined, undefined, {
      requestTimeout: 250,
      connectionTimeout: 300,
    })
    try {
      assert.strictEqual(defaulted.server.requestTimeout, 10000)
      assert.strictEqual(defaulted.initialConfig.connectionTimeout, 10000)
      assert.strictEqual(shortened.server.requestTimeout, 250)
      assert.strictEqual(shortened.initialConfig.connectionTimeout, 300)
    } finally {
      await defaulted.close()
      await shortened.close()
    }
  })
})
