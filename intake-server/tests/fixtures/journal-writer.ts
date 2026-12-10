// A guest's journal commit in its own process, which stops at a named step and announces it, so
// a test can kill it there as a relay's teardown does: on a tool route the relay force-removes
// the turn's supervisor container as soon as its connection closes (relay.mjs, `stopGuest`,
// `docker rm -f bench-tool-<run>-peer`), and the supervisor is the process writing the journal.
// Usage: journal-writer.ts <entry path> <command JSON> <outcome|detail|renamed>
import * as fs from 'node:fs/promises'
import { journalTurnEnd, type JournalFiles } from '#/agents/shared-vm/journal.ts'
import { journalEnvelope } from '#/agents/shared-vm/turn-end.ts'

const [path, commandJson, stop] = process.argv.slice(2)
const forever = new Promise<never>(() => {})

const halt = async (step: string): Promise<never> => {
  process.stdout.write(step + '\n')
  return forever
}

let entryWrites = 0
const files: JournalFiles = {
  ...fs,
  rename: async (from, to) => {
    await fs.rename(from, to)
    if (stop === 'renamed') {
      await halt('renamed')
    }
  },
  open: async (file, flags, mode) => {
    const name = String(file)
    if (stop === 'detail' && /\.detail\.tmp-[0-9a-f]+$/.test(name)) {
      return halt('detail')
    }
    const handle = await fs.open(file, flags, mode)
    if (name !== path) {
      return handle
    }
    return Object.assign(Object.create(handle), {
      writeFile: async (data: string) => {
        entryWrites += 1
        if (stop === 'outcome' && entryWrites === 2) {
          return halt('outcome')
        }
        return handle.writeFile(data)
      },
    })
  },
}

// A tool worker's memory kill, as its supervisor rebuilds it (tool-client.ts).
await journalTurnEnd(
  path,
  JSON.parse(commandJson) as Record<string, unknown>,
  async () => ({ outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' }),
  { envelope: journalEnvelope('claude'), files },
)
process.stdout.write('completed\n')
