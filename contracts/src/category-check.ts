import { Type, type Static } from '@sinclair/typebox'

/**
 * What a session's own InvenTree searches had established about its new category's name when it
 * published: `checked`, no category has it; `name_exists`, one does; `unchecked`, neither.
 */
export const CategoryCheck = Type.Union([
  Type.Literal('checked'),
  Type.Literal('name_exists'),
  Type.Literal('unchecked'),
])
export type CategoryCheckDto = Static<typeof CategoryCheck>
