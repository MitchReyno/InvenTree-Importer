import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import type { CaptureEditDto, CaptureObservationDto } from '@invimport/contracts'
import { addedParameter, NO_PARAMETER, type AddedParameter } from '#/edits/part-parameter'
import { specOf } from '#/records/model'
import { deferred } from '#/test/deferred'
import { withRead } from '#/test/edit-server'
import {
  mappingObservation,
  observationOf,
  readId,
  template,
  unanswered,
  withRemapped,
} from '#/test/inventree-picks'
import { drawLive } from '#/test/live-batch'
import { listedOptions, picker, pickerText, pickOption } from '#/test/picker'
import { draftedRecord, id, partA, readBatch, ref, withDrafts } from '#/test/records-stage'
import { NewParameter } from './NewParameter'

const added = addedParameter(partA)

const kind = {
  template: ref(904, 'parameter_template'),
  category_mapping: ref(906, 'category_parameter'),
}

const ofKind = (value: string): AddedParameter => ({
  template: { reference: kind.template, label: 'Resistor type' },
  mapping: kind.category_mapping,
  value,
})

const change = (pk: string, operation: object) => ({
  kind: 'record',
  target: { kind: 'parameter', part_subject_id: partA, template_pk: pk },
  operation: { op: 'set_parameter', ...operation },
})

const button = (name: string) => screen.getByRole('button', { name })

const box = () => screen.getByRole('textbox', { name: 'Value' })

function show(start = readBatch, inventree?: Parameters<typeof drawLive>[2]) {
  const report = vi.fn()

  function Form({ batch }: { batch: typeof readBatch }) {
    const [open, setOpen] = useState(true)
    return (
      <>
        <button onClick={() => setOpen(false)}>Other tab</button>
        {open && (
          <NewParameter
            batch={batch}
            partId={partA}
            spec={specOf(batch, partA) ?? specOf(start, partA)!}
            disabled={false}
            report={report}
          />
        )}
      </>
    )
  }

  const page = drawLive((batch) => <Form batch={batch} />, start, inventree)
  return { ...page, report, user: userEvent.setup() }
}

type User = ReturnType<typeof show>['user']

/** Fills the form in for Resistor type. */
async function fill(user: User, value: string) {
  await pickOption(user, 'Add a parameter', 'Resistor type')
  await pickOption(user, 'Mapping in this category', 'Category 81 / template 202')
  await user.type(box(), value)
}

test('a parameter the Part lacks is added with its mapping', async () => {
  const { changes, report, user } = show()
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull()
  await user.click(picker('Add a parameter'))
  // Composition is on the Part already, and Legacy note is turned off in InvenTree.
  expect(listedOptions()).toEqual(['Not chosen', 'Resistor type'])
  await user.keyboard('{Escape}')
  await fill(user, 'Film ')
  expect(report).toHaveBeenLastCalledWith(true, expect.anything())
  await user.click(button('Add parameter'))
  expect(changes()).toEqual([change('202', { ...kind, value: 'Film', base: null })])
  expect(report).toHaveBeenLastCalledWith(false)
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull()
})

test('one needs a mapping and a value', async () => {
  const { user } = show()
  await pickOption(user, 'Add a parameter', 'Resistor type')
  await user.type(box(), 'Film')
  expect(button('Add parameter')).toBeDisabled()
  await pickOption(user, 'Mapping in this category', 'Category 81 / template 202')
  expect(button('Add parameter')).toBeEnabled()
  await user.clear(box())
  expect(button('Add parameter')).toBeDisabled()
})

test('no template chosen leaves nothing unsaved', async () => {
  const { report, user } = show()
  await fill(user, 'Film')
  await pickOption(user, 'Add a parameter', 'Not chosen')
  expect(report).toHaveBeenLastCalledWith(false)
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull()
})

test('one added elsewhere meanwhile isn’t replaced unseen', async () => {
  const { changes, savedElsewhere, user } = show()
  await fill(user, 'Film')
  savedElsewhere(added, ofKind('Wirewound'))
  expect(
    screen.getByRole('group', { name: 'Resistor type changed since you started editing' }),
  ).toHaveTextContent('now Wirewound.')
  expect(button('Add parameter')).toBeDisabled()
  await user.click(button('Keep mine'))
  await user.click(button('Add parameter'))
  expect(changes()).toEqual([
    change('202', { ...kind, value: 'Film', base: { ...kind, value: 'Wirewound' } }),
  ])
})

test('mine is kept over one added from another read of the same template', async () => {
  const start = withRead(readBatch, {
    ...readBatch.observations.find((item) => item.id === kind.template.observation_id)!,
    id: id(950),
  })
  // The form offers the newest read, and the other tab has the older.
  const mine = { ...kind.template, observation_id: id(950) }
  const { changes, savedElsewhere, server, user } = show(start)
  await fill(user, 'Film')
  savedElsewhere(added, ofKind('Wirewound'))
  await user.click(button('Keep mine'))
  await user.click(button('Add parameter'))
  const saved = { ...kind, template: mine, value: 'Film' }
  expect(changes()).toEqual([change('202', { ...saved, base: { ...kind, value: 'Wirewound' } })])
  expect(specOf(server.read(), partA)!.parameters).toContainEqual(saved)
})

test('one kept over another that is then removed says the Part has none', async () => {
  const { read, savedElsewhere, server, user } = show()
  await fill(user, 'Film')
  savedElsewhere(added, ofKind('Wirewound'))
  await user.click(button('Keep mine'))
  const { operation: _, ...target } = change('202', {})
  server.record({
    ...target,
    operation: { op: 'remove_parameter', base: { ...kind, value: 'Wirewound' } },
  } as CaptureEditDto['change'])
  read()
  expect(screen.getByRole('group', { name: /^Resistor type changed/ })).toHaveTextContent(
    'now not on this Part.',
  )
})

test('no other template is chosen until the answer, or it would take the value being saved', async () => {
  const { hold, user } = show()
  await fill(user, 'Film')
  const answer = deferred<void>()
  hold(answer.promise)
  await user.click(button('Add parameter'))
  expect(picker('Add a parameter')).toBeDisabled()
  await act(async () => answer.resolve())
  expect(picker('Add a parameter')).toBeEnabled()
})

test('no answer empties the form while its field is in use', async () => {
  const { changes, hold, user } = show()
  await fill(user, 'Film')
  const answer = deferred<void>()
  hold(answer.promise)
  await user.click(button('Add parameter'))
  await user.click(box())
  await act(async () => answer.resolve())
  await user.keyboard(' 2')
  expect(box()).toHaveValue('Film 2')
  await user.click(button('Add parameter'))
  expect(changes()[1]).toEqual(
    change('202', { ...kind, value: 'Film 2', base: { ...kind, value: 'Film' } }),
  )
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull()
})

type Page = ReturnType<typeof show>

test.each<[string, (page: Page) => Promise<void> | void]>([
  ['moving on', ({ user }) => user.tab()],
  // A browser sends this when its tab or window loses the focus. The field stays the active one.
  ['another window', () => void fireEvent.blur(box())],
  ['another page tab', ({ user }) => user.click(button('Other tab'))],
  ['another parameter', ({ user }) => user.click(picker('Add a parameter'))],
  [
    'the Part going',
    ({ server, read }) => {
      server.takePart()
      read()
      server.givePart()
      read()
    },
  ],
])('one added elsewhere just the same stays until its field is left: %s', async (_, leave) => {
  const page = show()
  await fill(page.user, 'Film')
  page.savedElsewhere(added, ofKind('Film'))
  expect(page.report).toHaveBeenLastCalledWith(false)
  expect(box()).toHaveValue('Film')
  expect(button('Add parameter')).toBeDisabled()
  await leave(page)
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull()
  expect(page.edits.look(added, NO_PARAMETER).value).toEqual(NO_PARAMETER)
})

const tolerance = template('401', 'Tolerance', '%')

test('a template found in InvenTree can be chosen, unless the Part already uses it', async () => {
  const { user, observe } = show(readBatch, {
    inventree: [template('201', 'Composition'), tolerance],
  })
  await user.click(picker('Add a parameter'))
  await screen.findByRole('option', { name: 'Tolerance · % (#401)' })
  expect(screen.queryByRole('option', { name: /^Composition/ })).toBeNull()
  await user.keyboard('{Escape}')
  await pickOption(user, 'Add a parameter', 'Tolerance · % (#401)')
  expect(observe).toHaveBeenCalledExactlyOnceWith(
    'parameter_template',
    '401',
    undefined,
    expect.any(Function),
  )
  expect(picker('Mapping in this category')).toBeVisible()
})

test('the mapping waits while another template is being read', async () => {
  const { user } = show(readBatch, { inventree: [tolerance], read: unanswered })
  await fill(user, 'Film')
  expect(button('Add parameter')).toBeEnabled()
  await pickOption(user, 'Add a parameter', 'Tolerance · % (#401)')
  expect(button('Add parameter')).toBeDisabled()
  expect(picker('Mapping in this category')).toBeDisabled()
})

const mapping = { pk: '501', category: '81', template: '401' }

/** The form with Tolerance chosen, and its mapping's read left to the test. */
async function readingMapping() {
  const slow = deferred<CaptureObservationDto | null>()
  const page = show(readBatch, {
    inventree: [tolerance],
    mappings: [mapping],
    read: async (model) =>
      model === 'category_parameter' ? slow.promise : observationOf(tolerance, readBatch),
  })
  await pickOption(page.user, 'Add a parameter', 'Tolerance · % (#401)')
  await pickOption(page.user, 'Mapping in this category', 'Category 81 / template 401 (#501)')
  return { ...page, land: () => slow.resolve(mappingObservation(mapping, readBatch)) }
}

test('its mapping is found in InvenTree too, and nothing is added until it is read', async () => {
  const { changes, land, user } = await readingMapping()
  await user.type(box(), '1')
  expect(button('Add parameter')).toBeDisabled()
  await act(async () => land())
  await user.click(button('Add parameter'))

  const read = (pk: string, model: string) => ({
    observation_id: readId(pk),
    target_context_id: readBatch.target_context_id,
    model,
    pk,
  })

  expect(changes()).toEqual([
    change('401', {
      template: read('401', 'parameter_template'),
      category_mapping: read('501', 'category_parameter'),
      value: '1',
      base: null,
    }),
  ])
})

test('typing just as a mapping was read keeps both', async () => {
  const { edits, land, user } = await readingMapping()
  await user.type(box(), '1')
  const view = edits.look(added, ofKind(''))
  await act(async () => {
    land()
    await vi.waitFor(() => expect(edits.look(added, view.value).value.mapping).not.toBeNull())
    // What this form was last drawn with still has no mapping.
    edits.type(added, '12', view.saved)
  })
  expect(box()).toHaveValue('12')
  expect(pickerText('Mapping in this category')).toBe('Category 81 / template 401')
  expect(button('Add parameter')).toBeEnabled()
})

test('a mapping’s read that ends first doesn’t end the wait for a template', async () => {
  const own = { pk: '311', category: '81', template: '202' }
  const slow = deferred<CaptureObservationDto | null>()
  const start = {
    ...readBatch,
    observations: readBatch.observations.filter(({ model }) => model !== 'category_parameter'),
  }
  const { user } = show(start, {
    inventree: [tolerance],
    mappings: [own],
    read: (model) => (model === 'category_parameter' ? slow.promise : new Promise(() => {})),
  })
  await pickOption(user, 'Add a parameter', 'Resistor type')
  await user.type(box(), 'Film')
  await pickOption(user, 'Mapping in this category', 'Category 81 / template 202 (#311)')
  await pickOption(user, 'Add a parameter', 'Tolerance · % (#401)')
  await act(async () => slow.resolve(mappingObservation(own, start)))
  expect(pickerText('Mapping in this category')).toBe('Category 81 / template 202')
  expect(button('Add parameter')).toBeDisabled()
})

test('a mapping read again for another template can’t be added with', async () => {
  const { server, read, user } = show()
  await fill(user, 'Film')
  expect(button('Add parameter')).toBeEnabled()
  server.change((now) => withRemapped(now, '311', '299'))
  read()
  expect(screen.getByRole('alert')).toHaveTextContent('isn’t for this category and template now')
  expect(button('Add parameter')).toBeDisabled()
})

test('a template whose draft is retired elsewhere is still named, with what was typed', async () => {
  const drafted = withDrafts(
    readBatch,
    draftedRecord({
      draft_id: id(950),
      kind: 'parameter_template',
      value: { name: 'Coating', units: null, choices: [], checkbox: false },
    }),
  )
  const { edits, report, server, read, user } = show(drafted)
  await pickOption(user, 'Add a parameter', 'Coating (new)')
  await user.type(box(), 'Epoxy')
  server.change((now) => withDrafts(now))
  read()
  expect(screen.getByRole('alert')).toHaveTextContent('Coating (new) was retired')
  expect(box()).toHaveValue('Epoxy')
  expect(box()).toBeDisabled()
  expect(button('Add parameter')).toBeDisabled()

  await pickOption(user, 'Add a parameter', 'Resistor type')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(box()).toHaveValue('Epoxy')
  expect(edits.unsaved(added.key)).toBe(true)

  await pickOption(user, 'Add a parameter', 'Not chosen')
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a template still being read doesn’t come back once the parameter is discarded', async () => {
  const slow = deferred<CaptureObservationDto | null>()
  const { edits, report, user } = show(readBatch, {
    inventree: [tolerance],
    read: () => slow.promise,
  })
  await fill(user, 'Film')
  await pickOption(user, 'Add a parameter', 'Tolerance · % (#401)')
  act(() => edits.discard(added.key))
  await act(async () => slow.resolve(observationOf(tolerance, readBatch)))
  expect(report).toHaveBeenLastCalledWith(false)
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull()
})

test('a template picked again after a discard is used, whatever became of the first read', async () => {
  const never = new Promise<CaptureObservationDto | null>(() => {})
  const reads = [never, Promise.resolve(observationOf(tolerance, readBatch))]
  const { edits, user } = show(readBatch, { inventree: [tolerance], read: () => reads.shift()! })
  await pickOption(user, 'Add a parameter', 'Tolerance · % (#401)')
  act(() => edits.discard(added.key))
  await pickOption(user, 'Add a parameter', 'Tolerance · % (#401)')
  expect(await screen.findByRole('textbox', { name: 'Value' })).toBeEnabled()
})

test('a parameter for a retired template can be discarded', async () => {
  const drafted = withDrafts(
    readBatch,
    draftedRecord({
      draft_id: id(950),
      kind: 'parameter_template',
      value: { name: 'Coating', units: null, choices: [], checkbox: false },
    }),
  )
  const { report, server, read, user } = show(drafted)
  await pickOption(user, 'Add a parameter', 'Coating (new)')
  server.change((now) => withDrafts(now))
  read()
  await user.click(button('Discard new parameter'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(report).toHaveBeenLastCalledWith(false)
})
