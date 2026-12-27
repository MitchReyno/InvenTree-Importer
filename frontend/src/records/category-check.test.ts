import { expect, it } from 'vitest'
import { categoryCheckText } from './category-check'

it('says only what the operator should look into', () => {
  expect(categoryCheckText('unchecked')).toMatch(/Not checked/)
  expect(categoryCheckText('name_exists')).toMatch(/already has/)
  expect(categoryCheckText('checked')).toBeUndefined()
  expect(categoryCheckText(undefined)).toBeUndefined()
})
