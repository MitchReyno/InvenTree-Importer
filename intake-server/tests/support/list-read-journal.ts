import { fakePool } from '@invimport/test-kit/fake-pool'

type Row = Record<string, unknown>

/** A preparation's list read journal, its rows read back in the order they are asked for. */
export function listReadJournal() {
  const intents: Row[] = []
  const results: Row[] = []
  const keep = (into: Row[]) => (values: readonly unknown[], text: string) => {
    const [, columns] = /\((.*?)\) values/.exec(text)!
    const names = columns!.split(', ').map((name) => name.replaceAll('"', ''))
    const given = [...text.slice(text.indexOf('values')).matchAll(/\$\d+|default/g)]
    let next = 0
    into.push(
      Object.fromEntries(
        names.map((name, at) => [name, given[at]![0] === 'default' ? null : values[next++]]),
      ),
    )
    return []
  }
  const rows = () =>
    intents
      .map((intent) => {
        const read = results.find((result) => result.intent_id === intent.id) ?? {}
        const { lot_id, sequence, intent_bytes, intent_digest } = intent
        const { outcome = null, receipt_bytes = null, receipt_digest = null } = read
        return [
          lot_id,
          sequence,
          intent_bytes,
          intent_digest,
          outcome,
          receipt_bytes,
          receipt_digest,
        ]
      })
      .sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`))
  const { pool } = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK)$/, reply: () => [] },
    { match: 'insert into "manual_list_read_intent"', reply: keep(intents) },
    { match: 'insert into "manual_list_read_result"', reply: keep(results) },
    { match: 'from "manual_list_read_intent"', reply: rows },
  ])
  return { pool, intents, results }
}
