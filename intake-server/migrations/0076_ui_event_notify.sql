-- Wakes listeners such as the API's Match sweep: one notification per committed transaction that
-- appends events, since PostgreSQL folds a transaction's identical notifications into one. The
-- payload is empty, so the channel says only that something was committed.
CREATE FUNCTION notify_ui_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('bench_ui_event', '');
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION notify_ui_event() FROM PUBLIC;
CREATE TRIGGER ui_event_notify AFTER INSERT ON ui_event FOR EACH STATEMENT EXECUTE FUNCTION notify_ui_event();
