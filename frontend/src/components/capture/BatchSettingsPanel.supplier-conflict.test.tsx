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

const question = () =>
  screen.queryByText(/^Keep my edits (would|may) replace/)?.closest('[role=status]')

const replaced = () =>
  within(question() as HTMLElement)
    .getAllByRole('listitem')
    .map((item) => item.textContent)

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

/** What another client saved after `from`: these details of its new supplier. */
const described = (from: CaptureSnapshotDto, revision: string, value: object) =>
  ({
    ...from,
    revision,
    reference_drafts: from.reference_drafts.map((draft) => ({
      ...draft,
      value: { ...draft.value, ...value },
    })),
  }) as CaptureSnapshotDto

/** A new supplier saved here at revision 2, then renamed over what `change` says was saved since. */
async function renamedOver(
  change: (saved: CaptureSnapshotDto) => CaptureSnapshotDto,
  read: () => Promise<CaptureSnapshotDto> = async () => now.saved,
) {
  const view = setup({ read: () => read() })
  const { user, panel } = view
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  const saved = nextSnapshot(batch, saves[0])
  await act(async () => saves[0].resolve(saved))
  now.saved = change(saved)
  await user.type(within(panel).getByLabelText('Supplier name'), ' Ltd')
  await idle()
  await refuse(saves[1])
  return view
}

/** The batch as the server has it. */
const now = { saved: batch }

test('a refused supplier names each detail that Keep my edits would replace, before it is pressed', async () => {
  const logo = { evidence_id: MOUSER, version_id: MOUSER }
  const { user, panel } = await renamedOver((saved) =>
    described(saved, '3', { description: 'Theirs', logo }),
  )
  expect(replaced()).toEqual([
    'Supplier: new supplier “Rare Parts” becomes new supplier “Rare Parts Ltd”',
    'Supplier description: “Theirs” becomes none',
    'Supplier logo: theirs becomes none',
  ])
  expect(within(panel).getByLabelText('Supplier description')).toHaveValue('')

  await user.click(keepButton())
  await idle()
  expect(saves[2]).toMatchObject({
    revision: '3',
    change: { drafts: [{ value: { name: 'Rare Parts Ltd', description: '', logo: null } }] },
  })
  expect(question()).toBeFalsy()
})

test('Keep my edits replaces only what was named, and asks again about anything newer', async () => {
  const { user } = await renamedOver((saved) => described(saved, '3', { description: 'Theirs' }))
  now.saved = described(now.saved, '4', { description: 'Newer' })
  await user.click(keepButton())
  await idle()
  expect(saves).toHaveLength(2)
  expect(replaced()).toContain('Supplier description: “Newer” becomes none')

  await user.click(keepButton())
  await idle()
  expect(saves[2]).toMatchObject({ revision: '4' })
})

test('the question says it can’t tell until the newer batch is read, and Keep my edits reads it', async () => {
  let fails = true
  const { user } = await renamedOver(
    (saved) => described(saved, '3', { description: 'Theirs' }),
    async () => {
      if (fails) {
        throw new Error('offline')
      }
      return now.saved
    },
  )
  expect(question()).toHaveTextContent(
    'Keep my edits may replace a newer supplier. What was saved since isn’t known yet.',
  )
  fails = false
  await user.click(keepButton())
  await idle()
  expect(saves).toHaveLength(2)
  expect(replaced()).toContain('Supplier description: “Theirs” becomes none')
})

test('editing a kept supplier again names what it replaces, with nothing newer to read', async () => {
  const { user, panel } = await renamedOver((saved) =>
    described(saved, '3', { description: 'Theirs' }),
  )
  await user.click(keepButton())
  await settle()
  // Typed before the kept supplier is sent, so Keep no longer allows it.
  await user.type(within(panel).getByLabelText('Supplier name'), ' AU')
  await idle()
  await refuse(saves[2])
  expect(replaced()).toEqual([
    'Supplier: new supplier “Rare Parts” becomes new supplier “Rare Parts Ltd AU”',
    'Supplier description: “Theirs” becomes none',
  ])

  await user.click(keepButton())
  await idle()
  expect(saves[3]).toMatchObject({
    revision: '3',
    change: { drafts: [{ value: { name: 'Rare Parts Ltd AU', description: '' } }] },
  })
})

test('a conflict over the supplier names both, and keeps what was typed until the operator chooses', async () => {
  const { user, panel } = await renamedOver((saved) => switchedAway(saved, '5'))
  await user.click(keepButton())
  await idle()
  expect(saves[2].change.settings.supplier).toBeDefined()

  // Typed again before that save is answered, so Keep no longer allows it.
  await user.type(within(panel).getByLabelText('Supplier name'), ' AU')
  now.saved = { ...now.saved, revision: '6' }
  await refuse(saves[2])
  expect(replaced()).toContain(
    'Supplier: Mouser Electronics becomes new supplier “Rare Parts Ltd AU”',
  )
  expect(within(panel).getByLabelText('Supplier name')).toHaveValue('Rare Parts Ltd AU')

  await user.click(keepButton())
  await idle()
  expect(saves.at(-1)).toMatchObject({
    revision: '6',
    change: {
      settings: { supplier: { value: { selection: { mode: 'draft' } } } },
      drafts: [{ value: { name: 'Rare Parts Ltd AU' } }],
    },
  })
  expect(question()).toBeFalsy()
})
