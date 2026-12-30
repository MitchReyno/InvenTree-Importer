import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { sha256 } from '#/digest.ts'
import { responseObject } from '#/execution/response.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import { reserveWithFiles } from '#test/support/record-files-sent.ts'
import { selectSourceLooks } from './source-looks.repository.ts'

useSystemClock()

describe('source-looks.repository', () => {
  test('a source’s looks are every run’s reads and those before its files, oldest first', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { pool } = f.fixture.db
    const first = await reserveWithFiles(f)
    await f.apply(first.runId)
    const [{ pk }] = await f.fixture.fake.items()
    await f.fixture.fake.deleteItem(pk)
    await first.send()

    const { rows } = await pool.query('SELECT target_id, original_key FROM executor_run')
    const source = { targetId: rows[0].target_id, originalKey: rows[0].original_key }
    const looks = async (
      statuses: number[],
      pks: string[] | null = null,
      of: typeof source = source,
    ) =>
      (await selectSourceLooks(pool, of, { statuses, pks })).map((look) => {
        assert.deepEqual(sha256(look.requestBytes), look.requestDigest)
        assert.deepEqual(sha256(look.responseBytes!), look.responseDigest)
        const { kind, model, pk: asked } = responseObject(look.requestBytes)
        return [look.status, model ?? kind, asked]
      })
    const missing = [404, 'stockitem', String(pk)]
    assert.deepEqual(await looks([404]), [missing])
    const ofItem = await looks([200, 404], [String(pk)])
    assert.deepEqual(ofItem.at(-1), missing, 'the file’s read came after the round’s own')
    assert.isAbove(ofItem.length, 1)
    assert.isTrue(ofItem.every(([, , asked]) => asked === String(pk)))

    const { operationKey, part } = first.plan.operations[0]!
    const check = await f.recover(first.runId, operationKey, 'verify_effect')
    await f.apply(first.runId, { recoveryIds: [check] })
    const checked = await looks([404], [String(pk)])
    assert.deepEqual(checked, [missing, [404, 'create_stock', String(pk)]], 'a selected check')

    const read = await looks([200], [part!])
    const later = await f.reserve({ operations: [f.stock('b')] })
    await f.fixture.fake.fault('drop_response')
    await f.apply(later.runId)
    await f.fixture.fake.fault('none')
    assert.isAbove((await looks([200], [part!])).length, read.length, 'a later run’s too')

    // An ID the operator names is evidence only when InvenTree has it.
    const made = String((await f.fixture.fake.items()).at(-1)!.pk)
    const [{ operationKey: lost }] = later.plan.operations
    for (const remotePk of ['999999', made]) {
      await answerEffect(f, later.runId, lost, { kind: 'name_record', remotePk })
    }
    assert.isEmpty(await looks([200, 404], ['999999']))
    assert.deepInclude(await looks([200, 404], [made]), [200, 'create_stock', made])

    assert.isEmpty(await looks([200, 404], null, { ...source, originalKey: first.runId }))
  })
})
