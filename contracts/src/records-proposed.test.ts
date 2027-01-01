import { assert, describe, test } from 'vitest'
import { parameterReadings } from './records-proposed.ts'

const reading = (pk: string | null, value: string, extra: object = {}) => ({
  template: pk === null ? null : { pk },
  category_mapping: { pk: '301' } as { pk: string } | null,
  value,
  ...extra,
})

const shown = (parameters: Parameters<typeof parameterReadings>[0]) =>
  parameterReadings(parameters).map(({ index, parameter, origins }) => ({
    index,
    value: parameter.value,
    others: (parameter.alternatives ?? []).map((other) => other.value),
    origins,
  }))

describe('parameterReadings', () => {
  test('leaves each template given once as it is', () => {
    const own = reading('1', '5 V', { alternatives: [{ value: '6 V' }] })
    assert.deepEqual(parameterReadings([own, reading('2', '1 A')])[0].parameter, own)
    assert.deepEqual(shown([own, reading('2', '1 A')]), [
      { index: 0, value: '5 V', others: ['6 V'], origins: ['/parameters/0/alternatives/0'] },
      { index: 1, value: '1 A', others: [], origins: [] },
    ])
  })

  test('joins a repeated template, its readings before their own alternatives', () => {
    assert.deepEqual(
      shown([
        reading('1', '5 V', { alternatives: [{ value: '6 V' }] }),
        reading('2', '1 A'),
        reading('1', '7 V', { alternatives: [{ value: '8 V' }] }),
      ]),
      [
        {
          index: 0,
          value: '5 V',
          others: ['7 V', '6 V', '8 V'],
          origins: [
            '/parameters/2',
            '/parameters/0/alternatives/0',
            '/parameters/2/alternatives/0',
          ],
        },
        { index: 1, value: '1 A', others: [], origins: [] },
      ],
    )
  })

  test('shows the first reading the category maps', () => {
    const unmapped = reading('1', '5 V', { category_mapping: null })
    assert.strictEqual(shown([unmapped, reading('1', '7 V')])[0].value, '7 V')
    assert.strictEqual(shown([unmapped, { ...unmapped, value: '7 V' }])[0].value, '5 V')
  })

  test('shows the first usable reading before one that only has a mapping', () => {
    const readings = parameterReadings([reading('1', '5 V'), reading('1', '7 V')], (at) => at === 1)
    assert.deepEqual(
      readings.map(({ index, parameter, origins }) => [index, parameter.value, origins]),
      [[1, '7 V', ['/parameters/0']]],
    )
  })

  test('never joins values that name no template', () => {
    assert.strictEqual(shown([reading(null, '5 V'), reading(null, '7 V')]).length, 2)
  })

  test('keeps a different value over repeats of the one shown', () => {
    const same = Array.from({ length: 10 }, () => reading('1', '5 V'))
    const [only] = shown([...same, reading('1', '7 V')])
    assert.deepEqual([only.others[0], only.origins[0]], ['7 V', '/parameters/10'])
  })

  test('keeps no more alternatives than a sources summary holds', () => {
    const many = Array.from({ length: 12 }, (_, index) => reading('1', `${index} V`))
    const [only] = shown(many)
    assert.deepEqual([only.others.length, only.origins.length], [8, 8])
  })
})
