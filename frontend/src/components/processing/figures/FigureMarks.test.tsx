import { expect, test } from 'vitest'
import { assertMediaViewMarks, type MediaViewMarkDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { FigureMarks } from './FigureMarks'

/** Draws marks over a 1000 by 500 view, so a tenth of the way across is 100. */
function draw(marks: MediaViewMarkDto[], view = { width: 1000, height: 500 }) {
  assertMediaViewMarks(marks)
  const { container } = render(<FigureMarks marks={marks} {...view} />)

  return container
}

const box = { x: 1000, y: 2000, width: 4000, height: 2000 }

/** An element's numeric attributes, in the order asked. */
const numbers = (element: Element | null, ...names: string[]) =>
  names.map((name) => Number(element!.getAttribute(name)))

test('nothing is drawn without marks', () => {
  expect(draw([]).querySelector('svg')).toBeNull()
})

test('marks scale with the view and are hidden from assistive technology', () => {
  const svg = draw([{ kind: 'box', geometry: box }]).querySelector('svg')
  expect(svg).toHaveAttribute('viewBox', '0 0 1000 500')
  expect(svg).toHaveAttribute('aria-hidden', 'true')
})

test.each([
  ['box', '.stroke'],
  ['highlight', '.highlight'],
] as const)('a %s covers its part of the view', (kind, shape) => {
  const drawn = draw([{ kind, geometry: box }])
  expect(numbers(drawn.querySelector(shape), 'x', 'y', 'width', 'height')).toEqual([
    100, 100, 400, 100,
  ])
  expect(drawn.querySelector('text')).toBeNull()
})

test('an ellipse fills its box, and a circle stays round in the middle of it', () => {
  const [ellipse, circle] = draw([
    { kind: 'ellipse', geometry: box },
    { kind: 'circle', geometry: box },
  ]).querySelectorAll('ellipse')
  expect(numbers(ellipse, 'cx', 'cy', 'rx', 'ry')).toEqual([300, 150, 200, 50])
  expect(numbers(circle, 'cx', 'cy', 'rx', 'ry')).toEqual([300, 150, 50, 50])
})

test('an arrow points from its tail to its head, with its label at the tail', () => {
  const drawn = draw([
    {
      kind: 'arrow',
      geometry: { from: { x: 5000, y: 5000 }, to: { x: 9000, y: 1000 } },
      label: 'Pin 1',
    },
  ])
  const line = drawn.querySelector('line')
  expect(numbers(line, 'x1', 'y1', 'x2', 'y2')).toEqual([500, 250, 900, 50])
  const marker = drawn.querySelector('marker')!
  expect(line).toHaveAttribute('marker-end', `url(#${marker.id})`)
  expect(marker.id).toMatch(/^[\w-]+$/)
  const [x, y] = numbers(drawn.querySelector('text'), 'x', 'y')
  expect(x).toBeCloseTo(500)
  expect(y).toBeCloseTo(250)
})

test('two pictures on one page never share an arrow head', () => {
  const marks: MediaViewMarkDto[] = [
    { kind: 'arrow', geometry: { from: { x: 0, y: 0 }, to: { x: 1, y: 1 } } },
  ]
  const { container } = render(
    <>
      <FigureMarks marks={marks} width={10} height={10} />
      <FigureMarks marks={marks} width={10} height={10} />
    </>,
  )
  const ids = [...container.querySelectorAll('marker')].map((marker) => marker.id)
  expect(new Set(ids).size).toBe(2)
})

test('a box’s label sits below it, or above when there is no room', () => {
  const [below, above] = draw([
    { kind: 'box', geometry: box, label: 'Date code' },
    { kind: 'box', geometry: { x: 1000, y: 7000, width: 1000, height: 3000 }, label: 'Lot' },
  ]).querySelectorAll('.pill')
  const [top] = numbers(below, 'y')
  expect(top).toBeGreaterThan(200)
  expect(top).toBeLessThan(220)
  const [y, height] = numbers(above, 'y', 'height')
  expect(y + height).toBeLessThan(350)
  expect(y + height).toBeGreaterThan(330)
})

test.each([
  ['left', { x: 0, y: 0 }],
  ['right', { x: 10_000, y: 10_000 }],
])('a label at the %s edge is moved in so all of it shows', (_edge, at) => {
  const pill = draw([{ kind: 'label', at, label: 'Reel label' }]).querySelector('.pill')
  const [x, y, width, height] = numbers(pill, 'x', 'y', 'width', 'height')
  expect(x).toBeGreaterThanOrEqual(0)
  expect(y).toBeGreaterThanOrEqual(0)
  expect(x + width).toBeLessThanOrEqual(1000.001)
  expect(y + height).toBeLessThanOrEqual(500.001)
})

test.each([
  ['narrow', { width: 40, height: 1000 }],
  ['flat', { width: 1000, height: 10 }],
])('a label shrinks to fit a %s view', (_shape, view) => {
  const drawn = draw([{ kind: 'label', at: { x: 5000, y: 5000 }, label: 'Manufacturer' }], view)
  const [width, height] = numbers(drawn.querySelector('.pill'), 'width', 'height')
  expect(width).toBeLessThanOrEqual(view.width + 0.001)
  expect(height).toBeLessThanOrEqual(view.height + 0.001)
  expect(numbers(drawn.querySelector('text'), 'textLength')[0]).toBeGreaterThan(0)
})
