import { appendFileSync } from 'node:fs'

/** Where a test reads the names of what setup creates, to drop it. Unset outside tests. */
function append(line: string) {
  const log = process.env.INTAKE_TEST_DATABASE_LOG
  if (log) {
    appendFileSync(log, `${line}\n`)
  }
}

/** Names a database before it is created, so a setup that stops part-way leaves it findable. */
export function logDatabase(name: string) {
  append(name)
}

/** The same for a role. */
export function logRole(name: string) {
  append(`role ${name}`)
}
