import type { CategoryCheckDto } from '@invimport/contracts'
import { Small } from '#/components/ui'
import { categoryCheckText } from '#/records/category-check'

/** Says beside a proposed new category that InvenTree wasn't checked for it, or already has it. */
export function CategoryCheckNote({ check }: { check: CategoryCheckDto | undefined }) {
  const text = categoryCheckText(check)
  return text ? <Small role="note">{text}</Small> : null
}
