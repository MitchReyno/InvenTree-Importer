// Check registrations at runtime too. A helper can register tests without importing node:test here.
export default async function* checkSuites(events) {
  for await (const { type, data } of events) {
    if (
      (type === 'test:pass' || type === 'test:fail') &&
      data.nesting === 0 &&
      data.details.type !== 'suite'
    ) {
      process.exitCode = 1
      yield `Intake test outside a suite in ${data.file}: ${data.name}\n`
    }
  }
}
