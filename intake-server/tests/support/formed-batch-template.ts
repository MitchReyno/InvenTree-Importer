import { randomBytes } from 'node:crypto'
import { dropAbandonedFormedTemplates } from './database.ts'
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

type Cache = Map<string, Promise<FormedBatchTemplate>>

function cache(): Cache {
  const host = globalThis as Record<symbol, Cache | boolean | undefined>
  const existing = host[TEMPLATES]
  if (existing instanceof Map) {
    return existing
  }
  const created: Cache = new Map()
  host[TEMPLATES] = created
  if (host[CLEANUP] !== true) {
    host[CLEANUP] = true
    let dropped = false
    process.on('beforeExit', () => {
      if (dropped) {
        return
      }
      dropped = true
      void dropAbandonedFormedTemplates(process.pid, new Set())
    })
  }
  return created
}

async function namesToKeep(templates: Cache, key: string) {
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
 * The sealed batch for `key` in this process. The first caller runs `build` and keeps that
 * database; later callers get the same description and clone it themselves.
 */
export function takeFormedTemplate(
  key: string,
  build: (templateName: string) => Promise<FormedBatchTemplate>,
): Promise<FormedBatchTemplate> {
  const templates = cache()
  const existing = templates.get(key)
  if (existing) {
    return existing
  }
  const templateName = `intake_formed_${process.pid}_${randomBytes(8).toString('hex')}`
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
