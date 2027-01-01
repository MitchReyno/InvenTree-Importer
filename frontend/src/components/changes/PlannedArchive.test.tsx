import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { ManualEvidenceArchiveDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { PlannedArchive } from './PlannedArchive'

function setup(facts: Partial<ManualEvidenceArchiveDto> = {}, disabled = false) {
  const onAttaches = vi.fn()
  const archive = {
    chosen: true,
    held_already: false,
    byte_size: '8808038',
    file_count: '2',
    left_out: [{ name: '002 invoice.pdf', byte_size: '6291456' }],
    ...facts,
  }
  render(<PlannedArchive archive={archive} disabled={disabled} onAttaches={onAttaches} />)
  const box = screen.getByRole('checkbox', {
    name: 'Attach the batch’s photos and documents to the order',
  })
  return { onAttaches, box }
}

test('a zip to be attached says what it holds and leaves out, and can be left off', async () => {
  const { onAttaches, box } = setup()
  expect(box).toBeChecked()
  expect(screen.getByText(/^They go in one zip of 2 photos and documents, 8\.4 MiB/)).toBeVisible()
  expect(screen.getByText(/^Left out to fit .* · 1$/)).toBeVisible()
  await userEvent.click(box)
  expect(onAttaches).toHaveBeenCalledWith(false)
})

test('one left off names no files and can be put back', async () => {
  const { onAttaches, box } = setup({ chosen: false })
  expect(box).not.toBeChecked()
  expect(screen.queryByText(/^Left out/)).toBeNull()
  await userEvent.click(box)
  expect(onAttaches).toHaveBeenCalledWith(true)
})

test('it can’t be changed while another preparation is on its way', async () => {
  const { onAttaches, box } = setup({}, true)
  await userEvent.click(box)
  expect(onAttaches).not.toHaveBeenCalled()
})
