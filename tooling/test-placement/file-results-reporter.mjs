import { relative, resolve } from 'node:path'

// The named-file launcher's node:test reporter: one JSON line per finished case, and one for each
// failure that belongs to a file as a whole (a suite's hook, the file's own exit).
export default async function* fileResults(events) {
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') {
      continue
    }
    const file = relative(process.cwd(), data.file)
    // The runner reports a file under its own path when it fails outside any case, and when a
    // name filter left it with no case to report.
    const whole =
      data.details.type === 'suite' || (data.nesting === 0 && resolve(data.name) === data.file)
    let outcome = type.slice(5)
    if (data.skip !== undefined || data.todo !== undefined) {
      outcome = 'skip'
    }
    if (whole && outcome !== 'fail') {
      continue
    }
    yield JSON.stringify({ file, entry: whole ? 'file' : 'case', outcome }) + '\n'
  }
}
