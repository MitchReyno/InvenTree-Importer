import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { EvidenceDragContext } from './EvidenceDragContext'
import { EvidenceDragHandle } from './EvidenceDragHandle'

test.each([false, true])('the tile holds its handle, disabled: %s', (disabled) => {
  render(
    <EvidenceDragContext disabled={false} onMove={async () => 'saved'}>
      <EvidenceDragHandle evidenceId="e" label="reel.jpg" disabled={disabled} ratio={1.5}>
        {(handle) => <div data-testid="tile">{handle}</div>}
      </EvidenceDragHandle>
    </EvidenceDragContext>,
  )
  const tile = screen.getByTestId('tile')
  const handle = screen.getByRole('button', { name: 'Drag reel.jpg' })

  expect(tile).toContainElement(handle)
  expect(handle).toHaveAccessibleDescription(/press Space or Enter on the handle/)
  expect((handle as HTMLButtonElement).disabled).toBe(disabled)
  expect(tile.parentElement!.style.getPropertyValue('--tile-ratio')).toBe('1.5')
})
