-- The API's one change to the model catalogue: request a read of a list. It wakes the worker, which
-- also checks every pass, and answers whether the list is marked as from an earlier sign-in. Only
-- the worker sets or clears that mark; a sign-in change it observes fences a read through
-- `generation_seq`.
DROP FUNCTION request_model_catalog_refresh(uuid,uuid,uuid,text,text,boolean);
CREATE FUNCTION request_model_catalog_refresh(
  p_actor_id uuid, p_target_id uuid, p_target_context_id uuid,
  p_provider text, p_authentication text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE stale boolean;
BEGIN
  INSERT INTO public.agent_model_catalog AS c
    (actor_id,target_id,target_context_id,provider,authentication,refresh_requested_at,refresh_seq)
  VALUES (p_actor_id,p_target_id,p_target_context_id,p_provider,p_authentication,now(),1)
  ON CONFLICT (actor_id,target_id,target_context_id,provider,authentication) DO UPDATE SET
    refresh_requested_at=now(),
    refresh_seq=c.refresh_seq+1
  RETURNING c.stale_sign_in INTO stale;
  PERFORM pg_notify('bench_model_catalog', '');
  RETURN stale;
END;
$$;
REVOKE ALL ON FUNCTION request_model_catalog_refresh(uuid,uuid,uuid,text,text) FROM PUBLIC;

ALTER TABLE agent_model_catalog DROP COLUMN invalidation_seq;
