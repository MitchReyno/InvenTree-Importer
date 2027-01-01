/**
 * What a sequence run's sessions published for each lot and what its operator sent, written down as
 * each is sent. It checks a told override against those alone, never through the field model the
 * server reads, so a value the model filled in from elsewhere can't pass as either.
 */
import { assert } from 'vitest'
import {
  companiesAgree,
  partNumber,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type ReliedField,
} from '@invimport/contracts'
import type { Override } from './value-notices.ts'

type Change = CaptureEditDto['change']
type Field = Override['field']

/** A Part InvenTree holds, with every MPN and maker it lists. */
export interface ListedPart {
  pk: string
  name: string
  rows: readonly { mpn: string; maker: { pk: string; name: string } }[]
}

/** One output, with each value as its session is told it. */
interface Published {
  lot: string
  lineage: string
  schema: string
  values: Partial<Record<Field, string>>
  /** The catalogue company a Research choice names. */
  companyPk?: string
}

type StoredFact = { value?: unknown; determined?: false }
/** The parts of a stored Examine output the record reads. */
export interface StoredOutput {
  schema_version: string
  subject_id?: string
  quantity?: StoredFact
  packaging?: StoredFact
  date_code?: StoredFact
  condition?: StoredFact
  candidates?: { mpn?: string; manufacturer?: string }[]
  maker?: { name: string }
}

type Sent = { text: string; via: 'edit' | 'answer' } | undefined
type Identity = { mpn: string; maker: string } | { part: string } | undefined

const CONDITIONS: Record<string, string> = { unopened: 'Unopened', damaged: 'Damaged' }
const packaging = (value: { kind: string; seal?: string }) =>
  value.seal && value.seal !== 'unknown' ? `${value.kind}, ${value.seal}` : value.kind

export class ValueRecord {
  readonly #published = new Map<string, Published>()
  readonly #facts = new Map<string, Map<Field, Sent>>()
  readonly #identities = new Map<string, Identity>()
  #packagingDefault: string | undefined
  readonly #parts: readonly ListedPart[]
  /** The name of each catalogue company the operator can choose. */
  readonly #companies: ReadonlyMap<string, string>

  constructor(parts: readonly ListedPart[], companies: ReadonlyMap<string, string>) {
    this.#parts = parts
    this.#companies = companies
  }

  publish(id: string, output: Published) {
    this.#published.set(id, output)
  }

  /** An output published before the run began, as its record was stored. */
  stored(id: string, lineage: string, value: StoredOutput) {
    const said = (fact: StoredFact | undefined) =>
      fact && (fact.determined === false ? 'not determined' : fact.value)
    const texts = value.schema_version === 'examine-facts/1' ? value : undefined
    const [candidate] = value.candidates ?? []
    const packed = said(texts?.packaging)
    const values = {
      quantity: said(texts?.quantity),
      packaging: typeof packed === 'object' ? packaging(packed as { kind: string }) : packed,
      date_code: said(texts?.date_code),
      condition: said(texts?.condition),
      mpn: candidate?.mpn,
      manufacturer: value.maker?.name ?? candidate?.manufacturer,
    } as Published['values']
    this.publish(id, { lot: value.subject_id ?? '', lineage, schema: value.schema_version, values })
  }

  output(id: string) {
    return this.#published.get(id)
  }

  /** The operator's value for a fact of the lot, or that they gave none. */
  sent(lotId: string, field: Field, text: string | undefined, via: 'edit' | 'answer' = 'edit') {
    const facts = this.#facts.get(lotId) ?? new Map<Field, Sent>()
    this.#facts.set(lotId, facts.set(field, text === undefined ? undefined : { text, via }))
  }

  identified(lotId: string, identity: Identity) {
    this.#identities.set(lotId, identity)
  }

  /** An edit the server took, against the batch as it was when sent. */
  edited(change: Change, before: CaptureSnapshotDto) {
    switch (change.kind) {
      case 'lot':
        this.#lotEdited(change, before)
        return
      case 'batch_settings': {
        const set = change.stock_defaults?.packaging
        if (set) {
          this.#packagingDefault = set.mode === 'set' ? packaging(set.value) : undefined
        }
        return
      }
      case 'start_part':
        for (const lotId of change.lot_ids) {
          this.identified(lotId, this.#made(change.spec.manufacturer))
        }
        return
      case 'part':
        if (change.choice?.mode === 'create') {
          for (const lot of before.lots.filter((item) => item.part_subject_id === change.id)) {
            this.identified(lot.id, this.#made(change.choice.spec.manufacturer))
          }
        }
        return
      case 'observation':
      case 'observation_same_item':
      case 'observation_move':
        return
      default:
        assert.fail(`the record doesn't know what a ${change.kind} edit sends`)
    }
  }

  #lotEdited(change: Extract<Change, { kind: 'lot' }>, before: CaptureSnapshotDto) {
    const { quantity, stock } = change
    if (quantity) {
      const states = { clear: 'cleared', unknown: 'marked unknown' } as Record<string, string>
      this.sent(
        change.id,
        'quantity',
        quantity.mode === 'set' ? quantity.value : states[quantity.mode],
      )
    }
    const texts = {
      packaging: (value: unknown) => packaging(value as { kind: string }),
      batch: (value: unknown) => String(value),
      condition: (value: unknown) => CONDITIONS[String(value)],
    }
    for (const [key, text] of Object.entries(texts)) {
      const selection = (stock as Record<string, { mode: string; value?: unknown }> | undefined)?.[
        key
      ]
      const field = (key === 'batch' ? 'date_code' : key) as Field
      if (selection?.mode === 'set') {
        this.sent(change.id, field, text(selection.value))
      } else if (selection?.mode === 'inherit') {
        this.#facts.get(change.id)?.delete(field)
      } else if (selection) {
        // An unknown stock detail leaves the field undecided, which is no value.
        this.sent(change.id, field, selection.mode === 'clear' ? 'cleared' : undefined)
      }
    }
    if (change.part_subject_id) {
      const beside = before.lots.find(
        (lot) => lot.part_subject_id === change.part_subject_id && lot.id !== change.id,
      )
      const identity = beside && this.#identities.get(beside.id)
      // A Match decision is one lot's own; the identifiers of a Part they made are every lot's.
      this.identified(change.id, identity && 'mpn' in identity ? identity : undefined)
    }
  }

  #made(manufacturer: { company: object; mpn: string } | null): Identity {
    if (!manufacturer) {
      return undefined
    }
    const { pk } = manufacturer.company as { pk: string }
    return { mpn: manufacturer.mpn, maker: this.#companies.get(pk)! }
  }

  /** The lots merged into one: a detail they disagree on is left for the operator to settle. */
  merged(lotIds: readonly string[], mergedId: string, quantity: string) {
    this.sent(mergedId, 'quantity', quantity)
    for (const field of ['packaging', 'date_code', 'condition'] as const) {
      const held = lotIds.map((id) => this.#facts.get(id) ?? new Map<Field, Sent>())
      const [first] = held
      const same = held.every(
        (facts) =>
          facts.has(field) === first.has(field) &&
          facts.get(field)?.text === first.get(field)?.text,
      )
      if (!same || first.has(field)) {
        this.sent(mergedId, field, same ? first.get(field)?.text : undefined)
      }
    }
  }

  /** What stands for a lot's fact, as a session is told it: the operator's, else Examine's last. */
  inForce(lotId: string, field: ReliedField): string | null {
    const sent = this.#operator(lotId, field)
    if (sent) {
      return sent.text
    }
    const latest = [...this.#published.values()].findLast(
      (item) => item.lot === lotId && item.schema === 'examine-facts/1',
    )
    const gave = latest?.values[field] ?? null
    if (field !== 'condition' || gave === null) {
      return gave
    }
    // Review's Keep records a "new" item as unopened.
    return CONDITIONS[gave === 'new' ? 'unopened' : gave] ?? gave
  }

  /** What the operator sent for a lot's fact, or the batch's packaging where they sent none. */
  #operator(lotId: string, field: Field): Sent {
    const facts = this.#facts.get(lotId)
    const inherits = field === 'packaging' && !facts?.has('packaging') && this.#packagingDefault
    return facts?.get(field) ?? (inherits ? { text: inherits, via: 'edit' } : undefined)
  }

  /** A told override is what its session published for that lot, against what the operator sent. */
  check(lineage: string, change: Override) {
    const what = JSON.stringify(change)
    const output = this.#published.get(change.proposal_id)
    assert.isDefined(output, `told of an output nobody published: ${what}`)
    assert.strictEqual(output!.lot, change.lot_id, `told of another lot's value: ${what}`)
    assert.strictEqual(output!.lineage, lineage, `told another session's value: ${what}`)
    const gave = output!.values[change.field]
    assert.strictEqual(change.agent_value, gave, `told a value it didn't give: ${what}`)
    if (output!.schema === 'examine-facts/1') {
      const latest = [...this.#published].findLast(
        ([, item]) => item.lot === change.lot_id && item.schema === output!.schema,
      )
      assert.strictEqual(latest![0], change.proposal_id, `told an older value: ${what}`)
    }
    if (change.field === 'mpn' || change.field === 'manufacturer') {
      this.#checkIdentity(change, what)
      return
    }
    const sent = this.#operator(change.lot_id, change.field)
    assert.strictEqual(change.operator_value, sent?.text, `told what nobody sent: ${what}`)
    if (change.via === 'answer') {
      assert.strictEqual(sent?.via, 'answer', `told an edit as an answer: ${what}`)
    }
    assert.notStrictEqual(change.via, 'match', what)
  }

  #checkIdentity(change: Override, what: string) {
    const agree = change.field === 'mpn' ? samePartNumber : companiesAgree
    const [agent, operator] = [String(change.agent_value), String(change.operator_value)]
    assert.isFalse(agree(agent, operator), `told no change: ${what}`)
    const identity = this.#identities.get(change.lot_id)
    assert.isDefined(identity, `told an identity nobody gave: ${what}`)
    if (!('part' in identity!)) {
      const sent = change.field === 'mpn' ? identity!.mpn : identity!.maker
      assert.strictEqual(change.operator_value, sent, `told what nobody sent: ${what}`)
      assert.notStrictEqual(change.via, 'match', what)
      return
    }
    assert.strictEqual(change.via, 'match', what)
    const part = this.#parts.find((item) => item.pk === identity.part)!
    const rows = part.rows.filter(
      (row) => change.operator_value === (change.field === 'mpn' ? row.mpn : row.maker.name),
    )
    assert.isNotEmpty(rows, `told what the Part doesn't list: ${what}`)
    // The lot may be any of the manufacturer Parts it lists, so none the agent named is replaced,
    // and only what they all share is the Part's.
    const listed = part.rows.map((row) => (change.field === 'mpn' ? row.mpn : row.maker.name))
    assert.isFalse(
      listed.some((value) => agree(agent, value)),
      `told a value the Part lists: ${what}`,
    )
    assert.lengthOf(rows, listed.length, `told one of several the Part lists: ${what}`)
  }
}

const samePartNumber = (left: string, right: string) => partNumber(left) === partNumber(right)
