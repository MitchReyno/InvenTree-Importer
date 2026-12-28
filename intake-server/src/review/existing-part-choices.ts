import type { ExpectedParameterDto } from '@invimport/contracts'

type CompanyRole = 'manufacturer' | 'supplier'

/** A manufacturer or supplier part the operator chose to add to an existing Part. */
export interface CompanyChoice {
  role: CompanyRole
  company: { pk: string } | { draft_id: string }
  /** The company's name as it was chosen: the record's then, or the draft's now. */
  name: string
  number: string
}

/** What the operator confirmed for the existing Part a lot adds stock to. */
export interface LotPartChanges {
  part_pk: string
  parameters: { template_pk: string; value: string; expected: ExpectedParameterDto }[]
  companies: CompanyChoice[]
}

/**
 * What preparation read of one confirmed parameter: still what the confirmation expects, already
 * the confirmed value, no longer either, gone with no value left to replace, on a locked Part, of a template deleted since, a value
 * InvenTree wouldn't keep as confirmed, or unproved because a read failed.
 */
export type ParameterState =
  'expected' | 'held' | 'changed' | 'gone' | 'locked' | 'template_deleted' | 'refused' | 'unknown'

export interface ParameterFact {
  template: string
  state: ParameterState
  /** The other value InvenTree has now, for the issue: only the first `changed` one's. */
  held?: string
}

/**
 * What preparation read of one company: no part of it on this Part, one with the chosen number,
 * one with another, a company that is no longer the one chosen, a Part that takes no company parts,
 * or absence it couldn't prove.
 */
export type CompanyState = 'absent' | 'held' | 'other' | 'changed' | 'not_purchaseable' | 'unknown'

/** Retained with the lot's validation, so approval rebuilds the same plan without reading again. */
export interface ChangeFacts {
  parameters: ParameterFact[]
  companies: {
    role: CompanyRole
    state: CompanyState
    /** The company part InvenTree has, when it has one. */
    row: string | null
    number: string | null
    /**
     * Whether the manufacturer part InvenTree has already has a datasheet; read only when the lot
     * has one to add, and never taken as absent when it couldn't be read.
     */
    datasheet?: 'present' | 'absent' | 'unknown'
  }[]
}
