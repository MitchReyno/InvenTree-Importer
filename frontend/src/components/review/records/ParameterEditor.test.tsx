import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ReloadContext } from '#/context'
import { parameterValue } from '#/edits/part-parameter'
import { specOf } from '#/records/model'
import { drawLive } from '#/test/live-batch'
import { partA, readBatch, ref } from '#/test/records-stage'
import { ParameterEditor } from './ParameterEditor'

const composition = {
  template: ref(903, 'parameter_template'),
  category_mapping: ref(905, 'category_parameter'),
  value: 'Carbon',
}
const value = parameterValue(partA, composition, 'Composition')

const change = (operation: object) => ({
  kind: 'record',
  target: { kind: 'parameter', part_subject_id: partA, template_pk: '201' },
  operation,
})

const button = (name: string) => screen.getByRole('button', { name })

const box = () => screen.getByRole('textbox', { name: 'Composition' })

function show() {
  const report = vi.fn()
  let given = composition
  const page = drawLive((batch, save) => {
    given = (specOf(batch, partA)?.parameters[0] as typeof composition | undefined) ?? given
    return (
      <ReloadContext.Provider value={async () => true}>
        <ParameterEditor
          batch={batch}
          partId={partA}
          parameter={given}
          save={save}
          disabled={false}
          report={report}
        />
      </ReloadContext.Provider>
    )
  })
  return { ...page, report }
}

test('a value is saved trimmed, over the one it replaces', async () => {
  const { changes } = show()
  expect(button('Save Composition')).toBeDisabled()
  await userEvent.clear(box())
  // An empty value isn’t a value; the parameter is removed instead.
  expect(button('Save Composition')).toBeDisabled()
  await userEvent.type(box(), ' Metal film ')
  await userEvent.click(button('Save Composition'))
  expect(changes()).toEqual([
    change({ op: 'set_parameter', ...composition, value: 'Metal film', base: composition }),
  ])
})

test('a parameter is removed as it was read, with what was typed for it', async () => {
  const { changes, edits } = show()
  await userEvent.type(box(), ' film')
  await userEvent.click(button('Remove Composition'))
  expect(changes()).toEqual([change({ op: 'remove_parameter', base: composition })])
  expect(edits.unsaved(value.key)).toBe(false)
})

test('a value is saved in the mapping the Part’s category has now', async () => {
  const { changes, server, read } = show()
  await userEvent.type(box(), ' film')
  const spec = specOf(server.read(), partA)!
  // Another client moved the Part to Capacitors, which maps the same template.
  const moved = { ...composition, category_mapping: ref(907, 'category_parameter') }
  server.record({
    kind: 'record',
    target: { kind: 'part', part_subject_id: partA },
    operation: {
      op: 'set_category',
      reference: ref(902, 'category'),
      parameter_mappings: [{ template_pk: '201', category_mapping: moved.category_mapping }],
      drop_parameters: [],
      base: spec.category,
    },
  })
  read()
  expect(screen.queryByRole('group', { name: /changed since/ })).toBeNull()
  await userEvent.click(button('Save Composition'))
  expect(changes()).toEqual([
    change({ op: 'set_parameter', ...moved, value: 'Carbon film', base: moved }),
  ])
})

test('a refused removal says nothing more once a later save is accepted', async () => {
  const { server } = show()

  const retry = () => screen.queryByRole('button', { name: /^Load current values/ })

  // Another client changed it, so the removal is refused.
  server.other(value as never, 'Ceramic')
  await userEvent.click(button('Remove Composition'))
  expect(retry()).toBeVisible()
  server.other(value as never, 'Carbon')
  await userEvent.type(box(), ' film')
  await userEvent.click(button('Save Composition'))
  expect(retry()).toBeNull()
})

test('a value saved elsewhere must be kept or taken first', async () => {
  const { report, savedElsewhere } = show()
  await userEvent.type(box(), ' film')
  savedElsewhere(value, 'Ceramic')
  expect(
    screen.getByRole('group', { name: 'Composition changed since you started editing' }),
  ).toHaveTextContent('now Ceramic.')
  expect(button('Save Composition')).toBeDisabled()
  await userEvent.click(button('Use the saved one'))
  expect(box()).toHaveValue('Ceramic')
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a parameter that went keeps what was typed for it, turned off', async () => {
  const { server, read } = show()
  await userEvent.type(box(), ' film')
  const spec = specOf(readBatch, partA)!
  server.record({
    kind: 'record',
    target: { kind: 'parameter', part_subject_id: partA, template_pk: '201' },
    operation: { op: 'remove_parameter', base: spec.parameters[0]! },
  })
  read()
  expect(box()).toBeDisabled()
  expect(box()).toHaveValue('Carbon film')
  expect(button('Save Composition')).toBeDisabled()
})
