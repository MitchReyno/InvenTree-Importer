// Starts a store read whose worker never answers. A short timer keeps the process alive past the
// abandonment; once it fires, the process must exit with the worker's termination still pending.
import { claudeStoreReader } from '#/agents/shared-vm/claude-store-reader.ts'

setTimeout(() => {}, 300)
const read = claudeStoreReader('/nonexistent', 'while (true) {}')
read(50).then(
  () => process.stdout.write('resolved\n'),
  (error: Error) => process.stdout.write(`${error.message}\n`),
)
