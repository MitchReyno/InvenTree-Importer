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
import {
  BATCH_ID as PART_BATCH,
  PART as EXISTING_PART,
  partBatch,
  partIssues,
} from '#/components/changes/fixtures/existing-part-round'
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
  for (const code of ['part_text_unsupported', 'part_parameter_repeated']) {
    const text = { ...valueIssue, code, catalogue: undefined }
    expect(draftIssueLinks(catalogueBatch, text), code).toEqual([part])
  }
  // A supplier only Parts name has no draft record, so its issue opens the Part that chose it.
  for (const code of ['prior_record_spec_changed', 'catalogue_record_exists']) {
    const supplier = { ...valueIssue, code, catalogue: undefined }
    expect(draftIssueLinks(catalogueBatch, supplier), code).toEqual([part])
    expect(draftIssueLinks(catalogueBatch, { ...supplier, lot_id: null }), code).toEqual([])
  }
})

test('every issue with a change to an existing Part opens that Part in Records', () => {
  const part = {
    label: 'Open Part',
    href: `#${PART_BATCH}/review/records/part/${EXISTING_PART}`,
  }
  for (const issue of partIssues) {
    expect(draftIssueLinks(partBatch, issue), issue.code).toEqual([part])
    expect(issueText(partBatch, issue)).toBe(issue.message)
  }
  // Another lot's Part is no answer, nor is any Part when the issue names no lot.
  expect(draftIssueLinks({ ...partBatch, lots: [] }, partIssues[0])).toEqual([])
  expect(draftIssueLinks(partBatch, { ...partIssues[0], lot_id: null })).toEqual([])
})

test('an issue about what a lot was bought as opens its stock item', () => {
  for (const code of ['order_supplier_part_unclear', 'order_sku_required']) {
    expect(
      draftIssueLinks(catalogueBatch, { code, message: 'A', lot_id: LOT, run_id: null }),
    ).toEqual([{ label: 'Open stock item', href: `#${BATCH_ID}/review/records/stock_item/${LOT}` }])
  }
})
