import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { HistoryDetails, HistoryLine } from './history-row-styles'

const UNMARKED = '2px solid rgba(0, 0, 0, 0)'

test('only what the operator or the app put in is marked', () => {
  const { container } = render(
    <>
      <HistoryLine $input>Asked</HistoryLine>
      <HistoryDetails $input>Asked</HistoryDetails>
      <HistoryLine $input={false}>Answered</HistoryLine>
      <HistoryDetails $input={false}>Answered</HistoryDetails>
    </>,
  )
  const borders = [...container.children].map((row) => getComputedStyle(row).borderLeft)
  expect(borders.map((border) => border === UNMARKED)).toEqual([false, false, true, true])
})
