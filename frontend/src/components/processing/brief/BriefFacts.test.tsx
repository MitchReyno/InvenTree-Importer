import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { briefNote, viewOf } from '#/test/brief'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { BriefFacts } from './BriefFacts'

const instruction = (instruction_id: string, group_id: string | null) =>
  ({ kind: 'instruction', instruction_id, group_id, text: 'Count twice' }) as const

test('your facts come first, then your instructions and what each is for', () => {
  const view = viewOf(
    instruction(H.instruction, null),
    instruction(H.answer, H.actor),
    briefNote({ subject_id: H.lot }),
  )
  render(<BriefFacts view={view} lotId={H.lot} />)

  expect(screen.getByRole('list', { name: 'Your facts' })).toBeVisible()
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'Note Bought in 2019about this lot',
    'Instruction Count twicefor the batch',
    'Instruction Count twicefor a group of photos',
  ])
})

test('a brief with neither has no such section', () => {
  const { container } = render(<BriefFacts view={viewOf()} lotId={H.lot} />)
  expect(container).toBeEmptyDOMElement()
})
