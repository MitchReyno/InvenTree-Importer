import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { ProcessingQuestionFigureDto } from '@invimport/contracts'
import { figure, wornSuffixFigures } from '#/test/question-figures'
import { render } from '#/test/render'
import { FigureTile } from './FigureTile'

function show(shown: ProcessingQuestionFigureDto, badge?: string) {
  const onOpen = vi.fn()
  render(
    <FigureTile
      figure={shown}
      index={1}
      count={4}
      image={{ src: '/view/2', width: 500, height: 280 }}
      badge={badge}
      onOpen={onOpen}
    />,
  )

  return onOpen
}

const open = () => screen.getByRole('button', { name: /^Open picture 2 of 4: / })

test('a picture opens larger, under its caption and source', async () => {
  const onOpen = show(figure(20), 'B')
  expect(open()).toHaveAccessibleName('Open picture 2 of 4: Picture caption 20')
  expect(open()).toHaveTextContent('B')
  expect(screen.getByText('Picture caption 20').closest('figcaption')).toHaveTextContent('IMG_3020')
  await userEvent.click(open())
  expect(onOpen).toHaveBeenCalledOnce()
})

test('a document’s picture is badged with its page', () => {
  show(wornSuffixFigures()[2])
  expect(open()).toHaveTextContent(/12/)
})

test('only a ready picture has a blurred copy behind it', () => {
  show(figure(20))
  expect(open().querySelector('[data-photo-backdrop]')).toHaveAttribute('src', '/view/2')
})

test('one that isn’t ready has none', () => {
  show(figure(20, { state: 'preparing' }))
  expect(open().querySelector('[data-photo-backdrop]')).toBeNull()
})
