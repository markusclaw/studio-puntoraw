# Wrap-up → puntoraw.org (publish), AI summary, email — setup

## 1. Studio worker (this repo)
    cd worker && npx wrangler deploy
- `[ai] binding="AI"` is in wrangler.toml → the AI summary works right after deploy (Workers AI).
- Email (optional): `npx wrangler secret put RESEND_API_KEY` after verifying puntoraw.org at resend.com.
  Until then "Email session" opens a mail draft (mailto) instead.
- Publish key (optional but recommended): `npx wrangler secret put PUNTORAW_PUBLISH_KEY`

## 2. puntoraw.org site (repo DRKM-001/puntoraw_main)
Replace `functions/api/episodes.ts` with the one in `../puntoraw-site-patch/functions/api/episodes.ts`
(also attached in chat). It adds to POST /api/episodes:
- fields: summary, topics[], quote, transcript, duration, date, status (draft|published)
- upsert: same season+episode updates instead of 409
- optional auth: if the Pages project has a `PUBLISH_KEY` secret, POST needs header `X-Publish-Key`
  (set the SAME value as PUNTORAW_PUBLISH_KEY on the worker).
Commit + push → Pages redeploys.

## 3. Flow
End session → wrap-up modal → summary generates by itself → PUBLISH TO PUNTORAW.ORG creates the
episode as a DRAFT (hidden from the list; the link works for review) → flip status to published
on the site (crew-admin) when happy.
Without the site patch, publishing still works but the entry goes live immediately and only
title/description/summary are stored (the old endpoint ignores the rest).
