import { parameterFinding, partLockFinding } from '#/execution/effects/parameter-change.ts'
import { absenceFinding } from '#/execution/effects/company-part-absence.service.ts'
import {
  companyRoleFinding,
  partPurchaseableFinding,
} from '#/execution/effects/company-part-target.ts'
import { populatedValue, valueRefusal } from '#/inventory/parameter-values.ts'
import { datasheetFinding } from '#/inventory/datasheet.ts'
import { MANUFACTURER_PART_ATTACHMENT_MODEL } from '#/inventory/match-reads.ts'
import type {
  MatchListResult,
  MatchPartFlags,
  MatchParameter,
  MatchReader,
} from '#/inventory/match-reads.ts'
import { LIST_MAX_PAGE_SIZE } from '#/inventory/transport.ts'
import { clock } from '#/time/clock.ts'
import { eachOf } from '#/review/each-of.ts'
import type {
  ChangeFacts,
  CompanyChoice,
  ParameterFact,
  ParameterState,
} from '#/review/existing-part-choices.ts'

/** What preparation must read before it plans a lot's changes to its existing Part. */
export interface ChangeReads {
  part: string
  /** Each confirmed value, and the row it replaces; a fill of an empty parameter has none. */
  parameters: {
    template: string
    value: string
    expected: { row: string; data: string } | null
    /** A fill an earlier round of the lot made, so the Part may hold it already. */
    made?: boolean
  }[]
  companies: {
    role: CompanyChoice['role']
    /** Null for a manufacturer not made yet, which can have no parts. */
    pk: string | null
    /** The name it was chosen by; null for one an earlier run made, which may be renamed. */
    name: string | null
    number: string
    /** Whether to read the datasheet of the manufacturer part InvenTree has, since one is chosen. */
    datasheet?: true
  }[]
}

type ParameterRead = ChangeReads['parameters'][number]
type CompanyRead = ChangeReads['companies'][number]
type CompanyFact = ChangeFacts['companies'][number]

const PAGE = { limit: LIST_MAX_PAGE_SIZE, offset: 0 }
const LIST_TIMEOUT_MS = 5000

/**
 * Reads the Part's parameters, flags, templates and company parts as they are now. A read that
 * fails leaves its own fact unknown, which blocks the change it is for and nothing else.
 */
export async function readChangeFacts(
  reader: MatchReader | undefined,
  { part, parameters, companies }: ChangeReads,
  deadline: number,
): Promise<ChangeFacts> {
  if (!reader) {
    return {
      parameters: parameters.map(({ template }) => ({ template, state: 'unknown' })),
      companies: companies.map(({ role }) => ({ role, state: 'unknown', row: null, number: null })),
    }
  }

  const timeout = () => Math.max(1, Math.min(LIST_TIMEOUT_MS, Math.floor(deadline - clock.now())))

  const listed = parameters.some(({ expected, made }) => expected !== null || made)
    ? await reader.list({ kind: 'list_part_parameters', part, ...PAGE }, timeout())
    : null
  const held = parameters.map((read) => ({ read, state: heldState(part, read, listed) }))
  const writes = companies.length > 0 || held.some(({ state }) => state === 'expected')
  const read = writes ? await reader.partFlags(part) : null
  const flags = read?.kind === 'found' ? read.value : null
  const states = await eachOf(held, async ({ read, state }) => {
    if (state !== 'expected') {
      return state
    }
    if (!flags) {
      return 'unknown'
    }
    return partLockFinding(flags) === 'held' ? templateState(reader, read) : 'locked'
  })
  const firstMoved = states.indexOf('changed')
  return {
    parameters: parameters.map((read, index) => ({
      template: read.template,
      state: states[index]!,
      ...(index === firstMoved ? movedValue(read, listed) : {}),
    })),
    companies: await eachOf(companies, (company) =>
      companyFact(reader, flags, part, company, timeout()),
    ),
  }
}

/**
 * The value InvenTree has instead of the one confirmed over. An issue names only the first to move,
 * and the validation's retained bytes are bounded, so the others aren't kept.
 */
function movedValue(
  { template, expected }: ParameterRead,
  listed: MatchListResult<MatchParameter> | null,
): Pick<ParameterFact, 'held'> {
  const rows = listed?.kind === 'found' ? listed.rows : []
  const own = rows.filter((row) => row.template === template)
  const held = own.length === 1 ? own[0]!.data : ''
  return held === '' || held === expected?.data ? {} : { held }
}

/** Whether the row a value replaces is as the confirmation expects, by the executor's own rule. */
function heldState(
  part: string,
  { template, value, expected, made = false }: ParameterRead,
  listed: MatchListResult<MatchParameter> | null,
): ParameterState {
  if (!expected && !made) {
    return 'expected'
  }
  if (listed?.kind !== 'found') {
    return 'unknown'
  }
  if (listed.rows.some((row) => row.template === template && row.data === value)) {
    return 'held'
  }
  if (!expected) {
    return 'expected'
  }
  const finding = parameterFinding({ part, template, expected }, listed)
  if (finding === 'held') {
    return 'expected'
  }
  if (finding === 'unknown') {
    return 'unknown'
  }
  // Records confirms a value only over one it can replace.
  const own = listed.rows.filter((row) => row.template === template)
  return own.some((row) => populatedValue(row.data)) ? 'changed' : 'gone'
}

async function templateState(
  reader: MatchReader,
  { template, value }: ParameterRead,
): Promise<ParameterState> {
  const found = await reader.template(template)
  if (found.kind === 'unavailable') {
    return 'unknown'
  }
  if (found.kind === 'not_found') {
    return 'template_deleted'
  }
  return valueRefusal(found.value.values, value) ? 'refused' : 'expected'
}

async function companyFact(
  reader: MatchReader,
  flags: MatchPartFlags | null,
  part: string,
  { role, pk, name, number, datasheet }: CompanyRead,
  timeoutMs: number,
): Promise<CompanyFact> {
  const none = { role, row: null, number: null }
  if (!flags) {
    return { ...none, state: 'unknown' }
  }
  // Read first: InvenTree refuses this Part's lists and creates, even for a company not made yet.
  if (partPurchaseableFinding(flags) !== 'held') {
    return { ...none, state: 'not_purchaseable' }
  }
  if (pk === null) {
    return { ...none, state: 'absent' }
  }
  // Read first: InvenTree refuses the list of a company without the role, and doesn't say why.
  const company = await reader.company(pk)
  if (company.kind === 'unavailable') {
    return { ...none, state: 'unknown' }
  }
  const chosen =
    company.kind === 'found' &&
    companyRoleFinding(company.value, role) === 'held' &&
    (name === null || company.value.name === name)
  if (!chosen) {
    return { ...none, state: 'changed' }
  }
  const found = await companyParts(reader, part, role, pk, timeoutMs)
  const finding = found && absenceFinding(found)
  if (!found || !finding || finding === 'unknown') {
    return { ...none, state: 'unknown' }
  }
  if (finding === 'absent') {
    return { ...none, state: 'absent' }
  }
  const same = found.rows.find((row) => row.number === number)
  const row = same ?? found.rows[0]!
  const fact = { role, row: row.pk, number: row.number }
  if (!same) {
    return { ...fact, state: 'other' }
  }
  return {
    ...fact,
    state: 'held',
    ...(datasheet ? { datasheet: await datasheetFact(reader, row.pk, timeoutMs) } : {}),
  }
}

async function datasheetFact(reader: MatchReader, manufacturerPart: string, timeoutMs: number) {
  const listed = await reader.list(
    {
      kind: 'list_manufacturer_part_attachments',
      manufacturer_part: manufacturerPart,
      ...PAGE,
    },
    timeoutMs,
  )
  return listed.kind === 'found'
    ? datasheetFinding(listed, { model: MANUFACTURER_PART_ATTACHMENT_MODEL, id: manufacturerPart })
    : 'unknown'
}

async function companyParts(
  reader: MatchReader,
  part: string,
  role: CompanyChoice['role'],
  company: string,
  timeoutMs: number,
) {
  if (role === 'manufacturer') {
    const listed = await reader.list(
      { kind: 'list_manufacturer_parts', part, manufacturer: company, ...PAGE },
      timeoutMs,
    )
    return listed.kind === 'found'
      ? { count: listed.count, rows: listed.rows.map(({ pk, MPN }) => ({ pk, number: MPN })) }
      : null
  }
  const listed = await reader.list(
    { kind: 'list_supplier_parts', part, supplier: company, ...PAGE },
    timeoutMs,
  )
  return listed.kind === 'found'
    ? { count: listed.count, rows: listed.rows.map(({ pk, SKU }) => ({ pk, number: SKU })) }
    : null
}
