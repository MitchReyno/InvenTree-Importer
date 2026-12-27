import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { groupedLots } from '#test/support/session-principals.ts'
import { ToolRefusal } from './refusal.ts'
import { publicationLot, validated } from './session-envelope.service.ts'

describe('session envelope', () => {
  function refusal(work: () => unknown) {
    try {
      work()
    } catch (error) {
      assert.instanceOf(error, ToolRefusal)
      return { code: error.code, message: error.message, issues: error.listIssues() }
    }
    return assert.fail('expected a refusal')
  }

  describe('validated arguments', () => {
    const evidence = '3f0c9a52-6d1e-4b7a-8e24-000000000001'

    test('arguments that match their contract are returned as they came', () => {
      const args = { evidence_id: evidence, page: 30 }
      assert.strictEqual(validated('SessionFetchEvidenceArgs', args), args)
    })

    test('arguments that do not match are refused with every field to correct', () => {
      assert.deepEqual(
        refusal(() => validated('SessionFetchEvidenceArgs', { evidence_id: evidence, page: 31 })),
        {
          code: 'validation_failed',
          message:
            'Arguments do not match SessionFetchEvidenceArgs. Correct the listed fields and retry.',
          issues: [
            { path: '/page', rule: 'maximum', reason: 'The number exceeds the allowed maximum.' },
          ],
        },
      )
    })
  })

  describe('what a session cannot use', () => {
    test('is not offered to it, and is to every other session', () => {
      const cited = { proposal: { schema_version: 'research/1', sources: [{ note_id: 'x' }] } }
      const kinds = (unavailable?: string[]) =>
        refusal(() => validated('SessionStageProposeArgs', cited, unavailable)).issues?.find(
          (issue) => issue.path === '/proposal/sources/0/kind',
        )?.reason
      assert.match(kinds()!, /Use one of: .*note.*web_page/)
      assert.match(kinds(['web_page'])!, /Use one of: .*note/)
      assert.notInclude(kinds(['web_page'])!, 'web_page')
    })
  })

  describe("a publication's lot", () => {
    const { group, lot, peer } = groupedLots()
    const issue = (path: string, rule: string) => ({
      code: 'validation_failed' as const,
      message: 'Choose the lot this call is about.',
      issues: [{ path, rule, reason: 'Name one lot from this session’s brief.' }],
    })

    test('a session of one lot names none', () => {
      assert.isUndefined(publicationLot(lot, { subject_id: peer.subjectId }, 'ask'))
    })

    test('a group call names its lot where its tool carries it', () => {
      const proposal = { proposal: { subject_id: peer.subjectId } }
      assert.strictEqual(
        publicationLot(group, { subject_id: lot.subjectId }, 'ask'),
        lot.subjectId!,
      )
      assert.strictEqual(publicationLot(group, proposal, 'propose'), peer.subjectId!)
      assert.strictEqual(publicationLot(group, proposal, 'propose_images'), peer.subjectId!)
    })

    test('a group call with no lot is refused at the field that is missing', () => {
      const misplaced = { subject_id: randomUUID() }
      for (const args of [misplaced, {}, null]) {
        assert.deepEqual(
          refusal(() => publicationLot(group, args, 'propose')),
          issue('/proposal/subject_id', 'required'),
        )
      }
      assert.deepEqual(
        refusal(() => publicationLot(group, { proposal: misplaced }, 'ask')),
        issue('/subject_id', 'required'),
      )
    })

    test('a group call whose lot is not an ID is refused as malformed', () => {
      for (const subject of ['packet A', 7, null]) {
        assert.deepEqual(
          refusal(() => publicationLot(group, { subject_id: subject }, 'ask')),
          issue('/subject_id', 'schema'),
        )
      }
    })
  })
})
