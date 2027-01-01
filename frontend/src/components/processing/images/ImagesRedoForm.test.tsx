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
    onDiscard: vi.fn(),
    onDiscardDraft: vi.fn(),
    onClose: vi.fn(),
  }
  render(
    <ImagesRedoForm
      draft={draft}
      pending={false}
      busy={false}
      failure={null}
      sent={false}
      {...calls}
      {...props}
    />,
  )

  return calls
}

const crop = () => screen.getByRole('combobox', { name: 'Crop' })

const change = () => screen.getByRole('textbox', { name: 'What to change (optional)' })

const button = (name: string) => screen.queryByRole('button', { name })

test('the crop and what to change are drafted, then sent', async () => {
  const { onDraftChange, onSend } = show()
  expect(screen.queryByText(/written for the earlier proposal/)).toBeNull()
  expect(screen.getByRole('status', { name: 'Redo request' })).toBeEmptyDOMElement()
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

test('a request of unknown outcome is locked until it is retried or discarded', async () => {
  const { onSend, onDiscard } = show({ pending: true, failure: { kind: 'uncertain', code: null } })
  expect(screen.getByRole('alert')).toHaveTextContent('so Images gets it once')
  expect(crop()).toBeDisabled()
  expect(change()).toBeDisabled()
  expect(button('Discard draft')).toBeNull()
  await userEvent.click(button('Retry')!)
  await userEvent.click(button('Discard request')!)
  expect([onSend.mock.calls.length, onDiscard.mock.calls.length]).toEqual([1, 1])
})

test('while it is being sent, it can’t be discarded', () => {
  show({ pending: true, busy: true })
  expect(button('Discard request')).toBeNull()
  expect(crop()).toBeDisabled()
})

test('a refusal points to the session, and the draft can be sent again', async () => {
  const { onSend } = show({ failure: { kind: 'rejected', code: null } })
  expect(screen.getByRole('alert')).toHaveTextContent('the session didn’t accept it')
  await userEvent.click(button('Send to Images')!)
  expect(onSend).toHaveBeenCalledOnce()
})

test.each(['sign_in_required', 'setup_required', 'no_access'])(
  'a redo refused with %s says why, and doesn’t blame the session',
  async (code) => {
    const { onSend } = show({ failure: { kind: 'rejected', code } })
    expect(screen.getByRole('alert')).toHaveTextContent('Your input is kept')
    expect(screen.getByRole('alert')).not.toHaveTextContent('the session didn’t accept it')
    await userEvent.click(button('Send to Images')!)
    expect(onSend).toHaveBeenCalledOnce()
  },
)

test('a retry refused for access says the first request is still unconfirmed', () => {
  show({ pending: true, failure: { kind: 'rejected', code: 'sign_in_required' } })
  expect(screen.getByRole('alert')).toHaveTextContent('This request is still unconfirmed')
  expect(screen.getByRole('alert')).not.toHaveTextContent('wasn’t saved')
})

test('once the page has to be reloaded, nothing can be sent', () => {
  show({ failure: { kind: 'boundary', code: 'history_changed' } })
  expect(screen.getByRole('alert')).not.toHaveTextContent('the session didn’t accept it')
  expect(button('Send to Images')).toBeDisabled()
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

test('a sent request says where the reply will be', () => {
  show({ sent: true })
  expect(screen.getByRole('status', { name: 'Redo request' })).toHaveTextContent('Sent to Images.')
})
