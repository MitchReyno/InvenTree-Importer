import { act, fireEvent } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { figure, wornSuffixFigures } from '#/test/question-figures'
import { FigurePicture } from './FigurePicture'

type Props = Parameters<typeof FigurePicture>[0]

const show = (props: Partial<Props> = {}) =>
  render(
    <FigurePicture
      figure={figure(1)}
      image={{ src: '/figure/1', width: 500, height: 280 }}
      showMarks
      {...props}
    />,
  ).container

test('a ready picture is drawn with the agent’s marks over it, when they are on', () => {
  const [marked] = wornSuffixFigures()
  const container = show({ figure: marked })
  expect(container.querySelector('img')).toHaveAttribute('src', '/figure/1')
  expect(container.querySelector('[data-figure-marks]')).toHaveTextContent('Worn: B or nothing?')

  expect(show({ figure: marked, showMarks: false }).querySelector('svg')).toBeNull()
})

test.each([
  ['preparing', 'Preparing picture…'],
  ['failed', 'Picture couldn’t be made'],
  ['removed', 'Photo removed'],
] as const)('a picture that is %s says why in its place, without marks', (state, words) => {
  const [marked] = wornSuffixFigures()
  const container = show({ figure: { ...marked, state }, statusId: 'why' })

  expect(container.querySelector('#why')).toHaveTextContent(words)
  expect(container.querySelector('img, svg')).toBeNull()
})

test('a picture that keeps failing to load says so in its place', () => {
  vi.useFakeTimers()
  try {
    const container = show()
    for (let tries = 0; tries < 4; tries += 1) {
      fireEvent.error(container.querySelector('img')!)
      act(() => {
        vi.advanceTimersByTime(6000)
      })
    }
    expect(container).toHaveTextContent('Picture couldn’t be loaded')
    expect(container.querySelector('img')).not.toBeVisible()
  } finally {
    vi.useRealTimers()
  }
})
