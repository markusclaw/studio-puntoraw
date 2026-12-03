# Punto RAW studio audit — September 11, 2026

## Verdict and scope

The visual workflow is close; the shared session model is not yet reliable enough for a live show. The central problem is that people, seats, media streams, program layout, and controller authority are separate systems connected with browser-local patches. Keep the visual design and VDO transport, but consolidate those systems before adding more features.

Reviewed app.js, host.js, hostcam.js, jumpin.js, greenroom.html, index.html, desk.js, broadcast.js, and the coordination Worker. Screenshots are evidence of symptoms, not instructions. No application code or deployment was changed. Local source may differ from production: the first screenshot uses localhost:8099, the second studio.puntoraw.org. Production retrieval through the web tool failed, so deployed parity and live two-device media behavior remain unverified.

Ratings: correctness—high risk; authorization—high risk; performance—needs runtime profiling; maintainability—high risk. Positive foundations: a room-scoped Durable Object already exists, controller handoff is implemented, preview tracks are stopped on the normal greenroom transition, and disconnected media has a retention mechanism.

## Prioritized findings

1. **P1: There is no shared program state.** app.js:116 saves scenes and placeholders to localStorage; worker/src/index.js:128 sends only badge and members. index.html:895 explicitly resets the program to Spotlight on load. A new console cannot recover another console's Triple selection, seat assignments, or mix. Each origin/device has independent storage. This directly supports the screenshot mismatch, although exact deployed versions are unverified. Store and broadcast one versioned room snapshot; followers should render it without issuing program commands.

2. **P1: The controller badge does not enforce director authority.** app.js:364 sends commands without checking ownership, and app.js:1855 applies layouts without a guard. hostcam.js:137 invokes scene activation automatically. index.html:1069 grants control when badge state is missing and does not require a live coordination connection. CSS locks and selected button checks do not gate every command. Every console opens a director iframe (app.js:297). A follower can therefore issue automatic writes; a disconnected old controller can retain apparent authority. Centralize command handling with authenticated ownership, current lease/term, and fail-closed behavior. Browser-only guards cannot secure a raw director endpoint shared with all participants; define the actual trust boundary.

3. **P1: Three named seats are not reserved identities.** The Worker accepts client ID/name/code and has no seat field, exclusive seat claim, or three-host limit (worker/src/index.js:71). The chooser simply navigates to greenroom (jumpin.js:49). Two devices can choose Greg and publish the same seat_greg_cam identifier (hostcam.js:40), with no occupancy resolution. Server-reserve exactly rj, greg, rafa, with an explicit reconnect/device-replacement policy and separate media bindings. Extra devices must not silently become extra people.

4. **P1: Mixer deduplication contradicts camera deduplication.** desk.js:26 matches sources to seats by display label; hostcam.js:109 matches by stream ID or manual map. A source labeled with its stream ID gets an extra mixer strip even when it represents Greg's fixed seat. Reproduced by executing the actual channels() function: three reserved hosts plus seat_greg_cam labeled seat_greg_cam returns four channels. Build stage, rail, and mixer from the same participant/seat registry, not independent source heuristics.

5. **P1: Admission does not control media.** greenroom.html:324 starts the VDO publisher before connecting to the admission service. The admitted flag only updates text (greenroom.html:249); no binding ties the random VDO stream to the Worker guest ID. Deny removes a set entry but does not stop publishing or remove media from program. Make waiting, admitted, backstage, on-program, and removed explicit states; gate program eligibility and bind the media identity. Define whether hosts may preview waiting guests separately from admitting them.

6. **P1: Host access is publicly reproducible.** greenroom.html:304 stores the embedded crew code; the handoff also supplies a hardcoded fallback (index.html:1094). worker/src/index.js:54 grants everyone crew status when CREW_CODE is unset. This does not establish that only the three hosts can control. Use private host authentication or scoped host invitations and reject host claims when configuration is absent. Deployment secret configuration was not inspected.

7. **P1: “Go Live” and “Standby” are not verified output controls.** index.html:637 changes local state, a timer, and transcription. broadcast.js:18 and :37 add overlays to the local console DOM. The external scene URL is a separate VDO page (app.js:335), so those DOM overlays do not automatically appear there. Whole-tab capture may include them, but that is a different output path. Choose one actual program renderer, route emergency standby through it, and expose confirmed streaming/recording state separately from starting a session timer.

8. **P2: RJ has no preferred-controller policy.** worker/src/index.js:114 orders crew by join time, and :134 preserves an existing controller. Executing rightfulHost() with Greg first and RJ second returns Greg. Recommended policy: RJ is preferred at session setup; an available host can operate without RJ; RJ arriving later prompts a handoff instead of unexpectedly taking over during a show. Transfers remain limited to authenticated occupied host seats.

9. **P2: Seat placement is rewritten locally and can drift from VDO slots.** hostcam.js:129 changes the local source slot, while app.js:453 replaces it from the next detailed-state poll. Slot-only layouts export numbers (app.js:1832), not necessarily the intended person's bound stream. This creates repeated reconciliation and potentially incorrect routing. Resolve canonical seat IDs to current stream IDs once, and derive both preview and output from that binding.

10. **P2: Rejoining/leaving is not a complete media lifecycle.** host.js:133 clears coordination identity but does not stop rawHostCam. hostcam.js:148 can auto-publish from saved identity before the user has completed a new join; localStorage identity/client ID is shared by tabs. A second tab or identity switch can retain an old publisher. Use tab/session ownership, stop publishing on leave, and start only after a successful seat claim and confirmed device readiness.

11. **P2: Automatic ghost cleanup can disconnect legitimate participants.** index.html:1135 sends hangup without checking controller ownership. It uses absent human label and missing thumbnail after 25 seconds as its evidence. The camera integration itself acknowledges labels are unreliable; an audio-only or slow-video participant can meet that heuristic. Remove automatic hangup based on preview metadata. Use authoritative presence/media status, and make removal an explicit authorized operation.

12. **P2: Mixer behavior is not a stable program mix.** desk.js keeps faders/solo snapshots only in memory, sends best-effort volume messages without acknowledgement, and its per-channel fader ignores an already reduced master value. The displayed master meter is the largest input value rather than measured mixed output. Solo mutes other participants through remote mic controls, so it is not engineer-only headphone monitoring. Define program gain, participant mute, and monitor solo separately; preserve the mix through controller handoff and verify it at the actual output.

13. **P2: The reported browser freeze needs profiling, not a guessed diagnosis.** app.js:760 rebuilds the source list; many MutationObservers in index.html decorate it; hostcam reconciliation activates scenes; detailed-state polling can undo local slot changes; animated noise canvases allocate image buffers every frame (index.html:815). These are plausible contributors, especially across three studio tabs, but no captured runtime trace proves the freeze's cause. Record long tasks, render frequency, media/CPU load and memory during joins, reconnects and device changes. Replace DOM-observer business logic with state-driven rendering and static offline placeholders.

14. **P2: Seat seeding is browser-global rather than room-scoped.** index.html:925 uses one raw.seats.seeded.v2 flag while sessions are saved per room. Once the flag is set, another room or a missing/corrupt room snapshot may not get the three hosts. Seeding also starts Spotlight, independently of the shared room's intended program. Canonical host seats should exist in every room snapshot by schema, not by one-time DOM startup.

## Recommended system

Use one authoritative room record containing session ID, revision, three host seats, guest roster, current media bindings, controller lease/term, program scene, mix, and output status. A seat is permanent; its browser connection and media stream are replaceable. Placeholder, connected camera, rail card, mixer channel, and stage box must all be projections of that same seat.

Flow: authenticate/select seat → atomically reserve seat → preview/test camera and mic → confirm media connected → enter studio. Display exactly RJ, Greg, Rafa in the desk even when absent; an admitted guest adds a separate guest channel. Unknown peers, extra tabs, directors and output viewers do not become channels.

All hosts see the same program and may manage their own camera/mic. Only the current controller submits program changes. The server validates and versions changes; a single output authority applies them. Followers never initialize or overwrite the program. Reconnection fetches a complete snapshot before allowing actions. Handoff retains the show and mix; it changes authority, not the participant's seat.

Keep VDO.Ninja for media transport. Its official documentation describes its role as remote audio/video delivery to OBS and browser production: https://docs.vdo.ninja/ . A wholesale media replacement is not supported by the evidence here. First choose one output path: an OBS-controlled program or a dedicated shared browser program renderer. The correct choice depends on the existing recording/streaming setup, which this source audit cannot establish.

## Repair order and acceptance checks

1. Establish production/local build parity, then implement canonical seats, authentication and exclusive reservation.
2. Implement room snapshots and controller leases; remove follower writes, automatic Spotlight resets and unsafe cleanup.
3. Bind seat/guest identity to media; derive mixer/rail/stage from that registry; complete leave/reconnect cleanup.
4. Wire admission, program mix, standby, recording and streaming to the actual output, with acknowledgements.
5. Profile rendering and media load, then run a full-duration rehearsal.

Required rehearsal matrix: all three hosts join in varied orders; Greg joins before RJ; RJ absent; RJ arrives during a show; intentional handoff; controller disconnect/reconnect; duplicate seat claim on two devices; duplicate tab; device replacement; camera off/audio only; blocked permissions; guest waits/admitted/removed; guest cannot acquire control; refresh with a guest on air; coordination outage while media remains connected; all consoles show identical program; actual recording/output reflects mix and standby. Verify there are always exactly three host channels plus admitted guests, with no raw peer IDs exposed as people.

## Validation performed

Read-only source tracing plus small Node VM checks using actual source functions confirmed: first-join precedence over RJ, open-mode crew assignment when the secret is absent, and the four-channel mixer reproduction above. These are logic checks, not browser/WebRTC integration tests. No existing automated test script was found in worker/package.json. The freeze, end-to-end sound path, deployed code parity, and multi-device recovery remain unverified.
