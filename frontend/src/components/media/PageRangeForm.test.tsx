import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { PageRange } from '#/media/page-extract'
import { render } from '#/test/render'
import { PageRangeForm } from './PageRangeForm'

function show({ pageCount = 0, saved = true, disabled = false } = {}) {
  const onExtract = vi.fn<(range: PageRange) => Promise<boolean>>(async () => saved)
  const onDirtyChange = vi.fn()
  render(
    <PageRangeForm
      pageCount={pageCount}
      disabled={disabled}
      onExtract={onExtract}
      onDirtyChange={onDirtyChange}
    />,
  )

  return { onExtract, onDirtyChange }
}

const field = (name: string) => screen.getByRole('textbox', { name })

const cut = () => screen.getByRole('button', { name: 'Cut pages' })

test('asks for the pages typed, then clears them once saved', async () => {
  const { onExtract, onDirtyChange } = show()
  expect(cut()).toBeDisabled()

  await userEvent.type(field('First page'), '140')
  await userEvent.type(field('Last page'), '142')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await userEvent.click(cut())

  expect(onExtract.mock.calls).toEqual([[{ first_page: 140, last_page: 142 }]])
  expect(field('First page')).toHaveValue('')
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

test('keeps the pages typed when the request isn’t saved', async () => {
  const { onDirtyChange } = show({ saved: false })

  await userEvent.type(field('First page'), '7')
  await userEvent.click(cut())

  expect(field('First page')).toHaveValue('7')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
})

test('says why a range can’t be cut, and sends nothing', async () => {
  const { onExtract } = show({ pageCount: 12 })

  await userEvent.type(field('First page'), '13')
  await userEvent.click(cut())

  expect(screen.getByRole('alert')).toHaveTextContent('This document has 12 pages.')
  expect(onExtract).not.toHaveBeenCalled()
})

test('waits while media can’t be changed', () => {
  show({ disabled: true })
  expect(field('First page')).toBeDisabled()
})
