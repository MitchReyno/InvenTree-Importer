// Starts a store read whose worker never answers, then returns: the process must still exit.
import { claudeStoreReader } from '#/agents/shared-vm/claude-store-reader.ts'

const read = claudeStoreReader('/nonexistent', 'while (true) {}')
read(50).then(
  () => process.stdout.write('resolved\n'),
  (error: Error) => process.stdout.write(`${error.message}\n`),
)
