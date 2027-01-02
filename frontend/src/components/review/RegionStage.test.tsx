import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { imageSizes } from '@invimport/contracts/media'
import type { CaptureEdit } from '#/capture/types'
import { RegionStage } from './RegionStage'

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      callback: ResizeObserverCallback

      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
      }

      observe() {
        this.callback(
          [{ contentRect: { width: 400 } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        )
      }

      disconnect() {}

      unobserve() {}
    },
  )
})

const page = (number: number) => ({
  page: number,
  preview_id: `p${number}`,
  width: 800,
  height: 600,
  sizes: imageSizes(800, 600),
})

const evidence = (pages: ReturnType<typeof page>[]) =>
  ({ id: 'e', label: 'Front', versions: [{ id: 'v', kind: 'original', pages }] }) as never

const observations = [
  {
    id: 'o',
    status: 'active',
    evidence_version_id: 'v',
    page: 1,
    region: {
      kind: 'pixels',
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      source_width: 800,
      source_height: 600,
    },
    readings: { markings: ['1N4148'], text: null },
  },
] as never

const batch = {
  id: 'b',
  revision: '4',
  evidence_observations: observations,
} as unknown as CaptureSnapshotDto

const stage = (pages: ReturnType<typeof page>[]) => (
  <RegionStage
    batch={batch}
    evidence={evidence(pages)}
    label="Front"
    disabled={false}
    save={async () => true}
  />
)

it('measures the photo once its pages arrive after the editor opened', () => {
  const view = render(stage([]))
  view.rerender(stage([page(1)]))
  const outline = view.container.querySelector<HTMLElement>(
    '[aria-hidden="true"] > span',
  )!.parentElement!
  // 200 source pixels at 400 / 800 scale.
  expect(outline.style.width).toBe('100px')
})

it('a page whose preview failed does not stop another page loading', async () => {
  const user = userEvent.setup()
  render(stage([page(1), page(2)]))
  fireEvent.error(screen.getByRole('img', { name: 'Front, page 1' }))
  expect(screen.queryByRole('img', { name: 'Front, page 1' })).toBeNull()
  await user.selectOptions(screen.getByLabelText('Page'), '2')
  expect(screen.getByRole('img', { name: 'Front, page 2' })).toBeInTheDocument()
  // Going back tries it again.
  await user.selectOptions(screen.getByLabelText('Page'), '1')
  expect(screen.getByRole('img', { name: 'Front, page 1' })).toBeInTheDocument()
})

it('will not send a region that leaves the photo, and saves it once it fits', async () => {
  const user = userEvent.setup()
  const save = vi.fn(async () => true)
  render(
    <RegionStage
      batch={batch}
      evidence={evidence([page(1)])}
      label="Front"
      disabled={false}
      save={save}
    />,
  )
  await user.click(screen.getByRole('button', { name: 'Adjust 1N4148' }))
  const left = screen.getByLabelText('Left')
  await user.clear(left)
  await user.type(left, '700')
  expect(screen.getByText(/must fit inside the photo/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Save region' })).toBeDisabled()
  await user.clear(left)
  await user.type(left, '600')
  await user.click(screen.getByRole('button', { name: 'Save region' }))
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ region: expect.objectContaining({ x: 600, width: 200 }) }),
    '4',
    undefined,
    expect.any(Function),
  )
})

/** The batch with the region as `next` leaves it. */
const batchWith = (next: object) =>
  ({
    evidence_observations: (observations as object[]).map((item) => ({ ...item, ...next })),
  }) as unknown as CaptureSnapshotDto

it.each([
  {
    name: 'an adjusted region is sent again only while it is where it was',
    open: 'Adjust 1N4148',
    moved: { problem: expect.stringMatching(/^The region changed since you began editing/) },
    gone: { problem: expect.stringMatching(/no longer in the batch/) },
  },
  { name: 'an added region is sent again whatever changed', open: 'Add a region' },
])('$name', async ({ open, moved, gone }) => {
  const user = userEvent.setup()
  const save = vi.fn<CaptureEdit>(async () => false)
  render(
    <RegionStage
      batch={batch}
      evidence={evidence([page(1)])}
      label="Front"
      disabled={false}
      save={save}
    />,
  )
  await user.click(screen.getByRole('button', { name: open }))
  await user.click(screen.getByRole('button', { name: 'Save region' }))
  const [change, , , replan] = save.mock.calls[0]
  const { region } = (observations as { region: object }[])[0]

  expect(replan?.(batchWith({ readings: { markings: ['1N4007'] } }))).toEqual({ change })
  expect(replan?.({ ...batchWith({}), evidence_observations: [] })).toEqual(gone ?? { change })
  expect(replan?.(batchWith({ region: { ...region, x: 300 } }))).toEqual(moved ?? { change })
})

function renderDirty(save = vi.fn(async () => true as boolean)) {
  const onDirtyChange = vi.fn()
  const view = render(
    <RegionStage
      batch={batch}
      evidence={evidence([page(1)])}
      label="Front"
      disabled={false}
      save={save}
      onDirtyChange={onDirtyChange}
    />,
  )
  return { ...view, onDirtyChange }
}

it('adjusting a region reports unsaved work until it is saved, discarded or closed', async () => {
  const user = userEvent.setup()
  const { onDirtyChange, unmount } = renderDirty()
  await user.click(screen.getByRole('button', { name: 'Adjust 1N4148' }))
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Discard' }))
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  await user.click(screen.getByRole('button', { name: 'Adjust 1N4148' }))
  await user.click(screen.getByRole('button', { name: 'Save region' }))
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  await user.click(screen.getByRole('button', { name: 'Adjust 1N4148' }))
  unmount()
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

it('a refused region save keeps the draft and the guard', async () => {
  const user = userEvent.setup()
  const { onDirtyChange } = renderDirty(vi.fn(async () => false))
  await user.click(screen.getByRole('button', { name: 'Adjust 1N4148' }))
  await user.click(screen.getByRole('button', { name: 'Save region' }))
  expect(screen.getByRole('button', { name: 'Save region' })).toBeVisible()
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
})

it('caps a tall page by height, centred over its blurred copy, outlines on the page', () => {
  const tall = { ...page(1), width: 600, height: 1600 }
  render(stage([tall]))
  const photo = screen.getByRole('img', { name: 'Front, page 1' })
  const surface = photo.parentElement!
  // The surface keeps the page's shape, so outlines keep their scale; its width follows the cap.
  expect(surface.style.getPropertyValue('--page-ratio')).toBe(String(600 / 1600))
  expect(surface.querySelector('[aria-hidden="true"] > span')).toHaveTextContent('1')
  expect(document.querySelector('[data-photo-backdrop]')).toHaveAttribute(
    'src',
    photo.getAttribute('src'),
  )
})
