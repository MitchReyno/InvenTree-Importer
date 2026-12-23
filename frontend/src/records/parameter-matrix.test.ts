import { describe, expect, it } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { parameterMatrix } from './parameter-matrix'

const ref = (id: string, pk: string, model: string) => ({
  observation_id: id,
  target_context_id: 't',
  model,
  pk,
})

const part = (id: string, label: string, parameters: [string, string, string][]) => ({
  id,
  label,
  choice: {
    mode: 'create',
    spec: {
      name: label,
      category: ref('res', '81', 'category'),
      parameters: parameters.map(([obs, pk, value]) => ({
        template: ref(obs, pk, 'parameter_template'),
        category_mapping: ref('cm', '1', 'category_parameter'),
        value,
      })),
      manufacturer: null,
      supplier: null,
      tags: [],
    },
  },
})

const batch = {
  observations: [
    { id: 'res', label: 'Resistors' },
    { id: 'ohm', label: 'Resistance' },
    { id: 'tol', label: 'Tolerance' },
  ],
  parts: [
    part('a', 'Resistor A', [
      ['ohm', '1', '10k'],
      ['tol', '2', '1%'],
    ]),
    part('b', 'Resistor B', [['ohm', '1', '4.7k']]),
  ],
} as unknown as CaptureSnapshotDto

const record = (value: Partial<BatchRecordDto>) =>
  ({ fields: [], lot_ids: [], state: 'new', ...value }) as BatchRecordDto

const records = [
  record({
    key: 'parameter:a:2',
    type: 'parameter',
    target: { kind: 'parameter', part_subject_id: 'a', template_pk: '2' },
    fields: [{ name: 'value', value: '1%', origin: { kind: 'operator' } }],
  } as never),
]

describe('parameterMatrix', () => {
  it('shows an agent’s accepted value the captured spec does not hold, and stops calling it missing', () => {
    const accepted = record({
      key: 'parameter:b:2',
      type: 'parameter',
      target: { kind: 'parameter', part_subject_id: 'b', template_pk: '2' },
      fields: [
        {
          name: 'value',
          value: '5%',
          origin: { kind: 'step', step: 'research', proposal_id: 'p', used: 'accepted' },
        },
      ],
    } as never)
    const wattage = record({
      ...accepted,
      key: 'parameter:b:3',
      target: { kind: 'parameter', part_subject_id: 'b', template_pk: '3' },
    } as never)
    const template = record({
      key: 'parameter_template:3',
      type: 'parameter_template',
      label: 'Power rating',
      target: null,
      mapped: { model: 'parameter_template', pk: '3' },
    } as never)
    const [group] = parameterMatrix(batch, [...records, accepted, wattage, template])
    const row = group.rows.find((item) => item.partId === 'b')!
    expect(row.cells['2']).toEqual({
      value: '5%',
      recordKey: 'parameter:b:2',
      missing: false,
      added: false,
      outcome: { used: 'accepted', reasons: undefined },
    })
    // A template only an accepted value uses still gets its column.
    expect(group.templates).toContainEqual({ pk: '3', label: 'Power rating' })
  })

  it('names an unconfirmed value’s template from its proposal, as the batch has no record of it', () => {
    const unconfirmed = record({
      key: 'parameter:b:4',
      type: 'parameter',
      target: { kind: 'parameter', part_subject_id: 'b', template_pk: '4' },
      fields: [
        {
          name: 'value',
          value: 'SOD-123',
          origin: {
            kind: 'step',
            step: 'research',
            proposal_id: 'p',
            used: 'provisional',
            reasons: ['medium'],
          },
        },
      ],
    } as never)
    const part = record({
      key: 'part:b',
      type: 'part',
      target: { kind: 'part', part_subject_id: 'b' },
      proposed_values: [{ field: 'parameter', template_pk: '4', label: 'Package' }],
    } as never)
    const [group] = parameterMatrix(batch, [part, ...records, unconfirmed])
    expect(group.templates).toContainEqual({ pk: '4', label: 'Package' })
    const row = group.rows.find((item) => item.partId === 'b')!
    expect(row.cells['4'].outcome).toEqual({ used: 'provisional', reasons: ['medium'] })
  })

  it('lays each category out as Parts by templates, marking missing and added values', () => {
    const groups = parameterMatrix(batch, records)
    expect(groups).toHaveLength(1)
    const [group] = groups
    expect(group.category).toBe('Resistors')
    expect(group.templates).toEqual([
      { pk: '1', label: 'Resistance' },
      { pk: '2', label: 'Tolerance' },
    ])
    expect(group.rows.map((row) => row.label)).toEqual(['Resistor A', 'Resistor B'])
    expect(group.rows[0].cells['2']).toMatchObject({ value: '1%', added: true })
    expect(group.rows[1].cells['2']).toMatchObject({ missing: true })
  })

  it('marks a value whose sources disagree, and a template the category needs that no Part has', () => {
    const conflicted = [
      record({
        key: 'parameter:b:1',
        type: 'parameter',
        target: { kind: 'parameter', part_subject_id: 'b', template_pk: '1' },
        fields: [
          {
            name: 'value',
            value: '4.7k',
            origin: {
              kind: 'step',
              step: 'research',
              proposal_id: 'p',
              source_kind: 'label',
              confidence: 'medium',
              alternatives: [{ value: '4.75k', source_kind: 'distributor_page' }],
              chosen_because: 'Using the label.',
            },
          },
        ],
      } as never),
      record({
        key: 'part:a',
        type: 'part',
        target: { kind: 'part', part_subject_id: 'a' },
        required_missing: [{ template_pk: '9', name: 'Power', reason: 'Not in the datasheet.' }],
      } as never),
    ]
    const [group] = parameterMatrix(batch, conflicted)
    expect(group.templates.map((template) => template.label)).toEqual([
      'Resistance',
      'Tolerance',
      'Power',
    ])
    expect(group.templates[2]).toMatchObject({ required: true })
    expect(group.rows[0].cells['9']).toMatchObject({
      missing: true,
      required: true,
      reason: 'Not in the datasheet.',
    })
    // A Part without the template is missing it too, but its step did not say why.
    expect(group.rows[1].cells['9']).toMatchObject({ missing: true, required: true })
    expect(group.rows[1].cells['1'].conflict).toMatchObject({
      used: { value: '4.7k', source_kind: 'label' },
      alternatives: [{ value: '4.75k', source_kind: 'distributor_page' }],
      because: 'Using the label.',
      step: 'research',
      template: ref('ohm', '1', 'parameter_template'),
      categoryMapping: ref('cm', '1', 'category_parameter'),
    })
    expect(group.rows[0].cells['1'].conflict).toBeUndefined()
  })

  it('carries the step’s level and sources summary, and leaves a value without them bare', () => {
    const sources = {
      count: 1,
      kinds: [],
      entries: [],
      conflict: false,
      conflicting: 0,
      others: [],
    }
    const said = [
      record({
        key: 'parameter:b:1',
        type: 'parameter',
        target: { kind: 'parameter', part_subject_id: 'b', template_pk: '1' },
        fields: [
          {
            name: 'value',
            value: '4.7k',
            origin: {
              kind: 'step',
              step: 'research',
              proposal_id: 'p',
              confidence: 'high',
              sources,
            },
          },
        ],
      } as never),
      record({
        key: 'parameter:a:1',
        type: 'parameter',
        target: { kind: 'parameter', part_subject_id: 'a', template_pk: '1' },
        fields: [
          {
            name: 'value',
            value: '10k',
            origin: { kind: 'step', step: 'research', proposal_id: 'p' },
          },
        ],
      } as never),
    ]
    const [group] = parameterMatrix(batch, said)

    expect(group.rows[1].cells['1'].said).toEqual({ step: 'research', confidence: 'high', sources })
    expect(group.rows[0].cells['1'].said).toBeUndefined()
  })

  it('marks no conflict when the alternative is the shown value', () => {
    const same = record({
      key: 'parameter:b:1',
      type: 'parameter',
      target: { kind: 'parameter', part_subject_id: 'b', template_pk: '1' },
      fields: [
        {
          name: 'value',
          value: '4.7k',
          origin: {
            kind: 'step',
            step: 'research',
            proposal_id: 'p',
            confidence: 'high',
            alternatives: [{ value: '4.7k', source_kind: 'distributor_page' }],
            sources: {
              count: 2,
              kinds: [],
              entries: [],
              conflict: false,
              conflicting: 0,
              others: [],
            },
          },
        },
      ],
    } as never)

    const [group] = parameterMatrix(batch, [same])

    expect(group.rows[1].cells['1'].conflict).toBeUndefined()
  })

  it('lists only the alternatives that differ from the shown value', () => {
    const mixed = record({
      key: 'parameter:b:1',
      type: 'parameter',
      target: { kind: 'parameter', part_subject_id: 'b', template_pk: '1' },
      fields: [
        {
          name: 'value',
          value: '4.7k',
          origin: {
            kind: 'step',
            step: 'research',
            proposal_id: 'p',
            confidence: 'medium',
            alternatives: [
              { value: '4.7k', source_kind: 'label' },
              { value: '4.75k', source_kind: 'distributor_page' },
            ],
            sources: {
              count: 1,
              kinds: [],
              entries: [],
              conflict: true,
              conflicting: 2,
              others: [
                {
                  value: '4.75k',
                  from: [{ step: 'research', proposal_id: 'p', alternative: true, sources: [] }],
                },
              ],
            },
          },
        },
      ],
    } as never)

    const [group] = parameterMatrix(batch, [mixed])

    expect(group.rows[1].cells['1'].conflict?.alternatives).toEqual([
      { value: '4.75k', source_kind: 'distributor_page' },
    ])
  })
})
