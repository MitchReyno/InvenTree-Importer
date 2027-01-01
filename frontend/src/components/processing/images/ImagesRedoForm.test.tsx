import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { imageCrop, imagesProposal } from '#/test/images-proposal'
import { render } from '#/test/render'
import { ImagesRedoForm, type RedoDraft } from './ImagesRedoForm'

type Props = Parameters<typeof ImagesRedoForm>[0]

const draft: RedoDraft = {
  target: imagesProposal([imageCrop(1, { role: 'part_image' }), imageCrop(2)]),
  cropIndex: '1',
  change: 'Keep the leads',
  edited: true,
}

function show(props: Partial<Props> = {}) {
  const calls = {
    onDraftChange: vi.fn(),
    onSend: vi.fn(),
    onDiscardDraft: vi.fn(),
    onClose: vi.fn(),
  }
  render(
    <ImagesRedoForm draft={draft} pending={false} busy={false} problem="" {...calls} {...props} />,
  )

  return calls
}

const crop = () => screen.getByRole('combobox', { name: 'Crop' })

const change = () => screen.getByRole('textbox', { name: 'What to change (optional)' })

const button = (name: string) => screen.queryByRole('button', { name })

test('the crop and what to change are drafted, then sent', async () => {
  const { onDraftChange, onSend } = show()
  expect(screen.queryByText(/written for the earlier proposal/)).toBeNull()
  expect(
    within(crop())
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual([
    'Crop 1 · Part image · From Bench bag · region 10, 20, 1400 × 700',
    'Crop 2 · Stock image · From Bench bag · region 10, 20, 1400 × 700',
  ])
  await userEvent.selectOptions(crop(), '2')
  expect(onDraftChange).toHaveBeenLastCalledWith({ ...draft, cropIndex: '2' })
  await userEvent.type(change(), '!')
  expect(onDraftChange).toHaveBeenLastCalledWith({ ...draft, change: 'Keep the leads!' })
  await userEvent.click(button('Send to Images')!)
  expect(onSend).toHaveBeenCalledOnce()
})

test('only an edited draft can be discarded, and closing isn’t discarding', async () => {
  const { onClose, onDiscardDraft } = show()
  await userEvent.click(button('Close')!)
  expect(onDiscardDraft).not.toHaveBeenCalled()
  await userEvent.click(button('Discard draft')!)
  expect([onClose.mock.calls.length, onDiscardDraft.mock.calls.length]).toEqual([1, 1])
})

test('an untouched one has nothing to discard', () => {
  show({ draft: { ...draft, edited: false } })
  expect(button('Discard draft')).toBeNull()
})

test.each([
  ['closedReason', 'This batch is archived.'],
  ['waitReason', 'Updating…'],
] as const)('sending waits, with its reason, for a %s', async (prop, reason) => {
  const { onSend } = show({ [prop]: reason })
  const send = button('Send to Images')!
  expect(send).toHaveAccessibleDescription(reason)
  await userEvent.click(send)
  expect(onSend).not.toHaveBeenCalled()
})

test('a draft for an earlier proposal can move to the newer one', async () => {
  const onRetarget = vi.fn()
  show({ onRetarget })
  expect(screen.getByText(/written for the earlier proposal/)).toBeVisible()
  await userEvent.click(button('Use the newer proposal')!)
  expect(onRetarget).toHaveBeenCalledOnce()
})

test('but not once it is on its way', () => {
  show({ onRetarget: vi.fn(), pending: true })
  expect(button('Use the newer proposal')).toBeNull()
})

test('a sent request locks the form until it is resolved', () => {
  show({ pending: true })
  expect(crop()).toBeDisabled()
  expect(change()).toBeDisabled()
  expect(button('Send to Images')).toBeDisabled()
  expect(button('Discard draft')).toBeNull()
})

test('a refusal says why, and the draft can be sent again', async () => {
  const { onSend } = show({ problem: 'It wasn’t sent: this batch is archived.' })
  expect(screen.getByRole('alert')).toHaveTextContent('this batch is archived')
  await userEvent.click(button('Send to Images')!)
  expect(onSend).toHaveBeenCalledOnce()
})
