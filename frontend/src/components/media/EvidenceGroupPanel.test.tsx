import type { ComponentProps } from 'react'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { MediaEvidenceDto, MediaSnapshotDto } from '@invimport/contracts'
import { mediaIdentityLabels } from '#/media/identity-labels'
import { mediaId, photoEvidence } from '#/test/media-evidence'
import { batch, id } from '#/test/records-stage'
import { render } from '#/test/render'
import { EvidenceDragContext } from './EvidenceDragContext'
import { EvidenceGroupPanel } from './EvidenceGroupPanel'

type Props = ComponentProps<typeof EvidenceGroupPanel>

const GROUP = mediaId(900)
const [lotOne, lotTwo] = [id(101), id(102)]
const front = photoEvidence(2, 'Front label', { group_id: GROUP, linked_subject_ids: [lotOne] })
const back = photoEvidence(3, 'Back marking', { group_id: GROUP })
const loose = photoEvidence(4, 'Loose slip')

const snapshotOf = (evidence: MediaEvidenceDto[]): MediaSnapshotDto => ({
  batch_id: batch.id,
  revision: '4',
  groups: [{ id: GROUP, label: 'Packet A' }],
  evidence,
  attachments: [],
  derivations: [],
})

function show(changes: Partial<Props> = {}) {
  const snapshot = changes.snapshot ?? snapshotOf([front, back, loose])
  const calls = {
    edit: vi.fn<Props['edit']>(async () => true),
    select: vi.fn(),
    choose: vi.fn(),
    onDelete: vi.fn(),
    onMoveToGroup: vi.fn(),
  }
  const reports: Record<string, boolean> = {}

  const panel = (extra: Partial<Props>) => (
    <EvidenceDragContext disabled={false} onMove={async () => 'saved'}>
      <EvidenceGroupPanel
        batch={batch}
        snapshot={snapshot}
        groupId={GROUP}
        labels={mediaIdentityLabels(snapshot.evidence)}
        frozen={false}
        pending={false}
        retained={<p>Retry the note</p>}
        notice={null}
        selected={[]}
        blocked={() => false}
        dirty={(owner) => (value) => {
          reports[owner] = value
        }}
        dropFiles={vi.fn()}
        dropAccepting
        crop={vi.fn()}
        deleteRefusal={() => null}
        moveRefusal={() => null}
        {...calls}
        {...changes}
        {...extra}
      />
    </EvidenceDragContext>
  )

  const view = render(panel({}))

  return { ...calls, reports, update: (extra: Partial<Props>) => view.rerender(panel(extra)) }
}

const button = (name: string) => screen.getByRole('button', { name })

const press = (name: string) => userEvent.click(button(name))

const viewer = () => screen.queryByRole('dialog')

test('a group holds only its own files, and counts the lots they show', () => {
  show()
  expect(screen.getByRole('region', { name: 'Packet A · 2 files' })).toHaveTextContent('1 lot')
  expect(button('Drag Front label')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Drag Loose slip' })).toBeNull()
})

test('files outside any group can’t be renamed or ungrouped as one', () => {
  show({ groupId: null })
  expect(screen.getByRole('region', { name: 'Ungrouped · 1 files' })).toBeVisible()
  expect(screen.queryByRole('button', { name: /^Ungroup |^Add / })).toBeNull()
})

test('without a way to edit, a group offers no note, location or delete', () => {
  show({ onDelete: undefined })
  expect(screen.queryByRole('button', { name: /^Edit note for group|^Actions for/ })).toBeNull()
  expect(screen.queryByText(/location/i)).toBeNull()
  expect(screen.queryByText('No files in this group.')).toBeNull()
})

test('a group’s name is saved over the revision it was read at', async () => {
  const { edit } = show()
  const field = screen.getByRole('textbox', { name: 'Name for Packet A' })
  await userEvent.clear(field)
  await userEvent.type(field, 'Reel box{Enter}')
  expect(edit).toHaveBeenCalledExactlyOnceWith(
    { kind: 'rename_group', group_id: GROUP, label: 'Reel box' },
    '4',
  )
})

test('an empty group says so', () => {
  show({ snapshot: snapshotOf([loose]) })
  expect(screen.getByText('No files in this group.')).toBeVisible()
})

test('a lot shown by two files counts once, and two lots as two', () => {
  const both = { ...back, linked_subject_ids: [lotOne, lotTwo] }
  show({ snapshot: snapshotOf([front, both]) })
  expect(screen.getByRole('region', { name: 'Packet A · 2 files' })).toHaveTextContent('2 lots')
})

test('lots aren’t counted while a retired lot’s successors are unknown', () => {
  const [first, ...rest] = batch.lots
  show({ batch: { ...batch, lots: [{ ...first, retired: true }, ...rest] } })
  expect(screen.getByRole('region', { name: 'Packet A · 2 files' })).not.toHaveTextContent(
    /\d lots?/,
  )
})

test('files are added to this group, and it is ungrouped as a whole', async () => {
  const { choose, edit } = show()
  await press('Add photos to Packet A')
  await press('Add document to Packet A')
  expect(choose.mock.calls).toEqual([
    ['photos', GROUP],
    ['document', GROUP],
  ])
  await press('Ungroup Packet A')
  expect(edit).toHaveBeenCalledExactlyOnceWith({ kind: 'ungroup', group_id: GROUP })
})

test('an upload under way is counted in the header', () => {
  show({ uploadProgress: { current: 2, total: 3 } })
  expect(screen.getByText(/1 lot · Uploading 2 of 3/)).toBeVisible()
})

test('selecting a file adds it to what is selected, and clearing takes only it out', async () => {
  const { select, update } = show({ selected: [back.id] })
  await userEvent.click(screen.getByRole('checkbox', { name: /Front label/ }))
  expect(select).toHaveBeenLastCalledWith([back.id, front.id])
  update({ selected: [back.id, front.id] })
  await userEvent.click(screen.getByRole('checkbox', { name: /Front label/ }))
  expect(select).toHaveBeenLastCalledWith([back.id])
})

const actions = () => press('Actions for Front label')

const item = (name: RegExp) => screen.getByRole('menuitem', { name })

test('a tile says how many lots its file shows', () => {
  const both = { ...back, linked_subject_ids: [lotOne, lotTwo] }
  show({ snapshot: snapshotOf([front, both, photoEvidence(5, 'Spare', { group_id: GROUP })]) })

  const tile = (name: string) => button(`Drag ${name}`).closest('[data-evidence-card]')

  expect(tile('Front label')).toHaveTextContent('1 lot')
  expect(tile('Back marking')).toHaveTextContent('2 lots')
  expect(tile('Spare')).toHaveTextContent('0 lots')
})

test('a file’s menu opens, moves and deletes that file', async () => {
  const { onDelete, onMoveToGroup } = show()
  await actions()
  await userEvent.click(item(/^Move to group/))
  expect(onMoveToGroup).toHaveBeenCalledExactlyOnceWith(front)
  await actions()
  await userEvent.click(item(/^Delete/))
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(front)
  await actions()
  await userEvent.click(item(/^Open/))
  expect(viewer()).toHaveAccessibleName('Front label')
})

test('a move or delete that can’t be made gives its reason and does nothing', async () => {
  const { onDelete, onMoveToGroup } = show({
    deleteRefusal: () => 'An approval used this file.',
    moveRefusal: () => 'Finish the open draft first.',
  })
  await actions()
  expect(screen.getByText('An approval used this file.')).toBeVisible()
  expect(screen.getByText('Finish the open draft first.')).toBeVisible()
  await userEvent.click(item(/^Delete/))
  await userEvent.click(item(/^Move to group/))
  expect(onDelete).not.toHaveBeenCalled()
  expect(onMoveToGroup).not.toHaveBeenCalled()
})

test('a file the address names is open on arrival, in its own group only', () => {
  show({ initialOpenId: front.id })
  expect(viewer()).toHaveAccessibleName('Front label')
})

test('a file of another group isn’t opened here', () => {
  show({ initialOpenId: loose.id })
  expect(viewer()).toBeNull()
})

test('a new link opens its file, but never over an unsaved note', async () => {
  const { reports, update } = show({ initialOpenId: front.id })
  await press('Edit note for Front label')
  await userEvent.type(screen.getByRole('textbox', { name: 'Note for Front label' }), 'Torn')
  expect(reports[`note:${front.id}`]).toBe(true)
  update({ initialOpenId: back.id })
  expect(viewer()).toHaveAccessibleName('Front label')
  await userEvent.clear(screen.getByRole('textbox', { name: 'Note for Front label' }))
  expect(viewer()).toHaveAccessibleName('Back marking')
})

test('a note is saved over the revision it was read at, and closes once it is', async () => {
  const { edit, reports } = show({ initialOpenId: front.id })
  await press('Edit note for Front label')
  await userEvent.type(screen.getByRole('textbox', { name: 'Note for Front label' }), 'Torn')
  await press('Save evidence note')
  const [change, revision, saved] = edit.mock.calls[0]
  expect(change).toEqual({ kind: 'evidence_note', evidence_id: front.id, text: 'Torn' })
  expect(revision).toBe('4')
  act(() => saved!())
  expect(reports[`note:${front.id}`]).toBe(false)
  expect(screen.queryByRole('textbox', { name: 'Note for Front label' })).toBeNull()
  expect(viewer()).toBeVisible()
})

test('a request’s outcome shows in the viewer whose note made it', async () => {
  const failed = { notice: 'The note wasn’t saved.', pending: true }
  const { update } = show({ initialOpenId: front.id })
  update(failed)
  const dialog = within(viewer()!)
  expect(dialog.queryByRole('alert')).toBeNull()
  update({})
  await press('Edit note for Front label')
  await userEvent.type(screen.getByRole('textbox', { name: 'Note for Front label' }), 'Torn')
  update(failed)
  expect(dialog.getByRole('alert')).toHaveTextContent('The note wasn’t saved.')
  expect(dialog.getByText('Retry the note')).toBeVisible()
})
