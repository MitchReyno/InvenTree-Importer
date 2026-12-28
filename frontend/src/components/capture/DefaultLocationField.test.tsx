import { useState } from 'react'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type {
  CaptureDefaultLocationSettingDto,
  CaptureObservationDto,
  CaptureReferenceDraftDto,
  CatalogueRecordDto,
} from '@invimport/contracts'
import type { CaptureObserve, Snapshot } from '#/capture/types'
import { deferred } from '#/test/deferred'
import { batch, context, observedLocation } from '#/test/operator-review'
import { pickerText, pickOption, searchAndPick } from '#/test/picker'
import { render } from '#/test/render'
import { DefaultLocationField } from './DefaultLocationField'

type Props = Parameters<typeof DefaultLocationField>[0]

const DRAFT = '00000000-0000-4000-8000-0000000000d1'

const place = (pk: string, name: string): CatalogueRecordDto => ({
  kind: 'location',
  pk,
  name,
  description: '',
  path: `Lab/${name}`,
  parent_pk: null,
  structural: false,
})

const catalogue = {
  candidates: [place('43', 'Drawer 4'), place('44', 'Shelf 5')],
  coverage: { loaded: 2, total: 2, truncated: false },
  status: 'ready',
  search: vi.fn(async () => ({ results: [], exact: null })),
  onMenuOpen: vi.fn(),
  onMenuClose: vi.fn(),
} as unknown as Props['catalogue']

const seen = (pk: string) =>
  ({
    id: `e0000000-0000-4000-8000-0000000000${pk}`,
    model: 'location',
    pk,
    target_context_id: context,
    label: `Location ${pk}`,
    observed_at: '2026-11-02T12:00:00Z',
  }) as CaptureObservationDto

const reference = (pk: string) => ({
  observation_id: seen(pk).id,
  target_context_id: context,
  model: 'location',
  pk,
})

const draft = (value: object = {}): CaptureReferenceDraftDto =>
  ({
    draft_id: DRAFT,
    kind: 'location',
    value: { name: 'Shelf 9', description: '', parent: null, ...value },
  }) as CaptureReferenceDraftDto

const set: CaptureDefaultLocationSettingDto = {
  mode: 'set',
  value: {
    observation_id: observedLocation,
    target_context_id: context,
    model: 'location',
    pk: '43',
  },
}
const drafted: CaptureDefaultLocationSettingDto = { mode: 'draft', draft_id: DRAFT }

function show(
  start: CaptureDefaultLocationSettingDto,
  drafts: CaptureReferenceDraftDto[] = [],
  observe: (model: string, pk: string) => Promise<CaptureObservationDto | null> = async (_, pk) =>
    seen(pk),
) {
  const onChange = vi.fn()
  const onTextEdit = vi.fn()
  const latest = { drafts }

  function Field() {
    const [held, setHeld] = useState({ value: start, drafts })
    latest.drafts = held.drafts
    return (
      <DefaultLocationField
        batch={batch as Snapshot}
        value={held.value}
        drafts={held.drafts}
        currentDrafts={() => latest.drafts}
        catalogue={catalogue}
        observe={observe as unknown as CaptureObserve}
        disabled={false}
        onTextEdit={onTextEdit}
        onChange={(value, next) => {
          onChange(value, next)
          latest.drafts = next
          setHeld({ value, drafts: next })
        }}
      />
    )
  }

  render(<Field />)

  return { onChange, onTextEdit }
}

const button = (name: string) => screen.queryByRole('button', { name })

const pick = (name: string, option: RegExp) => pickOption(userEvent.setup(), name, option)

test('an existing location is read before it is chosen', async () => {
  const { onChange } = show({ mode: 'unset' })
  expect(button('Remove default location')).toBeNull()
  expect(screen.queryByText(/^Saved as explicitly/)).toBeNull()
  await pick('Default location', /^Shelf 5/)
  expect(onChange.mock.calls).toEqual([[{ mode: 'set', value: reference('44') }, []]])
})

test('one that can’t be read keeps the previous choice, and says so', async () => {
  const { onChange } = show(set, [], async () => null)
  expect(pickerText('Default location')).toContain('Drawer 4')
  await pick('Default location', /^Shelf 5/)
  expect(onChange).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('The previous choice is kept.')

  // Removing it settles the problem: there is no previous choice left to keep.
  await userEvent.click(button('Remove default location')!)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('only the latest of two choices is applied, whichever is read first', async () => {
  const reads = new Map<string, ReturnType<typeof deferred<CaptureObservationDto | null>>>()
  const { onChange } = show({ mode: 'unset' }, [], (_, pk) => {
    const read = deferred<CaptureObservationDto | null>()
    reads.set(pk, read)
    return read.promise
  })
  await pick('Default location', /^Drawer 4/)
  await pick('Default location', /^Shelf 5/)
  await act(async () => reads.get('44')!.resolve(seen('44')))
  await act(async () => reads.get('43')!.resolve(seen('43')))
  expect(onChange.mock.calls).toEqual([[{ mode: 'set', value: reference('44') }, []]])
})

test('removing the location drops a choice still being read', async () => {
  const read = deferred<CaptureObservationDto | null>()
  const { onChange } = show(set, [], () => read.promise)
  await pick('Default location', /^Shelf 5/)
  await userEvent.click(button('Remove default location')!)
  await act(async () => read.resolve(seen('44')))
  expect(onChange.mock.calls).toEqual([[{ mode: 'unset' }, []]])
})

test('a new location is drafted by name, then described', async () => {
  const { onChange, onTextEdit } = show({ mode: 'unset' })
  await searchAndPick(userEvent.setup(), 'Default location', 'Shelf 9', /New location/)
  const [value, [created]] = onChange.mock.lastCall!
  expect(value).toEqual({ mode: 'draft', draft_id: created.draft_id })
  expect(created.value).toEqual({ name: 'Shelf 9', description: '', parent: null })

  const form = within(screen.getByRole('group', { name: /^New location · not created yet/ }))
  await userEvent.type(form.getByRole('textbox', { name: 'Location description' }), 'Top')
  expect(onTextEdit).toHaveBeenCalledTimes(3)
  expect(onChange).toHaveBeenLastCalledWith(value, [
    { ...created, value: { ...created.value, description: 'Top' } },
  ])
})

test('a parent read while the name is typed keeps what was typed', async () => {
  const read = deferred<CaptureObservationDto | null>()
  const other = { ...draft(), draft_id: '00000000-0000-4000-8000-0000000000d2' }
  const { onChange } = show(drafted, [other, draft()], () => read.promise)
  await pick('Parent location', /^Drawer 4/)
  await userEvent.type(screen.getByRole('textbox', { name: 'Location name' }), 'b')
  await act(async () => read.resolve(seen('43')))
  // Another draft of the batch is left as it was.
  expect(onChange).toHaveBeenLastCalledWith(drafted, [
    other,
    draft({ name: 'Shelf 9b', parent: reference('43') }),
  ])
})

test('a parent can be taken away, even one still being read', async () => {
  const read = deferred<CaptureObservationDto | null>()
  const { onChange } = show(drafted, [draft({ parent: reference('43') })], () => read.promise)
  expect(pickerText('Parent location')).toContain('#43')
  await pick('Parent location', /^Shelf 5/)
  await userEvent.click(button('No parent location')!)
  await act(async () => read.resolve(seen('44')))
  expect(onChange.mock.calls).toEqual([[drafted, [draft()]]])
  expect(button('No parent location')).toBeNull()
})

test('a parent that can’t be read keeps the one before, until that is taken away', async () => {
  const { onChange } = show(drafted, [draft({ parent: reference('43') })], async () => null)
  await pick('Parent location', /^Shelf 5/)
  expect(screen.getByRole('alert')).toHaveTextContent('The previous choice is kept.')
  expect(onChange).not.toHaveBeenCalled()
  await userEvent.click(button('No parent location')!)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a parent refused after its draft was removed says nothing', async () => {
  const read = deferred<CaptureObservationDto | null>()
  show(drafted, [draft()], () => read.promise)
  await pick('Parent location', /^Drawer 4/)
  await userEvent.click(button('Remove default location')!)
  await searchAndPick(userEvent.setup(), 'Default location', 'Shelf 10', /New location/)
  await act(async () => read.resolve(null))
  expect(screen.queryByRole('alert')).toBeNull()
})

test('choosing an existing location drops a parent still being read', async () => {
  const parent = deferred<CaptureObservationDto | null>()
  const { onChange } = show(drafted, [draft()], async (_, pk) =>
    pk === '43' ? parent.promise : seen(pk),
  )
  await pick('Parent location', /^Drawer 4/)
  await pick('Default location', /^Shelf 5/)
  await act(async () => parent.resolve(seen('43')))
  expect(onChange.mock.calls).toEqual([[{ mode: 'set', value: reference('44') }, [draft()]]])
})

test('taking the parent away leaves the location’s own refusal', async () => {
  show(drafted, [draft({ parent: reference('43') })], async () => null)
  await pick('Default location', /^Shelf 5/)
  await userEvent.click(button('No parent location')!)
  expect(screen.getByRole('alert')).toHaveTextContent('The previous choice is kept.')
})

test.each([
  ['unknown', /^Saved as explicitly unknown/],
  ['clear', /^Saved as explicitly no location/],
] as const)('an older “%s” default says what it was saved as', (mode, words) => {
  show({ mode })
  expect(screen.getByText(words)).toBeVisible()
  expect(button('Remove default location')).toBeNull()
})
