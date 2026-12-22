-- A lot's review facts repeat most of its batch's snapshot (at most 240 KiB) and add its confirmed
-- images, fills and dismissals, so the row needs more room than the snapshot.
ALTER TABLE manual_review DROP CONSTRAINT manual_review_dependency_bytes_check;
ALTER TABLE manual_review ADD CONSTRAINT manual_review_dependency_bytes_check
  CHECK(octet_length(dependency_bytes) BETWEEN 1 AND 262144);
