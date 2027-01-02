import { act, fireEvent, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { SettingsPorts } from '#/capture/types'
import type { CatalogueClient } from '#/catalogue/types'
import { deferred } from '#/test/deferred'
import { fixtureScope } from '#/test/render'
import { changedValues } from '#/test/saved-settings'
import { createWriteGate } from '#/lifecycle/write-gate'
import {
  batch,
  Host,
  idle,
  installBatchSettingsPanelTest,
  keepButton,
  latest,
  nextSnapshot,
  refuse,
  saves,
  settle,
  setup,
} from '#/test/batch-settings-panel'

installBatchSettingsPanelTest()

test('a logo chosen while what is saved is being read has to be kept again', async () => {
  const read = deferred<CaptureSnapshotDto>()
  const uploadLogo = vi.fn(() => new Promise<never>(() => undefined))
  const { user, panel } = setup({ read: () => read.promise, uploadLogo })
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  const created = nextSnapshot(batch, saves[0])
  await act(async () => saves[0].resolve(created))
  await settle()
  await user.type(within(panel).getByLabelText('Supplier name'), ' Ltd')
  await idle()
  await refuse(saves[1])

  await user.click(keepButton())
  const file = new File(['png'], 'logo.png', { type: 'image/png' })
  await user.upload(within(panel).getByLabelText('Supplier logo (optional)'), file)
  const renamed = (created.reference_drafts ?? []).map((draft) => ({
    ...draft,
    value: { ...draft.value, name: 'Their name' },
  }))
  const newer = { ...created, revision: '5', reference_drafts: renamed } as CaptureSnapshotDto
  await act(async () => read.resolve(newer))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('another change was saved first')
  expect(saves).toHaveLength(2)
  expect(uploadLogo).not.toHaveBeenCalled()
  await user.click(keepButton())
  await settle()
  expect(saves.length + uploadLogo.mock.calls.length).toBe(3)
})

test('a fuzzy supplier suggestion is observed before retention; No supplier keeps it recoverable', async () => {
  const supplier = {
    kind: 'supplier' as const,
    pk: '7',
    name: 'Mouser Electronics',
    description: '',
    manufacturer: false,
  }
  const catalogue = {
    candidates: vi.fn(async () => ({
      model: 'supplier' as const,
      target_context_id: fixtureScope.targetContextId,
      candidates: [supplier],
      coverage: { loaded: 1, total: 1, truncated: false },
    })),
    search: vi.fn(async (_id: string, model: 'location' | 'supplier', q: string) => ({
      model,
      target_context_id: fixtureScope.targetContextId,
      query: q,
      results: [],
      coverage: { loaded: 0, total: 0, truncated: false },
      exact_id: { status: 'not_requested' as const },
    })),
  } as unknown as CatalogueClient
  const observation = {
    id: '70000000-0000-4000-8000-000000000007',
    model: 'company',
    pk: '7',
    target_context_id: fixtureScope.targetContextId,
    label: 'Mouser Electronics',
    mapping: { kind: 'company', supplier: true },
  } as unknown as CaptureObservationDto
  const observe = vi.fn(async () => observation)
  const { user, panel } = setup({ catalogue, observe })
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Mousr')
  await user.click(await screen.findByRole('option', { name: /Mouser Electronics · #7/ }))
  await settle()
  expect(observe).toHaveBeenCalledWith('company', '7', undefined, expect.any(Function))
  expect(saves[0].change.settings.supplier?.value).toEqual({
    absent: false,
    selection: {
      mode: 'existing',
      reference: {
        observation_id: observation.id,
        target_context_id: fixtureScope.targetContextId,
        model: 'company',
        pk: '7',
      },
    },
  })
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  await user.click(within(panel).getByRole('checkbox', { name: 'No supplier' }))
  await settle()
  expect(saves[1].change.settings.supplier?.value).toMatchObject({
    absent: true,
    selection: { mode: 'existing' },
  })
  expect(within(panel).getByRole('combobox', { name: 'Supplier' })).toBeDisabled()
})

test('a refused logo is reported and a replacement file can be chosen', async () => {
  const uploadLogo = vi.fn(async () => {
    throw new IntakeRequestError(415, 'unsupported_media')
  })
  const dirty = vi.fn()
  const { user, panel } = setup({ uploadLogo, onDirtyChange: dirty })
  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(supplier, 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  const file = new File(['png'], 'logo.png', { type: 'image/png' })
  await user.upload(within(panel).getByLabelText('Supplier logo (optional)'), file)
  await settle()
  expect(uploadLogo).toHaveBeenCalledOnce()
  expect(await within(panel).findByText(/The logo was refused/)).toBeVisible()
  expect(within(panel).getByLabelText('Supplier logo (optional)')).toBeEnabled()
  expect(dirty).toHaveBeenLastCalledWith(false)
})

const LOGO = { evidence_id: batch.id, version_id: batch.source_id }

const LOGO_RECEIPT = { evidence_id: LOGO.evidence_id, version: { id: LOGO.version_id } }

/** A new supplier saved at revision 2, and the logo file chosen for it. */
async function supplierWithLogo(props: Parameters<typeof Host>[0]) {
  const view = setup(props)
  const { user, panel } = view
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  const file = new File(['png'], 'logo.png', { type: 'image/png' })
  await user.upload(within(panel).getByLabelText('Supplier logo (optional)'), file)
  await settle()
  return { ...view, file }
}

test('a logo is uploaded over the media’s own revision, and saved over the batch’s', async () => {
  const uploadLogo = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce(LOGO_RECEIPT)
  const mediaRevision = vi.fn().mockResolvedValueOnce('7').mockResolvedValue('8')
  const { user, file } = await supplierWithLogo({ mediaRevision, uploadLogo })
  expect(uploadLogo.mock.calls).toEqual([[file, 'Supplier logo', '7', expect.any(String)]])

  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await idle()
  // The same request, though the media has moved on since.
  expect(uploadLogo.mock.calls[1]).toEqual(uploadLogo.mock.calls[0])
  expect(saves.map((save) => save.revision)).toEqual(['1', '2'])
  expect(saves[1].change.drafts[0]).toMatchObject({ value: { logo: LOGO } })
})

test('a logo chosen while another is unconfirmed is uploaded once that one is refused', async () => {
  const uploadLogo = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('network'))
    .mockRejectedValueOnce(new IntakeRequestError(415, 'unsupported_media'))
    .mockReturnValue(new Promise(() => undefined))
  const { user, panel } = setup({ uploadLogo })
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  const field = within(panel).getByLabelText('Supplier logo (optional)')
  const [first, second] = ['first.png', 'second.png'].map(
    (name) => new File(['png'], name, { type: 'image/png' }),
  )
  await user.upload(field, first)
  await settle()
  await user.upload(field, second)
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await settle()
  expect(uploadLogo.mock.calls.map(([file]) => file)).toEqual([first, first, second])
  expect(within(panel).queryByText(/The logo was refused/)).not.toBeInTheDocument()
})

test('a logo refused because other media was added goes over that once it is kept', async () => {
  const uploadLogo = vi
    .fn()
    .mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
    .mockResolvedValueOnce(LOGO_RECEIPT)
  const mediaRevision = vi.fn().mockResolvedValueOnce('7').mockResolvedValue('8')
  const { user } = await supplierWithLogo({ mediaRevision, uploadLogo })
  await user.click(screen.getByRole('button', { name: /Keep my edits/ }))
  await settle()
  await idle()
  const [refused, kept] = uploadLogo.mock.calls
  expect([refused[2], kept[2]]).toEqual(['7', '8'])
  expect(kept[3]).not.toBe(refused[3])
  expect(saves.at(-1)!.change.drafts[0]).toMatchObject({ value: { logo: LOGO } })
})

test('a supplier kept only for its logo follows what is saved once that logo is refused', async () => {
  const uploadLogo = vi
    .fn()
    .mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
    .mockRejectedValueOnce(new IntakeRequestError(415, 'unsupported_media'))
  const dirty = vi.fn()

  const read = async () => {
    const [{ value, ...record }] = latest!.reference_drafts
    const renamed = { ...record, value: { ...value, name: 'Renamed Parts' } }
    return {
      ...latest!,
      revision: '5',
      reference_drafts: [renamed as CaptureSnapshotDto['reference_drafts'][number]],
    }
  }

  const { user, panel } = await supplierWithLogo({ uploadLogo, read, onDirtyChange: dirty })
  await user.click(keepButton())
  await settle()
  expect(saves[1].change.drafts[0]).toMatchObject({ value: { name: 'Rare Parts' } })
  await act(async () => saves[1].reject(new IntakeRequestError(409, 'stored_data_damaged')))
  await idle()

  expect(uploadLogo).toHaveBeenCalledTimes(2)
  expect(within(panel).getByText(/The logo was refused/)).toBeVisible()
  expect(within(panel).getByRole('textbox', { name: 'Supplier name' })).toHaveValue('Renamed Parts')
  expect(saves).toHaveLength(2)
  expect(dirty).toHaveBeenLastCalledWith(false)
})

test('a logo whose media revision can’t be read is sent once it can', async () => {
  const uploadLogo = vi.fn().mockResolvedValue(LOGO_RECEIPT)
  const mediaRevision = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValue('7')
  const { user } = await supplierWithLogo({ mediaRevision, uploadLogo })
  expect(uploadLogo).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await idle()
  expect(uploadLogo.mock.calls.map((call) => call[2])).toEqual(['7'])
  expect(saves).toHaveLength(2)
})

test('a media revision the server refuses to give keeps the logo for Retry', async () => {
  const uploadLogo = vi.fn().mockResolvedValue(LOGO_RECEIPT)
  const mediaRevision = vi
    .fn()
    .mockRejectedValueOnce(new IntakeRequestError(404, 'not_found'))
    .mockResolvedValue('7')
  const { user, panel } = await supplierWithLogo({ mediaRevision, uploadLogo })
  expect(within(panel).queryByText(/The logo was refused/)).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await idle()
  expect(uploadLogo).toHaveBeenCalledOnce()
})

test('a logo held since access was lost isn’t uploaded by itself when it returns', async () => {
  // The gate holds a read until access returns, so the revision answers only then.
  const gate = createWriteGate()
  const held = deferred<string>()
  const uploadLogo = vi.fn().mockResolvedValue(LOGO_RECEIPT)
  const mediaRevision = vi.fn().mockReturnValueOnce(held.promise).mockResolvedValue('8')
  const { user, panel } = await supplierWithLogo({ gate, mediaRevision, uploadLogo })
  act(() => gate.setAccess(false))
  act(() => gate.setAccess(true))
  await act(async () => held.resolve('7'))
  await idle()
  expect(uploadLogo).not.toHaveBeenCalled()
  expect(within(panel).getByText(/The logo isn’t uploaded yet/)).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Try the same save again' }))
  await idle()
  expect(uploadLogo.mock.calls.map((call) => call[2])).toEqual(['8'])
  expect(saves).toHaveLength(2)
})

test('a logo isn’t uploaded once its form has gone', async () => {
  const read = deferred<string>()
  const uploadLogo = vi.fn().mockResolvedValue(LOGO_RECEIPT)
  const { view } = await supplierWithLogo({ mediaRevision: () => read.promise, uploadLogo })
  view.unmount()
  await act(async () => read.resolve('7'))
  await settle()
  expect(uploadLogo).not.toHaveBeenCalled()
})

test('a logo uploaded while instructions are composed is saved once that ends', async () => {
  const uploaded = deferred<typeof LOGO_RECEIPT>()
  const uploadLogo = vi.fn(() => uploaded.promise as Promise<never>)
  const { panel } = await supplierWithLogo({ uploadLogo })
  const text = within(panel).getByRole('textbox', { name: 'Custom instructions' })

  fireEvent.compositionStart(text)
  await act(async () => uploaded.resolve(LOGO_RECEIPT))
  await idle()
  expect(saves).toHaveLength(1)
  fireEvent.compositionEnd(text)
  await idle()
  expect(saves).toHaveLength(2)
  expect(saves[1].change.drafts[0]).toMatchObject({ value: { logo: LOGO } })
})

test('a logo picked as access is lost is kept, and goes with Try again', async () => {
  const uploadLogo = vi
    .fn<NonNullable<SettingsPorts['uploadLogo']>>()
    .mockRejectedValueOnce(new IntakeRequestError(401, 'sign_in_required'))
    .mockReturnValue(new Promise(() => undefined))
  const { user, panel } = setup({ uploadLogo })
  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(supplier, 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  const file = new File(['png'], 'logo.png', { type: 'image/png' })
  await user.upload(within(panel).getByLabelText('Supplier logo (optional)'), file)
  await settle()
  expect(await within(panel).findByText(/The logo isn’t uploaded yet/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Try the same save again' }))
  await settle()
  expect(uploadLogo).toHaveBeenCalledTimes(2)
  expect(uploadLogo.mock.calls[1][0]).toBe(file)
})

test('a supplier refused for a manufacturer draft’s name says which draft and what to do', async () => {
  const drafted: CaptureSnapshotDto = {
    ...batch,
    catalogue_drafts: [
      {
        draft_id: '60000000-0000-4000-8000-000000000006',
        kind: 'manufacturer',
        value: { name: 'Northbay Crystal' },
        version: '1',
        actor_id: batch.actor_id,
        created_at: '2026-12-11T00:00:00.000Z',
      },
    ],
  }
  const { user, panel } = setup({ initial: drafted })
  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(supplier, 'Northbay Crystal')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Northbay Crystal”' }))
  await settle()
  await act(async () => saves[0].reject(new IntakeRequestError(422, 'company_draft_name_taken')))
  await settle()
  const status = within(panel).getByText(/^Batch settings: Not saved/)
  expect(status).toHaveTextContent(
    'Northbay Crystal is already a new manufacturer in Review, and a batch’s new suppliers and manufacturers can’t share a name. Use one company for both, or rename this supplier.',
  )
  await user.clear(within(panel).getByLabelText('Supplier name'))
  await user.type(within(panel).getByLabelText('Supplier name'), 'Northbay Supply')
  expect(within(panel).queryByText(/already a new manufacturer/)).not.toBeInTheDocument()
})

test('an unconfirmed logo upload says so until the same upload is retried', async () => {
  const uploadLogo = vi
    .fn()
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({ evidence_id: 'e-logo', version: { id: 'v-logo' } })
  const dirty = vi.fn()
  const { user, panel } = setup({ uploadLogo, onDirtyChange: dirty })
  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(supplier, 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  const file = new File(['png'], 'logo.png', { type: 'image/png' })
  await user.upload(within(panel).getByLabelText('Supplier logo (optional)'), file)
  await settle()
  const unconfirmed = 'Logo upload not confirmed. Retry the same upload or reload saved values.'
  expect(await within(panel).findByText(unconfirmed)).toBeVisible()
  // An unconfirmed upload keeps its own recovery, so the notice offers no Discard for it.
  expect(dirty).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await settle()
  expect(uploadLogo).toHaveBeenCalledTimes(2)
  expect(uploadLogo.mock.calls[1][3]).toBe(uploadLogo.mock.calls[0][3])
  expect(within(panel).queryByText(unconfirmed)).not.toBeInTheDocument()
})

function supplierCatalogue() {
  const record = (pk: string, name: string) => ({
    kind: 'supplier' as const,
    pk,
    name,
    description: '',
    manufacturer: false,
  })

  return {
    candidates: vi.fn(async () => ({
      model: 'supplier' as const,
      target_context_id: fixtureScope.targetContextId,
      candidates: [record('7', 'Mouser Electronics'), record('8', 'Digi-Key')],
      coverage: { loaded: 2, total: 2, truncated: false },
    })),
    search: vi.fn(async (_id: string, model: 'location' | 'supplier', q: string) => ({
      model,
      target_context_id: fixtureScope.targetContextId,
      query: q,
      results: [],
      coverage: { loaded: 0, total: 0, truncated: false },
      exact_id: { status: 'not_requested' as const },
    })),
  } as unknown as CatalogueClient
}

function observation(pk: string): CaptureObservationDto {
  return {
    id: `70000000-0000-4000-8000-${pk.padStart(12, '0')}`,
    model: 'company',
    pk,
    target_context_id: fixtureScope.targetContextId,
    label: `Supplier ${pk}`,
    mapping: { kind: 'company', supplier: true },
  } as unknown as CaptureObservationDto
}

test('a late supplier observation never overrides a newer No supplier or newer selection', async () => {
  const pending = new Map<string, (value: CaptureObservationDto) => void>()
  const observe = vi.fn(
    (_model: string, pk: string) =>
      new Promise<CaptureObservationDto | null>((resolve) => pending.set(pk, resolve)),
  )
  const { user, panel } = setup({ catalogue: supplierCatalogue(), observe })
  const picker = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(picker, 'Mous')
  await user.click(await screen.findByRole('option', { name: /Mouser Electronics · #7/ }))
  await user.click(within(panel).getByRole('checkbox', { name: 'No supplier' }))
  await act(async () => pending.get('7')!(observation('7')))
  await idle()
  expect(saves.map((item) => item.change.settings.supplier?.value)).toEqual([
    { absent: true, selection: { mode: 'unset' } },
  ])
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await user.click(within(panel).getByRole('checkbox', { name: 'No supplier' }))
  await idle()
  await act(async () => saves[1].resolve(nextSnapshot(batch, saves[1])))
  await user.type(picker, 'Mous')
  await user.click(await screen.findByRole('option', { name: /Mouser Electronics · #7/ }))
  await user.type(picker, 'Digi')
  await user.click(await screen.findByRole('option', { name: /Digi-Key · #8/ }))
  await act(async () => pending.get('8')!(observation('8')))
  await act(async () => pending.get('7')!(observation('7')))
  await idle()
  expect(saves.at(-1)!.change.settings.supplier?.value).toMatchObject({
    absent: false,
    selection: { mode: 'existing', reference: { pk: '8' } },
  })
})

test('a late location observation keeps a supplier draft created while it was pending', async () => {
  let release = () => undefined as void

  const location = {
    kind: 'location' as const,
    pk: '41',
    name: 'Drawer',
    description: '',
    path: 'Bench/Drawer',
    parent_pk: null,
    structural: false,
  }
  const catalogue = {
    candidates: vi.fn(async (_id: string, model: 'location' | 'supplier') => ({
      model,
      target_context_id: fixtureScope.targetContextId,
      candidates: model === 'location' ? [location] : [],
      coverage: { loaded: 1, total: 1, truncated: false },
    })),
    search: supplierCatalogue().search,
  } as unknown as CatalogueClient
  const observe = vi.fn(
    (model: string, pk: string) =>
      new Promise<CaptureObservationDto | null>((resolve) => {
        release = () =>
          resolve({ ...observation(pk), model, mapping: { kind: 'location' } } as never)
      }),
  )
  const { user, panel } = setup({ catalogue, observe })
  await user.type(within(panel).getByRole('combobox', { name: 'Default location' }), 'Draw')
  await user.click(await screen.findByRole('option', { name: /Drawer/ }))
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await act(async () => release())
  await idle()
  for (let index = 0; index < saves.length; index += 1) {
    await act(async () => saves[index].resolve(nextSnapshot(batch, saves[index])))
    await idle()
  }
  const sent = Object.assign({}, ...saves.map(({ change }) => changedValues(change)))
  expect(sent).toMatchObject({
    default_location: { mode: 'set', value: { pk: '41' } },
    supplier: { selection: { mode: 'draft' } },
  })
  expect(latest!.reference_drafts.map((item) => item.kind)).toEqual(['company'])
})

function countingCatalogue() {
  const candidates = vi.fn<CatalogueClient['candidates']>(async (_batchId, model) => ({
    model,
    target_context_id: fixtureScope.targetContextId,
    candidates:
      model === 'supplier'
        ? [
            {
              kind: 'supplier',
              pk: '7',
              name: 'Mouser Electronics',
              description: '',
              manufacturer: false,
            },
          ]
        : [
            {
              kind: 'location',
              pk: '11',
              name: 'Drawer 4',
              description: '',
              path: 'Bench/Drawer 4',
              parent_pk: null,
              structural: false,
            },
          ],
    coverage: { loaded: 1, total: 1, truncated: false },
  }))
  const search = vi.fn<CatalogueClient['search']>(async (_batchId, model, query) => ({
    model,
    target_context_id: fixtureScope.targetContextId,
    query,
    results: [],
    coverage: { loaded: 0, total: 0, truncated: false },
    exact_id: { status: 'not_requested' as const },
  }))
  return {
    candidates,
    search,
    client: { candidates, search } as unknown as CatalogueClient,
  }
}

const batchWithSavedChoices: CaptureSnapshotDto = {
  ...batch,
  defaults: {
    location: {
      mode: 'set',
      value: {
        observation_id: 'obs-loc-11',
        target_context_id: fixtureScope.targetContextId,
        model: 'location',
        pk: '11',
      },
    },
  },
  settings_intent: {
    version: '1',
    actor_id: batch.actor_id,
    created_at: '2026-11-03T00:00:00Z',
    default_location_draft: null,
    value: {
      supplier: {
        absent: false,
        selection: {
          mode: 'existing',
          reference: {
            observation_id: 'obs-sup-7',
            target_context_id: fixtureScope.targetContextId,
            model: 'company',
            pk: '7',
          },
        },
      },
      order: {
        reference: { mode: 'none' },
        purchase_date: { mode: 'none' },
      },
      shared_tags: { manual: [], auto: false },
    },
  },
  reference_drafts: [],
  observations: [
    {
      id: 'obs-loc-11',
      target_context_id: fixtureScope.targetContextId,
      model: 'location',
      pk: '11',
      label: 'Drawer 4',
      observed_at: '2026-11-03T00:00:00Z',
    },
    {
      id: 'obs-sup-7',
      target_context_id: fixtureScope.targetContextId,
      model: 'company',
      pk: '7',
      label: 'Mouser Electronics',
      observed_at: '2026-11-03T00:00:00Z',
    },
  ],
}

test('cold mount, focusing a closed field, and clearing a saved choice make zero catalogue candidate calls', async () => {
  const { candidates, client } = countingCatalogue()
  const { user, panel } = setup({ initial: batchWithSavedChoices, catalogue: client })
  await settle()

  expect(within(panel).getByText('Drawer 4 · #11')).toBeVisible()
  expect(within(panel).getByText('Mouser Electronics · #7')).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(0)

  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  act(() => supplier.focus())
  await settle()
  expect(candidates).toHaveBeenCalledTimes(0)

  await user.click(within(panel).getByRole('button', { name: 'Remove default location' }))
  await user.click(within(panel).getByRole('checkbox', { name: 'No supplier' }))
  await settle()
  expect(candidates).toHaveBeenCalledTimes(0)
})

test('disabled fields make zero catalogue candidate calls', async () => {
  const { candidates, client } = countingCatalogue()
  const { panel } = setup({
    initial: batchWithSavedChoices,
    connected: false,
    catalogue: client,
  })
  await settle()

  expect(within(panel).getByRole('combobox', { name: 'Supplier' })).toBeDisabled()
  expect(within(panel).getByRole('combobox', { name: 'Default location' })).toBeDisabled()
  expect(candidates).toHaveBeenCalledTimes(0)
})

test('opening Supplier by pointer requests only suppliers, and opening Default location by keyboard requests only locations', async () => {
  const { candidates, client } = countingCatalogue()
  const { user, panel } = setup({ initial: batchWithSavedChoices, catalogue: client })
  await settle()
  expect(candidates).toHaveBeenCalledTimes(0)

  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.click(supplier)
  expect(await screen.findByRole('option', { name: /Mouser Electronics · #7/ })).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(1)
  expect(candidates).toHaveBeenLastCalledWith(batch.id, 'supplier')

  await user.keyboard('{Escape}')
  const location = within(panel).getByRole('combobox', { name: 'Default location' })
  act(() => location.focus())
  await user.keyboard('{ArrowDown}')
  expect(await screen.findByRole('option', { name: /Drawer 4 · #11/ })).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(2)
  expect(candidates).toHaveBeenLastCalledWith(batch.id, 'location')
})

test('opening Default location and Parent location shares one location candidate request', async () => {
  const { candidates, client } = countingCatalogue()
  const batchWithLocationDraft: CaptureSnapshotDto = {
    ...batch,
    defaults: { location: { mode: 'unset' } },
    settings_intent: {
      version: '1',
      actor_id: batch.actor_id,
      created_at: '2026-11-03T00:00:00Z',
      default_location_draft: 'draft-loc-1',
      value: {
        supplier: { absent: true, selection: { mode: 'unset' } },
        order: {
          reference: { mode: 'none' },
          purchase_date: { mode: 'none' },
        },
        shared_tags: { manual: [], auto: false },
      },
    },
    reference_drafts: [
      {
        draft_id: 'draft-loc-1',
        kind: 'location',
        version: '1',
        actor_id: batch.actor_id,
        created_at: '2026-11-03T00:00:00Z',
        value: { name: 'New Shelf', description: '', parent: null },
      },
    ],
  }
  const { user, panel } = setup({ initial: batchWithLocationDraft, catalogue: client })
  await settle()
  expect(candidates).toHaveBeenCalledTimes(0)

  await user.click(within(panel).getByRole('combobox', { name: 'Default location' }))
  expect(await screen.findByRole('option', { name: /Drawer 4 · #11/ })).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(1)
  expect(candidates).toHaveBeenLastCalledWith(batch.id, 'location')

  await user.keyboard('{Escape}')
  await user.click(within(panel).getByRole('combobox', { name: 'Parent location' }))
  expect(await screen.findByRole('option', { name: /Drawer 4 · #11/ })).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(1)
})
