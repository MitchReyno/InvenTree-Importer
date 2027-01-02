import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { picker, pickOption } from '#/test/picker'
import { batch as records, chooses, id, partC, readBatch, ref } from '#/test/records-stage'
import { render } from '#/test/render'
import type { Save } from './draft'
import { PartDecision } from './PartDecision'

const batch = records as unknown as CaptureSnapshotDto
const LOTS = [id(104)]

type Props = Parameters<typeof PartDecision>[0]

function show(props: Pick<Props, 'subject'> & Partial<Props>) {
  const save = vi.fn<Save>(async () => true)
  render(
    <PartDecision
      batch={batch}
      latest={batch}
      save={save}
      disabled={false}
      report={vi.fn()}
      {...props}
    />,
  )

  return save
}

const start = () => screen.getByRole('button', { name: 'Start a new Part' })

const spec = (name: string) => ({
  name,
  category: ref(901, 'category'),
  parameters: [],
  manufacturer: null,
  supplier: null,
  tags: [],
})

test('a Part with no spec is started from a trimmed name and a category', async () => {
  const save = show({ subject: { partId: partC } })
  expect(screen.getByRole('link', { name: 'shared Part editor' })).toHaveAttribute(
    'href',
    expect.stringMatching(new RegExp(`\\?edit=${partC}$`)),
  )
  await userEvent.type(screen.getByRole('textbox', { name: 'New Part name' }), ' Film 47R ')
  expect(start()).toBeDisabled()
  await pickOption(userEvent.setup(), 'Existing category', 'Resistors')
  await userEvent.click(start())

  expect(save.mock.calls).toEqual([
    [{ kind: 'part', id: partC, choice: { mode: 'create', spec: spec('Film 47R') } }],
  ])
})

test('a lot with no Part starts one for its lots, from what was proposed', async () => {
  const save = show({
    subject: { lotIds: LOTS },
    proposed: { name: 'Film 47R', categoryId: id(901) },
  })
  expect(screen.getByRole('link', { name: 'lot editor' })).toHaveAttribute(
    'href',
    expect.stringMatching(new RegExp(`\\?edit=${LOTS[0]}$`)),
  )
  await userEvent.click(start())

  expect(save.mock.calls).toEqual([
    [{ kind: 'start_part', label: 'Film 47R', spec: spec('Film 47R'), lot_ids: LOTS }],
  ])
})

test('a Part is not started in a category that holds only subcategories', async () => {
  const observations = batch.observations.map((item) =>
    item.id === id(901) ? { ...item, structural: true } : item,
  )
  show({ subject: { partId: partC }, batch: { ...batch, observations } })
  await userEvent.click(picker('Existing category'))
  expect(screen.getByRole('option', { name: /^Resistors/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
})

test('a blank name can’t start one', async () => {
  show({ subject: { partId: partC }, proposed: { name: 'x', categoryId: id(901) } })
  const name = screen.getByRole('textbox', { name: 'New Part name' })
  expect(start()).toBeEnabled()
  await userEvent.clear(name)
  await userEvent.type(name, '  ')
  expect(start()).toBeDisabled()
})

test.each([
  ['all its lots have the new Part', LOTS, false],
  ['one of them has another Part', [...LOTS, id(101)], true],
])('a start whose answer was lost, read back when %s', async (_when, lotIds, unsaved) => {
  const report = vi.fn()
  const props = {
    batch: readBatch,
    save: async () => null,
    disabled: false,
    report,
    subject: { lotIds },
  }
  const { rerender } = render(<PartDecision {...props} latest={readBatch} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'New Part name' }), 'Film 47R')
  await pickOption(userEvent.setup(), 'Existing category', 'Resistors')
  await userEvent.click(start())
  expect(report).toHaveBeenLastCalledWith(true)

  const latest = chooses(readBatch, partC, { mode: 'create', spec: spec('Film 47R') })
  rerender(<PartDecision {...props} latest={latest} />)
  expect(report).toHaveBeenLastCalledWith(unsaved)
})
