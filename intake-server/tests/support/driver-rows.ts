import { getTableColumns, type Table } from 'drizzle-orm'

/** A stored row as the driver returns it for a whole-table select: its values in column order. */
export function driverRow(table: Table, row: Readonly<Record<string, unknown>>) {
  return Object.keys(getTableColumns(table)).map((name) => row[name] ?? null)
}

/**
 * The row an insert's parameters write, by column. A creation time left to the database has no
 * parameter, so it is given here.
 */
export function insertedRow(table: Table, parameters: readonly unknown[]): Record<string, unknown> {
  const columns = Object.entries(getTableColumns(table)).filter(([name]) => name !== 'createdAt')
  if (columns.length !== parameters.length) {
    throw new Error(`insert_columns_changed: ${columns.length} columns, ${parameters.length} given`)
  }
  const row = columns.map(([name, column], index) => {
    const value = parameters[index]
    const json = column.dataType === 'json' && typeof value === 'string'
    return [name, json ? JSON.parse(value) : value]
  })
  return { ...Object.fromEntries(row), createdAt: '2026-01-01 00:00:00+00' }
}

/** A fake pool's reply to an insert that keeps the row it writes in `rows`. */
export function keepInserted(table: Table, rows: Record<string, unknown>[]) {
  return (parameters: readonly unknown[]) => {
    rows.push(insertedRow(table, parameters))
    return []
  }
}
