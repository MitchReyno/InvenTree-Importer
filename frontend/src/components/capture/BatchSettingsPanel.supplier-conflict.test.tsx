import { act, screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { fixtureScope } from '#/test/render'
import {
  batch,
  idle,
  installBatchSettingsPanelTest,
  keepButton,
  nextSnapshot,
  refuse,
  saves,
  settle,
  setup,
} from '#/test/batch-settings-panel'

installBatchSettingsPanelTest()

const MOUSER = '70000000-0000-4000-8000-000000000007'

const question = () => screen.queryByText(/Supplier/, { selector: '[role=status]' })

/** What another client saved after `from`: an existing supplier, where a Part keeps the new one. */
function switchedAway(from: CaptureSnapshotDto, revision: string): CaptureSnapshotDto {
  const reference = {
    observation_id: MOUSER,
    target_context_id: fixtureScope.targetContextId,
    model: 'company' as const,
    pk: '7',
  }
  const intent = from.settings_intent!
  const supplier = { absent: false, selection: { mode: 'existing' as const, reference } }
  return {
    ...from,
    revision,
    settings_intent: { ...intent, value: { ...intent.value, supplier } },
    observations: [
      {
        id: MOUSER,
        target_context_id: fixtureScope.targetContextId,
        model: 'company',
        pk: '7',
        label: 'Mouser Electronics',
        observed_at: '2026-11-03T00:00:00Z',
        mapping: { kind: 'company', supplier: true },
      },
    ] as unknown as CaptureSnapshotDto['observations'],
  }
}

/** A new supplier saved here at revision 2 and then renamed, which the newer `theirs` refused. */
async function renamedOver(change: (saved: CaptureSnapshotDto) => CaptureSnapshotDto) {
  const read = { now: batch }
  const view = setup({ read: async () => read.now })
  const { user, panel } = view
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  const saved = nextSnapshot(batch, saves[0])
  await act(async () => saves[0].resolve(saved))
  read.now = change(saved)
  await user.type(within(panel).getByLabelText('Supplier name'), ' Ltd')
  await idle()
  await refuse(saves[1])
  return { ...view, read }
}

test('a conflict over the supplier names both, and keeps what was typed until the operator chooses', async () => {
  const { user, panel, read } = await renamedOver((saved) => switchedAway(saved, '5'))
  await user.click(keepButton())
  await idle()
  expect(saves[2].change.settings.supplier).toBeDefined()

  // Typed again before that save is answered, the record is all the next one names.
  await user.type(within(panel).getByLabelText('Supplier name'), ' AU')
  await refuse(saves[2])
  await settle()
  expect(question()).toHaveTextContent(
    'Supplier here: Rare Parts Ltd AU. Saved since: Mouser Electronics.',
  )
  expect(within(panel).getByLabelText('Supplier name')).toHaveValue('Rare Parts Ltd AU')

  read.now = { ...read.now, revision: '6' }
  await user.click(keepButton())
  await idle()
  expect(saves.at(-1)).toMatchObject({
    revision: '6',
    change: {
      settings: { supplier: { value: { selection: { mode: 'draft' } } } },
      drafts: [{ value: { name: 'Rare Parts Ltd AU' } }],
    },
  })
  expect(question()).not.toBeInTheDocument()
})
