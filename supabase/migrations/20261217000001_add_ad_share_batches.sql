-- A batch of ads from the Ad Launcher shared with a creator for approval
-- before anything is sent to Meta. The creator opens /ad-review/<token>
-- (no login), sees each ad as it would run, and marks any they don't want
-- used, optionally with a note.
CREATE TABLE IF NOT EXISTS ad_share_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Unguessable link secret; the only thing the public page is looked up by.
  token text NOT NULL UNIQUE,
  -- Who the link is for, shown to the team and in the page greeting.
  title text NOT NULL,
  -- The brand page's name, for the "runs from …" labels and previews.
  brand_name text,
  -- Snapshot of the ads at share time:
  -- [{id, mediaKey, adName, partnership, sponsorLabel, format, assets, copy}]
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The creator's reply: {<item id>: {decision: 'approved'|'declined', feedback}}
  decisions jsonb NOT NULL DEFAULT '{}'::jsonb,
  responded_at timestamptz,
  created_by uuid REFERENCES profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ad_share_batches_created
  ON ad_share_batches (created_at DESC);

-- RLS on with NO policies, matching ad_drafts: every reader and writer is a
-- service-role route, which bypasses RLS. The public page goes through
-- /api/ad-review/<token>, never the table directly.
ALTER TABLE ad_share_batches ENABLE ROW LEVEL SECURITY;
