-- A lot's review facts repeat parts of its batch's snapshot (at most 240 KiB) and add a little held
-- outside it: images, a digest of its fills, dismissals and predecessors. MAX_REVIEW_BYTES in
-- src/review/model.ts is the same limit.
ALTER TABLE manual_review DROP CONSTRAINT manual_review_dependency_bytes_check;
ALTER TABLE manual_review ADD CONSTRAINT manual_review_dependency_bytes_check
  CHECK(octet_length(dependency_bytes) BETWEEN 1 AND 262144);
