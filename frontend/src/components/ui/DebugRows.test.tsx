import { screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { DebugRows } from './DebugRows'

test('each row pairs its label with its value, even where labels repeat', () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  render(
    <DebugRows
      rows={[
        { key: 'a', label: 'Lot', value: 'A-1' },
        { key: 'b', label: 'Lot', value: 'B-2' },
        { label: 'Revision', value: 7 },
      ]}
    />,
  )

  const text = (role: 'term' | 'definition') =>
    screen.getAllByRole(role).map((element) => element.textContent)

  expect(text('term')).toEqual(['Lot', 'Lot', 'Revision'])
  expect(text('definition')).toEqual(['A-1', 'B-2', '7'])
  // React complains of rows it can't tell apart.
  expect(errors).not.toHaveBeenCalled()
})
