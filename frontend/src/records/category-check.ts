import type { CategoryCheckDto } from '@invimport/contracts'

/** What is said beside a new category; one found absent, or never recorded, needs nothing. */
const TEXT: Partial<Record<CategoryCheckDto, string>> = {
  unchecked: 'Not checked against InvenTree, which may already have it.',
  name_exists: 'InvenTree already has a category with this name.',
}

export function categoryCheckText(check: CategoryCheckDto | undefined) {
  return check && TEXT[check]
}
