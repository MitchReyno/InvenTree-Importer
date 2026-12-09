-- Earlier /3 approvals already retain the datasheet upload in their immutable operation index.
INSERT INTO executor_part_transfer(target_id, original_key, part_subject_id, destination_key,
  version_id, blob_digest, run_id, operation_key, artifact_key)
SELECT r.target_id, r.original_key, o.part_subject_id, 'existing:' || (f.input->>'part'),
  (f.input->>'version_id')::uuid, decode(f.input->>'blob_sha256','hex'), r.id, o.operation_key,
  (f.input->>'artifact_key')::uuid
FROM executor_supported_operation o JOIN executor_run r ON r.id=o.run_id
CROSS JOIN LATERAL (SELECT convert_from(o.spec_bytes,'UTF8')::jsonb->'input' AS input) f
WHERE o.kind='datasheet_fill'
ON CONFLICT DO NOTHING;
