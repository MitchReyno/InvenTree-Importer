import { Type, type Static } from '@sinclair/typebox'

/**
 * What a session's own InvenTree searches had established about its new category's name, or a tag it
 * suggests, when it published: `checked`, none has it; `name_exists`, one does; `unchecked`, neither.
 */
export const CategoryCheck = Type.Union([
  Type.Literal('checked'),
  Type.Literal('name_exists'),
  Type.Literal('unchecked'),
])
/** A check for each tag a Research output suggests, in their order. */
export const TagChecks = Type.Array(CategoryCheck, { minItems: 1, maxItems: 8 })
export type CategoryCheckDto = Static<typeof CategoryCheck>
