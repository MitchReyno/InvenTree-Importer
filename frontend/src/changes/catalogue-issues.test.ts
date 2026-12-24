import { expect, test } from 'vitest'
import {
  BATCH_ID,
  DRAFTS,
  catalogueBatch,
  LOT,
  PART,
  catalogueIssues,
  earlierRoundIssues,
  priorDraftIssues,
  valueIssue,
} from '#/components/changes/fixtures/catalogue-round'
import { draftIssueLinks, issueText } from './catalogue-issues'

const [category, link] = catalogueIssues
const withoutDrafts = { ...catalogueBatch, catalogue_drafts: [] }

test('an issue about a template link names the two records it joins', () => {
  expect(issueText(catalogueBatch, link)).toBe(
    `${link.message} The link is Supply voltage in EPROM.`,
  )
  expect(issueText(catalogueBatch, category)).toBe(category.message)
  expect(issueText(withoutDrafts, link)).toBe(link.message)
})

const draftLink = (type: string, draftId: string) => ({
  label: 'Open draft',
  href: `#${BATCH_ID}/review/records/${type}/${encodeURIComponent(`draft:${draftId}`)}`,
})

test('an issue opens its draft until the draft is retired', () => {
  expect(draftIssueLinks(catalogueBatch, category)).toEqual([draftLink('category', DRAFTS.memory)])
  expect(draftIssueLinks(withoutDrafts, category)).toEqual([])
  const plain = { code: 'a', message: 'A', lot_id: LOT, run_id: null }
  expect(draftIssueLinks(catalogueBatch, plain)).toEqual([])
})

test('an issue about a record an earlier round made opens its draft, whatever its code', () => {
  const links = [...earlierRoundIssues, ...priorDraftIssues].map((issue) =>
    draftIssueLinks(catalogueBatch, issue),
  )
  expect(links).toEqual([
    [draftLink('parameter_template', DRAFTS.grade)],
    [draftLink('company', DRAFTS.maker)],
    [draftLink('category', DRAFTS.memory)],
    [draftLink('parameter_template', DRAFTS.gradeLink)],
  ])
  expect(issueText(catalogueBatch, priorDraftIssues[1])).toMatch(/The link is Grade in EPROM\.$/)
})

test('a value its new parameter would refuse opens the draft and the Part that holds it', () => {
  const part = { label: 'Open Part', href: `#${BATCH_ID}/review/records/part/${PART}` }
  expect(draftIssueLinks(catalogueBatch, valueIssue)).toEqual([
    draftLink('parameter_template', DRAFTS.grade),
    part,
  ])
  expect(draftIssueLinks(withoutDrafts, valueIssue)).toEqual([part])
  expect(draftIssueLinks({ ...catalogueBatch, lots: [] }, valueIssue)).toHaveLength(1)
})
