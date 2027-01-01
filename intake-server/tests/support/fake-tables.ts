import { fakePool, type Route } from '@invimport/test-kit/fake-pool'

export type Row = Record<string, unknown>
type Scope = Record<string, Row | null>
type Read = (scope: Scope, values: readonly unknown[]) => unknown

/** Each table's rows, by column name. A test may read or change them between calls. */
export type Tables = Record<string, Row[]>

const TOKEN = /\s*("(?:[^"]+)"|'(?:[^']*)'|\$\d+|::|<=|>=|<>|[(),.=<>*+-]|[A-Za-z_][\w[\]]*|\d+)/y

/** Each statement's tokens; the same few statements are read again and again. */
const READ = new Map<string, string[]>()

function tokens(text: string) {
  const known = READ.get(text)
  if (known) {
    return known
  }
  const found: string[] = []
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < text.trimEnd().length) {
    const match = TOKEN.exec(text)
    if (!match) {
      throw new Error(`fake_tables_unknown_sql: ${text}`)
    }
    found.push(match[1]!)
  }
  READ.set(text, found)
  return found
}

const comparable = (value: unknown) => {
  if (Buffer.isBuffer(value)) {
    return value.toString('hex')
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  return typeof value === 'number' || typeof value === 'bigint' ? String(value) : value
}
const numeric = (value: unknown) => typeof value === 'string' && /^-?\d+$/.test(value)

function compare(left: unknown, right: unknown) {
  const [a, b] = [comparable(left), comparable(right)]
  if (a === b) {
    return 0
  }
  if (numeric(a) && numeric(b)) {
    return BigInt(a as string) < BigInt(b as string) ? -1 : 1
  }
  return String(a) < String(b) ? -1 : 1
}

/** PostgreSQL's order: a null sorts as the highest value. */
function ordered(left: unknown, right: unknown) {
  const [a, b] = [left ?? null, right ?? null]
  if (a === null || b === null) {
    return Number(a === null) - Number(b === null)
  }
  return compare(a, b)
}

/** What the migrations give a table that its rows here do not show. */
export interface Schema {
  /** The primary key's columns, where that is not `id`. */
  keys?: Record<string, readonly string[]>
  /** The columns the database fills in for a row that leaves them out. */
  defaults?: (table: string) => Row
  /** What the database does after each row a statement writes: its triggers. */
  written?: (table: string, row: Row) => void
  /** What `now()` answers. */
  now?: () => string
}

/** Reads one statement; anything outside the few forms below is refused, never guessed at. */
class Statement {
  private at = 0
  /** How many rows a write changed, which its result reports; unset for a select. */
  changed: number | undefined
  private readonly words: string[]

  constructor(
    private readonly text: string,
    private readonly tables: Tables,
    private readonly values: readonly unknown[],
    private readonly schema: Schema,
  ) {
    this.words = tokens(text)
  }

  run(): unknown[][] {
    if (this.words[0] === '(' || this.words[0] === 'select') {
      const rows = this.query()
      this.end()
      return rows
    }
    if (this.take('insert')) {
      return this.insert()
    }
    if (this.take('update')) {
      return this.update()
    }
    if (this.take('delete')) {
      return this.remove()
    }
    return this.refuse()
  }

  private refuse(): never {
    throw new Error(`fake_tables_unknown_sql at ${this.words[this.at]}: ${this.text}`)
  }

  private take(...words: string[]) {
    const found = words.every((word, index) => this.words[this.at + index]?.toLowerCase() === word)
    if (found) {
      this.at += words.length
    }
    return found
  }

  private need(...words: string[]) {
    return this.take(...words) || this.refuse()
  }

  private name() {
    const word = this.words[this.at]
    if (!word?.startsWith('"')) {
      return this.refuse()
    }
    this.at += 1
    return word.slice(1, -1)
  }

  private rows(table: string) {
    return this.tables[table] ?? this.refuse()
  }

  private list<T>(item: () => T) {
    const items = [item()]
    while (this.take(',')) {
      items.push(item())
    }
    return items
  }

  /** Any cast that follows, as the driver returns its type; the wide types stay as stored. */
  private cast() {
    if (!this.take('::')) {
      return (found: unknown) => found
    }
    const type = this.words[this.at]
    this.at += 1
    const casts: Record<string, (found: unknown) => unknown> = {
      text: String,
      int: Number,
      timestamptz: (found) => new Date(found as string),
    }
    const convert = casts[type!] ?? this.refuse()
    return (found: unknown) => ((found ?? null) === null ? null : convert(found))
  }

  /** A value, or a sum of values. */
  private sum(): Read {
    let read = this.operand()
    while (this.take('+')) {
      const [left, right] = [read, this.operand()]
      read = (scope, values) => Number(left(scope, values)) + Number(right(scope, values))
    }
    return read
  }

  /** A column, parameter or literal, with its cast. */
  private operand(): Read {
    const word = this.words[this.at] ?? this.refuse()
    let read: Read
    if (word.startsWith('$')) {
      this.at += 1
      const index = Number(word.slice(1)) - 1
      read = (_scope, values) => values[index]
    } else if (word.startsWith("'")) {
      this.at += 1
      read = () => word.slice(1, -1)
    } else if (/^\d+$/.test(word)) {
      this.at += 1
      read = () => Number(word)
    } else if (this.take('null')) {
      read = () => null
    } else if (this.schema.now && this.take('now', '(', ')')) {
      read = this.schema.now
    } else if (this.take('coalesce', '(')) {
      const items = this.list(() => this.operand())
      this.need(')')
      read = (scope, values) =>
        items.map((item) => item(scope, values) ?? null).find((found) => found !== null) ?? null
    } else if (this.take('case', 'when')) {
      read = this.choice()
    } else if (this.take('true')) {
      read = () => true
    } else if (this.take('false')) {
      read = () => false
    } else {
      read = this.column()
    }
    const cast = this.cast()
    return (scope, values) => cast(read(scope, values))
  }

  /** What follows `case when`: one test and its two answers. */
  private choice(): Read {
    const test = this.condition()
    this.need('then')
    const chosen = this.operand()
    this.need('else')
    const other = this.operand()
    this.need('end')
    return (scope, values) => (test(scope, values) === true ? chosen : other)(scope, values)
  }

  private column(): Read {
    const first = this.name()
    if (!this.take('.')) {
      return (scope) => value(Object.values(scope)[0]!, first)
    }
    const second = this.name()
    return (scope) => {
      const row = scope[first]
      return row === undefined ? this.refuse() : row && value(row, second)
    }
  }

  private condition(): Read {
    let read = this.conjunction()
    while (this.take('or')) {
      const [left, right] = [read, this.conjunction()]
      read = (scope, values) => left(scope, values) === true || right(scope, values) === true
    }
    return read
  }

  private conjunction(): Read {
    let read = this.predicate()
    while (this.take('and')) {
      const [left, right] = [read, this.predicate()]
      read = (scope, values) => left(scope, values) === true && right(scope, values) === true
    }
    return read
  }

  private predicate(): Read {
    if (this.take('(')) {
      const read = this.condition()
      this.need(')')
      return read
    }
    // Drizzle writes an empty list as a constant.
    if (this.take('false')) {
      return () => false
    }
    if (this.take('true')) {
      return () => true
    }
    const left = this.operand()
    if (this.take('is', 'not', 'null')) {
      return (scope, values) => (left(scope, values) ?? null) !== null
    }
    if (this.take('is', 'null')) {
      return (scope, values) => (left(scope, values) ?? null) === null
    }
    if (this.take('is', 'distinct', 'from')) {
      const other = this.operand()
      return (scope, values) =>
        comparable(left(scope, values) ?? null) !== comparable(other(scope, values) ?? null)
    }
    if (this.take('like')) {
      const pattern = this.operand()
      return (scope, values) => {
        const found = left(scope, values) ?? null
        return found !== null && like(String(pattern(scope, values))).test(String(found))
      }
    }
    const negated = this.take('not')
    if (this.take('in')) {
      this.need('(')
      const items = this.listed()
      this.need(')')
      return (scope, values) => {
        const found = left(scope, values) ?? null
        const list = items.map((item) => item(scope, values) ?? null)
        const listed = list.some((item) => item !== null && compare(found, item) === 0)
        // SQL's null is in no list and out of none, and nothing is out of a list holding one.
        return found !== null && listed !== negated && !(negated && list.includes(null))
      }
    }
    const operator = ['=', '<>', '<', '>', '<=', '>='].find((sign) => this.take(sign))
    if (!operator || negated) {
      return this.refuse()
    }
    const right = this.operand()
    return (scope, values) => {
      const [a, b] = [left(scope, values) ?? null, right(scope, values) ?? null]
      return a !== null && b !== null && holds(operator, compare(a, b))
    }
  }

  /** What follows `in (`: a list, or a select that names nothing of the row being tested. */
  private listed(): Read[] {
    if (this.take('select')) {
      return this.select().map(
        ([found]) =>
          () =>
            found,
      )
    }
    return this.list(() => this.operand())
  }

  private where(): Read {
    return this.take('where') ? this.condition() : () => true
  }

  /** One selected value: over the whole group for `count` and `max`, otherwise of one row. */
  private item() {
    if (this.take('count', '(', '*', ')')) {
      const cast = this.cast()
      return { group: (scopes: Scope[]) => cast(String(scopes.length)) }
    }
    if (this.take('max', '(')) {
      const read = this.operand()
      this.need(')')
      const cast = this.cast()
      const highest = (scopes: Scope[]) =>
        scopes
          .map((scope) => read(scope, this.values) ?? null)
          .filter((found) => found !== null)
          .sort(compare)
          .at(-1)
      return { group: (scopes: Scope[]) => cast(highest(scopes) ?? null) }
    }
    return { row: this.operand() }
  }

  /** A select, or several in parentheses joined by `union all`. */
  private query(): unknown[][] {
    const one = () => {
      if (this.take('select')) {
        return this.select()
      }
      this.need('(')
      const rows = this.query()
      this.need(')')
      return rows
    }
    const rows = one()
    while (this.take('union', 'all')) {
      rows.push(...one())
    }
    return rows
  }

  /** The columns after `distinct on`, of which only the first row of each is kept. */
  private distinct(): Read[] {
    if (!this.take('distinct', 'on')) {
      return []
    }
    this.need('(')
    const reads = this.list(() => this.operand())
    this.need(')')
    return reads
  }

  private select() {
    const distinct = this.distinct()
    const items = this.list(() => {
      const item = this.item()
      if (this.take('as')) {
        this.name()
      }
      return item
    })
    this.need('from')
    const table = this.name()
    let scopes: Scope[] = this.rows(table).map((row) => ({ [table]: row }))
    for (;;) {
      const outer = this.take('left', 'join')
      if (!outer && !this.take('inner', 'join')) {
        break
      }
      const joined = this.name()
      this.need('on')
      const on = this.predicate()
      scopes = scopes.flatMap((scope) => {
        const matched = this.rows(joined)
          .map((row): Scope => ({ ...scope, [joined]: row }))
          .filter((candidate) => on(candidate, this.values) === true)
        return matched.length || !outer ? matched : [{ ...scope, [joined]: null }]
      })
    }
    const kept = this.where()
    scopes = scopes.filter((scope) => kept(scope, this.values) === true)
    if (this.take('order', 'by')) {
      const keys = this.list(() => {
        const read = this.operand()
        const sign = this.take('desc') ? -1 : 1
        this.take('asc')
        // Unless told, nulls follow the direction, as the highest value.
        const nulls = this.take('nulls', 'first') ? -1 : this.take('nulls', 'last') ? 1 : sign
        return { read, sign, nulls }
      })
      const order = (a: Scope, b: Scope) =>
        keys
          .map(({ read, sign, nulls }) => {
            const [left, right] = [read(a, this.values) ?? null, read(b, this.values) ?? null]
            return (left === null || right === null ? nulls : sign) * ordered(left, right)
          })
          .find((result) => result !== 0) ?? 0
      scopes = [...scopes].sort(order)
    }
    if (distinct.length) {
      const seen = new Set<string>()
      scopes = scopes.filter((scope) => {
        const key = JSON.stringify(distinct.map((read) => comparable(read(scope, this.values))))
        return !seen.has(key) && seen.add(key)
      })
    }
    const limit = this.take('limit') ? Number(this.operand()({}, this.values)) : undefined
    const offset = this.take('offset') ? Number(this.operand()({}, this.values)) : 0
    scopes = scopes.slice(offset, limit === undefined ? undefined : offset + limit)
    const locks =
      this.take('for', 'update') ||
      this.take('for', 'no', 'key', 'update') ||
      this.take('for', 'share')
    if (locks && this.take('of')) {
      this.name()
    }
    if (items.some((item) => 'group' in item)) {
      return [items.map((item) => ('group' in item ? item.group!(scopes) : this.refuse()))]
    }
    return scopes.map((scope) => items.map((item) => item.row!(scope, this.values) ?? null))
  }

  private returning(rows: Row[], table: string) {
    this.changed = rows.length
    if (!this.take('returning')) {
      this.end()
      return []
    }
    const reads = this.list(() => this.operand())
    this.end()
    return rows.map((row) => reads.map((read) => read({ [table]: row }, this.values) ?? null))
  }

  private insert() {
    this.need('into')
    const table = this.name()
    this.need('(')
    const columns = this.list(() => this.name())
    this.need(')', 'values')
    const added = this.list(() => {
      this.need('(')
      const reads = this.list(() => (this.take('default') ? undefined : this.operand()))
      this.need(')')
      const given = columns.flatMap((column, index) =>
        reads[index] ? [[column, reads[index]({}, this.values) ?? null]] : [],
      )
      const absent = Object.fromEntries(columns.map((column) => [column, null]))
      return { ...absent, ...this.schema.defaults?.(table), ...Object.fromEntries(given) }
    })
    const ignored = this.take('on', 'conflict', 'do', 'nothing')
    const rows = this.rows(table)
    if (this.take('on', 'conflict', '(')) {
      return this.upsert(table, added)
    }
    const kept = added.filter((row, index) => {
      const earlier = [...rows, ...added.slice(0, index)]
      const taken = earlier.some((held) => this.sameKey(table, held, row))
      if (taken && !ignored) {
        throw new Error(`duplicate key value violates unique constraint: ${table}`)
      }
      return !taken
    })
    rows.push(...kept)
    kept.forEach((row) => this.schema.written?.(table, row))
    return this.returning(kept, table)
  }

  /** What follows `on conflict (`: the key's columns and what to change in a row already there. */
  private upsert(table: string, added: Row[]) {
    const key = this.list(() => this.name())
    this.need(')', 'do', 'update', 'set')
    if (key.join() !== (this.schema.keys?.[table] ?? ['id']).join()) {
      throw new Error(`no unique constraint matching the ON CONFLICT specification: ${table}`)
    }
    const changes = this.list(() => {
      const column = this.name()
      this.need('=')
      return { column, read: this.sum() }
    })
    const rows = this.rows(table)
    const written = added.map((row) => {
      const held = rows.find((other) => this.sameKey(table, other, row))
      if (!held) {
        rows.push(row)
        return row
      }
      const set = changes.map(({ column, read }) => [column, read({ [table]: held }, this.values)])
      return Object.assign(held, Object.fromEntries(set))
    })
    written.forEach((row) => this.schema.written?.(table, row))
    return this.returning(written, table)
  }

  private sameKey(table: string, held: Row, row: Row) {
    const keys = this.schema.keys?.[table] ?? ['id']
    return keys.every((key) => compare(value(held, key), value(row, key)) === 0)
  }

  private update() {
    const table = this.name()
    this.need('set')
    const changes = this.list(() => {
      const column = this.name()
      this.need('=')
      return { column, read: this.sum() }
    })
    const kept = this.where()
    const rows = this.rows(table).filter((row) => kept({ [table]: row }, this.values) === true)
    for (const row of rows) {
      // Every value is worked out from the row as it was.
      const set = changes.map(({ column, read }) => [column, read({ [table]: row }, this.values)])
      Object.assign(row, Object.fromEntries(set))
      this.schema.written?.(table, row)
    }
    return this.returning(rows, table)
  }

  private remove() {
    this.need('from')
    const table = this.name()
    const kept = this.where()
    const held = this.rows(table)
    const gone = held.filter((row) => kept({ [table]: row }, this.values) === true)
    this.tables[table] = held.filter((row) => !gone.includes(row))
    return this.returning(gone, table)
  }

  private end() {
    if (this.at !== this.words.length) {
      this.refuse()
    }
  }
}

/** A column a fixture row leaves out is a mistake in the fixture, not a null. */
function value(row: Row, column: string) {
  if (!(column in row)) {
    throw new Error(`fake_tables_missing_column: ${column}`)
  }
  return row[column]
}

/** A `like` pattern: `%` is any text and `_` any one character. */
function like(pattern: string) {
  if (pattern.includes('\\')) {
    throw new Error(`fake_tables_unknown_pattern: ${pattern}`)
  }
  const literal = pattern.replace(/[.*+?^${}()|[\]]/g, '\\$&')
  return new RegExp(`^${literal.replaceAll('%', '.*').replaceAll('_', '.')}$`, 's')
}

function holds(operator: string, order: number) {
  const results: Record<string, boolean> = {
    '=': order === 0,
    '<>': order !== 0,
    '<': order < 0,
    '>': order > 0,
    '<=': order <= 0,
    '>=': order >= 0,
  }
  return results[operator]!
}

/**
 * A pool over rows held in memory. It runs the plain select, insert, update and delete statements
 * Drizzle writes, so their filters and joins apply; `routes` answers raw SQL, first. Anything else
 * is refused. Every statement stands at once: a rollback undoes nothing, so assert on what was
 * thrown, not on what a failed transaction left.
 */
export function fakeTables(tables: Tables, routes: readonly Route[] = [], schema: Schema = {}) {
  const fake = fakePool([
    ...routes,
    { match: /^(BEGIN|COMMIT|ROLLBACK|SET )/, reply: () => [] },
    {
      match: /^(\(*select|insert into|update|delete from) /,
      reply: (values, text) => {
        const statement = new Statement(text, tables, values, schema)
        const rows = statement.run()
        return { rows, rowCount: statement.changed ?? rows.length }
      },
    },
  ])
  return { ...fake, tables }
}
