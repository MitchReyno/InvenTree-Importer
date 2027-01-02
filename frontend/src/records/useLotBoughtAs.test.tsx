import { act, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { LotBoughtAsDto } from '@invimport/contracts'
import { WriteGateContext } from '#/context'
import { createWriteGate } from '#/lifecycle/write-gate'
import { deferred } from '#/test/deferred'
import { LOT_1, partBatch } from '#/test/existing-part'
import { render } from '#/test/render'
import { useLotBoughtAs } from './useLotBoughtAs'

type Read = (batchId: string, lotId: string) => Promise<LotBoughtAsDto>

function Probe({ read, revision = '1' }: { read: Read; revision?: string }) {
  const { boughtAs, closed, failed, ready } = useLotBoughtAs(
    read,
    partBatch.id,
    LOT_1,
    revision,
    true,
  )
  const flags = Object.entries({ closed, failed, ready }).flatMap(([name, on]) => (on ? name : []))
  return <p>{`${boughtAs?.state ?? '-'} ${flags.join(' ')}`.trim()}</p>
}

it('each revision is read anew, over what the last one showed until it lands', async () => {
  const next = deferred<LotBoughtAsDto>()
  const read = vi.fn<Read>().mockResolvedValueOnce({ state: 'not_ordered' })
  read.mockReturnValueOnce(next.promise)
  const { rerender } = render(<Probe read={read} />)
  expect(await screen.findByText('not_ordered ready')).toBeInTheDocument()
  expect(read).toHaveBeenCalledExactlyOnceWith(partBatch.id, LOT_1)
  rerender(<Probe read={read} revision="2" />)
  expect(screen.getByText('not_ordered')).toBeInTheDocument()
  await act(async () => next.resolve({ state: 'unavailable' }))
  expect(await screen.findByText('unavailable failed ready')).toBeInTheDocument()
})

it('reads nothing more once the page must be reloaded', async () => {
  const gate = createWriteGate()
  const read = vi.fn<Read>(async () => ({ state: 'not_ordered' }))

  const at = (revision: string) => (
    <WriteGateContext.Provider value={gate}>
      <Probe read={read} revision={revision} />
    </WriteGateContext.Provider>
  )

  const { rerender } = render(at('1'))
  await screen.findByText('not_ordered ready')
  act(() => gate.latch('update_required'))
  rerender(at('2'))
  expect(screen.getByText('not_ordered closed')).toBeInTheDocument()
  expect(read).toHaveBeenCalledOnce()
})
