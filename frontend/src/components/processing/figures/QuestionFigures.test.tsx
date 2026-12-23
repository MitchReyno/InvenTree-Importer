import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import type { MediaSnapshotDto, ProcessingQuestionFigureDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { F, figure, wornSuffixFigures } from '#/test/question-figures'
import { Q } from '#/test/answered-questions'
import { questionFigureImage } from '#/media/types'
import { figureAspect } from '#/processing/question-figures'
import { batchHref } from '#/navigation/batch-route'
import type { MediaClient } from '#/media/types'
import { latestLibrary, libraries, settleLibrary } from '#/test/pan-zoom-library'
import { QuestionFigures } from './QuestionFigures'

vi.mock('react-zoom-pan-pinch', () => import('#/test/pan-zoom-library'))

beforeEach(() => {
  libraries.length = 0
})

const captureHref = batchHref(F.batch, { tab: 'capture' })
const questionId = Q.question(7)

function show(figures: ProcessingQuestionFigureDto[], clients = {}) {
  render(
    <QuestionFigures
      figures={figures}
      batchId={F.batch}
      src={(index, size) => questionFigureImage(F.batch, Q.job, questionId, index + 1, size)}
      questionTitle="Which ATmega328P variant is this?"
      lot="Lot 7"
      captureHref={captureHref}
    />,
    { clients },
  )
}

const image = (index: number, size: 'view' | 'thumb' = 'view') =>
  questionFigureImage(F.batch, Q.job, questionId, index, size)

function marksIn(element: HTMLElement) {
  return element.querySelector('svg[data-figure-marks]')
}

test('one picture fills the card with its caption, source line and marks over it', () => {
  show([wornSuffixFigures()[0]])

  const open = screen.getByRole('button', { name: 'Open picture 1 of 1: The worn suffix, boxed' })
  const picture = open.querySelector('img')
  // Marks are an overlay: the image is the route's plain view, never a marked render.
  expect(picture).toHaveAttribute('src', image(1))
  const marks = marksIn(open)
  expect(marks).not.toBeNull()
  expect(marks!.querySelector('rect')).not.toBeNull()
  const labels = Array.from(marks!.querySelectorAll('text'), (text) => text.textContent)
  expect(labels).toEqual(['the suffix in doubt', 'Worn: B or nothing?'])
  const caption = screen.getByText('The worn suffix, boxed').closest('figcaption')
  expect(caption).toHaveTextContent('IMG_3020 · cropped, turned upright, ×3.4')
  expect(screen.queryByRole('group', { name: 'Pictures' })).not.toBeInTheDocument()
})

test('every labelled mark shows its label, as the agent’s preview draws it', () => {
  show([
    figure(1, {
      marks: [
        {
          kind: 'arrow',
          geometry: { from: { x: 1000, y: 1000 }, to: { x: 5000, y: 5000 } },
          label: 'pin 1',
        },
        { kind: 'circle', geometry: { x: 2000, y: 2000, width: 1000, height: 1000 }, label: 'dot' },
        {
          kind: 'ellipse',
          geometry: { x: 6000, y: 2000, width: 2000, height: 1000 },
          label: 'logo',
        },
        {
          kind: 'highlight',
          geometry: { x: 500, y: 7000, width: 9000, height: 1000 },
          label: 'code',
        },
        { kind: 'box', geometry: { x: 7000, y: 8000, width: 2000, height: 2000 } },
      ],
    }),
  ])

  const marks = marksIn(screen.getByRole('button', { name: /^Open picture 1 of 1/ }))
  const labels = Array.from(marks!.querySelectorAll('text'), (text) => text.textContent)
  expect(labels).toEqual(['pin 1', 'dot', 'logo', 'code'])
})

test('a label wider than a narrow picture takes a smaller size so all of it shows', () => {
  show([
    figure(1, {
      view: {
        region: { x: 1840, y: 1210, width: 100, height: 600 },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
      marks: [
        { kind: 'label', at: { x: 5000, y: 2000 }, label: 'Short' },
        { kind: 'label', at: { x: 5000, y: 8000 }, label: 'W'.repeat(40) },
      ],
    }),
  ])

  const marks = marksIn(screen.getByRole('button', { name: /^Open picture 1 of 1/ }))!
  const viewWidth = Number(marks.getAttribute('viewBox')!.split(' ')[2])
  const [short, long] = Array.from(marks.querySelectorAll('text'))
  expect(Number(long.getAttribute('font-size'))).toBeLessThan(
    Number(short.getAttribute('font-size')),
  )
  // Wide glyphs can't push the text past its pill: its length is held to the pill's inside.
  for (const text of [short, long]) {
    const pill = text.previousElementSibling!
    expect(text).toHaveAttribute('lengthAdjust', 'spacingAndGlyphs')
    expect(Number(text.getAttribute('textLength'))).toBeLessThan(Number(pill.getAttribute('width')))
  }
  for (const pill of Array.from(marks.querySelectorAll('rect.pill'))) {
    const x = Number(pill.getAttribute('x'))
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x + Number(pill.getAttribute('width'))).toBeLessThanOrEqual(viewWidth)
  }
})

test('a label in a wide, short picture fits its height', () => {
  show([
    figure(1, {
      view: {
        region: { x: 0, y: 1000, width: 3000, height: 40 },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
      marks: [{ kind: 'label', at: { x: 5000, y: 5000 }, label: 'Date code' }],
    }),
  ])

  const marks = marksIn(screen.getByRole('button', { name: /^Open picture 1 of 1/ }))!
  const viewHeight = Number(marks.getAttribute('viewBox')!.split(' ')[3])
  const pill = marks.querySelector('rect.pill')!
  const y = Number(pill.getAttribute('y'))
  expect(y).toBeGreaterThanOrEqual(0)
  expect(y + Number(pill.getAttribute('height'))).toBeLessThanOrEqual(viewHeight)
  expect(Number(marks.querySelector('text')!.getAttribute('textLength'))).toBeGreaterThan(0)
})

test('two pictures sit side by side, badged A and B', () => {
  show([
    figure(2, { caption: 'Packet A: date code 2341' }),
    figure(5, { caption: 'Packet B: date code 2407' }),
  ])

  const first = screen.getByRole('button', {
    name: 'Open picture 1 of 2: Packet A: date code 2341',
  })
  const second = screen.getByRole('button', {
    name: 'Open picture 2 of 2: Packet B: date code 2407',
  })
  expect(first).toHaveTextContent('A')
  expect(second).toHaveTextContent('B')
  expect(first.querySelector('img')).toHaveAttribute('src', image(1))
  expect(second.querySelector('img')).toHaveAttribute('src', image(2))
  expect(screen.getByRole('group', { name: '2 pictures for this question' })).toHaveAttribute(
    'data-layout',
    'pair',
  )
})

test('three to five show one large with a thumbnail strip the arrow keys move along', async () => {
  show(wornSuffixFigures())

  const gallery = screen.getByRole('group', { name: '4 pictures for this question' })
  expect(gallery).toHaveAttribute('data-layout', 'strip')
  expect(screen.getAllByRole('button', { name: /^Open picture/ })).toHaveLength(1)
  expect(screen.getByRole('button', { name: /^Open picture 1 of 4/ })).toHaveTextContent('1 / 4')
  const strip = screen.getByRole('group', { name: 'Pictures' })
  const thumbs = within(strip).getAllByRole('button')
  expect(thumbs).toHaveLength(4)
  expect(thumbs[0]).toHaveAttribute('aria-current', 'true')
  expect(thumbs[1].querySelector('img')).toHaveAttribute('src', image(2, 'thumb'))

  thumbs[0].focus()
  await userEvent.keyboard('{ArrowRight}')
  expect(thumbs[1]).toHaveAttribute('aria-current', 'true')
  expect(thumbs[0]).not.toHaveAttribute('aria-current')
  expect(thumbs[1]).toHaveFocus()
  expect(
    screen.getByRole('button', { name: 'Open picture 2 of 4: The slip, line 3' }),
  ).toBeVisible()

  await userEvent.keyboard('{ArrowRight}')
  // A document page carries its page badge.
  expect(screen.getByRole('button', { name: /^Open picture 3 of 4/ })).toHaveTextContent('p. 12')
  await userEvent.keyboard('{ArrowLeft}')
  expect(thumbs[1]).toHaveAttribute('aria-current', 'true')

  await userEvent.click(thumbs[3])
  expect(screen.getByRole('button', { name: /^Open picture 4 of 4/ })).toBeVisible()
  expect(screen.getByText('The whole board').closest('figcaption')).toHaveTextContent(
    'IMG_3023 · the whole page',
  )
})

test('a removed, preparing or failed picture says so while the others show', () => {
  show([figure(1, { caption: 'Ready' }), figure(2, { caption: 'Removed', state: 'removed' })])

  const removed = screen.getByRole('button', { name: 'Open picture 2 of 2: Removed' })
  expect(removed).toHaveTextContent('Photo removed')
  expect(removed).toHaveAccessibleDescription('Photo removed')
  expect(removed.querySelector('img')).toBeNull()
  expect(
    screen.getByRole('button', { name: 'Open picture 1 of 2: Ready' }).querySelector('img'),
  ).not.toBeNull()
})

test('a picture still being made, or one that couldn’t be made, shows in its place', () => {
  show([
    figure(1, { caption: 'Preparing', state: 'preparing' }),
    figure(2, { caption: 'Failed', state: 'failed' }),
  ])

  expect(screen.getByRole('button', { name: /Preparing$/ })).toHaveTextContent('Preparing picture…')
  expect(screen.getByRole('button', { name: /Failed$/ })).toHaveTextContent(
    'Picture couldn’t be made',
  )
  expect(document.querySelectorAll('img')).toHaveLength(0)
})

test('a picture that fails to load is tried again, and says so only after its retries', () => {
  vi.useFakeTimers()
  try {
    show([figure(1, { caption: 'Flaky' })])
    const open = screen.getByRole('button', { name: 'Open picture 1 of 1: Flaky' })

    const picture = () => open.querySelector('img')

    const element = picture()

    fireEvent.error(picture()!)
    act(() => {
      vi.advanceTimersByTime(2_000)
    })
    expect(picture()).toHaveAttribute('src', `${image(1)}?retry=1`)

    for (const [retry, wait] of [
      [2, 4_000],
      [3, 6_000],
    ]) {
      fireEvent.error(picture()!)
      act(() => {
        vi.advanceTimersByTime(wait)
      })
      expect(picture()).toHaveAttribute('src', `${image(1)}?retry=${retry}`)
    }
    fireEvent.error(picture()!)
    expect(picture()).not.toBeVisible()
    expect(open).toHaveAccessibleDescription('Picture couldn’t be loaded')

    // It keeps being asked for, slowly, and shows once the route serves it.
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(picture()).toHaveAttribute('src', `${image(1)}?retry=4`)
    fireEvent.load(picture()!)
    // The image that loaded is the one shown, never replaced by another that loads again.
    expect(picture()).toBe(element)
    expect(picture()).toBeVisible()
    expect(open).not.toHaveAccessibleDescription('Picture couldn’t be loaded')
  } finally {
    vi.useRealTimers()
  }
})

async function openDialog() {
  show(wornSuffixFigures())
  await userEvent.click(screen.getByRole('button', { name: /^Open picture 1 of 4/ }))
  return screen.getByRole('dialog', { name: 'The worn suffix, boxed' })
}

test('the larger view names the picture and the question, why it is shown and its marks', async () => {
  const dialog = await openDialog()

  expect(dialog).toHaveTextContent('Picture 1 of 4 · Which ATmega328P variant is this?')
  const about = within(dialog).getByRole('complementary', { name: 'About this picture' })
  expect(about).toHaveTextContent('Why the agent shows this')
  expect(about).toHaveTextContent('the box covers the B that tells the variants apart')
  const marks = within(about).getByRole('list', { name: 'Marks' })
  expect(
    within(marks)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['Box: the suffix in doubt', 'Label: “Worn: B or nothing?”'])
  expect(about).toHaveTextContent('Region 1840, 1210, 300 × 160 · ×3.4 · turned 90°')
  expect(about).toHaveTextContent('Lot 7')
  const photo = batchHref(F.batch, { tab: 'capture', photoId: F.evidence(20) })
  expect(within(about).getByRole('link', { name: 'IMG_3020' })).toHaveAttribute('href', photo)
  expect(within(dialog).getByRole('link', { name: 'Open in Capture' })).toHaveAttribute(
    'href',
    photo,
  )
  expect(within(dialog).getByRole('link', { name: 'Add a photo' })).toHaveAttribute(
    'href',
    captureHref,
  )
})

test('a stage that loses its box and gets it back shows Fit', async () => {
  const size = { width: 600, height: 400 }
  const restore = stubStage(size)
  const resized: (() => void)[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized.push(callback)
      }

      observe() {}

      disconnect() {}
    },
  )

  const resize = (width: number, height: number) => {
    Object.assign(size, { width, height })
    act(() => resized.forEach((callback) => callback()))
  }

  try {
    const dialog = await openDialog()
    const zoom = within(dialog).getByRole('group', { name: 'Zoom' })
    await userEvent.click(within(zoom).getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(within(zoom).getByText('150%')).toBeInTheDocument()
    resize(0, 0)
    resize(600, 400)
    await settleLibrary()
    expect(within(zoom).getByText('100%')).toBeInTheDocument()
    expect(within(zoom).getByRole('button', { name: 'Zoom out' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  } finally {
    vi.unstubAllGlobals()
    restore()
  }
})

test('zooms in and out from Fit, and Fit returns to the whole view', async () => {
  const restore = stubStage()
  try {
    const dialog = await openDialog()
    const zoom = within(dialog).getByRole('group', { name: 'Zoom' })
    const level = within(zoom).getByText('100%')

    expect(within(zoom).getByRole('button', { name: 'Zoom out' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await userEvent.click(within(zoom).getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(level).toHaveTextContent('150%')
    await userEvent.click(within(zoom).getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(level).toHaveTextContent('200%')
    await userEvent.click(within(zoom).getByRole('button', { name: 'Zoom out' }))
    await settleLibrary()
    expect(level).toHaveTextContent('150%')
    expect(within(dialog).getByText('Zoom 150%')).toBeInTheDocument()
    await userEvent.click(within(zoom).getByRole('button', { name: 'Fit to the window' }))
    await settleLibrary(250)
    expect(level).toHaveTextContent('100%')
  } finally {
    restore()
  }
})

test('Whole photo keeps the zoom, the marks setting and focus, both ways', async () => {
  const restore = stubStage()
  try {
    const dialog = await openDialog()
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Show the agent’s marks' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    const library = latestLibrary()
    const whole = within(dialog).getByRole('button', { name: 'Show the whole original photo' })
    for (const pressed of ['true', 'false']) {
      await userEvent.click(whole)
      expect(whole).toHaveAttribute('aria-pressed', pressed)
      expect(whole).toHaveFocus()
      expect(latestLibrary()).toBe(library)
      expect(within(dialog).getByRole('group', { name: 'Zoom' })).toHaveTextContent('150%')
      expect(
        within(dialog).getByRole('switch', { name: 'Show the agent’s marks' }),
      ).not.toBeChecked()
    }
  } finally {
    restore()
  }
})

test('Whole photo shows the page preview with the region outlined', async () => {
  const snapshot = {
    batch_id: F.batch,
    revision: '1',
    attachments: [],
    groups: [],
    derivations: [],
    evidence: [
      {
        id: F.evidence(20),
        label: 'IMG_3020',
        group_id: null,
        linked_subject_ids: [],
        versions: [
          {
            id: F.version(20),
            evidence_id: F.evidence(20),
            kind: 'original',
            digest: 'a'.repeat(64),
            byte_size: '10',
            media_type: 'image/jpeg',
            state: 'ready',
            decoder_build: 'fixture',
            recipe: null,
            pages: [{ page: 1, width: 4000, height: 3000, preview_id: 'page-preview' }],
          },
        ],
      },
    ],
  } satisfies MediaSnapshotDto
  const media: MediaClient = {
    snapshot: vi.fn(async () => snapshot),
    removalImpact: vi.fn(),
    edit: vi.fn(),
    upload: vi.fn(),
  }
  show(wornSuffixFigures(), { media })
  await userEvent.click(screen.getByRole('button', { name: /^Open picture 1 of 4/ }))
  const dialog = screen.getByRole('dialog', { name: 'The worn suffix, boxed' })

  const whole = within(dialog).getByRole('button', { name: 'Show the whole original photo' })
  expect(whole).toHaveAttribute('aria-pressed', 'false')
  await userEvent.click(whole)
  expect(whole).toHaveAttribute('aria-pressed', 'true')
  const stage = within(dialog).getByRole('img', {
    name: 'IMG_3020 with the picture’s region outlined',
  })
  expect(stage.querySelector('[data-region-outline]')).not.toBeNull()
  await act(async () => {
    await Promise.resolve()
  })
  expect(await within(dialog).findByTestId('whole-page')).toHaveAttribute(
    'src',
    expect.stringContaining('/media/previews/page-preview'),
  )
  await userEvent.click(whole)
  expect(within(dialog).queryByTestId('whole-page')).not.toBeInTheDocument()
})

test('Whole photo outlines the region on a page-shaped box when the page preview isn’t readable', async () => {
  const dialog = await openDialog()

  await userEvent.click(
    within(dialog).getByRole('button', { name: 'Show the whole original photo' }),
  )
  const stage = within(dialog).getByRole('img', {
    name: 'IMG_3020 with the picture’s region outlined',
  })
  expect(stage.querySelector('[data-region-outline]')).not.toBeNull()
  expect(dialog).toHaveTextContent('The page preview isn’t available here')
})

test('Whole photo outlines the window the picture samples, shrunk near the page edge', async () => {
  // 12° of straightening at the page's right edge: the corner guard shrinks the window.
  show([
    figure(1, {
      caption: 'At the edge',
      view: {
        region: { x: 3500, y: 1000, width: 500, height: 400 },
        quarter_turns: 0,
        straighten_millidegrees: 12000,
      },
    }),
  ])
  await userEvent.click(screen.getByRole('button', { name: /^Open picture 1 of 1/ }))
  const dialog = screen.getByRole('dialog', { name: 'At the edge' })
  await userEvent.click(
    within(dialog).getByRole('button', { name: 'Show the whole original photo' }),
  )

  const outline = dialog.querySelector('[data-region-outline]')!
  const width = Number(outline.getAttribute('width'))
  const height = Number(outline.getAttribute('height'))
  const x = Number(outline.getAttribute('x'))
  expect(width).toBeLessThan(500)
  expect(height / width).toBeCloseTo(400 / 500)
  // Centred on the region's centre, so the outline's right side stays on the page.
  expect(x + width / 2).toBeCloseTo(3750)
  expect(x + width).toBeLessThan(4000)
})

test('a zoomed picture takes focus and keeps the arrow keys for moving around it', async () => {
  const restore = stubStage()
  try {
    const dialog = await openDialog()
    const stage = within(dialog).getByTestId('figure-stage')
    expect(stage).toHaveAttribute('tabindex', '-1')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(stage).toHaveAttribute('tabindex', '0')
    expect(within(dialog).getByRole('region', { name: /^Picture at 150%/ })).toBe(stage)
    stage.focus()
    // The portrait picture is taller than the stage at 150%, so the stage pans it down.
    const calls = latestLibrary().calls.length
    expect(fireEvent.keyDown(stage, { key: 'ArrowDown' })).toBe(false)
    expect(latestLibrary().calls).toHaveLength(calls + 1)
    await settleLibrary()
    // It's still narrower than the stage, so ArrowRight has no room: it does nothing at all.
    expect(fireEvent.keyDown(stage, { key: 'ArrowRight' })).toBe(false)
    expect(latestLibrary().calls).toHaveLength(calls + 1)
    expect(dialog).toHaveTextContent('Picture 1 of 4')
    expect(within(dialog).getByRole('group', { name: 'Zoom' })).toHaveTextContent('150%')

    // Elsewhere in the dialog the arrows still move between pictures.
    within(dialog).getByRole('button', { name: 'Next picture' }).focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(dialog).toHaveTextContent('Picture 2 of 4')
  } finally {
    restore()
  }
})

test('above Fit, an arrow the picture can’t move with does nothing, even up or down', async () => {
  const restore = stubStage()
  try {
    const dialog = await openDialog()
    const stage = within(dialog).getByTestId('figure-stage')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    act(() => latestLibrary().move({ ...latestLibrary().state, positionY: 0 }))
    stage.focus()
    const calls = latestLibrary().calls.length
    // At its top edge, the picture has no room to move up: the modal mustn't scroll instead.
    expect(fireEvent.keyDown(stage, { key: 'ArrowUp' })).toBe(false)
    expect(latestLibrary().calls).toHaveLength(calls)
    expect(dialog).toHaveTextContent('Picture 1 of 4')
  } finally {
    restore()
  }
})

test('going back to a zoomed picture shows it afresh at Fit', async () => {
  const restore = stubStage()
  try {
    const dialog = await openDialog()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(within(dialog).getByRole('group', { name: 'Zoom' })).toHaveTextContent('150%')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Next picture' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Previous picture' }))
    expect(dialog).toHaveTextContent('Picture 1 of 4')
    expect(latestLibrary().state.scale).toBe(1)
    expect(within(dialog).getByRole('group', { name: 'Zoom' })).toHaveTextContent('100%')
    expect(within(dialog).getByTestId('figure-stage')).toHaveAttribute('tabindex', '-1')
  } finally {
    restore()
  }
})

test('previous and next buttons, thumbnails and arrow keys move between pictures', async () => {
  const dialog = await openDialog()

  expect(within(dialog).getByRole('button', { name: 'Previous picture' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await userEvent.click(within(dialog).getByRole('button', { name: 'Next picture' }))
  expect(dialog).toHaveTextContent('Picture 2 of 4')
  expect(within(dialog).getByRole('heading', { name: 'The slip, line 3' })).toBeVisible()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Previous picture' }))
  expect(dialog).toHaveTextContent('Picture 1 of 4')

  await userEvent.keyboard('{ArrowRight}{ArrowRight}')
  expect(dialog).toHaveTextContent('Picture 3 of 4')
  await userEvent.keyboard('{ArrowLeft}')
  expect(dialog).toHaveTextContent('Picture 2 of 4')

  const strip = within(dialog).getByRole('group', { name: 'Pictures for this question' })
  await userEvent.click(within(strip).getAllByRole('button')[3])
  expect(dialog).toHaveTextContent('Picture 4 of 4')
  expect(within(dialog).getByRole('button', { name: 'Next picture' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
})

test('hiding the marks keeps them listed, and the next picture shows without its marks', async () => {
  const dialog = await openDialog()

  const stage = () => within(dialog).getByTestId('figure-stage')

  const toggle = within(dialog).getByRole('switch', { name: 'Show the agent’s marks' })
  expect(toggle).toBeChecked()
  expect(marksIn(stage())).not.toBeNull()

  const strip = within(dialog).getByRole('group', { name: 'Pictures for this question' })
  expect(marksIn(strip)).not.toBeNull()
  await userEvent.click(toggle)
  expect(marksIn(stage())).toBeNull()
  expect(marksIn(strip)).toBeNull()
  const marks = within(dialog).getByRole('list', { name: 'Marks' })
  expect(marks).toHaveTextContent('Box: the suffix in doubt')

  await userEvent.keyboard('{ArrowRight}')
  expect(dialog).toHaveTextContent('Picture 2 of 4')
  expect(within(dialog).getByRole('switch', { name: 'Show the agent’s marks' })).not.toBeChecked()
  expect(marksIn(stage())).toBeNull()
  expect(within(dialog).getByRole('list', { name: 'Marks' })).toHaveTextContent('Highlight: line 3')
})

test('the larger view of a removed photo says so and offers no Capture link to it', async () => {
  show([figure(2, { caption: 'Gone', state: 'removed' })])
  await userEvent.click(screen.getByRole('button', { name: 'Open picture 1 of 1: Gone' }))
  const dialog = screen.getByRole('dialog', { name: 'Gone' })

  expect(within(dialog).getByTestId('figure-stage')).toHaveTextContent('Photo removed')
  expect(within(dialog).queryByRole('link', { name: 'Open in Capture' })).not.toBeInTheDocument()
  expect(within(dialog).getByRole('link', { name: 'Add a photo' })).toBeVisible()
  expect(within(dialog).queryByRole('button', { name: 'Next picture' })).not.toBeInTheDocument()
})

test('thumbnails share one height, with widths from the picture clamped to 0.6–2.4', () => {
  const shaped = (n: number, width: number, height: number) =>
    figure(n, { view: { ...figure(n).view, region: { x: 0, y: 0, width, height } } })

  const figures = [shaped(1, 300, 1000), shaped(2, 500, 280), shaped(3, 2000, 200)]
  show(figures)

  const thumbs = within(screen.getByRole('group', { name: 'Pictures' })).getAllByRole('button')

  const ratio = (element: HTMLElement | null, name: string) =>
    Number(element?.style.getPropertyValue(name))

  const [, middle] = figures.map((item) => figureAspect(item))
  expect(thumbs.map((thumb) => ratio(thumb, '--thumb-ratio'))).toEqual([
    0.6,
    middle.width / middle.height,
    2.4,
  ])
  // A clamped thumbnail shows the whole picture at its own shape, so its marks stay aligned.
  expect(
    thumbs.map((thumb) => ratio(thumb.querySelector('[data-figure-fit]'), '--figure-ratio')),
  ).toEqual(figures.map((item) => figureAspect(item).width / figureAspect(item).height))
})

test('a tall picture alone is capped in height and centred, its marks over it', () => {
  const tall = figure(1, {
    view: { ...figure(1).view, region: { x: 0, y: 0, width: 300, height: 1000 } },
  })
  show([tall])

  const open = screen.getByRole('button', { name: /^Open picture 1 of 1/ })
  const cap = open.querySelector<HTMLElement>('[data-figure-fit]')
  const { width, height } = figureAspect(tall)
  expect(Number(cap?.style.getPropertyValue('--figure-ratio'))).toBe(width / height)
  expect(cap?.querySelector('[data-figure-state]')).not.toBeNull()
  expect(open.querySelector('[data-photo-backdrop]')).toHaveAttribute('src', image(1))
})

/** Gives the dialog's stage a size: jsdom lays nothing out, so a wheel would never be over it. */
function stubStage(size = { width: 600, height: 400 }) {
  const restorers = (['clientWidth', 'clientHeight'] as const).map((name) => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        if (this.matches('[data-testid="figure-stage"]')) {
          return name === 'clientWidth' ? size.width : size.height
        }
        return (original?.get?.call(this) as number | undefined) ?? 0
      },
    })
    return () => {
      if (original) {
        Object.defineProperty(HTMLElement.prototype, name, original)
      }
    }
  })
  return () => restorers.forEach((restore) => restore())
}

let figureWheelClock = 2_000_000

function wheelOn(target: Element, deltaY: number, ctrlKey = false) {
  figureWheelClock += 1000
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    deltaY,
    ctrlKey,
    clientX: 300,
    clientY: 200,
  })
  Object.defineProperty(event, 'timeStamp', { value: figureWheelClock })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

/** The wheel travel, in pixels, that multiplies the zoom by `factor`. */
function travel(factor: number) {
  return (-Math.log(factor) * 100) / Math.log(1.2)
}

test('a pinch zooms the picture at Fit in either direction, never the page', async () => {
  const restore = stubStage()
  try {
    const dialog = await openDialog()
    const stage = within(dialog).getByTestId('figure-stage')
    const zoom = within(dialog).getByRole('group', { name: 'Zoom' })
    const inward = wheelOn(stage, 40, true)
    expect(inward.defaultPrevented).toBe(true)
    await settleLibrary(250)
    expect(zoom).toHaveTextContent('100%')
    const outward = wheelOn(stage, travel(1.72), true)
    expect(outward.defaultPrevented).toBe(true)
    await settleLibrary(250)
    expect(zoom).toHaveTextContent('172%')
    expect(within(dialog).getByRole('region', { name: /^Picture at 172%; / })).toBe(stage)
    expect(latestLibrary().state.scale).toBeCloseTo(1.72, 5)
  } finally {
    restore()
  }
})

test('the zoom buttons step from a wheel zoom to the next level', async () => {
  const restore = stubStage()
  try {
    const dialog = await openDialog()
    const stage = within(dialog).getByTestId('figure-stage')
    const zoom = within(dialog).getByRole('group', { name: 'Zoom' })
    wheelOn(stage, travel(1.72), true)
    await settleLibrary(250)
    await userEvent.click(within(zoom).getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(zoom).toHaveTextContent('200%')
    await userEvent.click(within(zoom).getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(zoom).toHaveTextContent('300%')
    wheelOn(stage, travel(1.72 / 3), true)
    await settleLibrary(250)
    await userEvent.click(within(zoom).getByRole('button', { name: 'Zoom out' }))
    await settleLibrary()
    expect(zoom).toHaveTextContent('150%')
  } finally {
    restore()
  }
})

test('after a wheel zoom a press focuses the picture, whose arrows pan until Fit', async () => {
  const restore = stubStage()
  try {
    const dialog = await openDialog()
    const stage = within(dialog).getByTestId('figure-stage')
    wheelOn(stage, travel(1.72), true)
    await settleLibrary(250)
    expect(stage).toHaveAttribute('tabindex', '0')
    await userEvent.click(stage)
    expect(stage).toHaveFocus()
    await userEvent.keyboard('{ArrowRight}')
    expect(dialog).toHaveTextContent('Picture 1 of 4')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Fit to the window' }))
    await settleLibrary(250)
    // At Fit the stage is no tab stop, and its arrows change picture.
    expect(stage).toHaveAttribute('tabindex', '-1')
    stage.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(dialog).toHaveTextContent('Picture 2 of 4')
  } finally {
    restore()
  }
})
