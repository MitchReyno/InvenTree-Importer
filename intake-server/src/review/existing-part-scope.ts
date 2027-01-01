import {
  shownSku,
  type BoughtAsDto,
  type CaptureSnapshotDto,
  type ManualIssueDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import type {
  CatalogueRef,
  CatalogueTarget,
  DraftBinding,
} from '#/execution/effects/catalogue-plan.ts'
import {
  existingPartChangeKey,
  type ExistingPartChange,
  type ManufacturerPartAddition,
  type SupplierPartAddition,
} from '#/execution/effects/existing-part-changes.ts'
import { shortened } from './catalogue-material.ts'
import type {
  ChangeFacts,
  CompanyChoice,
  LotPartChanges,
  ParameterFact,
  ParameterState,
} from './existing-part-choices.ts'
import { NOTHING_MADE, type Made, type MadeByLot } from './earlier-rounds.service.ts'
import { issue } from './issue.ts'
import { unclearSupplierPart } from './purchase-order/order-messages.ts'

/** A selected lot's confirmed changes, and what preparation read for them. */
export interface LotChanges {
  lotId: string
  partSubjectId: string
  changes: LotPartChanges
  facts: ChangeFacts | undefined
  /** What earlier rounds of the lot already made of them. */
  made?: MadeByLot
  /**
   * The supplier of the order the lot goes on, whose other part number the lot keeps its own beside,
   * and which of the two the operator said it was bought as.
   */
  orderedFrom?:
    { supplier: CatalogueRef; label: string; chosen?: BoughtAsDto | undefined } | undefined
}

/** The manufacturer part a lot's choice comes to: the one InvenTree has, or the plan's step. */
export interface LotMaker {
  lotId: string
  partSubjectId: string
  part: string
  manufacturerPart: CatalogueTarget
  datasheet: 'present' | 'absent' | 'unknown'
}

/** A lot's gaps fill of one parameter, which a change of the same one conflicts with. */
export interface LotFill {
  lotId: string
  part: string
  template: string
  value: string
}

type Issue = (lotId: string) => ManualIssueDto

const UNREAD: Issue = (lotId) =>
  issue(
    'inventory_read_unavailable',
    'InvenTree couldn’t show the parameters this lot’s confirmed values are for. No executable preparation was created; prepare again.',
    lotId,
  )

/** A template's name as the batch last read it; the page reads it before confirming a change. */
export type TemplateNames = (pk: string) => string | undefined

export const templateNames =
  (observations: CaptureSnapshotDto['observations']): TemplateNames =>
  (pk) =>
    observations.findLast((item) => item.model === 'parameter_template' && item.pk === pk)?.label

/** `Tolerance and 2 more`, or `parameter 12` for a template the batch never read. */
export function namedParameters(templates: readonly string[], nameOf: TemplateNames) {
  const [first, ...others] = templates
  const name = shortened(nameOf(first!) ?? `parameter ${first}`)
  return others.length ? `${name} and ${others.length} more` : name
}

/** What InvenTree has for the first now, when that was read, and how many more moved. */
function changedMessage([first, ...others]: readonly ParameterFact[], nameOf: TemplateNames) {
  const again = others.length
    ? 'Confirm them again in Records, or clear them.'
    : 'Confirm it again in Records, or clear it.'
  if (first!.held === undefined) {
    const templates = [first!, ...others].map(({ template }) => template)
    return `What InvenTree has for ${namedParameters(templates, nameOf)} changed since Review showed it. ${again}`
  }
  const name = namedParameters([first!.template], nameOf)
  const more = others.length ? `, and ${others.length} more changed too` : ''
  return `InvenTree now has “${shortened(first!.held)}” for ${name}, not the value Review showed${more}. ${again}`
}

/** One issue a state for the lot, naming its first parameter, so a response stays in its bound. */
export function parameterStateIssues(
  lotId: string,
  states: readonly ParameterFact[],
  nameOf: TemplateNames,
): ManualIssueDto[] {
  const of = (state: ParameterState) =>
    states.filter((item) => item.state === state).map(({ template }) => template)

  const named = (templates: readonly string[]) => namedParameters(templates, nameOf)

  const changed = states.filter(({ state }) => state === 'changed')
  const [gone, locked, deleted, refused, unknown] = [
    of('gone'),
    of('locked'),
    of('template_deleted'),
    of('refused'),
    of('unknown'),
  ]
  const issues: ManualIssueDto[] = []
  if (changed.length) {
    issues.push(issue('existing_value_changed', changedMessage(changed, nameOf), lotId))
  }
  if (gone.length) {
    issues.push(
      issue(
        'existing_value_gone',
        `InvenTree has no value for ${named(gone)} that a new one could replace. Clear ${gone.length > 1 ? 'them' : 'it'} in Records.`,
        lotId,
      ),
    )
  }
  if (locked.length) {
    issues.push(
      issue(
        'part_locked',
        `This lot’s Part is locked in InvenTree, which would refuse the value for ${named(locked)}. Unlock the Part there, or clear the confirmed values in Records.`,
        lotId,
      ),
    )
  }
  if (deleted.length) {
    issues.push(
      issue(
        'parameter_template_deleted',
        `InvenTree no longer has the template of ${named(deleted)}, so the Part can’t hold a value for it. Clear the confirmed value in Records.`,
        lotId,
      ),
    )
  }
  if (refused.length) {
    issues.push(
      issue(
        'parameter_value_refused',
        `InvenTree wouldn’t keep the value confirmed for ${named(refused)} as it is. Use one of its choices, or a number if it has units, or change it in InvenTree.`,
        lotId,
      ),
    )
  }
  return unknown.length ? [...issues, UNREAD(lotId)] : issues
}

/**
 * What earlier rounds of a lot made and InvenTree no longer has: someone took it out, so only a
 * later confirmation sends it again. Records takes a fill only while Match's last search found it
 * missing.
 */
export function undoneIssue(
  lotId: string,
  undone: readonly { name: string; made: Made }[],
  offeredByMatch = false,
) {
  const [first, ...others] = undone
  if (!first) {
    return []
  }
  const more = others.length ? `, with ${others.length} more` : ''
  const it = others.length ? 'them' : 'it'
  const recheck = offeredByMatch ? ' If it isn’t offered, check Match again.' : ''
  const again = `Confirm ${it} again in Records, or clear ${it}.${recheck}`
  return [
    issue(
      'made_change_undone',
      `Round ${first.made.round} added ${first.name} to the Part, and it’s gone from InvenTree${more}. ${again}`,
      lotId,
    ),
  ]
}

/** A value short enough that the issue for many of them keeps within its 256 characters. */
export function undoneValue(value: string, template: string, nameOf: TemplateNames) {
  return `“${shortened(value, 24)}” for ${namedParameters([template], nameOf)}`
}

const undone = (made: Made | undefined): made is Made => made !== undefined && !made.confirmedSince

function partOf(role: CompanyChoice['role']) {
  return role === 'manufacturer' ? 'manufacturer part' : 'supplier part'
}

const shownNumber = (role: CompanyChoice['role'], number: string) =>
  shortened(role === 'supplier' ? shownSku(number) : number)

function companyIssue(
  lotId: string,
  { role, name, number: chosen }: CompanyChoice,
  fact: ChangeFacts['companies'][number] | undefined,
  orderedFrom: string | null,
): ManualIssueDto | null {
  const company = shortened(name)
  switch (fact?.state) {
    case 'absent':
    case 'held':
      return null
    case 'other': {
      if (orderedFrom !== null) {
        return unclearSupplierPart(lotId, [chosen], [fact.number ?? 'another'], orderedFrom)
      }
      const number = role === 'manufacturer' ? 'MPN' : 'SKU'
      const shown = fact.number ? ` with the ${number} “${shownNumber(role, fact.number)}”` : ''
      // Records takes no supplier part InvenTree has already: nothing would be left to add.
      const same = role === 'manufacturer' && fact.number ? ', or choose the same MPN' : ''
      return issue(
        'company_part_present',
        `This lot’s Part already has a ${partOf(role)} from ${company}${shown}. Clear the one chosen in Records${same}.`,
        lotId,
      )
    }
    case 'changed':
      return issue(
        'target_choice_changed',
        `${company} is no longer the ${role} chosen for this lot’s Part. Read it again in Records and choose again.`,
        lotId,
      )
    case 'not_purchaseable':
      return issue(
        'part_not_purchaseable',
        `This lot’s Part isn’t purchaseable in InvenTree, which refuses its ${partOf(role)} from ${company}. Mark the Part purchaseable there, or clear the choice in Records.`,
        lotId,
      )
    case 'unknown':
    case undefined:
      return issue(
        'absence_unproved',
        `InvenTree couldn’t show that this lot’s Part has no ${partOf(role)} from ${company}, so none is planned. Prepare again, or clear the choice in Records.`,
        lotId,
      )
  }
}

/**
 * Whether the operator settled which supplier part a lot was bought as, though InvenTree has another
 * than the number confirmed for it. That number can't be added, and no longer has to be.
 */
function settledOnOrder(
  chosen: BoughtAsDto | undefined,
  fact: ChangeFacts['companies'][number] | undefined,
) {
  return chosen !== undefined && !('number' in chosen) && fact?.state === 'other'
}

/** What a company part names as its company: the record, or the draft while it isn't made. */
function companyRef({ company }: CompanyChoice, drafts: readonly DraftBinding[]): CatalogueRef {
  if ('pk' in company) {
    return company
  }
  const prior = drafts.find((item) => item.draftId === company.draft_id)?.prior
  return prior ? { pk: prior.pk } : { draftId: company.draft_id }
}

interface PlannedCompany {
  lotId: string
  partSubjectId: string
  part: string
  role: CompanyChoice['role']
  /** One company, whichever lot, observation or draft named it. */
  key: string
  company: CatalogueRef
  /** The plan names a drafted company by its draft, even once an earlier run made it. */
  draftId: string | null
  number: string
  /** The company part InvenTree has already, which is planned as nothing. */
  row: string | null
  datasheet: LotMaker['datasheet']
  /** The same lot's manufacturer part, which its supplier part is of. */
  maker: string | null
}

function plannedCompanies(
  { lotId, partSubjectId, changes, facts, made = NOTHING_MADE, orderedFrom }: LotChanges,
  drafts: readonly DraftBinding[],
) {
  const issues: ManualIssueDto[] = []
  const planned: PlannedCompany[] = []
  const part = changes.part_pk

  const keyOf = (choice: CompanyChoice) =>
    canonical({ part, role: choice.role, company: companyRef(choice, drafts) })

  const maker = changes.companies.find(({ role }) => role === 'manufacturer')
  for (const choice of changes.companies) {
    const fact = facts?.companies.find(({ role }) => role === choice.role)
    const ordered =
      choice.role === 'supplier' &&
      orderedFrom !== undefined &&
      canonical(companyRef(choice, drafts)) === canonical(orderedFrom.supplier)
    if (ordered && settledOnOrder(orderedFrom.chosen, fact)) {
      continue
    }
    const refused = companyIssue(lotId, choice, fact, ordered ? orderedFrom.label : null)
    if (refused) {
      issues.push(refused)
      continue
    }
    const before = fact?.state === 'absent' ? made.company(part, choice) : undefined
    if (undone(before)) {
      const name = `the ${partOf(choice.role)} “${shownNumber(choice.role, choice.number)}”`
      issues.push(...undoneIssue(lotId, [{ name, made: before }]))
      continue
    }
    planned.push({
      lotId,
      partSubjectId,
      part,
      role: choice.role,
      key: keyOf(choice),
      company: companyRef(choice, drafts),
      draftId: 'draft_id' in choice.company ? choice.company.draft_id : null,
      number: choice.number,
      row: fact?.row ?? null,
      datasheet: fact?.datasheet ?? 'unknown',
      maker: choice.role === 'supplier' && maker ? keyOf(maker) : null,
    })
  }
  return { issues, planned }
}

export function grouped<T>(items: readonly T[], keyOf: (item: T) => string) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item])
  }
  return [...groups.values()]
}

const plannedRef = ({ company, draftId }: PlannedCompany): CatalogueRef =>
  draftId === null ? company : { draftId }

/** The row InvenTree has already, whichever lot's read found it. */
function heldRow(group: readonly PlannedCompany[]) {
  return group.find(({ row }) => row !== null)?.row ?? null
}

function distinct(values: readonly (string | null)[]) {
  return new Set(values.filter((value) => value !== null)).size
}

/** One company part a Part and company: lots that choose differently must agree first. */
function companyAdditions(planned: readonly PlannedCompany[]) {
  const issues: ManualIssueDto[] = []
  const additions: ExistingPartChange[] = []
  const makers = new Map<string, ManufacturerPartAddition | { row: string }>()
  const groups = grouped(planned, ({ key }) => key)
  const agreed = groups.filter((group) => {
    const differs =
      distinct(group.map(({ number }) => number)) > 1 ||
      distinct(group.map(({ maker }) => maker)) > 1
    if (differs) {
      const what = partOf(group[0]!.role)
      issues.push(
        ...group.map(({ lotId }) =>
          issue(
            'company_part_choice_required',
            `Lots for the same Part choose different numbers or makers for one ${what}. Choose the same for each, or clear the others in Records.`,
            lotId,
          ),
        ),
      )
    }
    return !differs
  })
  for (const group of agreed.filter(([first]) => first!.role === 'manufacturer')) {
    const first = group[0]!
    const row = heldRow(group)
    if (row !== null) {
      makers.set(first.key, { row })
      continue
    }
    const addition: ManufacturerPartAddition = {
      kind: 'add_manufacturer_part',
      partSubjectId: first.partSubjectId,
      part: first.part,
      company: plannedRef(first),
      mpn: first.number,
      expected: { row: null },
    }
    makers.set(first.key, addition)
    additions.push(addition)
  }
  for (const group of agreed.filter(([first]) => first!.role === 'supplier')) {
    const first = group[0]!
    if (heldRow(group) !== null) {
      continue
    }
    const company = plannedRef(first)
    const key = group.find(({ maker }) => maker !== null)?.maker
    additions.push({
      kind: 'add_supplier_part',
      partSubjectId: first.partSubjectId,
      part: first.part,
      supplier: 'pk' in company ? company.pk : company,
      sku: first.number,
      manufacturerPart: makerTarget(key ? makers.get(key) : undefined),
      expected: { row: null },
    } satisfies SupplierPartAddition)
  }
  const lotMakers = agreed.flat().flatMap((lot): LotMaker[] => {
    const manufacturerPart = makerTarget(makers.get(lot.key))
    const { lotId, partSubjectId, part, datasheet } = lot
    return manufacturerPart
      ? [
          {
            lotId,
            partSubjectId,
            part,
            manufacturerPart,
            // One this plan adds can have no files yet.
            datasheet: 'pk' in manufacturerPart ? datasheet : 'absent',
          },
        ]
      : []
  })
  return { issues, additions, lotMakers }
}

function makerTarget(maker: ManufacturerPartAddition | { row: string } | undefined) {
  if (!maker) {
    return null
  }
  return 'row' in maker ? { pk: maker.row } : { operationKey: existingPartChangeKey(maker) }
}

function changedValues(
  lots: readonly LotChanges[],
  fills: readonly LotFill[],
  nameOf: TemplateNames,
) {
  const issues: ManualIssueDto[] = []
  const planned: ExistingPartChange[] = []
  const wanted = lots.flatMap(({ lotId, partSubjectId, changes, facts, made = NOTHING_MADE }) => {
    const states = changes.parameters.map(
      ({ template_pk: template }): ParameterFact =>
        facts?.parameters.find((item) => item.template === template) ?? {
          template,
          state: 'unknown',
        },
    )
    issues.push(...parameterStateIssues(lotId, states, nameOf))
    const gone = new Map<string, { name: string; made: Made }>()
    for (const [index, { template_pk: template, value }] of changes.parameters.entries()) {
      const before = made.parameter(changes.part_pk, template, value)
      if (states[index]!.state === 'expected' && undone(before)) {
        gone.set(template, { name: undoneValue(value, template, nameOf), made: before })
      }
    }
    issues.push(...undoneIssue(lotId, [...gone.values()]))
    return changes.parameters.map(({ template_pk: template, value, expected }, index) => ({
      lotId,
      partSubjectId,
      part: changes.part_pk,
      template,
      value,
      expected: { row: expected.row_pk, data: expected.data },
      planned: states[index]!.state === 'expected' && !gone.has(template),
    }))
  })
  const disagreements = new Map<string, string[]>()
  for (const group of grouped(wanted, ({ part, template }) => `${part}:${template}`)) {
    const { part, template } = group[0]!
    const filling = fills.filter((fill) => fill.part === part && fill.template === template)
    if (distinct(group.map(({ value }) => value)) > 1 || filling.length) {
      for (const { lotId } of [...group, ...filling]) {
        disagreements.set(lotId, [...(disagreements.get(lotId) ?? []), template])
      }
      continue
    }
    const change = group.find((item) => item.planned)
    if (change) {
      const { partSubjectId, value, expected } = change
      planned.push({ kind: 'parameter_change', partSubjectId, part, template, value, expected })
    }
  }
  for (const [lotId, templates] of disagreements) {
    issues.push(parameterChoiceIssue(lotId, templates, nameOf))
  }
  return { issues, planned }
}

/** One issue for a lot whose confirmed values for its Part disagree with another lot's. */
export function parameterChoiceIssue(
  lotId: string,
  templates: readonly string[],
  nameOf: TemplateNames,
) {
  return issue(
    'parameter_choice_required',
    `Lots for the same Part confirm different values for ${namedParameters(templates, nameOf)}. Confirm the same value for each.`,
    lotId,
  )
}

/**
 * The changes a preparation plans for its lots' existing Parts, one for each parameter and company
 * part, or the issues that block them. What InvenTree already holds as confirmed plans nothing.
 * `makers` is each lot's manufacturer part, for the datasheet that goes on it.
 */
export function existingPartScope(
  lots: readonly LotChanges[],
  fills: readonly LotFill[],
  drafts: readonly DraftBinding[],
  nameOf: TemplateNames,
): { changes: ExistingPartChange[]; issues: ManualIssueDto[]; makers: LotMaker[] } {
  const values = changedValues(lots, fills, nameOf)
  const companies = lots.map((lot) => plannedCompanies(lot, drafts))
  const parts = companyAdditions(companies.flatMap(({ planned }) => planned))
  return {
    changes: [...values.planned, ...parts.additions],
    issues: [...values.issues, ...companies.flatMap(({ issues }) => issues), ...parts.issues],
    makers: parts.lotMakers,
  }
}
