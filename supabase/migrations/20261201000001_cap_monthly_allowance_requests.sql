-- Monthly wardrobe allowance: one outfit (up to 3 pieces) per creator per
-- calendar month (UTC). Until now nothing limited creator_sample_requests, so
-- partners could submit any number of pieces and any number of requests.
--
-- Only requests made in the current month count, so an unused month is not
-- carried forward. A rejected request does not use the month up.
--
-- Enforced on INSERT only: existing rows and admin approve/reject updates are
-- untouched.
CREATE OR REPLACE FUNCTION enforce_monthly_allowance_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  piece_count integer;
  month_start timestamptz := date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
BEGIN
  IF jsonb_typeof(NEW.selections) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Allowance request must list its pieces';
  END IF;

  SELECT COALESCE(SUM(GREATEST(COALESCE(NULLIF(item->>'quantity', '')::numeric, 1), 1)), 0)
    INTO piece_count
    FROM jsonb_array_elements(NEW.selections) AS item;

  IF piece_count < 1 THEN
    RAISE EXCEPTION 'Allowance request must include at least one piece';
  END IF;
  IF piece_count > 3 THEN
    RAISE EXCEPTION 'Monthly allowance is one outfit of up to 3 pieces';
  END IF;

  -- Serialise concurrent submissions from the same creator.
  PERFORM pg_advisory_xact_lock(hashtext('allowance:' || COALESCE(NEW.creator_id::text, '')));

  IF EXISTS (
    SELECT 1 FROM creator_sample_requests r
    WHERE r.creator_id = NEW.creator_id
      AND r.status <> 'rejected'
      AND r.created_at >= month_start
  ) THEN
    RAISE EXCEPTION 'This month''s allowance has already been requested';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_monthly_allowance_request ON creator_sample_requests;
CREATE TRIGGER enforce_monthly_allowance_request
  BEFORE INSERT ON creator_sample_requests
  FOR EACH ROW EXECUTE FUNCTION enforce_monthly_allowance_request();
