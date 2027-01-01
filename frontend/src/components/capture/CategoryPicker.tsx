import type { CategoryReferenceDto } from '@invimport/contracts'
import { heldCategories, unreadCategories } from '#/records/category-options'
import { CataloguePicker, type CataloguePickerProps } from './CataloguePicker'

type Props = CataloguePickerProps & {
  /** Given the value to store: an InvenTree category is read into the batch first. */
  onChange: (value: string) => void
  /** Whether a Part goes in it, or a new category under it. */
  use: 'part' | 'parent'
  /** A category that can't be the answer. */
  exclude?: CategoryReferenceDto
}

/** Chooses a category from the batch's own and InvenTree's, found by name, path or ID. */
export function CategoryPicker({ use, exclude, onChange, ...props }: Props) {
  const { batch, value } = props
  const forPart = use === 'part'
  return (
    <CataloguePicker
      {...props}
      model="category"
      reads="category"
      noun="categories"
      list={(records) => ({
        held: heldCategories(batch, { forPart, value, exclude, records }),
        found: unreadCategories(batch, records, { forPart, exclude }),
      })}
      unfit={({ structural }) => (forPart && structural ? 'now holds only subcategories' : null)}
      onChange={(next) => onChange(next)}
    />
  )
}
