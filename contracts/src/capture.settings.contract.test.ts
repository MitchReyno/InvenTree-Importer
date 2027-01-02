import { assert, describe, test } from 'vitest'
import { effectiveSettingsIntent } from './capture-intent.ts'
import { validate } from './index.ts'
import { captureSnapshot, settingsSave } from './testing/index.ts'

const batch = captureSnapshot()
const intent = effectiveSettingsIntent(batch)

function accepts(change: object) {
  validate('CaptureEdit', { expected_revision: '9007199254740993', change })
}

function refuses(change: object) {
  assert.throws(() => accepts(change), 'invalid_contract')
}

/** A settings save with this purchase date or these tags, unchecked. */
const dated = (value: string) => ({
  ...settingsSave(batch),
  settings: {
    purchase_date: { base: intent.order.purchase_date, value: { mode: 'manual', value } },
  },
})
const tagged = (manual: string[]) => ({
  ...settingsSave(batch),
  settings: { shared_tags: { base: intent.shared_tags.manual, value: manual } },
})

test('a lot edit keeps each context mode', () => {
  accepts({
    kind: 'lot',
    id: '00000000-0000-4000-8000-000000000001',
    context: {
      supplier: { mode: 'inherit' },
      purchase_date: { mode: 'clear' },
      tags: { mode: 'unknown' },
    },
  })
})

describe('a settings save', () => {
  test('takes calendar dates and distinct tags', () => {
    accepts(dated('2026-11-03'))
    accepts(tagged(['incoming', 'bench']))
  })

  test('refuses a quantity, purchase order intent and a default location that inherits', () => {
    refuses({ ...settingsSave(batch), quantity: { mode: 'set', value: '5' } })
    refuses({ ...settingsSave(batch), create_purchase_order: true })
    const base = { mode: 'unset' }
    refuses({
      ...settingsSave(batch),
      settings: { default_location: { base, value: { mode: 'inherit' } } },
    })
    accepts({
      ...settingsSave(batch),
      settings: { default_location: { base, value: { mode: 'clear' } } },
    })
  })

  test.each(['03/11/2026', '0000-01-01', '2026-11-03\n'])('refuses the date %j', (date) => {
    refuses(dated(date))
  })

  test('refuses repeated, long and too many tags', () => {
    refuses(tagged(['x', 'x']))
    refuses(tagged(['x'.repeat(101)]))
    refuses(tagged(Array.from({ length: 33 }, (_, index) => `tag-${index}`)))
  })
})

test.each([
  { kind: 'settings', title: 'Separate packets' },
  { kind: 'defaults', location: { mode: 'clear' } },
])('an edit of the retired kind $kind is refused', (change) => {
  refuses(change)
})

test('a batch holds no default quantity', () => {
  const quantity = { mode: 'set', value: '5' }
  assert.throws(
    () => validate('CaptureSnapshot', { ...batch, defaults: { ...batch.defaults, quantity } }),
    'invalid_contract',
  )
})
