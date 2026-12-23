import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { HISTORY_HEADER, type AgentSettingsUpdateDto } from '@invimport/contracts'
import { agentsClient, IntakeRequestError } from '@invimport/contracts/client'
import { processingFixture } from '#test/support/processing.ts'
import { requestProcessingFixtureJson } from '#test/support/processing-http.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'

useSystemClock()

describe('settings', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  const CLAUDE = {
    provider: 'claude',
    authentication: 'api_key',
    model: 'claude-sonnet-5-5',
  } as const

  function update(expected_revision: string, session_concurrency = 3): AgentSettingsUpdateDto {
    return singleProvider({ expected_revision, selection: CLAUDE, session_concurrency })
  }

  async function receipts(fixture: Fixture) {
    const result = await fixture.db.pool.query<{
      save_id: string
      base_revision: string
      revision: string
      payload_sha256: Buffer
    }>(
      `SELECT save_id, base_revision::text, revision::text, payload_sha256
     FROM agent_settings_save_receipt
     ORDER BY agent_settings_save_receipt.revision`,
    )
    return result.rows
  }

  async function prunedThrough(fixture: Fixture) {
    const result = await fixture.db.pool.query<{ through: string }>(
      'SELECT receipts_pruned_through::text AS through FROM agent_settings',
    )
    return result.rows[0]?.through
  }

  const save = (fixture: Fixture, input: AgentSettingsUpdateDto) =>
    saveAgentSettings(fixture.api.pool, fixture.config, input)

  test('a save writes its receipt in the same transaction, and a refused save writes none', async () => {
    const fixture = await processingFixture()
    try {
      const first = update('0', 2)
      const saved = await save(fixture, first)
      assert.strictEqual(saved.revision, '1')
      const [receipt] = await receipts(fixture)
      assert.strictEqual(receipt.save_id, first.save_id)
      assert.strictEqual(receipt.base_revision, '0')
      assert.strictEqual(receipt.revision, '1')
      assert.strictEqual(receipt.payload_sha256.length, 32)

      await expect(save(fixture, update('0', 4))).rejects.toMatchObject({
        message: 'revision_conflict',
      })
      await expect(save(fixture, { ...update('1'), default_provider: null })).rejects.toMatchObject(
        {
          message: 'invalid_agent_settings',
        },
      )
      assert.strictEqual((await receipts(fixture)).length, 1)
    } finally {
      await fixture.dispose()
    }
  })

  test('the decision settings read as their defaults, save with the page and a stale save changes neither', async () => {
    const fixture = await processingFixture()
    try {
      const unsaved = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(unsaved.low_confidence, 'provisional')
      assert.deepEqual(unsaved.important_fields, ['quantity'])

      await save(fixture, {
        ...update('0'),
        low_confidence: 'holding',
        important_fields: ['condition', 'quantity'],
      })
      const saved = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(saved.low_confidence, 'holding')
      assert.deepEqual(saved.important_fields, ['condition', 'quantity'])

      await expect(
        save(fixture, { ...update('0'), low_confidence: 'provisional', important_fields: [] }),
      ).rejects.toMatchObject({ message: 'revision_conflict' })
      await expect(
        save(fixture, {
          ...update('1'),
          important_fields: ['mpn'] as unknown as AgentSettingsUpdateDto['important_fields'],
        }),
      ).rejects.toMatchObject({ message: 'invalid_contract' })
      const kept = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(kept.revision, '1')
      assert.strictEqual(kept.low_confidence, 'holding')
      assert.deepEqual(kept.important_fields, ['condition', 'quantity'])

      await save(fixture, { ...update('1'), important_fields: [] })
      assert.deepEqual(
        (await readAgentSettings(fixture.api.pool, fixture.config)).important_fields,
        [],
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('a resend of an applied save returns its receipt without applying, also after another tab saved', async () => {
    const fixture = await processingFixture()
    try {
      await save(fixture, update('0'))
      const mine = update('1', 5)
      await save(fixture, mine)
      const replay = { save_id: mine.save_id, revision: '2', replayed: true as const }
      assert.deepEqual(await save(fixture, mine), replay)
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '2')

      // The acknowledgement was lost, and another tab saved after it.
      await save(fixture, update('2', 7))
      assert.deepEqual(await save(fixture, mine), replay)
      const current = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(current.revision, '3')
      assert.strictEqual(current.session_concurrency, 7)
      assert.strictEqual((await receipts(fixture)).length, 3)
    } finally {
      await fixture.dispose()
    }
  })

  test('a resend with other fields, or equal fields over another base revision, is refused', async () => {
    const fixture = await processingFixture()
    try {
      await save(fixture, update('0'))
      const mine = update('1', 5)
      await save(fixture, mine)
      for (const changed of [
        { ...mine, session_concurrency: 6 },
        { ...mine, expected_revision: '2' },
      ]) {
        await expect(save(fixture, changed)).rejects.toMatchObject({
          message: 'save_receipt_mismatch',
        })
      }
      const current = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(current.revision, '2')
      assert.strictEqual(current.session_concurrency, 5)
    } finally {
      await fixture.dispose()
    }
  })

  test('a duplicate racing the original applies once', async () => {
    const fixture = await processingFixture()
    try {
      await save(fixture, update('0'))
      const mine = update('1', 6)
      const answers = await Promise.all([save(fixture, mine), save(fixture, mine)])
      const replays = answers.filter((answer) => 'replayed' in answer)
      assert.strictEqual(replays.length, 1)
      assert.deepEqual(
        answers.map((answer) => answer.revision),
        ['2', '2'],
      )
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '2')
      assert.strictEqual((await receipts(fixture)).length, 2)
    } finally {
      await fixture.dispose()
    }
  })

  test('two concurrent first saves with one ID apply once, with no conflict', async () => {
    const fixture = await processingFixture()
    try {
      const first = update('0', 4)
      const answers = await Promise.all([save(fixture, first), save(fixture, first)])
      assert.strictEqual(answers.filter((answer) => 'replayed' in answer).length, 1)
      assert.deepEqual(
        answers.map((answer) => answer.revision),
        ['1', '1'],
      )
      assert.strictEqual((await receipts(fixture)).length, 1)
    } finally {
      await fixture.dispose()
    }
  })

  test('pruning by count keeps the newest 200, and a resend below the watermark is unknown', async () => {
    const fixture = await processingFixture()
    try {
      const sent: AgentSettingsUpdateDto[] = []
      for (let revision = 0; revision < 201; revision++) {
        const next = update(String(revision), (revision % 8) + 1)
        sent.push(next)
        await save(fixture, next)
      }
      const kept = await receipts(fixture)
      assert.strictEqual(kept.length, 200)
      assert.strictEqual(kept[0].revision, '2')
      assert.strictEqual(await prunedThrough(fixture), '1')

      await expect(save(fixture, sent[0])).rejects.toMatchObject({
        message: 'save_outcome_unknown',
      })
      // A kept receipt still answers, and a save that never applied at or above the watermark is a
      // definite conflict.
      assert.strictEqual((await save(fixture, sent[1])).revision, '2')
      await expect(save(fixture, update('1', 8))).rejects.toMatchObject({
        message: 'revision_conflict',
      })
      assert.strictEqual(
        (await readAgentSettings(fixture.api.pool, fixture.config)).revision,
        '201',
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('pruning by age drops receipts older than seven days and advances the watermark', async () => {
    const fixture = await processingFixture()
    try {
      const old = update('0', 2)
      await save(fixture, old)
      await fixture.db.pool.query(
        `UPDATE agent_settings_save_receipt SET saved_at = now() - interval '8 days'`,
      )
      await save(fixture, update('1', 3))
      assert.deepEqual(
        (await receipts(fixture)).map((receipt) => receipt.revision),
        ['2'],
      )
      assert.strictEqual(await prunedThrough(fixture), '1')
      await expect(save(fixture, old)).rejects.toMatchObject({ message: 'save_outcome_unknown' })
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '2')
    } finally {
      await fixture.dispose()
    }
  })

  test('a receipt past its age is never replayed, even with no save since', async () => {
    const fixture = await processingFixture()
    try {
      const old = update('0', 2)
      await save(fixture, old)
      await fixture.db.pool.query(
        `UPDATE agent_settings_save_receipt SET saved_at = now() - interval '8 days'`,
      )
      await expect(save(fixture, old)).rejects.toMatchObject({ message: 'save_outcome_unknown' })
      // The refusal rolls its pruning back; the next save that applies prunes for good.
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '1')
    } finally {
      await fixture.dispose()
    }
  })

  test('a resend that waits for the lock past its receipt age is not replayed', async () => {
    const fixture = await processingFixture()
    const holder = await fixture.db.pool.connect()
    try {
      const old = update('0', 2)
      await save(fixture, old)
      // Expires two seconds from now, while the resend waits for the scope's lock.
      await fixture.db.pool.query(
        `UPDATE agent_settings_save_receipt
       SET saved_at = now() - interval '7 days' + interval '2 seconds'`,
      )
      await holder.query('BEGIN')
      await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `agent-settings-save/1:${fixture.config.actorId}:${fixture.config.targetId}:${fixture.config.targetContextId}`,
      ])
      const resend = save(fixture, old)
      const outcome = resend.then(
        () => 'replayed',
        (error: Error) => error.message,
      )
      await new Promise((done) => setTimeout(done, 3000))
      await holder.query('COMMIT')
      assert.strictEqual(await outcome, 'save_outcome_unknown')
    } finally {
      holder.release()
      await fixture.dispose()
    }
  })

  test('one save ID used in two scopes at once applies in one, and the other is refused unchanged', async () => {
    const fixture = await processingFixture()
    try {
      const other = randomUUID()
      await fixture.db.pool.query('INSERT INTO operator VALUES ($1,$2,$3)', [
        other,
        'development',
        `fixture-${other}`,
      ])
      const otherScope = { ...fixture.config, actorId: other }
      const shared = update('0', 4)
      const outcomes = await Promise.allSettled([
        saveAgentSettings(fixture.api.pool, fixture.config, shared),
        saveAgentSettings(fixture.api.pool, otherScope, shared),
      ])
      const refused = outcomes.filter((outcome) => outcome.status === 'rejected')
      assert.strictEqual(refused.length, 1)
      assert.strictEqual(
        (refused[0] as PromiseRejectedResult).reason.message,
        'save_receipt_mismatch',
      )
      const revisions = [
        (await readAgentSettings(fixture.api.pool, fixture.config)).revision,
        (await readAgentSettings(fixture.api.pool, otherScope)).revision,
      ].sort()
      assert.deepEqual(revisions, ['0', '1'])
      assert.strictEqual((await receipts(fixture)).length, 1)
    } finally {
      await fixture.dispose()
    }
  })

  test('a failure after the settings write rolls back the settings, provider rows and receipt', async () => {
    const fixture = await processingFixture()
    try {
      await save(fixture, update('0', 2))
      await fixture.db.pool.query(`
      CREATE FUNCTION refuse_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected_receipt_failure'; END $$;
      CREATE TRIGGER refuse_receipt BEFORE INSERT ON agent_settings_save_receipt
        FOR EACH ROW EXECUTE FUNCTION refuse_receipt();`)
      await expect(
        save(fixture, {
          ...update('1', 6),
          providers: {
            ...update('1').providers,
            codex: { enabled: true, authentication: 'api_key', default_model: 'gpt-6.1-sol' },
          },
        }),
      ).rejects.toThrow(/injected_receipt_failure/)
      const current = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(current.revision, '1')
      assert.strictEqual(current.session_concurrency, 2)
      assert.strictEqual(current.providers.codex.enabled, false)
      assert.strictEqual((await receipts(fixture)).length, 1)
      assert.strictEqual(await prunedThrough(fixture), '0')
    } finally {
      await fixture.dispose()
    }
  })

  test('the replay and save_outcome_unknown reach the generated client through the route', async () => {
    const fixture = await processingFixture()
    try {
      const bootstrap = await requestProcessingFixtureJson(fixture.config.origin, '/bootstrap')
      // The browser sends its own Origin; Node's fetch does not.
      const transport: typeof fetch = (input, init) =>
        fetch(input, {
          ...init,
          headers: {
            ...Object.fromEntries(new Headers(init?.headers)),
            origin: fixture.config.origin,
            [HISTORY_HEADER]: bootstrap.value.history_id,
          },
        })
      const client = agentsClient(fixture.config.origin, bootstrap.value.csrf_token, transport)

      const first = update('0', 2)
      const saved = await client.saveSettings(first)
      assert.ok(!('replayed' in saved))
      assert.strictEqual(saved.session_concurrency, 2)
      assert.deepEqual(await client.saveSettings(first), {
        save_id: first.save_id,
        revision: '1',
        replayed: true,
      })

      await fixture.db.pool.query(
        `UPDATE agent_settings_save_receipt SET saved_at = now() - interval '8 days'`,
      )
      await client.saveSettings(update('1', 3))
      await expect(client.saveSettings(first)).rejects.toSatisfy(
        (value) =>
          ((error: unknown) => {
            assert.ok(error instanceof IntakeRequestError)
            assert.strictEqual(error.code, 'save_outcome_unknown')
            assert.strictEqual(error.status, 409)
            return true
          })(value) === true,
      )
      await expect(client.saveSettings(update('1', 4))).rejects.toSatisfy(
        (value) =>
          ((error: unknown) => {
            assert.ok(error instanceof IntakeRequestError)
            assert.strictEqual(error.code, 'revision_conflict')
            assert.strictEqual(error.status, 412)
            return true
          })(value) === true,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('only the API role can read and write receipts', async () => {
    const fixture = await processingFixture()
    try {
      const privileges = async (role: string) => {
        const result = await fixture.db.pool.query<{ privilege: string; granted: boolean }>(
          `SELECT privilege, has_table_privilege($1, 'agent_settings_save_receipt', privilege) AS granted
         FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS privilege`,
          [role],
        )
        return Object.fromEntries(result.rows.map((row) => [row.privilege, row.granted]))
      }
      assert.deepEqual(await privileges(fixture.api.name), {
        SELECT: true,
        INSERT: true,
        UPDATE: false,
        DELETE: true,
      })
      for (const role of [fixture.runner.name, fixture.writer.name]) {
        assert.deepEqual(await privileges(role), {
          SELECT: false,
          INSERT: false,
          UPDATE: false,
          DELETE: false,
        })
      }
      const watermark = await fixture.db.pool.query<{ granted: boolean }>(
        `SELECT has_column_privilege($1, 'agent_settings', 'receipts_pruned_through', 'UPDATE') AS granted`,
        [fixture.api.name],
      )
      assert.strictEqual(watermark.rows[0].granted, true)
    } finally {
      await fixture.dispose()
    }
  })
})
