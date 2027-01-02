import { describe, expect, it } from 'vitest'
import {
  validate,
  type CaptureObservationDto,
  type CapturePartSpecDto,
  type RecordChangeDto,
} from '@invimport/contracts'
import { captureLot, captureSnapshot, nextCapture, TEST_IDS } from '@invimport/contracts/testing'
import {
  companiesFor,
  mappingsFor,
  observed,
  partName,
  partTemplates,
  referenceTo,
  refusal,
  scopeText,
  specOf,
} from './model'

const id = (n: number) => `20000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const PART = id(1)
const OTHER = id(2)
const LEGACY = id(3)

const observation = (
  n: number,
  pk: string,
  mapping: NonNullable<CaptureObservationDto['mapping']>,
): CaptureObservationDto => ({
  id: id(n),
  model: mapping.kind,
  pk,
  label: `${mapping.kind} ${pk}`,
  target_context_id: TEST_IDS.targetContext,
  observed_at: '2026-12-11T00:00:00.000Z',
  mapping,
})

const template = (
  n: number,
  pk: string,
  change: { enabled?: boolean; model_type?: 'part.part' | null },
) =>
  observation(n, pk, {
    kind: 'parameter_template',
    enabled: true,
    model_type: 'part.part',
    ...change,
  })

const RESISTORS = observation(20, '81', { kind: 'category' })
const RESISTANCE = template(21, '201', {})
const ANY_MODEL = template(22, '202', { model_type: null })
const DISABLED = template(23, '203', { enabled: false })
const LINK = observation(25, '301', {
  kind: 'category_parameter',
  category_id: '81',
  template_id: '201',
})
const MAKER = observation(26, '12', { kind: 'company', manufacturer: true, supplier: false })
const SELLER = observation(27, '13', { kind: 'company', manufacturer: false, supplier: true })

const ref = <M extends CaptureObservationDto['model']>(item: CaptureObservationDto, model: M) => ({
  observation_id: item.id,
  target_context_id: item.target_context_id,
  model,
  pk: item.pk,
})

const spec = (change: Partial<CapturePartSpecDto> = {}): CapturePartSpecDto => ({
  name: 'Carbon film resistor',
  category: ref(RESISTORS, 'category'),
  parameters: [
    {
      template: ref(RESISTANCE, 'parameter_template'),
      category_mapping: ref(LINK, 'category_parameter'),
      value: '10 kΩ',
    },
  ],
  manufacturer: { company: ref(MAKER, 'company'), mpn: 'R-10' },
  supplier: null,
  tags: [],
  ...change,
})

/** Two new Parts by one maker, each used by a lot, and one Part still undecided. */
const batch = nextCapture(captureSnapshot(), { events: 8, batch: 1 }, (read) => ({
  ...read,
  observations: [RESISTORS, RESISTANCE, ANY_MODEL, DISABLED, LINK, MAKER, SELLER],
  parts: [
    { id: PART, label: 'Resistor', revision: '1', choice: { mode: 'create', spec: spec() } },
    {
      id: OTHER,
      label: 'Another',
      revision: '1',
      choice: { mode: 'create', spec: spec({ name: 'Wirewound resistor' }) },
    },
    { id: LEGACY, label: 'Undecided', revision: '1', choice: { mode: 'unset' } },
  ],
  lots: [
    captureLot({ id: id(11), part_subject_id: PART }),
    captureLot({ id: id(12), part_subject_id: PART }),
    captureLot({ id: id(13), part_subject_id: OTHER }),
  ],
}))

const PART_TARGET = { kind: 'part', part_subject_id: PART } as const

describe('naming what an edit reaches', () => {
  it('names a Part by its new name, else its label', () => {
    expect(partName(batch, PART)).toBe('Carbon film resistor')
    expect(partName(batch, LEGACY)).toBe('Undecided')
    expect(partName(batch, id(99))).toBe('a Part')
    expect(specOf(batch, PART)?.name).toBe('Carbon film resistor')
    expect(specOf(batch, LEGACY)).toBeNull()
  })

  it('counts the lots behind one Part, or names several', () => {
    expect(scopeText(batch, PART_TARGET)).toBe('Applies to Carbon film resistor, used by 2 lots.')
    expect(scopeText(batch, { kind: 'part', part_subject_id: OTHER })).toBe(
      'Applies to Wirewound resistor, used by 1 lot.',
    )
    expect(scopeText(batch, { kind: 'company', role: 'manufacturer', pk: '12' })).toBe(
      'Applies to 2 Parts (Carbon film resistor, Wirewound resistor), used by 3 lots.',
    )
    expect(scopeText(batch, { kind: 'part', part_subject_id: id(99) })).toBe(
      'This record is no longer in the batch.',
    )
  })
})

describe('refusal', () => {
  const refused = (
    operation: RecordChangeDto['operation'],
    target: RecordChangeDto['target'] = PART_TARGET,
  ) => {
    const change: RecordChangeDto = { kind: 'record', target, operation }
    validate('RecordChange', change)

    return refusal(batch, change)
  }

  it('passes an edit that applies', () => {
    expect(refused({ op: 'set_name', value: 'Resistor', base: 'Carbon film resistor' })).toBeNull()
  })

  it('names the Part that stands in the way', () => {
    expect(refused({ op: 'set_name', value: 'Resistor', base: 'Something older' })).toBe(
      '“Carbon film resistor” was saved since you started editing it. Load current values, then choose again.',
    )
    expect(
      refused(
        { op: 'set_name', value: 'Resistor', base: 'Undecided' },
        { kind: 'part', part_subject_id: LEGACY },
      ),
    ).toBe('“Undecided” needs a decision before it can be edited.')
  })

  it('says what is wrong with a record, where no Part is', () => {
    const base = { company: ref(MAKER, 'company'), mpn: 'R-10' }

    expect(
      refused(
        { op: 'set_mpn', company: ref(SELLER, 'company'), mpn: 'R-10', base },
        { kind: 'manufacturer_part', part_subject_id: PART },
      ),
    ).toBe('That company is not observed in this role.')
    expect(
      refused(
        { op: 'set_name', value: 'Resistor', base: 'Gone' },
        { kind: 'part', part_subject_id: id(99) },
      ),
    ).toBe('This record is no longer in the batch.')
  })

  it('has words for a refusal it does not know', () => {
    const maker = { kind: 'manufacturer_part', part_subject_id: PART } as const

    expect(refused({ op: 'set_name', value: 'Resistor' }, maker)).toBe(
      'This edit cannot be applied.',
    )
  })

  it('hides no fault of its own as a refusal', () => {
    const change: RecordChangeDto = {
      kind: 'record',
      target: PART_TARGET,
      operation: { op: 'set_name', value: 'Resistor' },
    }

    expect(() => refusal(undefined as never, change)).toThrow(TypeError)
  })
})

describe('what a batch has observed', () => {
  const pks = (items: readonly CaptureObservationDto[]) => items.map((item) => item.pk)

  it('offers the templates a Part can use', () => {
    expect(pks(observed(batch, 'parameter_template'))).toEqual(['201', '202', '203'])
    expect(pks(partTemplates(batch))).toEqual(['201', '202'])
  })

  it('offers each company in its own role', () => {
    expect(pks(companiesFor(batch, 'manufacturer'))).toEqual(['12'])
    expect(pks(companiesFor(batch, 'supplier'))).toEqual(['13'])
  })

  it('finds a link by both its category and its template', () => {
    expect(pks(mappingsFor(batch, '81', '201'))).toEqual(['301'])
    expect(mappingsFor(batch, '82', '201')).toEqual([])
    expect(mappingsFor(batch, '81', '202')).toEqual([])

    // InvenTree has since given the mapping another template.
    const [before] = mappingsFor(batch, '81', '201')
    const since = {
      ...before,
      id: id(99),
      mapping: { kind: 'category_parameter' as const, category_id: '81', template_id: '202' },
    }
    const reread = { ...batch, observations: [...batch.observations, since] }
    expect(mappingsFor(reread, '81', '201')).toEqual([])
    expect(mappingsFor(reread, '81', '202')).toEqual([since])
  })

  it('leaves out one read without its details', () => {
    const { mapping: _mapping, ...plain } = MAKER
    const unmapped = { ...batch, observations: [plain] }
    validate('CaptureSnapshot', unmapped)

    expect(observed(unmapped, 'company')).toEqual([])
  })

  it('refers to one by the observation it came from', () => {
    const [maker] = companiesFor(batch, 'manufacturer')

    expect(referenceTo(maker)).toEqual(ref(MAKER, 'company'))
  })
})
