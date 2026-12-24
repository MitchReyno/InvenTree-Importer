import { act, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { ExistingPartHoldingsDto } from '@invimport/contracts'
import { WriteGateContext } from '#/context'
import { createWriteGate } from '#/lifecycle/write-gate'
import { PART, holdings } from '#/test/existing-part'
import { batch } from '#/test/records-stage'
import { render } from '#/test/render'
import { useExistingPart } from './useExistingPart'

type Read = (batchId: string, partPk: string) => Promise<ExistingPartHoldingsDto>

function Probe({ readPart, wanted = true }: { readPart?: Read; wanted?: boolean }) {
  const { holdings: held, state, ready } = useExistingPart(readPart, batch.id, PART.pk, wanted)
  return <p>{`${state} ${ready} ${held?.part_pk ?? '-'}`}</p>
}

it('reads the Part once wanted, and is ready on its own read', async () => {
  const readPart = vi.fn<Read>(async () => holdings())
  const { rerender } = render(<Probe readPart={readPart} wanted={false} />)
  expect(screen.getByText('off false -')).toBeInTheDocument()
  expect(readPart).not.toHaveBeenCalled()
  rerender(<Probe readPart={readPart} />)
  expect(screen.getByText('reading false -')).toBeInTheDocument()
  expect(await screen.findByText('read true 144')).toBeInTheDocument()
  expect(readPart).toHaveBeenCalledExactlyOnceWith(batch.id, '144')
})

it('is off without a client that can read a Part', () => {
  render(<Probe />)
  expect(screen.getByText('off false -')).toBeInTheDocument()
})

it('reads nothing more once the page must be reloaded', async () => {
  const gate = createWriteGate()
  const readPart = vi.fn<Read>(async () => holdings())
  render(
    <WriteGateContext.Provider value={gate}>
      <Probe readPart={readPart} />
    </WriteGateContext.Provider>,
  )
  await screen.findByText('read true 144')
  act(() => gate.latch('update_required'))
  expect(screen.getByText('closed false 144')).toBeInTheDocument()
})
