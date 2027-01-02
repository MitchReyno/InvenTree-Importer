import { assert, describe, expect, test } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import { qualificationWorld } from '#test/support/qualification-world.ts'
import { checkProvenance, checkRun, provenanceOn, readEffect, recordsOf } from './read-back.ts'

describe('read-back', () => {
  const BATCH = '12345678-0000-4000-8000-000000000000'

  const run = (changes: object = {}) =>
    ({
      batch_id: BATCH,
      state: 'settled_complete',
      supported_effects: [
        { kind: 'create_stock', certainty: 'confirmed', remote_pks: ['7'] },
        { kind: 'link_stock_barcode', certainty: 'confirmed', remote_pks: ['7'] },
      ],
      record_files: { state: 'ended', ended: 'done', total: 1, attached: 1 },
      ...changes,
    }) as unknown as ManualRunDto

  test('a step missing, unconfirmed or beyond the round’s is a failure', (t) => {
    const { report, wrong } = qualificationWorld(t)
    checkRun(report, run(), ['create_stock', 'link_stock_barcode'])
    assert.deepEqual(wrong(), [])
    checkRun(report, run({ state: 'recovery_required' }), ['create_stock'])
    assert.strictEqual(wrong().length, 2)
  })

  test('an effect the run doesn’t have can’t be read back', async (t) => {
    const { tools } = qualificationWorld(t)
    await expect(readEffect(tools.users.writer, run(), 'create_part')).rejects.toThrow(
      'the run has no create_part',
    )
  })

  test('only this round’s provenance files count, not another’s or another file', async (t) => {
    const { tools, server } = qualificationWorld(t)
    for (const name of ['provenance-12345678-a.json', 'provenance-87654321-a.json', 'photo.png']) {
      server.attach('stockitem', '7', name, Buffer.from('{}'))
    }
    assert.deepEqual(await provenanceOn(tools.users.writer, run(), 'stockitem', '7'), [
      '/media/attachments/stockitem/7/provenance-12345678-a.json',
    ])
  })

  test('a record without its file, or files the app says aren’t attached, fail', async (t) => {
    const { tools, report, wrong } = qualificationWorld(t)
    const files = { state: 'ended', ended: 'failed', total: 2, attached: 1 }
    await checkProvenance(report, tools.users, run({ record_files: files }))
    assert.deepEqual(
      wrong().map(([, name]) => name),
      [
        'the app says every provenance file is attached',
        'it counts the records the round wrote to',
        'one provenance file a round on stockitem 7',
      ],
    )
  })

  test('steps on a record another step made add no file', () => {
    assert.deepEqual(recordsOf(run()), [{ model: 'stockitem', pk: '7' }])
  })
})
