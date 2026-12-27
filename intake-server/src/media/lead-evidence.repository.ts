/**
 * SQL for `isLeadEvidence` on the evidence item owning the `media_version` row aliased `alias`. It
 * reads no observation links: `readyUnobservedOriginals` leaves observed files out. The alias is a
 * fixed identifier, never input.
 */
export function leadEvidenceSql(alias: string) {
  const own = (row: string) =>
    `${row}.batch_id=${alias}.batch_id AND ${row}.evidence_id=${alias}.evidence_id`

  return `(NOT EXISTS (SELECT 1 FROM public.media_evidence e
      WHERE e.id=${alias}.evidence_id AND e.source_url IS NOT NULL)
    OR (SELECT g.group_id FROM public.media_group_selection g
      WHERE ${own('g')} ORDER BY g.revision DESC LIMIT 1) IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.media_subject_link l
      WHERE ${own('l')} AND l.linked AND NOT EXISTS (
        SELECT 1 FROM public.media_subject_link later
        WHERE ${own('later')} AND later.subject_id=l.subject_id AND later.revision>l.revision)))`
}
