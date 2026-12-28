import { assert, test } from 'vitest'
import { schemas, validationIssues, validate } from './index.ts'

const source = {
  kind: 'note',
  note_id: '10000000-0000-4000-8000-000000000001',
  text_sha256: 'a'.repeat(64),
}
const value = {
  proposal: {
    schema_version: 'examine-facts/1',
    subject_id: source.note_id,
    summary: 'Label quantity',
    sources: [source],
    quantity: {
      basis: 'Printed on the label.',
      confidence: 'high',
      sources: [{ kind: 'note', note_id: source.note_id }],
    },
    relies_on: { fields: ['quantity'], sources: [source] },
  },
}

test('contract diagnostics name a missing nested field and preserve validate semantics', () => {
  const issues = validationIssues('SessionStageProposeArgs', value)
  assert.ok(
    issues.some((issue) => issue.path === '/proposal/quantity/value' && issue.rule === 'required'),
  )
  ;(() => {
    const nodeErrorPattern = /^Error: invalid_contract$/
    let thrown: unknown = undefined
    let didThrow = false
    try {
      ;(() => validate('SessionStageProposeArgs', value))()
    } catch (error) {
      didThrow = true
      thrown = error
    }
    assert.strictEqual(didThrow, true)
    assert.match(String(thrown), nodeErrorPattern)
  })()
  const fixed = {
    proposal: { ...value.proposal, quantity: { ...value.proposal.quantity, value: '20' } },
  }
  assert.deepEqual(validationIssues('SessionStageProposeArgs', fixed), [])
  assert.ok(
    issues.some((issue) => issue.path === '/proposal/quantity/value'),
    'a subsequent validation cannot mutate copied issues',
  )
})

test('diagnostics never echo values or unknown property names and stay bounded', () => {
  const secret = 'sk-secret-do-not-echo'
  const input = {
    proposal: { ...value.proposal, summary: secret, quantity: { [secret]: 'private' } },
  }
  const issues = validationIssues('SessionStageProposeArgs', input)
  assert.ok(issues.length > 0 && issues.length <= 8)
  assert.ok(Buffer.byteLength(JSON.stringify(issues)) <= 2048)
  assert.strictEqual(JSON.stringify(issues).includes(secret), false)
})

test('a value too large to list in full is still refused with its first fault', () => {
  const sources = Array.from({ length: 1200 }, () => ({ kind: 'note' }))
  const issues = validationIssues('SessionStageProposeArgs', {
    proposal: {
      ...value.proposal,
      quantity: { ...value.proposal.quantity, value: '20' },
      relies_on: { fields: ['quantity'], sources },
    },
  })
  assert.deepEqual(
    issues.map((issue) => issue.path),
    ['/proposal/relies_on/sources'],
  )
})

test('a list item that cannot be compared is refused with its first fault', () => {
  for (const field of ['valueOf', 'toString']) {
    const source = { kind: 'note', [field]: 1 }
    const issues = validationIssues('SessionStageProposeArgs', {
      proposal: {
        schema_version: 'examine-facts/1',
        relies_on: { fields: ['quantity'], sources: [source, { ...source, note_id: 'x' }] },
      },
    })
    assert.ok(issues.length > 0, field)
  }
})

/** The fixed values each branch gives a field that every branch requires. */
function taggedValues(branches: Record<string, unknown>[]): string[][] {
  type Shape = {
    required?: string[]
    properties?: Record<string, { const?: unknown; anyOf?: { const?: unknown }[] }>
  }
  const shapes = branches as Shape[]
  return Object.keys(shapes[0].properties ?? {})
    .filter((field) => shapes.every((shape) => shape.required?.includes(field)))
    .map((field) =>
      shapes.flatMap(({ properties }) => {
        const property = properties![field]
        const fixed = property.anyOf ?? [property]
        return fixed.map((item) => item.const)
      }),
    )
    .filter((values) => values.every((item) => typeof item === 'string')) as string[][]
}

test('every choice an agent tool offers between shapes can be listed in one reason', () => {
  const tools = [
    'SessionStageProposeArgs',
    'SessionProposeImagesArgs',
    'SessionAskArgsV2',
    'SessionStageAskArgs',
    'SessionPreviewImagesArgs',
    'SessionInspectRegionArgs',
    'SessionFetchEvidenceArgs',
    'RecordObservationArgs',
    'ProposeLotArgs',
    'RegroupArgs',
  ] as const
  const lists = new Set<string>()
  const pending: unknown[] = tools.map((name) => schemas[name])
  while (pending.length) {
    const next = pending.pop()
    if (next === null || typeof next !== 'object') {
      continue
    }
    const { anyOf } = next as { anyOf?: Record<string, unknown>[] }
    if (anyOf) {
      taggedValues(anyOf).forEach((values) => lists.add([...new Set(values)].join(', ')))
    }
    pending.push(...Object.values(next))
  }
  assert.ok(lists.has('note, media_version'), [...lists].join(' | '))
  for (const list of lists) {
    const reason = `This field is required. Use one of: ${list}.`
    assert.ok(reason.length <= 160, reason)
  }
})
