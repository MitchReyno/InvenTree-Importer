-- An inbox item is dated when it is written, not when its transaction began: a value notice settles
-- from that time, and one a slow bulk edit writes would otherwise be old as it lands. A default, as
-- the roles that write system notices may not name the column.
ALTER TABLE agent_session_inbox ALTER COLUMN created_at SET DEFAULT clock_timestamp();
