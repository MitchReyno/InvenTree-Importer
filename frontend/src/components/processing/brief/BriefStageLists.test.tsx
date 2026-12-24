import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { briefLot, viewOf } from '#/test/brief'
import { render } from '#/test/render'
import { at, H } from '#/test/session-history'
import { BriefStageLists } from './BriefStageLists'

const rows = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((row) => row.textContent)

test('the lots, Parts and items to keep out of frame are each listed', () => {
  const view = viewOf(
    briefLot({ excluded: { reason: 'Sold', at: at(1) } }),
    briefLot({ lot_id: H.otherLot, label: 'Packet B', estimated_quantity: '200', reexamine: true }),
    { kind: 'part', part_subject_id: H.part, label: 'Zener 5V1', revision: '1' },
    {
      kind: 'keep_out',
      observation_id: H.observation,
      lot_id: null,
      evidence_version_id: H.version,
      page: 2,
      region: { kind: 'lines', from_line: 3, to_line: 5 },
      markings: ['16 MHz', 'TXC'],
    },
    {
      kind: 'keep_out',
      observation_id: H.observation2,
      lot_id: null,
      evidence_version_id: H.version,
      page: 1,
      region: { kind: 'lines', from_line: 1, to_line: 1 },
      markings: [],
    },
  )
  render(<BriefStageLists view={view} evidenceLabel={() => 'Tray'} />)

  expect(rows('Lots')).toEqual([
    'Packet A · left out of the batch',
    'Packet B · about 200to look at again',
  ])
  expect(rows('Parts')).toEqual(['Zener 5V1'])
  expect(rows('Keep out of frame')).toEqual([
    'Tray, page 2: 16 MHz · TXClines 3–5',
    'Tray, page 1: an unmarked itemlines 1–1',
  ])
})

test('a stage without them shows no empty lists', () => {
  render(<BriefStageLists view={viewOf()} evidenceLabel={() => 'Tray'} />)
  expect(screen.queryByRole('list')).toBeNull()
  expect(screen.queryByRole('heading')).toBeNull()
})
