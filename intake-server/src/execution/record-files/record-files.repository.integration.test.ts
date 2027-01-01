import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import { reserveWithFiles } from '#test/support/record-files-sent.ts'
import {
  selectFileBytes,
  selectRunFileAttempts,
  selectRunFiles,
} from './record-files.repository.ts'

useSystemClock()

describe('record-files.repository', () => {
  test('a run’s files, requests and outcomes are read in order, and nothing may be rewritten', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { pool } = f.fixture.db
    const run = await reserveWithFiles(f, { operations: [f.stock('a'), f.stock('b')] })
    await f.apply(run.runId)
    await run.send()

    const files = await selectRunFiles(pool, run.runId)
    const attempts = await selectRunFileAttempts(pool, run.runId)

    assert.lengthOf(files, 2)
    assert.deepEqual(
      attempts.map(({ fileId, kind, outcome, checked }) => [
        files.findIndex(({ id }) => id === fileId),
        kind,
        outcome,
        checked,
      ]),
      [0, 1].flatMap((file) => [
        [file, 'read', 'response', null],
        [file, 'upload', 'response', null],
        [file, 'read_back', 'response', null],
        [file, 'download', 'response', 'attached'],
      ]),
    )
    const [stored] = await selectFileBytes(pool, files[0]!.id)
    assert.deepEqual(sha256(stored!.fileBytes!), stored!.fileDigest)
    assert.deepEqual(await selectRunFiles(pool, randomUUID()), [])
    assert.deepEqual(await selectRunFileAttempts(pool, randomUUID()), [])
    for (const [table, column] of [
      ['executor_record_file', 'name'],
      ['executor_record_file_intent', 'kind'],
      ['executor_record_file_result', 'status'],
      ['executor_record_file_check', 'outcome'],
    ]) {
      await expect(pool.query(`DELETE FROM ${table}`)).rejects.toThrow()
      await expect(pool.query(`UPDATE ${table} SET ${column} = ${column}`)).rejects.toThrow()
    }
    // An archive keeps no bytes and goes to an order; a provenance file always keeps its own.
    const copied = (changes: { purpose?: string; name?: string }) =>
      pool.query(
        `INSERT INTO executor_record_file OVERRIDING SYSTEM VALUE
         SELECT (jsonb_populate_record(f, $2::jsonb || jsonb_build_object('id', gen_random_uuid()))).*
         FROM executor_record_file f WHERE id=$1`,
        [files[0]!.id, JSON.stringify(changes)],
      )
    for (const changes of [
      { purpose: 'archive' },
      { purpose: 'archive', name: 'evidence-0123456789ab.zip' },
      { name: 'evidence-0123456789ab.zip' },
    ]) {
      await expect(copied(changes)).rejects.toThrow('executor_record_file_purpose_shape')
    }
  })
})
