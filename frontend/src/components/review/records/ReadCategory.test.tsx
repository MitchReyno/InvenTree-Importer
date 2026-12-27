import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { CaptureObservationDto } from '@invimport/contracts'
import type { CaptureObserve } from '#/capture/types'
import { BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
import { render } from '#/test/render'
import { ReadCategory } from './ReadCategory'

const category = identityBatch().observations.find((item) => item.id === IDENTITY_IDS.category)!

function show(answer: CaptureObservationDto | null, disabled = false) {
  const observe = vi.fn<CaptureObserve>(async () => answer)
  render(
    <BatchCommandsProvider value={batchCommands({ observe })}>
      <ReadCategory disabled={disabled} />
    </BatchCommandsProvider>,
  )
  return {
    observe,
    id: screen.getByRole('textbox', { name: /InvenTree ID/ }),
    button: screen.getByRole('button', { name: 'Read category' }),
  }
}

describe('ReadCategory', () => {
  it('reads the category with the ID given and names it', async () => {
    const user = userEvent.setup()
    const { observe, id, button } = show(category)
    await user.type(id, ' 81 ')
    await user.click(button)
    expect(observe).toHaveBeenCalledExactlyOnceWith('category', '81')
    expect(await screen.findByText('Read “LEDs”. Choose it under Category.')).toBeVisible()
  })

  it('says when the category could not be read, and keeps the ID', async () => {
    const user = userEvent.setup()
    const { id, button } = show(null)
    await user.type(id, '82')
    await user.click(button)
    expect(await screen.findByText(/could not be read/)).toBeVisible()
    expect(id).toHaveValue('82')
    expect(button).toBeEnabled()
  })

  it('takes only a whole positive ID', async () => {
    const user = userEvent.setup()
    const { id, button } = show(category)
    expect(button).toBeDisabled()
    await user.type(id, '0')
    expect(button).toBeDisabled()
    await user.clear(id)
    await user.type(id, '8a')
    expect(button).toBeDisabled()
  })

  it('is off while the answer is', () => {
    const { id, button } = show(category, true)
    expect(id).toBeDisabled()
    expect(button).toBeDisabled()
  })
})
