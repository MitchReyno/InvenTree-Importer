import { testId } from '@invimport/contracts/testing'
import { canonicalRecord } from '@invimport/contracts/json'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { sessionHandlerVersion } from '#/processing/sessions/session-policy.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { requireSessionCommand } from './session-execution.service.ts'

const CONFIG = FAKE_BINDING as unknown as ProcessingConfig
const { actorId, targetContextId, targetId } = FAKE_BINDING
const ATTEMPT = testId('a', 1)

describe('the command behind a first turn', () => {
  const COMMAND = {
    schema_version: 'bench-intake-processing-command/5',
    job_id: testId('2', 1),
    attempt_id: ATTEMPT,
    input_id: testId('3', 1),
    input_sha256: 'a'.repeat(64),
    profile_id: 'shared-vm-agent/4',
    handler_version: 'processing/5',
    command_id: testId('4', 1),
  }
  const retained = (command: object) => {
    const bytes = Buffer.from(canonicalRecord(command))
    return { bytes, digest: sha256(bytes) }
  }
  const ROW = {
    handler: sessionHandlerVersion as string,
    actor: actorId,
    target: targetId,
    context: targetContextId,
    ...retained(COMMAND),
  }

  /** Checks the attempt's command against its retained row, if it has one. */
  const check = (row: typeof ROW | undefined) => {
    const { pool } = fakePool([
      // `selectSessionCommand`
      {
        match: /^select "command"\."handler_version"/,
        reply: ([id]) => (row && id === ATTEMPT ? [Object.values(row)] : []),
      },
    ])
    return requireSessionCommand(pool, CONFIG, ATTEMPT)
  }

  test('is accepted exactly as it was queued', async () => {
    await expect(check(ROW)).resolves.toBeUndefined()
  })

  test('is refused where it names another version, account or attempt, or is gone', async () => {
    for (const change of [
      { handler: 'processing/4' },
      { actor: testId('9', 9) },
      { target: testId('9', 9) },
      { context: testId('9', 9) },
      retained({ ...COMMAND, attempt_id: testId('a', 2) }),
    ]) {
      await expect(check({ ...ROW, ...change }), Object.keys(change).join()).rejects.toMatchObject({
        code: 'session_command_binding_invalid',
        statusCode: 422,
      })
    }
    await expect(check(undefined)).rejects.toMatchObject({
      code: 'session_command_binding_invalid',
    })
  })

  test('is refused when its bytes are damaged or are not a command', async () => {
    await expect(check({ ...ROW, digest: sha256('other') })).rejects.toThrow(
      'retained_bytes_corrupt',
    )
    await expect(
      check({ ...ROW, ...retained({ ...COMMAND, handler_version: 'processing/4' }) }),
    ).rejects.toThrow('invalid_contract')
  })
})
