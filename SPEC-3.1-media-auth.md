# SPEC — 3.1 Media-layer authentication

Status: design, ready to build in a dedicated session (protocol change; worker + site ship
together; needs a rehearsal). Author: Opus, for Greg / fable review. Date: 2026-09-24.

---

## 1. The problem (threat model)

Today the media layer is open to anyone who knows the room name (`master_sessions_raw`):

- Publishers join the VDO room with **no password** unless the URL happened to carry one, so the
  media is unencrypted at the room level.
- The worker broadcasts **every member's `streamID`** in the `state` message to **every** socket —
  including unauthenticated `viewer` sockets and not-yet-joined `pending` sockets.
- So a stranger can: open the WebSocket as a viewer, read all streamIDs, and view any host with the
  exact `program.html?room=…&view=<streamID>&solo=1` URL — or open their own `?director=<room>`.
- The only gate on control (`framePost` / `rawCanControl`) is **client-side** and doesn't protect
  the media at all.

Impact: anyone who learns or guesses the room name can watch the hosts, uninvited.

## 2. Goals / non-goals

**Goals**
- Media is viewable only by: crew, admitted guests, and an authorized OBS/scene output.
- StreamIDs are not handed to unauthorized sockets.
- No secret ever sits in an access log or a guessable URL param that a stranger could reconstruct.
- Backward-safe rollout with a clear rollback.

**Non-goals**
- Per-host distinct media keys (room-wide password is enough for this threat model).
- Defending against a malicious *authorized* crew member (out of scope).
- Rate-limiting / DoS (that's 3.3, separate).

## 3. What already exists (leverage this)

The plumbing to *use* a room password is already wired end-to-end via `state.password`:

- `app.js` reads `state.password` from the URL (`?password=`), and there's a manual "room password"
  input (`app.js:2086`).
- It's appended to: the director iframe (`buildDirectorUrl`), the OBS scene URL (`buildSceneUrl`),
  and shown in the console.
- Publishers append it: `hostcam.js` and `greenroom.html` (`if(st.password) q.set('password', …)`).
- The viewer appends it: `program.js` (`if(p.get('password')) q.set('password', …)`).

So the media *can* already be end-to-end encrypted with a room password. **3.1's job is to make the
worker generate and enforce it (not an optional URL param), deliver it only to authorized parties,
and stop leaking streamIDs.** That's a much smaller build than it first looks.

## 4. Design

### 4.1 Two server-generated secrets (in Durable Object state)

On first room creation the worker generates and persists:

1. **`roomPassword`** — the VDO room encryption key (e.g. `crypto.randomUUID()` → 22+ chars).
   Everyone who publishes OR views the media must use it.
2. **`viewerToken`** — a long random bearer token (e.g. 32 hex). Embedded in the OBS/scene URL;
   proves a viewer is authorized to receive streamIDs + the roomPassword.

Both are stored in DO state and persisted (like `badge`/`seats`), and **never** sent to a socket
that hasn't authenticated.

### 4.2 Who gets what, and when

| Party | Auth | Receives on `joined` | Uses it to |
|---|---|---|---|
| Crew | `CREW_CODE` (existing) | `roomPassword`, `viewerToken` | publish (password); build the OBS scene URL (token); view the preview (password) |
| Guest | admission (existing) | `roomPassword` | publish their cam with the password |
| OBS / scene output | `viewerToken` in URL | `roomPassword` + streamIDs | view the encrypted streams |
| Unauthenticated viewer / pending | — | **nothing** (no streamIDs, no password) | can't view |

### 4.3 Message / protocol changes (bump `protocol` 2 → 3)

- `hello`, `state`, `joined` → `protocol: 3`. `room-client.js` refuses a mismatch (already does for
  `!==2`), so old cached tabs fail closed and must refresh. **Worker + site deploy together.**
- **`joined`** (crew/guest): add `roomPassword`, and for crew also `viewerToken`.
- **Viewer join**: `program.js` sends `{type:'join', viewer:true, vtoken:<from URL>}`. The worker:
  - valid `vtoken` → mark this socket `role:'viewer-authed'`; include streamIDs in its `state`, and
    send it `roomPassword` (in `joined`).
  - missing/invalid `vtoken` → either reject (`error 'vtoken'`) or send a `state` with **streamIDs
    stripped** (decision below). No `roomPassword` either way.
- **`state` / `members()` projection**: strip `streamID` from members for any socket that is not
  crew, admitted guest, or viewer-authed. (Today `members()` returns streamID to everyone.)
  - Implementation note: `stateMsg()` currently builds one payload broadcast to all. It must become
    **per-socket** (or two variants: "authed" with streamIDs, "lean" without), because different
    sockets now get different data. `broadcast()` already loops sockets — build the right payload
    per socket from its attachment role.

### 4.4 Client changes

- **`room-client.js`**: on `joined`, stash `this.roomPassword` / `this.viewerToken`; expose via
  `snapshot`/getters. Bump protocol check to 3.
- **`app.js`**: `state.password` now comes from the `joined` message, not the URL. `buildSceneUrl()`
  appends `&vtoken=<viewerToken>` (so the copied scene link is authorized) **instead of** the raw
  password. `buildDirectorUrl()` keeps appending the password (director is crew-side). The manual
  "room password" input becomes read-only display (or is removed).
- **`hostcam.js` / `greenroom.html`**: append `roomPassword` (already do if `state.password` set —
  just ensure it's always set from the server now).
- **`program.js`** (OBS + console preview): read `vtoken` from the URL, join as
  `viewer + vtoken`, receive `roomPassword` on `joined`, and mount viewer iframes with it. Do not
  mount any iframe until `joined` succeeds (also removes observer load on hosts — audit 4.3.c).
  - The **console preview** program-frame is crew-side: the console can pass the roomPassword (which
    it has) or its own vtoken to that iframe's URL. Simplest: console builds the preview URL with the
    vtoken, same path as OBS.

### 4.5 The OBS re-copy step (operator-facing)

Because the scene URL now must carry `&vtoken=…`, the **existing OBS Browser Source URL stops
working** after this ships. The operator must copy the **new** "Scene link" from the topbar into OBS
once. Call this out loudly in the release note; it's the one manual migration step.

## 5. File-by-file change list

- `worker/src/index.js`: generate + persist `roomPassword`/`viewerToken`; `_normalized()` persists
  them; `joined` delivers them per role; per-socket `state` payload with streamID gating; validate
  `vtoken` on viewer join; `protocol: 3`.
- `worker/src/model.js`: (maybe) a small pure helper `viewerAuthed(attachment)` / streamID-strip
  helper, unit-tested.
- `worker/test/model.test.mjs`: tests for streamID gating (unauthed viewer gets none; authed gets
  them) and vtoken validation.
- `room-client.js`: protocol 3; stash roomPassword/viewerToken; pass `vtoken` on viewer join.
- `app.js`: `state.password` from server; `buildSceneUrl` uses vtoken; director keeps password;
  password input → read-only.
- `hostcam.js`, `greenroom.html`: ensure password always applied from server.
- `program.js`: viewer join with vtoken; mount only after joined; use roomPassword.
- `program.html`: no change (reads params).

## 6. Rollout & rollback

- **Atomic**: the roomPassword re-keys the whole VDO room, so all publishers + viewers must switch
  at once. Deploy **worker first, then the site, during downtime — never mid-show.** Expect all
  feeds to drop and re-establish as tabs refresh onto protocol 3.
- **Sequence**: (1) `wrangler deploy` worker; (2) `git push` site; (3) every crew hard-refreshes;
  (4) operator copies the new Scene link into OBS; (5) rehearsal check (§7).
- **Rollback**: revert worker to protocol 2 (`wrangler deploy`) + revert the site commit + push. Old
  URLs work again. Keep the pre-3.1 commit SHA handy.

## 7. Rehearsal checklist (must pass before a real show)

1. All three hosts join (code) → each sees the others; media flows. ✅
2. Copy the topbar Scene link → open it in a fresh tab (simulating OBS) → **video shows**. ✅
3. Open `program.html?room=master_sessions_raw` **without** a vtoken → **no video, no streamIDs**
   (check DevTools: the `state` message carries no streamIDs). ✅
4. Open `?director=master_sessions_raw` directly (no password) → **cannot view** the encrypted media. ✅
5. Guest flow: greenroom → admitted → publishes with the password → visible to crew + OBS. ✅
6. Refresh a host mid-session → rejoins, re-keys, back on air (§ auto-rejoin still works). ✅
7. OBS output: hard-refresh the Browser Source with the new URL → recovers. ✅

## 8. Risks & open questions

- **Per-socket state payload** is the riskiest worker change (today one payload fans out to all). Get
  the role→payload mapping exactly right or a crew member could lose streamIDs. Cover with tests +
  the rehearsal.
- **vtoken is a bearer token in a URL** — anyone with the OBS URL can view. That's acceptable (it's a
  secret link, far better than the room name), but document that the scene link is now sensitive.
- **VDO semantics to confirm in rehearsal**: does `&password` re-key such that a viewer without it
  truly can't decode? (Expected yes.) Does the director need the password too? (Yes.)
- **Token rotation**: v1 has no "revoke/rotate token" UI. If a scene link leaks, the only reset is
  regenerating the room's secrets (add a "rotate keys" control later).
- **Legacy rooms**: the DO backfills `roomPassword`/`viewerToken` on load if absent (like the episode
  backfill), so existing rooms get keys on first post-deploy connection.

## 9. Suggested build order (still one coordinated deploy)

1. Worker: generate/persist/deliver secrets + per-socket streamID gating + vtoken validation + tests.
2. Client: room-client protocol 3 + stash secrets; program.js viewer-vtoken + mount-after-join;
   app.js buildSceneUrl vtoken + password-from-server; publishers unchanged (already append).
3. Local verify (worker tests green; `node --check` all).
4. Coordinated deploy in downtime + rehearsal §7.

## 10. Simpler interim (optional, if we want a quick partial win first)

If we want to close the *media* hole fast without the full token machinery: have the worker generate
`roomPassword` and deliver it on `joined` to crew/admitted **and** to any viewer (keep it simple),
and require the scene URL to carry the password. This encrypts the media (big win) but still leaks
streamIDs to viewers and puts the password in the scene URL. It's a stepping stone, not the final
design — the full spec above is preferred. Flagging it only as a fallback if time is tight.
