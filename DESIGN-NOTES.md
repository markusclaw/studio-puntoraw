# .RAW Studio — design notes

## Broadcast static ("the snow") — reference recipe (2026-12-03)

Greg signed this off as the house look for any static / no-signal / noise effect. Reuse it; don't
reinvent it. Reference implementation: `program.html` (`.waiting*` rules) + `program.js` (`NOISE`,
`snowFrames`, `snowTick`, `snowFrame`, `snowKick`).

**Grain**
- 24 frames pre-rendered ONCE at 480×270 into offscreen canvases (no per-frame `Math.random`).
- Tone curve per pixel (v = random 0..1): `v<0.62 → v*45` (near-black), `v<0.9 → 45+(v-0.62)*250`
  (dim grey crawl), else `120+(v-0.9)*900` (sparse bright specks). ≈60 % of pixels near-black.
- Each tick: pick a frame ≠ last, random flip (sx/sy ±1), random offset (dx ±20, dy ±10), draw it
  4× to wrap; then a SECOND random frame at `globalAlpha .45` on top (cross-fade = continuous shimmer).
- ~21 fps on `requestAnimationFrame` with a 46 ms budget; loop runs only while a tile has no feed
  and stops by itself. `prefers-reduced-motion` → one still frame.
- Canvas scaled to the tile with `image-rendering: pixelated`, `opacity: .85`,
  `filter: contrast(1.15) brightness(.8)`.

**Overlays (CSS, on the waiting layer)**
- `::after`: 2 px scanlines `repeating-linear-gradient(0deg, rgba(0,0,0,.34) 0 2px, transparent 2px 4px)`
  + vignette `radial-gradient(ellipse, transparent 55%, rgba(0,0,0,.6) 100%)`.
- `::before` hum bar: own element, 18 % tall, gradient `transparent → rgba(0,0,0,.28) → rgba(255,255,255,.025) → rgba(0,0,0,.28) → transparent`,
  `translateY(-100%) → translateY(560%)` over 9 s linear, so it is fully off-screen before it resets (no visible wrap).
- Label on a chip: `rgba(12,11,10,.78)` background, 1 px `rgba(255,255,255,.1)` border, 4 px radius,
  letter-spacing .2em, text-shadow `0 1px 2px #000`. Copy: `NO CONNECTION` (seat name is on the nameplate).

**Stacking**
- `.waiting { z-index: 0 }` (own stacking context) under `.tile iframe { z-index: 1 }`; once the VDO
  iframe has loaded the tile gets `.has-frame` and the waiting layer is `display:none` — VDO's own
  camera-off poster is not opaque, so the layer must actually go away, not just sit underneath.

**Tuning knobs**: `NOISE.W/H` (bigger = finer grain), the tone curve, `brightness()`, the 46 ms budget,
hum-bar alpha/duration.
