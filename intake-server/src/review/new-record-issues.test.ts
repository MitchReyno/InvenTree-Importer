import { validate, type CapturePartSpecDto, type ManualIssueDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import {
  cataloguePlan,
  draftBindings,
  DRAFTED_SPEC,
  DRAFTS,
  type CatalogueRecords,
} from '#test/support/catalogue-plan.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { logicalEffectKey } from '#/execution/effects/effects-plan.ts'
import type { TemplateValues } from '#/inventory/parameter-values.ts'
import type { ManualMaterial } from './model.ts'
import { SUPPLIER, supplierBinding } from '#test/support/new-supplier.ts'
import {
  batchRecordTextIssues,
  draftedValueIssues,
  existingTemplateIssues,
  partTextIssues,
  repeatedParameterIssues,
  type ReadTemplate,
} from './new-record-issues.ts'

const LOTS = [id(101), id(102)]
/** The longest name and units InvenTree's template schema allows. */
const LONG_NAME = '𝄞'.repeat(100)
const LONG_UNITS = '𝄞'.repeat(25)
const PRIOR = { runId: id(901), intentId: id(902), pk: '610' }
const [PULL_UP, GRADED, EXISTING] = DRAFTED_SPEC.parameters

/** Two lots of the plan's new Part, and one of another. */
function newPart(records: CatalogueRecords = {}) {
  const { parts } = cataloguePlan(records).plan
  const effects = [...LOTS, id(103)].map((lot, at) => ({
    lot_id: lot,
    part_operation_key: logicalEffectKey(at < 2 ? parts[0]!.subjectId : id(402), 'create_part'),
  })) as ManualMaterial['effects']
  return [{ effects }, parts, [...draftBindings(records).values()]] as const
}

/** Each issue's message, all of them valid and on each of the Part's lots. */
function messages(issues: ManualIssueDto[], code: string) {
  for (const issue of issues) {
    validate('ManualIssue', issue)
    assert.strictEqual(issue.code, code)
  }
  const [first, second] = LOTS.map((lot) =>
    issues.filter(({ lot_id: of }) => of === lot).map(({ message }) => message),
  )
  assert.deepEqual(first, second)
  assert.lengthOf(issues, first!.length * 2)
  return first!
}

describe('new-record-issues', () => {
  describe('the text of a new Part', () => {
    const { template: observed } = EXISTING!
    assert(!('draft_id' in observed))
    const snapshot = {
      observations: [
        {
          id: observed.observation_id,
          target_context_id: observed.target_context_id,
          model: observed.model,
          pk: observed.pk,
          label: 'Resistor value',
          observed_at: '2026-12-01T00:00:00.000Z',
        },
      ],
      catalogue_drafts: [],
      reference_drafts: [],
    }
    const said = (spec: Partial<CapturePartSpecDto>, observations = snapshot.observations) => {
      const [material, parts] = newPart()
      const changed = parts.map((part) => ({ ...part, spec: { ...part.spec, ...spec } }))
      const issues = partTextIssues(material, changed, { ...snapshot, observations })
      return messages(issues, 'part_text_unsupported')
    }

    test('is named by its field where InvenTree would refuse it', () => {
      const { manufacturer, supplier } = DRAFTED_SPEC
      for (const [spec, field] of [
        [{ name: 'If<Imax' }, 'name'],
        [{ description: '25&deg;C' }, 'description'],
        [{ parameters: [{ ...EXISTING!, value: '<b>5' }] }, 'value for “Resistor value”'],
        [{ manufacturer: { ...manufacturer!, mpn: 'a</b' } }, 'MPN'],
        [{ supplier: { ...(supplier ?? manufacturer!), sku: 'a&amp;b' } }, 'SKU'],
      ] as [Partial<CapturePartSpecDto>, string][]) {
        const [message, ...others] = said(spec)
        assert.isEmpty(others, field)
        assert.include(message, `its ${field} would be read as HTML. Put a space`)
      }
      assert.lengthOf(said({ name: '<b>', description: '<i>' }), 2)
    })

    test('is named by its field where it is longer than InvenTree takes', () => {
      const { manufacturer } = DRAFTED_SPEC
      const supplier = { draft_id: id(701), kind: 'company' as const }
      // An astral character counts once, as InvenTree's database counts it.
      const longest = `${'M'.repeat(99)}𝄞`
      const named = (text: string): [Partial<CapturePartSpecDto>, string][] => [
        [{ name: text }, 'name'],
        [{ manufacturer: { ...manufacturer!, mpn: text } }, 'MPN'],
        [{ supplier: { company: supplier, sku: text } }, 'SKU'],
      ]
      for (const [spec, field] of named(longest)) {
        assert.isEmpty(said(spec), field)
      }
      for (const [spec, field] of named(`${longest}M`)) {
        assert.deepEqual(said(spec), [
          `This lot’s new Part: its ${field} has 101 characters, and InvenTree takes at most 100. Shorten it.`,
        ])
      }
      // A value or description has a longer limit, which Capture keeps.
      const value = 'V'.repeat(256)
      assert.isEmpty(said({ description: 'D'.repeat(250), parameters: [{ ...EXISTING!, value }] }))
      const [material, parts] = newPart({ partPrior: PRIOR, spec: { name: `${longest}M` } })
      assert.isEmpty(partTextIssues(material, parts, snapshot))
    })

    test('may not be empty once cleaned', () => {
      assert.include(said({ name: '' })[0], 'its name holds only characters InvenTree removes')
    })

    test('has no issue when InvenTree takes it, or an earlier run made the Part', () => {
      assert.isEmpty(said({ name: 'R&D, 5 V < 6 V' }))
      const [material, parts] = newPart({ partPrior: PRIOR, spec: { name: '<b>' } })
      assert.isEmpty(partTextIssues(material, parts, snapshot))
    })

    test('fits an issue however long the parameter’s name', () => {
      const observations = [{ ...snapshot.observations[0]!, label: LONG_NAME }]
      assert.lengthOf(said({ parameters: [{ ...EXISTING!, value: '<b>' }] }, observations), 1)
    })
  })

  test('the text of the batch’s new location and supplier is checked', () => {
    const issues = (location: object, company: object = {}, fields: object = {}) =>
      batchRecordTextIssues(
        {
          locations: [
            { draftId: id(1), spec: { name: 'Shelf', description: '', parent: null, ...location } },
          ],
        },
        [supplierBinding({ spec: { ...SUPPLIER.spec, ...company }, ...fields })],
      ).map((issue) => {
        validate('ManualIssue', issue)
        assert.strictEqual(issue.code, 'batch_record_text_unsupported')
        return issue.message
      })
    assert.isEmpty(issues({}))
    assert.include(issues({ name: 'A<b' })[0], 'The new location in Batch settings: its name would')
    assert.include(issues({ name: '' })[0], 'its name holds only characters')
    const [description, ...others] = issues({}, { description: '&copy;' })
    assert.isEmpty(others)
    assert.include(description, 'The new supplier in Batch settings: its description would')
    const [forParts] = issues({}, { description: '&copy;' }, { onlyForParts: true })
    assert.include(forParts, 'The new supplier “Rockby” that Parts use: its description would')
    const longest = { name: '<b'.repeat(50) }
    assert.lengthOf(issues({}, longest, { onlyForParts: true }), 1)
  })

  describe('a parameter given twice', () => {
    const { template: observed } = EXISTING!
    assert(!('draft_id' in observed))
    /** The template a round made of the draft `Grade`, as someone has since renamed it. */
    const made = { ...EXISTING!, template: { ...observed, pk: PRIOR.pk }, value: 'Military' }
    const said = (records: CatalogueRecords, drafted = 'Grade', renamed = 'Class') => {
      const { draftId: draft_id, kind, spec } = DRAFTS.grade
      const at = '2026-12-01T00:00:00.000Z'
      const { observation_id, ...record } = made.template
      const observation = { id: observation_id, ...record, label: renamed, observed_at: at }
      const value = { ...spec, choices: [...spec.choices], name: drafted }
      const draft = { draft_id, kind, value, version: '1', actor_id: id(900), created_at: at }
      validate('CaptureObservation', observation)
      validate('CaptureCatalogueDraftRecord', draft)
      const issues = repeatedParameterIssues(...newPart(records), {
        observations: [observation],
        catalogue_drafts: [draft],
        reference_drafts: [],
      })
      return messages(issues, 'part_parameter_repeated')
    }
    const MADE = { grade: PRIOR, gradeLink: { ...PRIOR, pk: '620' } }
    const { existingLink } = DRAFTS
    const link = { ...existingLink.spec, template: { pk: PRIOR.pk } }
    const twice: CatalogueRecords = {
      spec: { parameters: [PULL_UP!, GRADED!, made] },
      drafts: { existingLink: { ...existingLink, spec: link } },
    }

    test('by its draft and by the template a round made of it is named', () => {
      const [message, ...others] = said({ ...twice, priors: MADE })
      assert.isEmpty(others)
      assert.include(message, '“Grade (new)” and “Class” are the same template')
    })

    test('is no repeat while the templates differ, or once an earlier run made the Part', () => {
      assert.isEmpty(said({ ...twice }), 'the draft is still to be made')
      assert.isEmpty(said({ ...twice, priors: { grade: { ...PRIOR, pk: '611' } } }))
      assert.isEmpty(said({ ...twice, priors: MADE, partPrior: PRIOR }))
    })

    test('fits an issue however long the names', () => {
      assert.lengthOf(said({ ...twice, priors: MADE }, LONG_NAME, LONG_NAME), 1)
    })
  })

  describe('the value of a new parameter', () => {
    const said = (records: CatalogueRecords) => {
      const issues = draftedValueIssues(...newPart(records))
      assert.isTrue(issues.every(({ catalogue }) => catalogue?.kind === 'parameter_template'))
      return messages(issues, 'catalogue_value_refused')
    }
    const { grade } = DRAFTS
    const graded = (spec: object) => ({ grade: { ...grade, spec: { ...grade.spec, ...spec } } })

    test('must be one its draft takes', () => {
      assert.isEmpty(said({}))
      const [choice] = said({ drafts: graded({ choices: ['Industrial'] }) })
      assert.include(choice, '“Military”: it isn’t one of the choices of the new parameter “Grade”')
      const [units] = said({ spec: { parameters: [{ ...PULL_UP!, value: 'high' }] } })
      assert.include(units, '“high”: it has no number, and the new parameter “Pull-up” is measured')
      const [checkbox] = said({ drafts: graded({ choices: [], checkbox: true }) })
      assert.include(checkbox, '“Military”: the new parameter “Grade” is a checkbox')
    })

    test('fits an issue however long the names, value and units', () => {
      const { resistance } = DRAFTS
      const spec = { ...resistance.spec, name: 'x'.repeat(100), units: 'u'.repeat(20) }
      const parameters = [{ ...PULL_UP!, value: 'x'.repeat(256) }]
      const drafts = { resistance: { ...resistance, spec } }
      assert.lengthOf(said({ drafts, spec: { parameters } }), 1)
    })

    test('has no issue here once an earlier run made the Part or the template', () => {
      const drafts = graded({ choices: ['Industrial'] })
      assert.isEmpty(said({ drafts, partPrior: PRIOR }))
      assert.isEmpty(said({ drafts, priors: { grade: PRIOR } }))
    })
  })

  describe('the value of a parameter InvenTree has', () => {
    const rules: TemplateValues = {
      checkbox: false,
      choices: ['Commercial', 'Industrial'],
      units: null,
      selectionList: null,
      unique: 'none',
    }
    const said = (pk: string, records: CatalogueRecords, read: Partial<ReadTemplate> = {}) => {
      const templates = new Map([[pk, { label: 'Range', values: rules, ...read }]])
      const issues = existingTemplateIssues(...newPart(records), templates)
      assert.isTrue(issues.every(({ catalogue }) => catalogue === undefined))
      return messages(issues, 'catalogue_value_refused')
    }

    test('must be one the template takes as it was just read', () => {
      const [choice, ...others] = said('11', {})
      assert.isEmpty(others)
      assert.include(choice, '“10k”: it isn’t one of the choices of the parameter “Range”')
      assert.isEmpty(said('11', {}, { values: { ...rules, choices: ['10k'] } }))
      assert.isEmpty(said('12', {}), 'another template')
      assert.isEmpty(said('11', { partPrior: PRIOR }), 'an earlier run’s Part sends no value')
    })

    test('is checked against a template an earlier run made', () => {
      const records = { priors: { grade: PRIOR }, spec: { parameters: [GRADED!] } }
      assert.include(said(PRIOR.pk, records)[0], '“Military”: it isn’t one of the choices')
    })

    test('fits an issue however long the names, value and units', () => {
      const values = { ...rules, choices: [], units: LONG_UNITS }
      const value = 'x'.repeat(256)
      const spec = { parameters: [{ ...EXISTING!, value }] }
      assert.lengthOf(said('11', { spec }, { label: LONG_NAME, values }), 1)
    })
  })
})
