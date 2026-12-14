import { quotingUndone, Redactor } from '#/redaction/raw-output-redaction.ts'

/** Check wire text, nested quoting and string fields before guest output leaves the provider. */
export function safeGuestOutput(value: unknown, key: string): boolean {
  const raw = JSON.stringify(value)
  if (!raw) {
    return false
  }
  const redactor = new Redactor([{ value: key, label: 'provider credential' }])
  return [raw, ...stringViews(value)].every((text) => {
    if (redactor.leaksKnownValue(text)) {
      return false
    }
    if (!text.includes('\\')) {
      return true
    }
    const decoded = quotingUndone(text)
    return decoded !== undefined && !redactor.leaksKnownValue(decoded.text)
  })
}

/**
 * JSON punctuation and unrelated columns must not hide a credential split across short values.
 * Check all values in wire order, and each field's values across rows (such as display_name).
 * The iterative walk keeps one copy of each string in each view, without a recursion limit.
 */
function stringViews(value: unknown): string[] {
  const values: string[] = []
  const fields = new Map<string, string[]>()
  const pending = [{ field: '', value }]
  while (pending.length) {
    const entry = pending.pop()!
    if (typeof entry.value === 'string') {
      values.push(entry.value)
      const column = fields.get(entry.field) ?? []
      column.push(entry.value)
      fields.set(entry.field, column)
    } else if (Array.isArray(entry.value)) {
      for (const child of [...entry.value].reverse()) {
        pending.push({ field: entry.field, value: child })
      }
    } else if (entry.value && typeof entry.value === 'object') {
      for (const [field, child] of Object.entries(entry.value).reverse()) {
        pending.push({ field, value: child })
      }
    }
  }
  return [values.join(''), ...Array.from(fields.values(), (column) => column.join(''))]
}
