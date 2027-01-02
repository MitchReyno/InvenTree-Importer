import { mergeSaved } from './settings-merge'
import { savedValues, settingsDraft, settingsValues, supplierName } from './settings-model'
import type { SettingsForm } from './settings-model'
import type { Snapshot } from './types'

/** Both suppliers, when the operator has to choose between theirs and the one `batch` has saved. */
export function supplierQuestion(batch: Snapshot, form: SettingsForm) {
  const saved = savedValues(batch, form.base.instructions)
  const { conflicts } = mergeSaved(settingsDraft(form), saved, {
    units: ['supplier'],
    permitted: new Set(),
  })
  if (!conflicts.includes('supplier')) {
    return null
  }
  const [mine, theirs] = [form, settingsValues(batch)].map(
    (values) => supplierName(batch, values) ?? 'none',
  )
  return mine === theirs
    ? `Supplier ${mine} was changed here, and differently in what was saved since.`
    : `Supplier here: ${mine}. Saved since: ${theirs}.`
}
