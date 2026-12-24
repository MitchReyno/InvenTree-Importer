import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { briefQuestion, viewOf } from '#/test/brief'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { BriefAsked } from './BriefAsked'

test('each question already asked shows what it is about and how it stands', () => {
  const { asked } = viewOf(
    briefQuestion(),
    briefQuestion({
      question_id: H.answer,
      state: 'answered',
      answer_id: H.note,
      fields: ['markings'],
    }),
    briefQuestion({ question_id: H.note, state: 'superseded', fields: ['images'] }),
  )
  render(<BriefAsked asked={asked} />)

  expect(screen.getByRole('list', { name: 'Already asked' })).toBeVisible()
  const rows = screen.getAllByRole('listitem').map((row) => row.textContent)
  expect(rows).toEqual([
    expect.stringMatching(/^Which variant is this\? · identity, quantity.*Open$/),
    expect.stringMatching(/^Which variant is this\? · markings.*Answered$/),
    expect.stringMatching(/^Which variant is this\? · images.*Superseded$/),
  ])
})

test('a brief with nothing asked has no such section', () => {
  const { container } = render(<BriefAsked asked={[]} />)
  expect(container).toBeEmptyDOMElement()
})
