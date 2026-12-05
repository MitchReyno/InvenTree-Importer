-- An active group can receive hold and departure notices while earlier drawer chat is parked.
CREATE TABLE processing_group_control_cursor (
  lineage_id uuid PRIMARY KEY REFERENCES processing_lot_group(lineage_id) ON DELETE RESTRICT,
  acked_seq bigint NOT NULL CHECK (acked_seq >= 0)
);
INSERT INTO processing_group_control_cursor(lineage_id,acked_seq)
  SELECT g.lineage_id,c.acked_seq FROM processing_lot_group g
  JOIN agent_session_cursor c ON c.session_lineage_id=g.lineage_id;
