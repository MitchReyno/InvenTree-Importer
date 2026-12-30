import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { TargetLink } from './TargetLink'

test('a record links to its page only when InvenTree’s address is known', () => {
  const { rerender } = render(
    <TargetLink base="http://127.0.0.1:4320/" path="web/part/12/">
      Part 12
    </TargetLink>,
  )
  expect(screen.getByRole('link', { name: 'Part 12' })).toHaveAttribute(
    'href',
    'http://127.0.0.1:4320/web/part/12/',
  )
  rerender(
    <TargetLink base={null} path="web/part/12/">
      Part 12
    </TargetLink>,
  )
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByText('Part 12')).toBeVisible()
})
