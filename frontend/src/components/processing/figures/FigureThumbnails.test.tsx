import { useState } from 'react'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { wornSuffixFigures } from '#/test/question-figures'
import { render } from '#/test/render'
import { FigureThumbnails } from './FigureThumbnails'

const figures = wornSuffixFigures()

function show(start = 0, showMarks?: boolean) {
  const onSelect = vi.fn()

  function Strip() {
    const [current, setCurrent] = useState(start)
    return (
      <FigureThumbnails
        figures={figures}
        current={current}
        label="Pictures"
        src={(index, size) => `/${size}/${index}`}
        showMarks={showMarks}
        onSelect={(index) => {
          onSelect(index)
          setCurrent(index)
        }}
      />
    )
  }

  render(<Strip />)

  return onSelect
}

const thumb = (caption: string) => screen.getByRole('button', { name: new RegExp(caption) })

test('each picture is numbered with its caption, and the shown one is the tab stop', async () => {
  show(1)
  expect(screen.getByRole('group', { name: 'Pictures' })).toBeVisible()
  const buttons = screen.getAllByRole('button')
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(
    figures.map((figure, index) => `Picture ${index + 1}: ${figure.caption}`),
  )
  expect(buttons.map((button) => button.getAttribute('aria-current'))).toEqual([
    null,
    'true',
    null,
    null,
  ])
  expect(buttons[2].querySelector('img')).toHaveAttribute(
    'srcset',
    expect.stringMatching(/^\/thumb\/2 480w, \/view\/2 \d+w$/),
  )
  await userEvent.tab()
  expect(buttons[1]).toHaveFocus()
  await userEvent.tab()
  expect(document.body).toHaveFocus()
})

test('the arrows show the next picture and take focus with it, stopping at the ends', async () => {
  const onSelect = show()
  await userEvent.click(thumb('The worn suffix'))
  onSelect.mockClear()
  await userEvent.keyboard('{ArrowLeft}')
  expect(onSelect).not.toHaveBeenCalled()

  await userEvent.keyboard('{ArrowRight}')
  expect(thumb('The slip')).toHaveFocus()
  await userEvent.keyboard('{ArrowLeft}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}')
  expect(onSelect.mock.calls.flat()).toEqual([1, 0, 1, 2, 3])
  expect(thumb('The whole board')).toHaveFocus()
})

test('other keys are left for the page', async () => {
  const onSelect = show()
  await userEvent.tab()
  await userEvent.keyboard('{ArrowDown}')
  expect(onSelect).not.toHaveBeenCalled()
})

test('the agent’s marks can be left off the strip', () => {
  show()
  expect(thumb('The worn suffix').querySelector('svg[data-figure-marks]')).not.toBeNull()
})

test('and are gone from every thumbnail when they are', () => {
  show(0, false)
  expect(thumb('The worn suffix').querySelector('svg[data-figure-marks]')).toBeNull()
})
