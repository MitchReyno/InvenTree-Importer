// Prints the executed lines in test logs as a Markdown table, for a workflow summary.
// Usage: node test-kit/scripts/executed-summary.ts <log>...
import { readFileSync } from 'node:fs'

import { executedTable, parseExecuted } from '../src/executed.ts'

const executed = process.argv.slice(2).flatMap((file) => parseExecuted(readFileSync(file, 'utf8')))
process.stdout.write(executedTable(executed))
