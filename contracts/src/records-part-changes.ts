import type { ResearchV1Dto } from './processing.ts'
import type { MediaKinds } from './records-sources.ts'
import {
  citingEvidence,
  clip,
  parameterReadings,
  researchCatalogue,
  usableParameters,
  type ExistingTarget,
  type FillConfirmation,
  type ObservedIn,
} from './records-proposed.ts'
import type {
  BatchRecordDto,
  CompanyPartChoiceDto,
  ConfirmCompanyPartChangeDto,
  ExpectedParameterDto,
} from './records.ts'

type PartChange = NonNullable<BatchRecordDto['part_changes']>[number]
type Unsupported = NonNullable<BatchRecordDto['unsupported']>[number]
type Role = ConfirmCompanyPartChangeDto['role']

/** A value the operator confirmed over one the lot's existing Part has. */
export interface ChangeConfirmation extends FillConfirmation {
  expected: ExpectedParameterDto
}

/** A company part the operator chose to add to the existing Part a lot uses. */
export interface CompanyPartConfirmation {
  lot_id: string
  part_pk: string
  role: Role
  choice: CompanyPartChoiceDto
}

export interface PartChangeInput {
  research: { id: string; value: ResearchV1Dto } | undefined
  confirmed: readonly ChangeConfirmation[]
  chosen: readonly CompanyPartConfirmation[]
  media: MediaKinds
  capture: ObservedIn
  companyName: (company: CompanyPartChoiceDto['company']) => string
}

const NOUNS = { manufacturer: 'manufacturer part', supplier: 'supplier part' } as const

const CHANGES_NOT_SET_UP =
  'this deployment can’t change an existing Part: it isn’t set up to write those changes.'

/** A parameter by its template's latest read, which Records makes as it confirms a change. */
function templateName(pk: string, { observations }: ObservedIn) {
  const observed = observations.findLast(
    (item) => item.model === 'parameter_template' && item.pk === pk,
  )
  return clip(observed?.label ?? `Parameter ${pk}`)
}

/**
 * Research's values for a key the Part isn't missing, and those the operator confirmed over one.
 */
function parameterChanges(found: ExistingTarget, input: PartChangeInput): PartChange[] {
  const { research, media } = input
  const owned = {
    kind: 'parameter',
    lot_id: found.lot.lot_id,
    part_pk: found.target.part_pk,
  } as const
  const own = input.confirmed.filter(
    (item) => item.lot_id === owned.lot_id && item.part_pk === owned.part_pk,
  )
  const missing = new Set(
    (found.candidate?.missing ?? []).flatMap((item) =>
      item.kind === 'parameter' ? [item.template] : [],
    ),
  )
  const readings = research
    ? parameterReadings(
        research.value.parameters ?? [],
        usableParameters(researchCatalogue(research.value), input.capture),
      )
    : []
  const proposed = readings.flatMap(({ parameter }): PartChange[] => {
    const template = parameter.template?.pk
    // A parameter Match found missing is a fill, or nothing for a lot that only adds stock.
    if (!research || template === undefined || missing.has(template)) {
      return []
    }
    return [
      {
        ...owned,
        label: clip(parameter.name),
        template_pk: template,
        state: 'needs_confirmation',
        detail: clip(
          `Research proposes ${parameter.value}. Compare it with the value InvenTree has before confirming it.`,
        ),
        proposed: {
          value: clip(parameter.value),
          proposal_id: research.id,
          ...citingEvidence(media, research.id, parameter, parameter.value),
        },
      },
    ]
  })
  const confirmed = own.map((item): PartChange => {
    const offer = proposed.find(({ template_pk: template }) => template === item.template_pk)
    const label = offer?.label ?? templateName(item.template_pk, input.capture)
    return {
      ...(offer ?? { ...owned, template_pk: item.template_pk }),
      label,
      state: 'ready',
      detail: clip(
        `One approval changes ${label} from ${item.expected.data} to ${item.value} on ${found.target.name}.`,
      ),
      confirmed: { value: item.value, source: item.source, expected: item.expected },
    }
  })
  const settled = new Set(confirmed.map(({ template_pk: template }) => template))
  return [...confirmed, ...proposed.filter(({ template_pk: template }) => !settled.has(template))]
}

/** Research's maker and MPN, which the Part may have already, and the company parts chosen. */
function companyPartChanges(found: ExistingTarget, input: PartChangeInput): PartChange[] {
  const { research, media, companyName } = input
  const owned = { lot_id: found.lot.lot_id, part_pk: found.target.part_pk }
  const maker = research?.value.manufacturer
  return (['manufacturer', 'supplier'] as const).flatMap((role): PartChange[] => {
    const choice = input.chosen.find(
      (item) =>
        item.lot_id === owned.lot_id && item.part_pk === owned.part_pk && item.role === role,
    )?.choice
    const given = role === 'manufacturer' && research && maker ? { research, maker } : undefined
    if (!choice && !given) {
      return []
    }
    const offer = given && {
      value: clip(given.maker.mpn),
      proposal_id: given.research.id,
      ...citingEvidence(media, given.research.id, given.maker, given.maker.mpn),
      company:
        given.maker.company.choice === 'existing'
          ? clip(companyName(given.maker.company.reference as CompanyPartChoiceDto['company']))
          : clip(given.maker.company.name),
    }
    const noun = NOUNS[role]
    const detail = choice
      ? `One approval adds the ${noun} ${choice.number} from ${companyName(choice.company)} to ${found.target.name}.`
      : `Research proposes ${offer!.value} from ${offer!.company}. Check that ${found.target.name} has no ${noun} from them before choosing it.`
    return [
      {
        ...owned,
        kind: role === 'manufacturer' ? 'manufacturer_part' : 'supplier_part',
        label: role === 'manufacturer' ? 'Manufacturer part' : 'Supplier part',
        state: choice ? 'ready' : 'needs_confirmation',
        detail: clip(detail),
        ...(offer ? { proposed: offer } : {}),
        ...(choice ? { chosen: choice } : {}),
      },
    ]
  })
}

/** Every change one approval can make to what an existing Part holds, for one lot that uses it. */
export function existingPartChanges(found: ExistingTarget, input: PartChangeInput): PartChange[] {
  return [...parameterChanges(found, input), ...companyPartChanges(found, input)]
}

/** No plan makes more changes than this. */
const MAX_PART_CHANGES = 300

/**
 * The lots' changes as this deployment can apply them, confirmed ones first. One that can't names
 * what it would have proposed as not supported yet, and keeps what was confirmed as waiting.
 */
export function deployedPartChanges(
  changes: readonly PartChange[],
  deployed: boolean,
): { changes: PartChange[]; unsupported: Unsupported[] } {
  const confirmed = changes.filter(({ state }) => state === 'ready')
  const offers = changes.filter(({ state }) => state !== 'ready')
  if (deployed) {
    return { changes: [...confirmed, ...offers].slice(0, MAX_PART_CHANGES), unsupported: [] }
  }
  const named = new Map(
    offers.flatMap(({ kind, label, proposed }) =>
      kind === 'parameter' && proposed
        ? [
            [
              `${label}: ${proposed.value}`,
              {
                field: 'parameter',
                value: clip(`${label}: ${proposed.value}`),
                why: `Not supported yet: ${CHANGES_NOT_SET_UP}`,
                reason: null,
                nearest: 'Change it in InvenTree.',
              },
            ] as const,
          ]
        : [],
    ),
  )
  return {
    changes: confirmed
      .map((item) => ({
        ...item,
        state: 'confirmed_unavailable' as const,
        detail: `Confirmed, but ${CHANGES_NOT_SET_UP}`,
      }))
      .slice(0, MAX_PART_CHANGES),
    unsupported: [...named.values()],
  }
}

/** Whether the Part's record already says what becomes of a value Research proposed for it. */
export function saysChange(
  record: BatchRecordDto,
  path: string,
  given: { template?: { pk: string } | null; name: string; value: string } | undefined,
) {
  const changes = record.part_changes ?? []
  if (path === 'manufacturer') {
    return changes.some(({ kind, proposed }) => kind === 'manufacturer_part' && proposed)
  }
  if (!given?.template) {
    return false
  }
  const { template, name, value } = given
  return (
    [...changes, ...(record.fills ?? [])].some(
      (item) => item.template_pk === template.pk && item.proposed?.value === clip(value),
    ) ||
    (record.unsupported ?? []).some(
      (item) => item.field === 'parameter' && item.value === clip(`${name}: ${value}`),
    )
  )
}
