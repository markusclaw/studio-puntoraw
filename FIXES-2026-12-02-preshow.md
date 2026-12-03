# .RAW Studio — pre-show fixes (2026-12-02)

Applied to the working tree (not yet committed/deployed — see "Deploy" below).

## The audio root cause (live run #1: "only Greg's audio reached YouTube")
`program.js` drove every OBS tile with `{volume: gain}` where `gain` was a 0–1 fraction.
VDO.Ninja's iframe `volume` command is a percentage (0–200, 100 = unity). So every tile in
OBS sat at **1 %**. Greg's voice reached YouTube only because his Revelator was feeding OBS
directly; RJ and Rafa only existed as tiles → silent. Fixed: `{volume: Math.round(gain*100)}`.
Also: `speakermute` (auto-mutes the speaker) was on the OBS tiles and relied on a later
`{mute:false}` to undo it; now it's only on the console monitor.

**This has to be verified before going live:** in OBS, select the `program.html` Browser
Source → have RJ talk → its meter in the OBS mixer must move. Same for Rafa.

## RE-AUDIT N1–N9 — all closed
- N1 greenroom: `everJoined` flag; an admitted guest rides out a WS blip instead of being
  bounced to preflight (and can no longer double-connect).
- N2 worker `claim`: badge is "live" by lease, not by socket presence. host.js `holderPresent`
  matches (uses `badge.expiresAt` vs `serverTime`).
- N3 host.js: denied guests listed in the tray with **Re-admit**.
- N4 hostcam.js + greenroom: `meshcastbitrate=2500` (caps the relay leg).
- N5 greenroom: guest publisher gets `novideo` (phone no longer decodes every host).
- N6 hostcam.js: "Camera connected" only on `video-created`/`started`; 15 s warn-only toast
  if VDO never confirms (never tears the publisher down on a timer).
- N7 styles.css: stage height budget now subtracts the session bar.
- N8 index.html: greenroom hand-off no longer double-connects when a seat is saved.
- N9 program.js: duplicate-slot boxes get their own tile key.

## 3.1 leftover
Guest invite link no longer carries the room password; the greenroom uses the key the worker
hands it on join (URL `password` kept only as a fallback for old links).

## Deploy (two parts, back to back, off-air)
```bash
cd ~/Documents/studio-puntoraw
git status
git add -A && git commit -m "Pre-show fixes: OBS tile volume scale (audio root cause), N1-N9, invite key"
cd worker && npx wrangler deploy && cd ..        # worker first (N2)
git push origin main                             # Pages deploys the site
```
Then hard-refresh every console (Cmd-Shift-R) and **restart the OBS Browser Source**
(right-click → Refresh) so OBS loads the new program.js.

## Still open (deliberately)
- AUTO spotlight (never built). 2.2: confirm the desk VU moves with the director on `muted`.
- 2.5 worker `mix` persists per message; 2.6 camera-off remounts.
- 3.2/3.3: code still in `raw.host.identity`; rate limit; known-room restriction.
- Phase 4/5 polish and deletions.
- Roadmap: OBS as a headless appliance on the Mac mini driven via obs-websocket from the desk
  (GO LIVE button); open-room entry mode alongside preset seats.
