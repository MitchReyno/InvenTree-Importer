import { useState } from 'react'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type {
  CaptureObservationDto,
  CaptureReferenceDraftDto,
  CatalogueRecordDto,
} from '@invimport/contracts'
import type { CaptureObserve, Snapshot } from '#/capture/types'
import { deferred } from '#/test/deferred'
import { batch, context } from '#/test/operator-review'
import { picker, pickerText, pickOption, searchAndPick } from '#/test/picker'
import { render } from '#/test/render'
import { SupplierField, type LogoUpload } from './SupplierField'

type Props = Parameters<typeof SupplierField>[0]
type CompanyDraft = Extract<CaptureReferenceDraftDto, { kind: 'company' }>

const DRAFT = '00000000-0000-4000-8000-0000000000d1'

const company = (pk: string, name: string): CatalogueRecordDto => ({
  kind: 'supplier',
  pk,
  name,
  description: '',
  manufacturer: false,
})

const catalogue = {
  candidates: [company('7', 'Mouser Electronics'), company('8', 'Rockby')],
  coverage: { loaded: 2, total: 2, truncated: false },
  status: 'ready',
  search: vi.fn(async () => ({ results: [], exact: null })),
  onMenuOpen: vi.fn(),
  onMenuClose: vi.fn(),
} as unknown as Props['catalogue']

const seen = (pk: string, supplier = true) =>
  ({
    id: `e0000000-0000-4000-8000-00000000000${pk}`,
    model: 'company',
    pk,
    target_context_id: context,
    mapping: { kind: 'company', supplier, manufacturer: !supplier },
  }) as unknown as CaptureObservationDto

const existing = (pk: string): Props['value'] => ({
  absent: false,
  selection: {
    mode: 'existing',
    reference: {
      observation_id: seen(pk).id,
      target_context_id: context,
      model: 'company',
      pk,
    },
  },
})

const none: Props['value'] = { absent: false, selection: { mode: 'unset' } }
const drafted: Props['value'] = { absent: false, selection: { mode: 'draft', draft_id: DRAFT } }

const draft = (value: Partial<CompanyDraft['value']> = {}): CompanyDraft => ({
  draft_id: DRAFT,
  kind: 'company',
  value: { name: 'Altronics', description: '', also_manufacturer: false, logo: null, ...value },
})

function show(
  start: Props['value'],
  {
    drafts = [],
    observe = async (_: string, pk: string) => seen(pk),
    logo = { state: 'idle' },
    onUploadLogo,
  }: {
    drafts?: CaptureReferenceDraftDto[]
    observe?: (model: string, pk: string) => Promise<CaptureObservationDto | null>
    logo?: LogoUpload
    onUploadLogo?: Props['onUploadLogo']
  } = {},
) {
  const onChange = vi.fn()

  function SupplierSetting() {
    const [held, setHeld] = useState({ value: start, drafts })
    return (
      <SupplierField
        batch={batch as Snapshot}
        value={held.value}
        drafts={held.drafts}
        currentDrafts={() => held.drafts}
        catalogue={catalogue}
        observe={observe as unknown as CaptureObserve}
        disabled={false}
        logo={logo}
        onUploadLogo={onUploadLogo}
        onTextEdit={vi.fn()}
        onChange={(value, next) => {
          onChange(value, next)
          setHeld({ value, drafts: next })
        }}
      />
    )
  }

  render(<SupplierSetting />)

  return onChange
}

const pick = (option: RegExp) => pickOption(userEvent.setup(), 'Supplier', option)

const box = (name: string) => screen.getByRole('checkbox', { name })

const refused = 'The selected supplier could not be confirmed. The previous choice is kept.'

test('an existing supplier is read before it is chosen', async () => {
  const onChange = show(none)
  await pick(/^Rockby/)
  expect(onChange.mock.calls).toEqual([[existing('8'), []]])
  expect(screen.queryByRole('alert')).toBeNull()
})

test.each<[string, CaptureObservationDto | null]>([
  ['can’t be read', null],
  ['only makes parts', seen('8', false)],
])('a company that %s isn’t chosen', async (_case, answer) => {
  const onChange = show(existing('7'), { observe: async () => answer })
  await pick(/^Rockby/)
  expect(onChange).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent(refused)

  // Another choice settles the problem.
  await userEvent.click(box('No supplier'))
  expect(screen.queryByRole('alert')).toBeNull()
})

test('No supplier keeps the choice for later, and drops one still being read', async () => {
  const read = deferred<CaptureObservationDto | null>()
  const onChange = show(existing('7'), { observe: () => read.promise })
  await pick(/^Rockby/)
  await userEvent.click(box('No supplier'))
  await act(async () => read.resolve(seen('8')))
  expect(onChange.mock.calls).toEqual([[{ ...existing('7'), absent: true }, []]])
  expect(picker('Supplier')).toBeDisabled()
  expect(screen.getByText(/^No supplier is recorded\. Uncheck No supplier/)).toBeInTheDocument()

  await userEvent.click(box('No supplier'))
  expect(onChange).toHaveBeenLastCalledWith(existing('7'), [])
  expect(picker('Supplier')).toBeEnabled()
  expect(screen.queryByText(/^No supplier is recorded/)).toBeNull()
  expect(pickerText('Supplier')).toContain('#7')
})

test('a new supplier is drafted by name, then edited beside other drafts', async () => {
  const other = { ...draft(), draft_id: '00000000-0000-4000-8000-0000000000d2' }
  const onChange = show(none, { drafts: [other] })
  await searchAndPick(userEvent.setup(), 'Supplier', 'Jaycar', /New supplier/)
  const [value, [kept, created]] = onChange.mock.lastCall!
  expect(kept).toBe(other)
  expect(value).toEqual({
    absent: false,
    selection: { mode: 'draft', draft_id: created.draft_id },
  })
  expect(created.value).toEqual(draft({ name: 'Jaycar' }).value)

  const form = within(screen.getByRole('group', { name: /^New supplier · not created yet/ }))
  await userEvent.click(form.getByRole('checkbox', { name: 'Also set as manufacturer' }))
  expect(onChange).toHaveBeenLastCalledWith(value, [
    other,
    { ...created, value: { ...created.value, also_manufacturer: true } },
  ])
  // Finding a logo isn't built yet, so the choice can't be made.
  await userEvent.click(form.getByRole('checkbox', { name: 'Find automatically' }))
  expect(form.getByRole('checkbox', { name: 'Find automatically' })).not.toBeChecked()
})

test('a new supplier the batch still has is used again, not drafted twice', async () => {
  const other = draft({ name: 'Jaycar', description: 'Kept for a Part' })
  const onChange = show(none, { drafts: [other] })
  await searchAndPick(userEvent.setup(), 'Supplier', 'Jaycar', /New supplier/)
  expect(onChange.mock.lastCall).toEqual([
    { absent: false, selection: { mode: 'draft', draft_id: DRAFT } },
    [other],
  ])
})

test('a logo is uploaded for the draft it was chosen on', async () => {
  const onUploadLogo = vi.fn()
  show(drafted, { drafts: [draft()], onUploadLogo })
  expect(screen.getByText('No logo uploaded.')).toBeVisible()
  const file = new File(['logo'], 'logo.png', { type: 'image/png' })
  await userEvent.upload(screen.getByLabelText('Supplier logo (optional)'), file)
  expect(onUploadLogo.mock.calls).toEqual([[file, DRAFT]])
})

test.each<[string, LogoUpload, boolean]>([
  ['Uploading logo…', { state: 'uploading' }, true],
  ['The logo is too large.', { state: 'failed', message: 'The logo is too large.' }, true],
  ['Logo upload is unavailable.', { state: 'idle' }, false],
])('the logo says where it stands: %s', (words, logo, configured) => {
  show(drafted, { drafts: [draft()], logo, onUploadLogo: configured ? vi.fn() : undefined })
  expect(screen.getByText(words)).toBeVisible()
  expect(screen.queryAllByRole('alert')).toHaveLength(logo.state === 'failed' ? 1 : 0)
  const field = screen.getByLabelText('Supplier logo (optional)')
  expect((field as HTMLInputElement).disabled).toBe(logo.state !== 'failed')
})

test('an uploaded logo can be left out', async () => {
  const logo = { evidence_id: DRAFT, version_id: seen('8').id }
  const onChange = show(drafted, { drafts: [draft({ logo })], onUploadLogo: vi.fn() })
  expect(screen.getByText('Logo uploaded and retained with this batch.')).toBeVisible()
  await userEvent.click(box('Use uploaded logo'))
  expect(onChange).toHaveBeenLastCalledWith(drafted, [draft()])
  expect(screen.queryByRole('checkbox', { name: 'Use uploaded logo' })).toBeNull()
})

test('with No supplier recorded the draft can’t be edited', () => {
  show({ ...drafted, absent: true }, { drafts: [draft()], onUploadLogo: vi.fn() })
  expect(screen.getByRole('textbox', { name: 'Supplier name' })).toBeDisabled()
  expect(box('Also set as manufacturer')).toBeDisabled()
})
