import { test } from 'node:test'
import type { ConnectionStatusDto, HeaderWorkDto } from '@invimport/contracts'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { createServer } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { registerHeader } from '#/header/routes.ts'
import { CRASH_LIMITED } from '#/api/read-level.ts'
import { clientLevel } from '#test/support/client-level.ts'
import { sessionFixtureFile } from '#test/support/session-fixtures.ts'
import { describe } from 'node:test'

describe('header-routes', () => {
  const config = devConfig({
    INTAKE_ORIGIN: 'http://127.0.0.1:4333',
    INTAKE_CREDENTIAL_REF: 'header-fixture',
    INTAKE_DEV_API_KEY: 'synthetic-only',
  })

  /** A connection reader whose forced check reads the same way. */
  const reader = <T>(read: () => Promise<T>) =>
    Object.assign(read, { check: read, reset: () => undefined })

  test('header reads use the existing host/origin gate and serialize only scoped contracts', async () => {
    const app = createServer(config)
    let calls = 0
    registerHeader(
      app,
      config,
      reader(async () => {
        calls += 1
        return {
          actor_id: config.actorId,
          target_id: config.targetId,
          target_context_id: config.targetContextId,
          target: {
            state: 'unconfigured',
            freshness: 'unobserved',
            observed_at: null,
            navigation_url: null,
            label: null,
            failure_code: null,
          },
        }
      }),
      async () => ({
        actor_id: config.actorId,
        target_id: config.targetId,
        target_context_id: config.targetContextId,
        observed_at: '2026-11-03T00:00:00Z',
        work: [],
        active_sessions: [],
        paused_batches: [],
        paused_truncated: false,
        work_truncated: false,
        sessions_truncated: false,
        lane_occupied: false,
      }),
    )
    try {
      const refused = await app.inject({
        method: 'GET',
        url: '/api/v1/connection-status',
        headers: { host: 'foreign.invalid' },
      })
      assert.equal(refused.statusCode, 403)
      assert.equal(calls, 0)
      const result = await app.inject({
        method: 'GET',
        url: '/api/v1/connection-status',
        headers: { host: '127.0.0.1:4333' },
      })
      assert.equal(result.statusCode, 200)
      assert.equal(result.json().target.navigation_url, null)
      assert.equal(calls, 1)
      const unknown = await app.inject({
        method: 'GET',
        url: '/api/v1/header-work?origin=https://foreign.invalid',
        headers: { host: '127.0.0.1:4333' },
      })
      assert.equal(unknown.statusCode, 400)
    } finally {
      await app.close()
    }
  })

  test('header work serializes a session status line with its outbox sequence', async () => {
    const app = createServer(config)
    const latest = { text: 'Reading the label', at: '2026-11-03T00:00:00.000Z', seq: '42' }
    registerHeader(
      app,
      config,
      reader(async () => {
        throw new Error('not read')
      }),
      async () => ({
        actor_id: config.actorId,
        target_id: config.targetId,
        target_context_id: config.targetContextId,
        observed_at: '2026-11-03T00:00:00Z',
        work: [],
        active_sessions: [
          {
            attempt_id: '00000000-0000-4000-8000-000000000011',
            batch_id: '00000000-0000-4000-8000-000000000012',
            job_id: '00000000-0000-4000-8000-000000000013',
            stage: 'research',
            state: 'running',
            selection: null,
            actual_model: null,
            progress: 'responding',
            occupies_lane: false,
            session_state: 'waiting_input',
            latest_status: latest,
            current: true,
          },
        ],
        paused_batches: [],
        paused_truncated: false,
        work_truncated: false,
        sessions_truncated: false,
        lane_occupied: false,
      }),
    )
    try {
      const result = await app.inject({
        method: 'GET',
        url: '/api/v1/header-work',
        headers: { host: '127.0.0.1:4333' },
      })
      assert.equal(result.statusCode, 200, result.body)
      assert.deepEqual(result.json().active_sessions[0].latest_status, latest)
    } finally {
      await app.close()
    }
  })

  test('header work leaves Match work and parked jobs out for a build that reads level 1', async () => {
    const app = createServer(config)
    const batch = '00000000-0000-4000-8000-000000000012'
    const step = {
      jobs: 0,
      ready: 0,
      running: 0,
      waiting: 0,
      queued: 0,
      questions: 0,
      failed: 0,
      ready_lots: 0,
    }
    const stage = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
    registerHeader(
      app,
      config,
      reader(async () => {
        throw new Error('not read')
      }),
      async () => ({
        actor_id: config.actorId,
        target_id: config.targetId,
        target_context_id: config.targetContextId,
        observed_at: '2026-11-03T00:00:00Z',
        work: [
          {
            kind: 'processing',
            id: '00000000-0000-4000-8000-000000000013',
            batch_id: batch,
            attempt_id: '00000000-0000-4000-8000-000000000011',
            stage: 'research',
            state: 'waiting_for_user',
            input_current: true,
            occupies_lane: false,
            blocked_code: null,
            parked: true,
            steps: [{ stage: 'research', state: 'waiting_for_user' }],
            steps_complete: false,
          },
        ],
        active_sessions: [],
        paused_batches: [],
        paused_truncated: false,
        work_truncated: false,
        sessions_truncated: false,
        lane_occupied: false,
        batch_steps: [
          {
            batch_id: batch,
            paused: false,
            lots: 1,
            steps: { examine: step, research: step, images: step, inventory: step },
            match_work: {
              examine: stage,
              research: stage,
              open_questions: 0,
              held: { research: { choice: 0, other: 0 }, images: { choice: 0, other: 0 } },
            },
          },
        ],
        match_batches: [batch],
      }),
    )
    try {
      const read = async (level?: string) =>
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/header-work',
            headers: { host: '127.0.0.1:4333', ...(level ? { 'x-intake-read-level': level } : {}) },
          })
        ).json()
      const current = await read('2')
      assert.equal(current.work[0].parked, true)
      assert.deepEqual(current.match_batches, [batch])
      assert.ok(current.batch_steps[0].match_work)
      for (const level of ['1', undefined]) {
        const old = await read(level)
        assert.equal('parked' in old.work[0], false, String(level))
        assert.equal('match_batches' in old, false, String(level))
        assert.equal('match_work' in old.batch_steps[0], false, String(level))
      }
    } finally {
      await app.close()
    }
  })

  test('incomplete development configuration returns unconfigured without invoking any target probe', async () => {
    for (const incomplete of [
      { ...config, credentialRef: 'unconfigured' },
      { ...config, apiKey: '   ' },
      { ...config, apiKey: undefined },
    ]) {
      const app = createServer(incomplete)
      let probes = 0
      registerHeader(
        app,
        incomplete,
        reader(async () => {
          probes += 1
          return {
            actor_id: config.actorId,
            target_id: config.targetId,
            target_context_id: config.targetContextId,
            target: {
              state: 'reachable',
              freshness: 'fresh',
              observed_at: new Date().toISOString(),
              navigation_url: 'https://inventory.example.invalid/',
              label: 'Synthetic target',
              failure_code: null,
            },
          }
        }),
        async () => {
          throw new Error('unconfigured_work_read_refused')
        },
      )
      try {
        const result = await app.inject({
          method: 'GET',
          url: '/api/v1/connection-status',
          headers: { host: '127.0.0.1:4333' },
        })
        assert.equal(result.statusCode, 200)
        assert.equal(result.json().target.state, 'unconfigured')
        assert.equal(result.json().target.navigation_url, null)
        assert.equal(probes, 0)
        const work = await app.inject({
          method: 'GET',
          url: '/api/v1/header-work',
          headers: { host: '127.0.0.1:4333' },
        })
        assert.equal(work.statusCode, 503)
      } finally {
        await app.close()
      }
    }
  })

  test('Check connection now forces the reader through a CSRF-protected command', async () => {
    const app = createServer(config)
    const counts = { read: 0, check: 0 }
    const observation = {
      actor_id: config.actorId,
      target_id: config.targetId,
      target_context_id: config.targetContextId,
      target: {
        state: 'unavailable',
        freshness: 'fresh',
        observed_at: '2026-11-03T00:00:00Z',
        navigation_url: 'https://inventory.example.invalid/',
        label: 'inventory.example.invalid',
        failure_code: 'unauthorized',
      },
    }
    registerHeader(
      app,
      config,
      Object.assign(
        async () => {
          counts.read += 1
          return observation
        },
        {
          check: async () => {
            counts.check += 1
            return observation
          },
          reset: () => undefined,
        },
      ),
      async () => {
        throw new Error('unused')
      },
    )
    try {
      const headers = { host: '127.0.0.1:4333' }
      const refused = await app.inject({
        method: 'POST',
        url: '/api/v1/connection-status/check',
        headers: { ...headers, origin: config.origin },
      })
      assert.equal(refused.statusCode, 403)
      const token = (await app.inject({ url: '/api/v1/bootstrap', headers })).json().csrf_token
      const checked = await app.inject({
        method: 'POST',
        url: '/api/v1/connection-status/check',
        headers: { ...headers, origin: config.origin, ...clientLevel, 'x-intake-csrf': token },
      })
      assert.equal(checked.statusCode, 200)
      assert.equal(checked.json().target.failure_code, 'unauthorized')
      assert.deepEqual(counts, { read: 0, check: 1 })
    } finally {
      await app.close()
    }
  })

  test('root reachability is negotiated for clients with closed schemas', async () => {
    const app = createServer(config)
    const target: ConnectionStatusDto['target'] = {
      state: 'unavailable',
      freshness: 'fresh',
      failure_code: 'timeout',
      observed_at: new Date().toISOString(),
      root_responded: true,
      navigation_url: null,
      label: null,
    }
    const read = reader(async () => ({
      actor_id: config.actorId,
      target_id: config.targetId,
      target_context_id: config.targetContextId,
      target,
    }))
    registerHeader(app, config, read, async () => {
      throw new Error('unused')
    })
    try {
      for (const format of [undefined, '2']) {
        const response = await app.inject({
          method: 'GET',
          url: '/api/v1/connection-status',
          headers: {
            host: '127.0.0.1:4333',
            ...(format ? { 'x-intake-health-format': format } : {}),
          },
        })
        const observed = response.json().target
        assert.equal(observed.root_responded, format === '2' ? true : undefined)
        assert.equal(observed.failure_code, 'timeout')
      }
    } finally {
      await app.close()
    }
  })
  test('a crash-limited job in a captured header read reads failed to builds below read level 2', async () => {
    // The header read the PG test captured for a crash-limited group (`group-crash-limited.json`),
    // whose counts, batch summary and items come from one state; its crash-limited items marked as
    // the header marks them when it builds them.
    const captured = JSON.parse(
      await readFile(sessionFixtureFile('group-crash-limited'), 'utf8'),
    ) as {
      ids: { batch: string; attempt: string }
      header: HeaderWorkDto
      processing: { jobs: { id: string; continuation?: { stopped?: string } }[] }
    }
    const crashed = new Set(
      captured.processing.jobs
        .filter((job) => job.continuation?.stopped === 'crashed')
        .map((job) => job.id),
    )
    const work = captured.header.work.map((item) =>
      item.kind === 'processing' && crashed.has(item.id)
        ? { ...item, [CRASH_LIMITED]: true }
        : item,
    )
    assert.ok(
      work.some((item) => CRASH_LIMITED in item),
      'the capture has a crash-limited item',
    )
    const app = createServer(config)
    const asked: (string | undefined)[] = []
    registerHeader(
      app,
      config,
      reader(async () => {
        throw new Error('not read')
      }),
      async (batchId) => {
        asked.push(batchId)
        return {
          ...captured.header,
          actor_id: config.actorId,
          target_id: config.targetId,
          target_context_id: config.targetContextId,
          work,
        }
      },
    )
    try {
      const read = async (level?: string) =>
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/header-work?batch_id=${captured.ids.batch}`,
            headers: { host: '127.0.0.1:4333', ...(level ? { 'x-intake-read-level': level } : {}) },
          })
        ).json() as HeaderWorkDto
      for (const level of ['2', '3']) {
        for (const item of (await read(level)).work.filter((entry) => crashed.has(entry.id))) {
          // Level 2 and later read the flag; the state is as retained.
          assert.equal(item.state, 'interrupted', level)
          assert.equal(item.kind === 'processing' && item.resume_unavailable, true, level)
        }
      }
      for (const level of ['1', undefined]) {
        const old = await read(level)
        const items = old.work.filter((entry) => crashed.has(entry.id))
        assert.equal(items.length, crashed.size, String(level))
        for (const item of items) {
          assert.deepEqual(
            [item.state, item.steps.map((step) => step.state), 'resume_unavailable' in item],
            ['failed', ['failed'], false],
            String(level),
          )
        }
        // Its counts are the captured state's own: the crash-limited jobs count as failed.
        assert.equal(old.batch_steps?.[0]?.steps.research.failed, crashed.size, String(level))
      }
      assert.ok(asked.every((batchId) => batchId === captured.ids.batch))
    } finally {
      await app.close()
    }
  })
})
