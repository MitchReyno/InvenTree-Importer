import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

// The Vitest counterpart of inventory-reporter.mjs: the same JSON lines, written to the path in
// TEST_INVENTORY, so a package's case list can be compared across the two runners.

const FINISHED = { passed: 'pass', failed: 'fail' }

function outcomeOf(state, mode) {
  if (state === 'skipped') {
    return mode === 'todo' ? 'todo' : 'skip'
  }
  return FINISHED[state] ?? null
}

/** The describe chain above a case or suite, outermost first, without the file. */
function suiteNames(task) {
  const names = []
  for (let parent = task.parent; parent.type === 'suite'; parent = parent.parent) {
    names.unshift(parent.name)
  }
  return names
}

/** A suite's rows in the built-in reporter's order: each child's, then the suite's own. */
function* rowsOf(suite, file) {
  for (const child of suite.children) {
    if (child.type === 'suite') {
      yield* rowsOf(child, file)
    }
    const state = child.type === 'suite' ? child.state() : child.result().state
    const outcome = outcomeOf(state, child.options.mode)
    // A case that never finished has no outcome, and a list without its row shows it missing.
    if (outcome !== null) {
      const type = child.type === 'suite' ? 'suite' : 'case'
      yield { file, names: [...suiteNames(child), child.name], type, outcome }
    }
  }
}

export default class InventoryReporter {
  #destination = process.env.TEST_INVENTORY ? resolve(process.env.TEST_INVENTORY) : null

  onInit() {
    if (this.#destination) {
      mkdirSync(dirname(this.#destination), { recursive: true })
      writeFileSync(this.#destination, '')
    }
  }

  // Written from the finished module, not per result: Vitest reports no result for a case
  // skipped at collection.
  onTestModuleEnd(testModule) {
    if (!this.#destination) {
      return
    }
    const file = relative(process.cwd(), testModule.moduleId)
    const lines = [...rowsOf(testModule, file)].map((row) => JSON.stringify(row) + '\n')
    appendFileSync(this.#destination, lines.join(''))
  }
}
