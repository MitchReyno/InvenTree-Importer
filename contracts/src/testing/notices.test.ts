import { createHash } from 'node:crypto'
import { assert, test } from 'vitest'
import { validate } from '../index.ts'
import { TEST_IDS } from './ids.ts'
import { lotValues, overrideChange, valueChange } from './notices.ts'

test('notice and value builders work out pairs and references as the contracts module does', () => {
  const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
  const lot = TEST_IDS.lot
  validate('RevisionChange', overrideChange())
  validate('RevisionChange', valueChange())
  const entry = lotValues({
    values: {
      packaging: { value: { kind: 'reel' }, from: { kind: 'operator' }, used: 'accepted' },
    },
  })
  validate('BriefPage', { schema_version: 'bench-intake-brief-page/1', index: 1, entries: [entry] })
  assert.strictEqual(overrideChange().pair, sha256('{"agent":"500","operator":"480"}'))
  assert.strictEqual(
    valueChange({ to: '470' }).ref,
    sha256(`{"field":"quantity","lot_id":"${lot}","value":"470"}`),
  )
  assert.deepEqual(
    entry.values.map((item) => [item.field, item.ref]),
    [
      ['quantity', sha256(`{"field":"quantity","lot_id":"${lot}","value":"10"}`)],
      ['packaging', sha256(`{"field":"packaging","lot_id":"${lot}","value":{"kind":"reel"}}`)],
      ['date_code', sha256(`{"field":"date_code","lot_id":"${lot}","value":null}`)],
      ['condition', sha256(`{"field":"condition","lot_id":"${lot}","value":null}`)],
    ],
  )
  const refusals: [() => unknown, RegExp][] = [
    [() => overrideChange({ field: 'nos' as never }), /OverrideChange refuses/],
    [() => overrideChange({ extra: 1 } as never), /OverrideChange refuses/],
    [() => valueChange({ field: 'mpn' as never }), /ValueChange refuses/],
    [() => valueChange(null as never), /ValueChange refuses/],
    [
      () => lotValues({ values: { quantity: { value: '5,000', from: null, used: 'blank' } } }),
      /LotValues refuses/,
    ],
    [() => lotValues({ values: { mpn: {} } } as never), /LotValues refuses/],
  ]
  for (const [build, refused] of refusals) {
    assert.throws(build, refused)
  }
})
