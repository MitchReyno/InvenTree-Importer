import { relative } from 'node:path'

// Node emits starts and results in report order, including the parent's own result.
export default async function* inventory(events) {
  const names = []
  for await (const { type, data } of events) {
    if (type === 'test:start') {
      names[data.nesting] = data.name
      continue
    }
    if (type !== 'test:pass' && type !== 'test:fail') {
      continue
    }
    let outcome = type.slice(5)
    if (data.skip !== undefined) {
      outcome = 'skip'
    } else if (data.todo !== undefined) {
      outcome = 'todo'
    }
    const row = {
      file: relative(process.cwd(), data.file),
      names: [...names.slice(0, data.nesting), data.name],
      type: data.details.type === 'suite' ? 'suite' : 'case',
      outcome,
    }
    yield JSON.stringify(row) + '\n'
  }
}
