// Types for ownership.cjs, so the intake server's policy test can import it.

declare namespace ownership {
  type Access = 'read' | 'lock' | 'write'

  interface FunctionEntry {
    migration: string
    reads: string[]
    writes: string[]
  }

  interface OwnerEntry {
    tables: string[]
    decisions?: Record<string, string>
  }

  interface StatementEntry {
    file: string
    fingerprint: string
    count: number
  }

  /** A statement no entry covers, as the report lists it. */
  interface UnlistedEntry extends StatementEntry {
    access: Access
    reads: string[]
    writes: string[]
    joined?: true
    constants?: string[]
  }

  interface JoinedEntry extends StatementEntry {
    tables: Record<string, string>
    access: Access
    constants?: string[]
    locks?: string[]
  }

  interface ExemptEntry extends StatementEntry {
    reason: string
  }

  interface FragmentEntry {
    producer: { owner: string; file: string; name: string; fingerprint: string }
    constants: string[]
    consumers: { file: string; function: string; fingerprint: string; count: number }[]
  }

  interface OwnershipMap {
    owners: Record<string, OwnerEntry>
    functions?: Record<string, FunctionEntry>
    exempt?: ExemptEntry[]
    fragments?: FragmentEntry[]
    joined?: JoinedEntry[]
  }

  interface Input {
    /** Source files keyed by their path under the intake server, such as `src/capture/schema.ts`. */
    files: Map<string, string>
    /** Migration files keyed by name, such as `0001_foundation.sql`. */
    migrations: Map<string, string>
    map: OwnershipMap
  }

  interface Failure {
    kind: string
    message: string
    file?: string
    line?: number
    table?: string
    owner?: string
    access?: string
    fingerprint?: string
  }

  interface Statement {
    file: string
    fingerprint: string
    /** The top-level declaration holding the statement, or `<module>`. */
    function: string
  }

  interface Result {
    failures: Failure[]
    /** The statements that name tables, after exempt entries are dropped. */
    statements: Statement[]
  }
}

declare const ownership: {
  MAP_FILE: string
  analyse(input: ownership.Input): ownership.Result
  formatFailure(failure: ownership.Failure): string
  generateFragments(input: ownership.Input): ownership.FragmentEntry[]
  generateFunctions(input: ownership.Input): Record<string, ownership.FunctionEntry>
  unlistedEntries(input: ownership.Input): ownership.UnlistedEntry[]
  loadTree(intakeRoot: string): ownership.Input
}

export = ownership
