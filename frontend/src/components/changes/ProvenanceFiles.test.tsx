import { cleanup, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { CaptureSnapshotDto, ManualRunDto } from '@invimport/contracts'
import type { RecordFiles } from '#/changes/provenance-files'
import type { ApprovalTarget } from '#/header/approval-target'
import { render } from '#/test/render'
import { ProvenanceFiles } from './ProvenanceFiles'

const batch = { observations: [] } as unknown as CaptureSnapshotDto

const run = {
  round_number: '2',
  capability: 'inventree-effects/2',
  cancellation_requested: false,
  operations: [{ lot_label: 'Packet A', remote_pk: '7101' }],
} as unknown as ManualRunDto

const writesTo: ApprovalTarget = {
  writes: 'designated_server',
  label: 'Bench',
  writer: 'importer',
  stockDetails: true,
  purchaseOrders: false,
}

const refused: RecordFiles = {
  state: 'ended',
  ended: 'failed',
  total: 3,
  attached: 1,
  unattached: [
    { model: 'stockitem', pk: '7101', reason: 'refused' },
    { model: 'manufacturerpart', pk: '12', reason: 'not_sent' },
  ],
  can_attach: true,
  can_stop: false,
}

function show(
  files: RecordFiles,
  { busy = false, targetUrl = 'https://inventory.example.test/' as string | null } = {},
) {
  const command = vi.fn()
  const { container } = render(
    <ProvenanceFiles
      files={files}
      run={run}
      batch={batch}
      busy={busy}
      command={command}
      targetUrl={targetUrl}
      writesTo={writesTo}
    />,
  )
  return { command, container }
}

describe('a round’s provenance files', () => {
  it('that failed can be tried again, and open to the records under each reason', async () => {
    const { command } = show(refused)
    expect(screen.getByText('1 of 3 provenance files attached.')).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: 'Try again to attach round 2’s files' }),
    )
    expect(command.mock.calls).toEqual([['attachRecordFiles']])

    expect(screen.getByText(/InvenTree refused it/)).not.toBeVisible()
    await userEvent.click(screen.getByText('Files not attached · 2'))
    const list = screen.getByRole('list', { name: /InvenTree refused it/ })
    expect(within(list).getByRole('link', { name: 'Stock item 7101 · Packet A' })).toHaveAttribute(
      'href',
      'https://inventory.example.test/web/stock/item/7101/',
    )
    expect(screen.getByRole('link', { name: 'Manufacturer part 12' })).toBeVisible()
    expect(screen.getByText(/^Try again sends each file that isn’t attached\./)).toBeVisible()
  })

  it('of a record deleted in InvenTree name it without a link', async () => {
    show({
      ...refused,
      unattached: [{ model: 'stockitem', pk: '7101', reason: 'record_deleted' }],
      attached: 2,
      can_attach: false,
    })
    await userEvent.click(screen.getByText('Files not attached · 1'))
    expect(screen.getByText('Stock item 7101 · Packet A')).toBeVisible()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('name their records without a link while InvenTree’s address isn’t known', () => {
    show(refused, { targetUrl: null })
    expect(screen.getByText('Stock item 7101 · Packet A')).toBeInTheDocument()
    expect(screen.queryByRole('link', { hidden: true })).toBeNull()
  })

  it('on their way can be stopped, and offer nothing else', async () => {
    const { command } = show({
      ...refused,
      state: 'sending',
      ended: null,
      can_attach: false,
      can_stop: true,
      unattached: refused.unattached.slice(1),
      attached: 2,
    })
    expect(screen.getByText('Attaching provenance files: 2 of 3.')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Stop attaching round 2’s files' }))
    expect(command.mock.calls).toEqual([['stopRecordFiles']])
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('held by the runner’s check say why, in a waiting round’s words', () => {
    show({
      ...refused,
      state: 'queued',
      ended: null,
      waiting_on: 'writer_identity_changed',
      can_attach: false,
      can_stop: true,
    })
    expect(screen.getByText(/the rest queued, waiting for the writer check\.$/)).toBeVisible()
    expect(
      screen.getByText(
        'The runner’s InvenTree token didn’t identify as importer, so nothing is sent. They are sent once the runner is restarted with importer’s token.',
      ),
    ).toBeVisible()
  })

  it('can’t be asked for twice while the first is on its way', () => {
    show(refused, { busy: true })
    expect(screen.getByRole('button', { name: /^Try again/ })).toBeDisabled()
    cleanup()
    show({ ...refused, state: 'queued', can_attach: false, can_stop: true }, { busy: true })
    expect(screen.getByRole('button', { name: /^Stop/ })).toBeDisabled()
  })

  it('all attached are one line with nothing to open or press', () => {
    show({ ...refused, ended: 'done', attached: 3, unattached: [], can_attach: false })
    expect(screen.getByText('3 provenance files attached.')).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('all attached leave the order’s zip its own line, reason and way to try again', async () => {
    const { command } = show({
      ...refused,
      attached: 3,
      unattached: [],
      round_archive: {
        file_count: '2',
        left_out: [{ name: '002 invoice.pdf', byte_size: '6291456' }],
        result: 'not_known',
      },
    })
    expect(screen.getByText('3 provenance files attached.')).toBeVisible()
    expect(
      screen.getByText(/isn’t attached\. It isn’t known whether InvenTree has it/),
    ).toBeVisible()
    expect(screen.getByText(/^Try again sends .* It first looks in InvenTree/)).toBeVisible()
    expect(screen.getByText('Left out to fit InvenTree’s upload limit · 1')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /^Try again/ }))
    expect(command.mock.calls).toEqual([['attachRecordFiles']])
  })

  it('all attached can still be stopped before the order’s zip is', () => {
    show({
      ...refused,
      state: 'sending',
      ended: null,
      attached: 3,
      unattached: [],
      can_attach: false,
      can_stop: true,
      round_archive: { file_count: '2', left_out: [], result: 'not_sent' },
    })
    expect(screen.getByText(/zip of photos and documents is still to be attached/)).toBeVisible()
    expect(screen.getByRole('button', { name: /^Stop/ })).toBeEnabled()
  })

  it('of a round that wrote to nothing are left out', () => {
    const { container } = show({
      ...refused,
      ended: 'cancelled',
      total: 0,
      attached: 0,
      unattached: [],
      can_attach: false,
    })
    expect(container).not.toHaveTextContent(/provenance/)
  })
})
