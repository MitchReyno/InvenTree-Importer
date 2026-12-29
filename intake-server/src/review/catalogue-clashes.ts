import type { MatchListOperation } from '#/inventory/transport.ts'
import {
  catalogueTarget,
  type CatalogueBinding,
  type CatalogueRef,
} from '#/execution/effects/catalogue-plan.ts'
import type { CompanyBinding } from '#/execution/effects/effects-plan.ts'

/** Rows one list read takes, the transport's largest page. */
export const CLASH_PAGE = 100

type Catalogue = readonly CatalogueBinding[]

/** A catalogue draft, or a new supplier, which alone has no `kind`. */
export type RecordDraft = CatalogueBinding | CompanyBinding

export interface ExistingRecord {
  pk: string
  label: string
}

/** What a list row tells of a record: a link has no name, and only a company has the last three. */
export interface ClashRow {
  pk: string
  name?: string
  category?: string
  template?: string
  email?: string | null
  is_manufacturer?: boolean
  is_supplier?: boolean
}

function existingPk(catalogue: Catalogue, reference: CatalogueRef) {
  const target = catalogueTarget(catalogue, reference)
  return 'pk' in target ? target.pk : null
}

/** The read of a category's siblings, or null when its parent is itself new, so it has none. */
function siblings(
  catalogue: Catalogue,
  parent: CatalogueRef | null,
  filter: { name: string } | { search: string },
): MatchListOperation | null {
  const page = { limit: CLASH_PAGE, offset: 0 }
  if (!parent) {
    return { kind: 'list_top_categories', ...filter, ...page }
  }
  const parentPk = existingPk(catalogue, parent)
  return parentPk === null
    ? null
    : { kind: 'list_child_categories', parent: parentPk, ...filter, ...page }
}

/**
 * The list that would hold a record InvenTree refuses this create for (design D4), or null when
 * something the draft names is itself new, so no such record can exist.
 */
export function clashRead(catalogue: Catalogue, binding: RecordDraft): MatchListOperation | null {
  const page = { limit: CLASH_PAGE, offset: 0 }
  if (!('kind' in binding)) {
    return { kind: 'list_companies', name: binding.spec.name, ...page }
  }
  switch (binding.kind) {
    case 'category':
      return siblings(catalogue, binding.spec.parent, { name: binding.spec.name })
    case 'parameter_template':
      // The `name` filter misses a name in another case, which InvenTree also refuses.
      return { kind: 'search_parameter_templates', search: binding.spec.name, ...page }
    case 'category_parameter': {
      const category = existingPk(catalogue, binding.spec.category)
      const template = existingPk(catalogue, binding.spec.template)
      return category && template ? { kind: 'list_category_parameters', category } : null
    }
    case 'manufacturer':
      return { kind: 'list_companies', name: binding.spec.name, ...page }
  }
}

const sameInAnyCase = (left: string, right: string) => left.toUpperCase() === right.toUpperCase()

/** A record that refuses a create. A company may lack the role its draft would give it. */
export type Clash = ExistingRecord & { lacksRole?: true }

/**
 * The company that has a drafted one's name. InvenTree 1.7.8 and 1.5.0 both refuse a name only with
 * the same email (`unique_name_email_pair`, company/models.py), and a draft has none. A blank email
 * and a null one read alike, so a null one blocks too, though InvenTree would accept the create.
 */
function companyClash(
  name: string,
  role: 'is_manufacturer' | 'is_supplier',
  rows: readonly ClashRow[],
): Clash | null {
  const row = rows.find((item) => item.name === name && item.email === null)
  return row
    ? { pk: row.pk, label: row.name!, ...(row[role] ? {} : { lacksRole: true as const }) }
    : null
}

/** The listed record InvenTree would refuse this create for, by its own uniqueness rule. */
export function clashIn(
  catalogue: Catalogue,
  binding: RecordDraft,
  rows: readonly ClashRow[],
): Clash | null {
  if (!('kind' in binding)) {
    return companyClash(binding.spec.name, 'is_supplier', rows)
  }
  switch (binding.kind) {
    case 'category': {
      const row = rows.find((item) => item.name === binding.spec.name)
      return row ? { pk: row.pk, label: row.name! } : null
    }
    case 'parameter_template': {
      const row = rows.find((item) => sameInAnyCase(item.name!, binding.spec.name))
      return row ? { pk: row.pk, label: row.name! } : null
    }
    case 'category_parameter': {
      const category = existingPk(catalogue, binding.spec.category)
      const template = existingPk(catalogue, binding.spec.template)
      // The list also holds the links of the categories above, and every link for one deleted.
      const row = rows.find((item) => item.category === category && item.template === template)
      return row ? { pk: row.pk, label: `Category ${category} / template ${template}` } : null
    }
    case 'manufacturer':
      return companyClash(binding.spec.name, 'is_manufacturer', rows)
  }
}

/** The search that finds a category or company whose name differs only in case, or null. */
export function twinRead(
  catalogue: Catalogue,
  binding: CatalogueBinding,
): MatchListOperation | null {
  if (binding.kind === 'category') {
    return siblings(catalogue, binding.spec.parent, { search: binding.spec.name })
  }
  return binding.kind === 'manufacturer'
    ? { kind: 'list_companies', search: binding.spec.name, limit: CLASH_PAGE, offset: 0 }
    : null
}

export function twinIn(
  binding: CatalogueBinding,
  rows: readonly ClashRow[],
): ExistingRecord | null {
  const name = 'name' in binding.spec ? binding.spec.name : ''
  const row = rows.find((item) => item.name !== name && sameInAnyCase(item.name ?? '', name))
  return row ? { pk: row.pk, label: row.name! } : null
}
