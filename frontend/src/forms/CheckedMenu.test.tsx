import { render, screen } from '@testing-library/react'
import Select from 'react-select'
import { expect, test } from 'vitest'
import type { CatalogueCheck } from '#/catalogue/check'
import { CheckedMenu } from './CheckedMenu'

const show = (extra: { check?: CatalogueCheck }) =>
  render(
    <Select
      aria-label="Shelf"
      components={{ Menu: CheckedMenu }}
      options={[{ label: 'Shelf 1', value: '1' }]}
      menuIsOpen
      {...extra}
    />,
  )

test('the open menu says at its foot when its options were last read', () => {
  const { container } = show({ check: { at: Date.now(), standing: 'unavailable' } })
  expect(screen.getByRole('option', { name: 'Shelf 1' })).toBeVisible()
  expect(container).toHaveTextContent(/Shelf 1Last checked at .* Status unavailable$/)
})

test('options not read from InvenTree say nothing of it', () => {
  expect(show({}).container).not.toHaveTextContent('Last checked')
})
