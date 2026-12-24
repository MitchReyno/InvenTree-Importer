import { screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { setDebugMode } from '#/test/debug-mode'
import { render } from '#/test/render'
import { DebugPanel } from './DebugPanel'

afterEach(() => setDebugMode(false))

test('a screen’s facts show only in debug mode, folded under its name', () => {
  const { container } = render(
    <DebugPanel screen="Processing" rows={[{ label: 'Revision', value: '7' }]} />,
  )
  expect(container).toBeEmptyDOMElement()

  setDebugMode(true)
  expect(screen.getByText('Debug · Processing')).toBeVisible()
  expect(container.querySelector('details')).not.toHaveAttribute('open')
  expect(container.querySelector('dd')).toHaveTextContent('7')
})
