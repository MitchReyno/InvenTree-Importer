import { fakePool } from '@invimport/test-kit/fake-pool'
import type { Pool } from 'pg'
import type { Row } from './fake-tables.ts'

/** `agent_model_catalog` as migration 0043 defaults a new row. */
const newRow = (key: readonly unknown[]): Row => ({
  key: key.join(),
  provider: key[3],
  authentication: key[4],
  models: null,
  cli_version: null,
  source: null,
  read_in: null,
  attempt_in: null,
  reading_in: null,
  read_at: null,
  attempted_at: null,
  failure: null,
  refresh_requested_at: null,
  reading_since: null,
  sign_in_generation: null,
  latest_generation: null,
  stale_sign_in: false,
  refresh_seq: '0',
  generation_seq: '0',
})

/**
 * The model catalogue table and the agent VM's version lists, with the statements `model-catalog.repository.ts` runs on it. `now`
 * is the database's clock, and `choices` the credentials `credentialResolutions` finds in use.
 */
export function fakeModelCatalog(now: () => Date) {
  const rows: Row[] = []
  const versions: Row[] = []
  const choices: Row[] = []
  const versionOf = ([provider, authentication, version_id]: readonly unknown[]) => {
    let row = versions.find(
      (each) =>
        each.provider === provider &&
        each.authentication === authentication &&
        each.version_id === version_id,
    )
    if (!row) {
      row = {
        provider,
        authentication,
        version_id,
        models: null,
        source: null,
        cli_version: null,
        read_at: null,
        attempted_at: null,
        reading_since: null,
        failure: null,
        refresh_requested_at: null,
        read_seq: '0',
      }
      versions.push(row)
    }
    return row
  }
  /** Settles the version's read, unless a later one has begun. */
  const settle = (values: readonly unknown[], result: Row) => {
    const row = versionOf(values)
    if (row.read_seq === values[3]) {
      Object.assign(row, { reading_since: null, attempted_at: values[4], ...result })
    }
    return []
  }
  const rowOf = (values: readonly unknown[]) =>
    rows.find((row) => row.key === values.slice(0, 5).join())
  const created = (values: readonly unknown[]) => {
    const row = rowOf(values) ?? newRow(values.slice(0, 5))
    if (!rows.includes(row)) {
      rows.push(row)
    }
    return row
  }
  /** Each write to a key's row, which must be there for it to change anything. */
  const change = (values: readonly unknown[], work: (row: Row) => Row | undefined) => {
    const row = rowOf(values)
    const changes = row && work(row)
    Object.assign(row ?? {}, changes)
    return { rows: [], rowCount: changes ? 1 : 0 }
  }
  const idle = { reading_since: null, reading_in: null }
  /** `CLEAR_ANSWERED_REQUEST`: only a request made before the read started is answered. */
  const answered = (row: Row, started: unknown) =>
    row.refresh_seq === started ? { refresh_requested_at: null } : {}
  const step = (value: unknown, by: unknown) => String(BigInt(String(value)) + BigInt(Number(by)))
  const { pool, queries } = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)/, reply: () => [] },
    { match: 'pg_notify', reply: () => [] },
    { match: 'FROM agent_credential_in_use', reply: () => choices },
    // `versionRows`, `clearStaleVersionReads`, `beginVersionRead` and `requestVersionRead`
    { match: 'SELECT provider,authentication,version_id,models', reply: () => versions },
    {
      match: 'UPDATE agent_vm_model_catalog SET reading_since=NULL WHERE',
      reply: () => {
        versions.forEach((row) => Object.assign(row, { reading_since: null }))
        return []
      },
    },
    {
      match: 'INSERT INTO agent_vm_model_catalog AS c',
      reply: (values) => {
        const known = versions.length
        const row = versionOf(values)
        // Only a row that was there already moves its sequence on.
        const later = versions.length === known ? 1 : 0
        return [
          Object.assign(row, {
            reading_since: values[3],
            refresh_requested_at: null,
            read_seq: step(row.read_seq, later),
          }),
        ]
      },
    },
    {
      match: 'INSERT INTO agent_vm_model_catalog(',
      reply: (values) => {
        versionOf(values).refresh_requested_at = now()
        return []
      },
    },
    // `storeVersionList` and `storeVersionFailure`
    {
      match: 'models=$7,cli_version=$8',
      reply: (values) =>
        settle(values, {
          failure: values[5],
          models: values[6] === null ? null : (JSON.parse(String(values[6])) as unknown),
          cli_version: values[7],
          source: values[8],
          read_at: values[9],
        }),
    },
    {
      match: 'attempted_at=$5,failure=$6',
      reply: (values) => settle(values, { failure: values[5] }),
    },
    // `pruneVersionRows`: no credential here has been deleted
    { match: 'DELETE FROM agent_vm_model_catalog', reply: () => [] },
    // `selectCatalogRows`
    {
      match: 'SELECT provider, authentication, models',
      reply: (values) => rows.filter(({ key }) => String(key).startsWith(values.join())),
    },
    // The function the API's role may execute (migration 0078)
    {
      match: 'SELECT request_model_catalog_refresh',
      reply: (values) => {
        const row = created(values)
        row.refresh_requested_at = now()
        row.refresh_seq = step(row.refresh_seq, 1)
        return [{ stale: row.stale_sign_in }]
      },
    },
    // `upsertCatalogReading` and `insertCatalogRow`
    {
      match: 'INSERT INTO agent_model_catalog AS c',
      reply: (values) => [
        Object.assign(created(values), { reading_since: values[5], reading_in: values[6] }),
      ],
    },
    {
      match: 'INSERT INTO agent_model_catalog (',
      reply: (values) => {
        created(values)
        return []
      },
    },
    // `lockCatalogGenerations` and `lockCatalogGenerationSeq`
    { match: /FOR UPDATE$/, reply: (values) => [rowOf(values)].filter((row) => row !== undefined) },
    // `updateCatalogGeneration`
    {
      match: 'generation_seq=generation_seq + $10',
      reply: (values) =>
        change(values, (row) => ({
          latest_generation: values[5],
          stale_sign_in: values[6],
          refresh_requested_at: row.refresh_requested_at ?? values[7],
          refresh_seq: step(row.refresh_seq, values[8]),
          generation_seq: step(row.generation_seq, values[9]),
        })),
    },
    // `updateCatalogNotListed`
    {
      match: 'attempted_at=$7, failure=$10',
      reply: (values) =>
        change(values, (row) =>
          row.latest_generation === (values[8] ?? row.latest_generation)
            ? {
                ...idle,
                ...answered(row, values[5]),
                attempted_at: values[6],
                attempt_in: values[7],
                failure: values[9],
              }
            : undefined,
        ),
    },
    // `updateCatalogRead`
    {
      match: 'models=$7::jsonb',
      reply: (values) =>
        change(values, (row) =>
          row.latest_generation === (values[11] ?? row.latest_generation)
            ? {
                ...idle,
                ...answered(row, values[5]),
                models: JSON.parse(String(values[6])) as unknown,
                cli_version: values[7],
                source: values[8],
                read_in: values[9],
                attempt_in: values[9],
                read_at: values[10],
                attempted_at: values[10],
                failure: null,
                sign_in_generation: values[11],
                stale_sign_in: values[12],
              }
            : undefined,
        ),
    },
    // `updateCatalogFailure`
    {
      match: 'attempted_at=$7, failure=$8',
      reply: (values) =>
        change(values, (row) => ({
          ...idle,
          ...answered(row, values[5]),
          attempted_at: values[6],
          failure: values[7],
          attempt_in: row.reading_in,
        })),
    },
    // `updateCatalogReadEnded`
    {
      match: 'failure=NULL,\n        stale_sign_in=$7',
      reply: (values) =>
        change(values, (row) => ({
          ...idle,
          ...answered(row, values[5]),
          failure: null,
          stale_sign_in: values[6],
        })),
    },
    // `updateCatalogRefreshRequested`
    {
      match: 'refresh_requested_at=coalesce(refresh_requested_at,$6)',
      reply: (values) =>
        change(values, (row) => ({
          refresh_requested_at: row.refresh_requested_at ?? values[5],
          refresh_seq: step(row.refresh_seq, 1),
        })),
    },
    // `updateCatalogRequestCleared`, `updateStaleReadsCleared` and `updateCatalogReadDeferred`
    {
      match: 'SET refresh_requested_at=NULL',
      reply: (values) => change(values, () => ({ ...idle, refresh_requested_at: null })),
    },
    {
      match: 'AND reading_since IS NOT NULL',
      reply: (values) => {
        rows
          .filter(({ key }) => String(key).startsWith(values.join()))
          .forEach((row) => Object.assign(row, idle))
        return []
      },
    },
    {
      match: 'SET reading_since=NULL, reading_in=NULL WHERE',
      reply: (values) => change(values, () => idle),
    },
  ])
  return { pool: pool as unknown as Pool, choices, queries, rows, versions }
}
