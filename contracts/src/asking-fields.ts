import { Type } from '@sinclair/typebox'

/** The fields the app asks about and can hold: Examine's identity and its stock facts. */
export const ASKING_FIELDS = [
  'mpn',
  'manufacturer',
  'quantity',
  'packaging',
  'date_code',
  'condition',
] as const
export type AskingField = (typeof ASKING_FIELDS)[number]

export const AskingFieldName = Type.Union(ASKING_FIELDS.map((field) => Type.Literal(field)))
