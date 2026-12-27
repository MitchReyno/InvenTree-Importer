import type {
  CaptureSnapshotDto,
  ManualRunDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { madeForOthers, quoted, ruledOut } from './catalogue-results'
import { isMakerFile } from './existing-part-results'

type Effect = SupportedEffectResultDto

/**
 * Whether a record this round made for `later` was found changed, or couldn't be read, when last
 * inspected. A new Part's own manufacturer part is named only to the files that go on it.
 */
const isChanged = (effect: Effect, later: Effect) =>
  (madeForOthers(effect) || (effect.kind === 'manufacturer' && isMakerFile(later))) &&
  effect.certainty === 'confirmed' &&
  (effect.verification === 'missing_or_changed' || effect.verification === 'unavailable')

/**
 * The create of the new Part a stock line is for. A stock result names no Part, so its lot does,
 * unless the lot has moved to a Part of another name since.
 */
function partCreateOf(run: ManualRunDto, stock: Effect, batch: CaptureSnapshotDto) {
  const line = run.operations.find((item) => item.operation_key === stock.operation_key)
  const lot = batch.lots.find((item) => item.id === line?.lot_id)
  return run.supported_effects?.find(
    (effect) =>
      effect.kind === 'create_part' &&
      effect.part_subject_id === lot?.part_subject_id &&
      effect.inputs.name === line?.part_label,
  )?.operation_key
}

/**
 * The changed records of this round that hold each effect the server doesn't offer, by operation
 * key. As in `withUnconfirmedDependencies`, a hold passes on only through steps never sent, and
 * each is traced back to the record that was changed. A step ruled out holds nothing, since what
 * follows it will never be sent either. `named` is as in `effectTitle`.
 */
export function heldRecords(
  run: ManualRunDto,
  batch: CaptureSnapshotDto,
  named: readonly Effect[] = run.supported_effects ?? [],
) {
  const effects = run.supported_effects ?? []
  const byKey = new Map(effects.map((effect) => [effect.operation_key, effect]))
  const found = new Map<string, ReadonlySet<Effect>>()

  function behind(effect: Effect): ReadonlySet<Effect> {
    const known = found.get(effect.operation_key)
    if (known) {
      return known
    }
    const changed = new Set<Effect>()
    found.set(effect.operation_key, changed)
    if (effect.certainty !== 'none' || effect.conflict || effect.rejected || ruledOut(effect)) {
      return changed
    }
    const part = effect.kind === 'create_stock' ? partCreateOf(run, effect, batch) : undefined
    const needs = [...effect.dependencies, ...Object.values(effect.inputs), ...(part ? [part] : [])]
    for (const need of needs.flatMap((key) => byKey.get(key) ?? [])) {
      const roots = isChanged(need, effect) ? [need] : behind(need)
      roots.forEach((root) => changed.add(root))
    }
    return changed
  }

  return new Map(
    effects
      .filter((effect) => !ruledOut(effect) && !effect.recovery_action)
      .map((effect) => {
        const changed = behind(effect)
        const records = effects.filter((item) => changed.has(item))
        return [
          effect.operation_key,
          records.map((item) => `the new ${quoted(item, named, batch)}`),
        ] as const
      })
      .filter(([, records]) => records.length > 0),
  )
}

/** Records shown by name; a longer list ends with a count. */
const SHOWN_RECORDS = 8

export function namedList(records: readonly string[]) {
  const more = records.length - SHOWN_RECORDS
  return `${records.slice(0, SHOWN_RECORDS).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/** Why a step waits for changed records, and what lets it go on. */
export function waitingText(
  records: readonly string[],
  step: 'Not sent' | 'Not added' | 'Not created',
) {
  const [each, them] = records.length === 1 ? ['it', 'it'] : ['each', 'them']
  return `${step}: it waits for ${namedList(records)}. The latest inspection found ${each} changed in InvenTree, or couldn’t read it. Nothing that needs ${them} is sent until an inspection finds ${each} as it was created.`
}
