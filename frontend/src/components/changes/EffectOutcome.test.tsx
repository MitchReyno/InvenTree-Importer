import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { SupportedEffectResultDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { EffectOutcome } from './EffectOutcome'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const result = (certainty: 'confirmed' | 'unknown'): SupportedEffectResultDto => ({
  operation_key: id(1),
  part_subject_id: id(2),
  kind: 'create_location',
  label: 'Create new stock location',
  dependencies: [],
  inputs: { name: 'Reel shelf', description: '', parent: '43' },
  certainty,
  remote_pks: certainty === 'confirmed' ? ['12001'] : [],
  verification: null,
  recovery_action: null,
})

test('a confirmed new record is named and an uncertain one stays unresolved', () => {
  const view = render(
    <EffectOutcome effect={result('confirmed')} busy={false} recover={() => {}} />,
  )
  expect(screen.getByText('Created new location #12001')).toBeVisible()
  view.unmount()
  render(<EffectOutcome effect={result('unknown')} busy={false} recover={() => {}} />)
  expect(
    screen.getByText(
      'The new location may have been created; it is never created again for this draft',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('link', { name: /Fix in Review/ })).not.toBeInTheDocument()
})

const fill = (extra: Partial<SupportedEffectResultDto>): SupportedEffectResultDto => ({
  operation_key: id(3),
  part_subject_id: id(2),
  kind: 'parameter_fill',
  label: 'Fill Frequency on MCU-0012',
  dependencies: [],
  inputs: { part: '144', template: '205', data: '16 MHz' },
  certainty: 'none',
  remote_pks: [],
  verification: null,
  recovery_action: null,
  ...extra,
})

test('a recorded conflict says why nothing was written, and offers no retry', () => {
  render(
    <EffectOutcome
      effect={fill({ conflict: 'parameter_filled', recovery_action: 'resume_effect' })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'Not written: the parameter’s empty value was filled in InvenTree before this run could fill it. Nothing was changed, and it isn’t sent again.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

test('an effect needing manual inspection tells the operator to check the Part in InvenTree', () => {
  render(
    <EffectOutcome
      effect={fill({
        kind: 'datasheet_fill',
        label: 'Add datasheet to MCU-0012',
        certainty: 'unknown',
        manual_inspection: true,
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'It isn’t known whether this was written, and nothing here can check it. Look at Part 144 in InvenTree. It is never sent again.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})
