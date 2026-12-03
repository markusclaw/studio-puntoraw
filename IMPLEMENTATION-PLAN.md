# .RAW Studio — Astra Audit Implementation Plan

Prepared 2026-09-11. Read-only source review of the working tree at `~/Documents/studio-puntoraw`. No application code or deployment was changed.

## The headline you need before anything else

The audit is **already substantially implemented in your working tree** — but none of it is committed, and it is not clear that any of it is deployed. The last git commit (`0e1bc83`, the entry point HEAD) is the *pre-audit* code the audit describes. Every audited file has large uncommitted modifications on top of it (`+421 / −1148` lines across 10 files), plus new untracked files (`worker/src/model.js`, `room-client.js`, `program.js`, `program.html`). Those changes constitute a coherent rewrite that closely follows Astra's "Recommended system": one authoritative room record in the Cloudflare Durable Object, server-owned seats and controller lease, a shared read-only program renderer, and follower consoles that render the snapshot instead of writing to it.

So this is not a "build the fixes" job. It is a **verify, finish the last mile, harden, and prove it** job. The single largest real risk is exactly the one Astra put first: *production/local parity*. The fixes exist on disk; if `studio.puntoraw.org` is still serving the committed pre-audit code, then from the outside nothing has been fixed. Establishing what is actually deployed is step one and gates everything else.

Because so much is already done, this plan is organized as: (1) a finding-by-finding status of what the current code actually does, then (2) the genuinely remaining work in Astra's five-phase order.

## What the current architecture actually is

`worker/src/index.js` + `model.js` is a protocol-2 Durable Object that owns the room: the versioned `program` (scenes, layout, brand, mix, master, standby, logo, session), the three reserved host seats (`rj`, `greg`, `rafa`), the guest roster with an `admitted` flag, and a controller `badge` with a term and a 20-second lease. It authenticates each socket in the first message (no codes in URLs), reserves seats exclusively with a 30-second reconnect window, and gates every state-changing command (`program`, `mix`, `admit`, `deny`, `pass`, `broadcast`) behind a fail-closed `owns` check (crew, ready, current badge holder, matching term, unexpired lease).

`room-client.js` is a shared WebSocket client (`RawRoomClient`) used by the console, the greenroom, and the program renderer. `host.js` exposes `window.RawHost` and `window.rawCanControl()` and re-broadcasts server state as a `raw-room-state` DOM event. `app.js` is the console: on a controller edit it calls `publishProgram()` (revision-checked write to the worker); on `raw-room-state` it calls `receiveRoom()` and renders the snapshot under a `remoteRender` guard so followers never write. `program.html`/`program.js` is the single read-only renderer used both for the console's preview pane and as the OBS Browser Source. `desk.js`, `broadcast.js`, `hostcam.js`, `greenroom.html`, and `jumpin.js` are the mixer, the standby/session controls, the host camera publisher, the guest/host preflight, and the seat chooser respectively — all driven off the same snapshot.

## Finding-by-finding status

| # | Audit finding | Status | Evidence in current code | Residual work |
|---|---|---|---|---|
| 1 | No shared program state | **Implemented** | Worker persists `program-v2` and broadcasts it (`index.js` `stateMsg`); `app.js` `publishProgram`/`receiveRoom` (lines 142–163); `loadSession` no longer reads a stored program; no Spotlight-reset-on-load remains | Delete the now-dead `saveSession` localStorage program write |
| 2 | Controller badge not enforced | **Implemented (client+server)** | Fail-closed `owns` gate on every worker command (`index.js` 90–120); `rawCanControl` delegates to `RawHost.canControl()` (`index.html` 854); all `app.js` mutations gated | Residual trust-boundary item — see #2-note below |
| 3 | Three seats not reserved | **Implemented** | `HOSTS=[rj,greg,rafa]` with exclusive reservation, occupancy checks, reconnect window (`index.js` 51–72, `model.js` 1) | Confirm behavior under the rehearsal matrix |
| 4 | Mixer vs camera dedup conflict | **Implemented** | `desk.js` channels = 3 hosts + admitted guests + master (line 7); `app.js applyDetailedState` drops any VDO source with no matching server member (lines 435–436) | Verify at runtime with real feeds |
| 5 | Admission does not control media | **Implemented** | Greenroom publishes only when `admitted` and stops on deny/offline (`greenroom.html` 274–281); `program.js` shows only crew-ready / admitted-guest members | Verify deny actually removes media on air |
| 6 | Host access publicly reproducible | **Partial** | Worker requires `CREW_CODE` and fail-closes if unset (`index.js` 54); no hardcoded code remains in client (jumpin `code:''`) | Confirm the secret is set in prod; decide whether a single shared code is an acceptable trust model or move to per-host invites |
| 7 | Go-Live / Standby not real output | **Implemented** | Single renderer `program.html`; `broadcast.js` routes standby/logo/session through the worker and labels recording as OBS-owned; `applySceneToFrame` no longer broadcasts from preview tabs (`app.js` 1848) | Remove the dead `#go-live` button handler; confirm OBS captures `program.html` |
| 8 | RJ preferred-controller policy | **Implemented** | `controller()` keeps the current holder and prefers `rj` only at setup (`model.js` 23–27) | Verify "RJ arrives mid-show does not steal control" in rehearsal |
| 9 | Seat placement drifts from VDO slots | **Implemented** | Canonical seat→streamID binding lives in the snapshot; console and renderer derive from `member.streamID`; no slot-only layout is pushed to VDO | Verify no reconciliation flicker at runtime |
| 10 | Incomplete leave/reconnect media lifecycle | **Implemented** | `leave()` stops hostcam + clears autopub (`host.js` 132); greenroom stops publisher on offline/deny; identity is per-tab `sessionStorage`; worker replaces duplicate sessions (`replaced`) | Verify duplicate-tab / device-replacement in rehearsal |
| 11 | Unsafe automatic ghost cleanup | **Implemented** | No automatic hangup on preview metadata; presence is server heartbeat-based; the console's disconnect action is now a manual per-card button (`index.html` 677) | None beyond regression testing |
| 12 | Mixer not a stable program mix | **Mostly implemented** | Mix persisted in the snapshot and applied at the output renderer (`program.js volume`); program gain / participant mute / source mic-mute are separate; solo-as-remote-mute removed | Master VU meter still shows a placeholder `0%` rather than measured output; decide if that matters |
| 13 | Browser freeze needs profiling | **Open (by nature)** | Contributors reduced (no preview-tab broadcasts), but 1.4s detailed-state polling, several MutationObservers, a 2s volume loop, the standby grain canvas, and now up to three VDO iframes per console remain | Requires a real profiling pass under load; no runtime trace has been captured |
| 14 | Seat seeding browser-global | **Implemented** | Host seats exist in every room by schema (`model.js initialProgram`); the old `raw.seats.seeded` flag is gone | None beyond regression testing |

**#2-note (real residual):** program *composition and output* are now server-authoritative, but the console still talks to a per-console VDO.Ninja director iframe for per-guest actions (mic/camera mute, device switching) and telemetry. Those director actions are gated only in the browser (`rawCanControl`). As Astra wrote, browser-only guards cannot secure a director endpoint shared with all participants. This is a smaller surface than before, but it is the honest remaining boundary and we should decide how far to close it.

## Remaining work, in Astra's five-phase order

### Phase 1 — Establish parity, then lock in the foundation
1. **Determine what is actually deployed.** Read the live `index.html` script includes and the worker `/health` protocol in a real browser (the markdown-fetch tooling strips both), and/or check the Cloudflare deployment. Answer three questions: is the static site serving the new files (`room-client.js`, `program.js`, `desk.js`, …); is the deployed worker protocol 2; is `CREW_CODE` set as a worker secret.
2. **Decide the commit/deploy path.** The rewrite is uncommitted. Recommended: commit the working tree to a branch, review the diff, then deploy the worker (`wrangler deploy`) and publish the static files together so client and worker protocols match. `room-client.js` refuses a protocol mismatch, so a half-deploy takes the studio down — client and worker must ship together.
3. **Confirm `CREW_CODE` is set** before or with the deploy. Because the worker now fail-closes, an unset secret means *no one can host*. This is the most likely "we deployed and it broke" trap.

### Phase 2 — Close the residual authorization gaps
4. Decide the host trust model: keep the single shared `CREW_CODE`, or move to per-host scoped invitations / private auth as Astra recommended. This is a product decision with security consequences; I'll implement whichever you choose.
5. Tighten the worker origin allowlist (the empty-Origin allowance at `index.js` 41 lets non-browser clients through) if you don't rely on native clients.
6. Decide how much of the per-guest VDO director control should be server-mediated versus accepted as a client-gated action (#2-note).

### Phase 3 — Bug fixes and cleanup in the in-progress code
7. Remove dead/confusing code surfaced by the review: the no-op `#go-live` button handler, the unread `saveSession` localStorage program payload, the stale `jumpin.js` "123" comment, and the unused `record` param path. Establish whether `raw_fixes.diff` (a saved patch generated against a different base) is still needed or should be deleted so it can't be misapplied.
8. Fix the master VU meter to reflect real mixed output (or intentionally label it as not-metered).

### Phase 4 — Wire remaining output/ack details
9. Confirm every controller change is acknowledged by a rebroadcast (it is, via `revision++` + `broadcast()`), and that the console surfaces conflicts cleanly (`raw-room-error`); add any missing user feedback found during testing.
10. Verify the OBS path end to end: `program.html` as a Browser Source reflects scene, mix, standby, and logo, and recording/streaming state is shown as OBS-owned, not implied by the session timer.

### Phase 5 — Profile, then run the full rehearsal
11. **Profiling (#13):** capture long-tasks, render frequency, and media/CPU/memory during joins, reconnects, and device changes across three studio tabs. Only then decide which of the MutationObserver / polling / canvas contributors to convert to state-driven rendering.
12. **Rehearsal matrix (Astra's list):** all three hosts in varied orders; Greg before RJ; RJ absent; RJ arrives mid-show; intentional handoff; controller disconnect/reconnect; duplicate seat on two devices; duplicate tab; device replacement; camera-off / audio-only; blocked permissions; guest waits/admitted/removed; guest cannot take control; refresh with a guest on air; coordination outage while media stays connected; all consoles show an identical program; recording/output reflects mix and standby. Acceptance: exactly three host channels plus admitted guests, and no raw peer IDs surfaced as people.
13. Add a minimal automated check for the worker's pure logic (seat reservation, `controller()` succession, mixer channel set), since `worker/package.json` currently has no tests.

## Decisions I need from you before implementing

1. **Deploy path:** may I commit the working-tree rewrite to a branch and treat "deploy worker + static together" as the parity step, or do you deploy separately (and how — Cloudflare Pages, a static host, rsync)?
2. **Host trust model:** keep the single shared crew code for now, or invest in per-host invitations/auth in this pass?
3. **Scope of this pass:** do you want the full five phases now, or should we stop after Phase 1–2 (get the already-built fixes safely live and authorized) and schedule profiling + the rehearsal separately?

Once you point me at the deploy path and the trust-model choice, I'll start at Phase 1: verify what's live, then proceed in order.
