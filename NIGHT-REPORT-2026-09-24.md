# .RAW Studio — overnight audit work (2026-09-24)

Good morning, Greg. I worked through fable's audit (Phases 2–5) overnight. Everything is
**already written to your repo working tree** — nothing is committed or deployed yet, so you
review the diff and deploy when you're ready. All JS/CSS was syntax-checked and the worker test
suite passes (19/19). I could not run a live 3-host rehearsal, so anything that depends on VDO
media behaviour I prepared but **did not put in the shipped files** — those are in the
"Deferred for your rehearsal" section with exact edits.

---

## TL;DR — deploy in two steps

The changes fall into a **worker** deploy and a **static site** deploy. No protocol change, so
either order is safe; I'd do the worker first out of habit.

```sh
cd ~/Documents/studio-puntoraw

# 1) WORKER  (2.8 alarm, 3.3 hardening, Phase-5 helper extraction + tests, AUTH_KEY cleanup)
node --test worker/test/model.test.mjs        # expect: # pass 19  # fail 0
git add worker/src/index.js worker/src/model.js worker/test/model.test.mjs worker/wrangler.toml
git commit -F- <<'EOF'
Worker: alarm broadcasts only on change, prototype-safe admit, testable badge/role helpers

- 2.8 alarm() broadcasts only when reconcile changed something (steady-state = silent)
- 3.3 Object.hasOwn for admit/deny target; deleted the dead AUTH_KEY note from wrangler.toml
- Phase 5: extracted nextBadgeHolder (1.4 lease succession) and resolveJoinRole (1.8 viewer-seat)
  into model.js as pure functions; index.js now uses them. Behaviour-identical, now unit-tested
  (added 8 tests, suite 19/19 green).
EOF
cd worker && npx wrangler deploy && cd ..

# 2) STATIC SITE  (Phase 2 perf, Phase 3 trust, Phase 4 UX, Phase 5 guards)
git add app.js program.js desk.js broadcast.js host.js hostcam.js greenroom.html index.html styles.css _headers
git commit -F- <<'EOF'
Studio: perf cadence, trust hardening, operator-UX pass (audit phases 2–5)

Phase 2 (perf): receiveRoom skips heavy renderAll for mix/standby-only snapshots; desk fader
  debounce 150ms + final on release; program.js idempotent volume + remount backoff/logging +
  STALL_MS 12s; console poll 1.4s→4s, guarded detailedState double-apply, pause when tab hidden,
  monitor preview tiles 500kbps + noaudio; dropped will-change/transition on .layout-box.
Phase 3 (trust): crew-code inputs autocomplete=one-time-code (no password-manager leak);
  CSP frame-ancestors 'self' + nosniff; trimmed director iframe allow list.
Phase 4 (UX): mode buttons derive pressed state from the room; Standby is red + shows the ⌘⇧.
  shortcut + an "ON STANDBY" ribbon; camera toggle has a Connecting… state and toasts on bail;
  confirm camera-off / Leave while live; Leave labelled in words; alert() replaced with the
  toast (alert froze every timer mid-show); toast z-index above overlays; stage preview is
  width-driven true 16:9 again; "Join sound: On/Off" + "On-air name labels" wording.
Phase 5 (hygiene): rawCanControl guards on the local mutators; pass-host list filters on ready.
EOF
git push origin main
```

After deploying: hard-refresh every console/OBS tab in incognito, and confirm the fresh file with
`fetch('/program.js',{cache:'no-store'})` in DevTools before diagnosing anything (per fable's rule).

> Note on commit granularity: fable asked for one commit per item. Because I write whole files
> back to your Mac (I can't stage per-hunk from here), items that share a file can't be split into
> separate commits. I grouped into the two independently-deployable/revertable units above. If you
> want finer history, `git add -p` will let you split the static commit by hunk before committing.

---

## What shipped, and what to glance at

### Phase 2 — media load (the "laggy across tabs" problem)
The audit is explicit that the actual freeze is **encoder/network load** (Phase 2.1–2.4, the VDO
media params) — and those are the TEST-marked items I deferred (see below). What shipped here is
the **CPU/DOM/message** half, which is safe and still helps:

- **2.5** The console no longer runs a full `renderAll()` on every fader move. `receiveRoom` now
  only does the heavy work when the layout/brand/membership actually changed; mix/standby/logo are
  read directly by desk/broadcast/program. Fader debounce raised 80ms→150ms with a guaranteed
  final send on release. *Verify:* drag a fader — levels still track in OBS, console stays smooth.
- **2.6** `program.js` `volume()` is now idempotent (posts only on change, 10s keepalive), stall
  threshold 7s→12s, and remounts back off 15→30→60s with a `console.info('[program] remount', …)`
  line so a remount loop is visible. A frame advance resets the backoff. *This partially protects a
  camera-off host from remount-looping; the full fix (gate on audio stats) is TEST — see deferred.*
- **2.7** Console poll 1.4s→4s (VDO already pushes the events that matter), the `detailedState`
  double-apply is fixed, polling/thumbnails pause when the console tab is hidden (never the OBS
  page), and the console's own **preview** tiles now ask for 500kbps + no audio.
- **2.8** Removed `will-change` + position transitions from `.layout-box` (they promoted a
  compositor layer per box over the live video). Worker alarm now broadcasts only when something
  changed. *Skipped as dead/unused:* the "dismiss" revoke (that patch can't match — Phase 5 lists
  it for deletion), and `standby.html` (no references anywhere) / `rawoverlay.html` (separate tool).

### Phase 3 — trust boundary (safe subset)
- **3.2** Both crew-code inputs are now `autocomplete="one-time-code"`, so the browser stops
  saving "RJ / <code>" and autofilling it into a fresh console tab (that was the "prefilled RJ"
  bug). I **kept** the code in sessionStorage because the 1.3 auto-rejoin we shipped depends on it,
  and the real leak was the password manager, not per-tab sessionStorage.
- **3.3** `Object.hasOwn` for the admit/deny target (prototype-pollution shape); `_headers` now
  sends `Content-Security-Policy: frame-ancestors 'self'` (I used **'self'**, not the audit's
  'none' — the console legitimately iframes program.html same-origin; OBS loads it top-level so it's
  unaffected) plus `X-Content-Type-Options: nosniff`; trimmed the director iframe's capability list
  to `autoplay; camera; microphone`; deleted the dead AUTH_KEY note from wrangler.toml.

### Phase 4 — operator UX
- **4.1** Mode buttons (Spotlight/Duo/Triple) now derive their pressed state purely from the
  acknowledged room layout — no more hard-coded "Spotlight" at load or optimistic press.
- **4.3** Standby now reads as dangerous: red `.raw-bcast--warn` styling, the ⌘⇧. shortcut in its
  tooltip, and a pulsing red **"ON STANDBY"** ribbon over the console stage while it's live.
- **4.4** Camera-off and Leave now **confirm when the session is live**; the Leave control is
  labelled "⎋ Leave" instead of a bare glyph.
- **4.5** The camera toggle has a real **"Connecting…"** state and only says "Camera connected"
  once VDO reports the publish is up; it also **toasts why** a start bailed (not on a seat / not
  connected) — only on an explicit click, never on the silent auto-retry.
- **4.6** `alert()` on a fatal is gone (it froze every timer mid-show) — replaced with the toast.
  The toast's z-index is raised above the overlays so it's never hidden.
- **4.7** The stage preview is **width-driven true 16:9 again** and matches OBS. The old
  `height:100%` override made it ~1.46:1 on short windows.
- **4.8** "Sound Off" → "Join sound: On/Off"; "Show editor labels" → "On-air name labels".

### Phase 5 — hygiene (safe subset only)
- `rawCanControl()` guards on the local mutators (soloSource, addScene, renameActiveScene, the box
  fit/reset/layer functions, updateActiveBrand, addPlaceholder, and the preset click handler) so a
  standby/observer console can't make phantom local edits. (`raw.host.seat` is already cleared in
  `leave()` from 1.3.)
- Pass-host list filters on `m.ready` (matches the worker's own check).
- Declared `--bronze/--smoke/--offwhite` on `:root` (every use relied on the inline fallback).
- **Worker tests:** extracted the 1.4 succession decision (`nextBadgeHolder`) and the 1.8 role
  resolution (`resolveJoinRole`) into pure functions in `model.js`, refactored `index.js` to use
  them (behaviour-identical), and added 8 tests. `node --test worker/test/model.test.mjs` → 19/19.

---

## Deliberately deferred — need your rehearsal or a protocol change

I did **not** ship these. Each either changes a VDO media parameter (a wrong one drops a live
camera) or is a protocol change that must be designed and tested with you awake. They're worth a
focused session together.

**2.1 / 2.3 — publisher media params (the real freeze fix).** Add to the publisher URL in
`hostcam.js` (and `greenroom.html` for guests): `novideo` (publisher stops decoding every *other*
host's video — audio stays so hosts still hear each other; −2 encoders/host), plus `quality=1`
(720p), `maxframerate=30`, `limittotalbitrate=6000`. Test: all three hosts still see/hear each
other and publish fine; watch `chrome://webrtc-internals` on your phone for the encoder count drop.
This is the item most likely to fix the lag — but it's exactly the one that breaks a camera if a
param is wrong, so it needs a 5-minute 3-host test first.

**2.2 — director iframe stops receiving full video.** Either `novideo` + a thumbnail relay, or the
safe fallback `scale=10&videobitrate=150` + lower `ltb` 1500→600. Needs testing which VDO honours.

**2.4 — meshcast.** `meshcast:''` on publishers = one upload per host regardless of console count
(the only thing that scales). Adds ~0.5–1s latency; fable says "do not ship blind," confirm audio
path in a rehearsal.

**3.1 — media auth (the big one).** Today anyone with the room name can view any host. The fix is a
worker-generated VDO room password delivered only to joined crew/guests, a separate viewer token on
the OBS URL, and not mounting the director/program iframes until joined. This is a protocol bump
(worker + site ship together) and a real design task — let's do it deliberately, not overnight.

**3.3 rate-limiting joins per IP** — deferred (adds state to the fragile worker; defense-in-depth,
not urgent).

**4.2 — one vocabulary for "no picture."** A single per-seat state (ABSENT / IN ROOM, NO CAM / LIVE
/ RECONNECTING) rendered identically in card, strip, tile and pill. This is a rendering refactor
touching several paths; risky to do blind. Worth doing, together.

**4.4 (rest) — remove the drag/drop-onto-stage path** and the quickbar stage-toggle. Layout is
preset-driven now so these are vestigial, but ripping out the drag path could break the layout
editor; wants a test.

**4.6 (rest) — SENDING pill, toast-on-`send()===false`, greenroom offline reset, "denied" guest
state, remove-admitted-guest.** Some of these need a worker `denied` flag. Moderate; deferrable.

**4.8 (rest) — pass-host confirm-on-change, phantom "+ add guest slot", copy-button ✓ that doesn't
check writeText, contrast floor, a11y roles.** Small, safe, just didn't get to them.

**Phase 5 dead-code deletions.** The audit lists a lot of code to delete (local-mode transport,
unused app.js helpers, the 9 inline MutationObserver patches, etc.). I deliberately did **not** do
these blind — deleting the wrong thing in a broadcast tool you can't test tonight isn't worth it.
Best done incrementally with you able to smoke-test after each.

---

## Suggested post-deploy smoke test (5 min, no guests needed)
1. Open the console in incognito; hard-refresh. Confirm the segmented modes, the scene URL chip,
   the camera toggle in the Crew tab.
2. Hit **Standby** → red ON STANDBY ribbon appears over the stage; the branded takeover shows in
   the OBS/scene window with the tone; hit it again to clear.
3. Drag a fader up/down → smooth, and the level tracks in the OBS output.
4. Resize the console window narrow/short → the stage stays 16:9.
5. Open DevTools console on the OBS/program page and watch for `[program] remount` spam (there
   should be none with a stable feed).
6. `node --test worker/test/model.test.mjs` locally → 19/19.

Ping me when you're up and we can knock out the deferred media-params rehearsal (2.1–2.4) and then
plan 3.1 properly.
