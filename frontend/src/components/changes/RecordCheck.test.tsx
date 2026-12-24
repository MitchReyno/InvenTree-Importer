import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { EffectAnswersDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { RecordCheck } from './RecordCheck'

type Check = NonNullable<EffectAnswersDto['check']>

const show = (check: Partial<Check>) =>
  render(
    <RecordCheck
      check={{ remote_pk: '42', found: 'missing', fields: [], keepable: false, ...check }}
      noun="category"
      busy={false}
      answer={() => {}}
    />,
  )

test.each([
  [{ found: 'missing' }, 'InvenTree has no category #42.'],
  [{ found: 'unreadable' }, 'InvenTree didn’t give a readable category #42. Check it again.'],
  [{ found: 'elsewhere' }, 'The category #42 belongs to another record, so it isn’t this one.'],
  [
    { found: 'older' },
    'The category #42 was in InvenTree before this was sent, so it isn’t this one.',
  ],
  [
    { found: 'differs', fields: ['description', 'parent'], keepable: true },
    'The category #42 differs from what was sent in its description and parent.',
  ],
] satisfies [Partial<Check>, string][])('%j says what the check found', (check, text) => {
  show(check)
  expect(screen.getByRole('status')).toHaveTextContent(text)
  expect(screen.queryAllByRole('button', { name: 'Keep #42 as it is' })).toHaveLength(
    check.found === 'differs' ? 1 : 0,
  )
})
