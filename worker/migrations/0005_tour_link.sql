-- Expiry of the current per-person product tour link. Apply with the other migrations:
--   npx wrangler d1 migrations apply sphere-demo-requests --remote
-- Kept separate from video_link_expires_at so demo (7 day) and tour (48 hour) expiries stay independent.

ALTER TABLE demo_requests ADD COLUMN tour_link_expires_at TEXT;
