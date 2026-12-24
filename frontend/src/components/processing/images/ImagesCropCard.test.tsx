import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { imagesCropImage } from '#/media/types'
import { imageCrop } from '#/test/images-proposal'
import { mediaId } from '#/test/media-evidence'
import { render } from '#/test/render'
import { ImagesCropCard } from './ImagesCropCard'

type Props = Parameters<typeof ImagesCropCard>[0]

const part = (checked = false) => ({
  kind: 'part' as const,
  name: 'lot-part',
  checked,
  onChoose: vi.fn(),
})

const stock = (checked = false) => ({ kind: 'stock' as const, checked, onToggle: vi.fn() })

function show(props: Partial<Props> = {}) {
  const onPictureLoaded = vi.fn()
  render(
    <ImagesCropCard
      batchId={mediaId(1)}
      proposalId={mediaId(20)}
      crop={imageCrop(2)}
      placement={null}
      control={{ kind: 'none' }}
      onPictureLoaded={onPictureLoaded}
      disabled={false}
      {...props}
    />,
  )

  return onPictureLoaded
}

const card = () => screen.getByRole('article')

const words = (name: string) =>
  [...screen.getByRole('list', { name }).children].map((item) => item.textContent)

test('a crop says what it is, where it was cut from and that it is unadjusted', () => {
  const onPictureLoaded = show()
  expect(card()).toHaveAccessibleName('Crop 2: Stock image')
  expect(card()).toHaveTextContent('From Bench bag · region 10, 20, 1400 × 700')
  expect(words('Adjustments')).toEqual(['no adjustments'])
  expect(screen.queryByRole('list', { name: 'Flags' })).toBeNull()

  // A choice may only be confirmed once its picture has been seen.
  expect(onPictureLoaded).not.toHaveBeenCalled()
  fireEvent.load(screen.getByRole('img', { name: 'Crop 2, stock image, from Bench bag' }))
  expect(onPictureLoaded).toHaveBeenCalledExactlyOnceWith(
    imagesCropImage(mediaId(1), mediaId(20), 2, 'view'),
  )
})

test('its adjustments and flags are listed', () => {
  show({
    crop: imageCrop(
      2,
      { flags: ['Leads cut off'] },
      { quarter_turns: 1 },
      { white_balance: true, gamma_thousandths: 1200 },
    ),
  })
  expect(words('Adjustments')).toEqual(['¼ turn', 'white balance', 'gamma 1.20'])
  expect(words('Flags')).toEqual([expect.stringContaining('Leads cut off')])
})

test('a Part image crop is chosen with a radio', async () => {
  const control = part()
  show({ crop: imageCrop(1, { role: 'part_image' }), control })
  await userEvent.click(screen.getByRole('radio', { name: 'Use crop 1 as the Part image' }))
  expect(control.onChoose).toHaveBeenCalledOnce()
})

test.each([true, false])('a stock crop is ticked or unticked (%s)', async (checked) => {
  const control = stock(checked)
  show({ control })
  await userEvent.click(screen.getByRole('checkbox', { name: 'Attach crop 2 to the stock' }))
  expect(control.onToggle.mock.calls).toEqual([[!checked]])
  expect(card()).not.toHaveTextContent('Extras')
})

test('an extra has nothing to choose', () => {
  show({ crop: imageCrop(3, { role: 'extra' }) })
  expect(card()).toHaveTextContent('Extras aren’t attached')
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByRole('radio')).toBeNull()
})

test.each([
  ['preparing', 'It can be chosen once it’s rendered.'],
  ['failed', 'It can’t be chosen: the app couldn’t render it.'],
  ['removed', 'It can’t be chosen: its photo was removed from Capture.'],
] as const)('a crop that is %s can’t be chosen, and says why', (state, why) => {
  show({ crop: imageCrop(2, { state }), control: stock() })
  const box = screen.getByRole('checkbox')
  expect(box).toBeDisabled()
  expect(box).toHaveAccessibleDescription(why)
})

test('but one already chosen can be let go', () => {
  show({ crop: imageCrop(2, { state: 'removed' }), control: stock(true) })
  expect(screen.getByRole('checkbox')).toBeEnabled()
})

test('except while everything is locked', () => {
  show({ control: stock(true), disabled: true })
  expect(screen.getByRole('checkbox')).toBeDisabled()
})

test.each<[Props['placement'], string]>([
  [{ kind: 'part', state: 'ready' }, 'Confirmed as the Part image · ready'],
  [{ kind: 'stock', position: 2, state: 'preparing' }, 'Confirmed as stock image 2 · preparing'],
])('a confirmed crop says where it is (%#)', (placement, said) => {
  show({ placement })
  expect(screen.getByText(said)).toBeVisible()
  expect(screen.queryByText(/^Will be/)).toBeNull()
})

test('one about to be confirmed says where it will go', () => {
  show({ willBeStock: 3 })
  expect(screen.getByText('Will be stock image 3')).toBeVisible()
  expect(screen.queryByText(/^Confirmed as/)).toBeNull()
})
