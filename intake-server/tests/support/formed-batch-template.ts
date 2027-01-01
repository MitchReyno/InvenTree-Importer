import { randomBytes } from 'node:crypto'
import {
  dropAbandonedFormedTemplates,
  dropOwnedFormedTemplates,
  FORMED_TEMPLATE_PREFIX,
} from './database.ts'
import type { FormedBatchSource } from './processing.ts'

/** One sealed batch a later `formedBatch` with the same options clones. */
export interface FormedBatchTemplate {
  source: FormedBatchSource
  batchId: string
  leadJob: string
  leadAttempt: string
  /** `synthetic-lead.json` from the lead's session directory. A later turn continues from it. */
  leadCheckpoint: Buffer
}

const TEMPLATES = Symbol.for('bench-intake.formed-batch-templates')
const CLEANUP = Symbol.for('bench-intake.formed-batch-template-cleanup')

/** What every sealed database's description names: the database itself. */
interface SealedTemplate {
  source: { databaseName: string }
}

type Cache = Map<string, Promise<SealedTemplate>>

/** Vitest's worker state. The stop hook runs before the fork is killed with SIGTERM. */
interface VitestWorkerStop {
  onCleanup?: (listener: () => Promise<void>) => void
}

function dropThisProcessTemplates() {
  return dropOwnedFormedTemplates(process.pid)
}

/**
 * Drops this process's sealed databases once, when the process is actually stopping.
 * `beforeExit` covers a process that drains its event loop. A Vitest fork is stopped
 * with SIGTERM and never gets there, so the same drop is registered on the worker's
 * stop hook, which runs while the process is still alive. That drop does not take the
 * sweep lock, so two workers stopping together each drop their own.
 */
function registerTemplateCleanup() {
  const host = globalThis as Record<symbol, boolean | undefined> & {
    __vitest_worker__?: VitestWorkerStop
  }
  if (host[CLEANUP] === true) {
    return
  }
  host[CLEANUP] = true
  let dropped = false
  const drop = () => {
    if (dropped) {
      return Promise.resolve()
    }
    dropped = true
    return dropThisProcessTemplates()
  }
  process.on('beforeExit', () => {
    void drop()
  })
  host.__vitest_worker__?.onCleanup?.(() => drop())
}

function cache(): Cache {
  const host = globalThis as Record<symbol, Cache | undefined>
  const existing = host[TEMPLATES]
  if (existing instanceof Map) {
    return existing
  }
  const created: Cache = new Map()
  host[TEMPLATES] = created
  registerTemplateCleanup()
  return created
}

async function namesToKeep(templates: Cache, key: string) {
  // TODO(#1080): two keys started together can wait on each other.
  const names = new Set<string>()
  for (const [otherKey, pending] of templates) {
    if (otherKey === key) {
      continue
    }
    try {
      const template = await pending
      names.add(template.source.databaseName)
    } catch {
      // A failed build is removed from the map by its own catch.
    }
  }
  return names
}

/**
 * The sealed database for `key` in this process. The first caller runs `build` and keeps that
 * database; later callers get the same description and clone it themselves. Each key belongs to one
 * kind of template, so what it was built as is what it is read as.
 */
export function takeFormedTemplate<T extends SealedTemplate>(
  key: string,
  build: (templateName: string) => Promise<T>,
): Promise<T> {
  const templates = cache()
  const existing = templates.get(key)
  if (existing) {
    return existing as Promise<T>
  }
  const templateName = `${FORMED_TEMPLATE_PREFIX}${process.pid}_${randomBytes(8).toString('hex')}`
  const pending = (async () => {
    await dropAbandonedFormedTemplates(process.pid, await namesToKeep(templates, key))
    return build(templateName)
  })().catch((error: unknown) => {
    templates.delete(key)
    throw error
  })
  templates.set(key, pending)
  return pending
}
