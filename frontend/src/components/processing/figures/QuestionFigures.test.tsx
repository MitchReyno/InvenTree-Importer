import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import type { ProcessingQuestionFigureDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { F, figure, wornSuffixFigures } from '#/test/question-figures'
import { Q } from '#/test/answered-questions'
import { questionFigureImage } from '#/media/types'
import { figureAspect } from '#/processing/question-figures'
import { batchHref } from '#/navigation/batch-route'
import { libraries } from '#/test/pan-zoom-library'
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
  // As wide as its height cap allows, which is lower on a phone.
  expect(picture).toHaveAttribute(
    'sizes',
    '(max-width: 599.98px) min(100vw, 107px), min(100vw, 171px)',
  )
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
  expect(thumbs[1].querySelector('img')).toHaveAttribute(
    'srcset',
    expect.stringContaining(`${image(2, 'thumb')} 480w`),
  )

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
