---
name: picture-motion-graphics
description: Animate given pictures/photos into polished motion-graphics MP4 videos (or GIFs) 100% locally in code using HTML5 Canvas2D, headless Chrome, and FFmpeg — zero API cost. Supports Ken Burns pan/zoom, 2.5D layered parallax, blurred-backdrop framing (any aspect ratio), Polaroid/card mounts, kinetic typography, animated callouts pointing at image regions, counters, lower thirds, light leaks, film grain, floating particles/bokeh, and smooth transitions between multiple images. Use whenever the user provides images/pictures/photos and wants to animate them, create a slideshow/reel/promo/story/motion graphic from pictures, add kinetic text/callouts/parallax to photos, or export an animated MP4/GIF from stills.
---

# Picture Motion Graphics

Turn one or more still pictures into a smooth, studio-grade animated **MP4** (or **GIF**) rendered 100% locally with **Node.js 22 + headless Chrome + FFmpeg**. No paid APIs, no credits, no external AI video models, no npm installs required.

`SKILL` = the directory containing this `SKILL.md`.
Working projects live in `~/motion-projects/<short-name>/` (or the user's chosen directory).

## Quick Requirements Check
Ensure `node` (v22+), `ffmpeg`, `ffprobe`, and Google Chrome/Chromium are installed (all three are checked automatically by `scripts/render.mjs`).

## Workflow

### 1. Gather Inputs & Confirm Brief (short)
Inspect the user's supplied pictures first (dimensions, orientation, count, subject matter).
Use sensible defaults unless specified:
- **Aspect ratio**: match the picture(s) or platform (`1080x1920` for Reels/Shorts/TikTok, `1920x1080` for YouTube/landscape, `1080x1080` for square, `1080x1350` for Instagram portrait).
- **Duration**: `3.5–5 s` per picture for multi-photo reels, `5–8 s` for a single hero photo animation.
- **Framerate**: `30` fps (use `--draft` when iterating quickly).
- **Audio**: optional local audio file (`--audio music.mp3`) — fades cleanly in/out and trims/matches video length.

### 2. Scaffold Project & Stage Pictures
```bash
bash SKILL/scripts/new_project.sh ~/motion-projects/<name> /path/to/img1.jpg /path/to/img2.png
```
This copies `templates/motion-scene/{index.html,engine.js,scenes.json}` into the project and copies the supplied pictures into `assets/`.

### 3. Author `scenes.json` (and optional `custom.js`)
Design deliberate, restrained motion following real motion-design principles:
- **Purposeful motion**: never stack random jarring effects. Pair one calm camera move with 1–2 well-timed graphic accents per scene.
- **Stagger entrances**: let the picture breathe for `0.15–0.35 s` before text enters; animate text with smooth ease-out (`slide-up`, `fade-up`, `pop`, `mask`).
- **Readable typography**: high contrast against the photo (use a subtle gradient scrim/shadow automatically or place text inside a pill/lower-third). Keep margins at least `7%` of the frame width (`12%` top/bottom for `9:16` platform safe zones).
- **Aspect-ratio smart framing**: when a landscape photo goes into a vertical `9:16` reel (or vice versa), use `"frame": "contain-blur"` or `"frame": "card"` / `"polaroid"` instead of harshly cropping out the subject!
- **Variety across shots**: alternate camera directions (`zoom-in` → `pan-right` → `push-left` → `zoom-out`) and transition styles (`crossfade`, `zoom-in`, `slide-left`, `circle-reveal`, `flash-white`).
- **Callouts**: when highlighting a detail in a photo, inspect the image to get normalized `(x, y)` coordinates (`0..1` relative to the displayed image or canvas) and add a `callout` overlay.

#### `scenes.json` Schema
```json
{
  "width": 1080,
  "height": 1920,
  "fps": 30,
  "background": "#0b0d12",
  "fontFamily": "'Inter', system-ui, -apple-system, sans-serif",
  "accentColor": "#f5b841",
  "fx": {
    "vignette": 0.45,
    "grain": 0.04,
    "particles": 24,
    "lightLeak": 0.18,
    "progressBar": true,
    "letterbox": 0
  },
  "scenes": [
    {
      "image": "assets/img1.jpg",
      "duration": 4.5,
      "frame": "contain-blur",
      "camera": "zoom-in",
      "intensity": 1.0,
      "scrim": "bottom",
      "grade": { "contrast": 1.06, "saturate": 1.08, "brightness": 0.98 },
      "transition": { "type": "crossfade", "duration": 0.6 },
      "overlays": [
        {
          "type": "badge",
          "text": "CHAPTER 01",
          "x": 0.08,
          "y": 0.12,
          "start": 0.25,
          "end": 4.0
        },
        {
          "type": "title",
          "text": "Moments in *Motion*",
          "x": 0.5,
          "y": 0.78,
          "size": 76,
          "align": "center",
          "anim": "slide-up",
          "start": 0.35,
          "end": 4.2
        },
        {
          "type": "subtitle",
          "text": "Rendered locally at 30 fps",
          "x": 0.5,
          "y": 0.85,
          "size": 34,
          "align": "center",
          "start": 0.65,
          "end": 4.2
        }
      ]
    }
  ]
}
```

#### Camera Moves (`camera`)
| Value | Effect |
|---|---|
| `zoom-in` / `zoom-out` | Smooth Ken Burns push-in or pull-back |
| `pan-left` / `pan-right` / `pan-up` / `pan-down` | Gentle horizontal or vertical pan across the photo |
| `push-left` / `push-right` | Combined diagonal zoom-in + pan |
| `ken-burns-tl-br` / `ken-burns-br-tl` | Classic corner-to-corner slow drift |
| `punch-zoom` | Fast ease-out impact zoom into settle + subtle drift |
| `orbit` | Subtle elliptical camera drift + gentle zoom |
| `float` | Gentle breathing zoom and slight tilt |
| `static` | Locked-off frame |

Optional `"focus": [x, y]` (normalized `0..1`, default `[0.5, 0.5]`) anchors the zoom toward a subject's face or focal point.
Optional `"intensity": 0.5–2.0` scales the motion amplitude (default `1.0`).

#### Frame Modes (`frame`)
- `bleed`: Full-bleed edge-to-edge cover (crop-safe when aspect ratios match closely).
- `contain-blur`: Sharp photo fitted inside frame over a soft, zoomed, darkened blurred copy of itself.
- `card`: Floating rounded card with drop shadow, subtle border, and gentle 2.5D tilt/drift over a moody backdrop.
- `polaroid`: Classic white print frame with bottom caption (`"caption": "Tokyo, 2026"`) and subtle organic rotation.
- `film`: Framed cinema gate with subtle film edge markings and date stamp.

#### 2.5D Multi-Layer Parallax (`layers`)
Instead of `"image"`, supply `"layers"` ordered back-to-front (e.g., background plate + transparent PNG cutout subject + foreground flare/props):
```json
"layers": [
  { "src": "assets/bg.jpg", "depth": 0.25, "fit": "cover" },
  { "src": "assets/subject.png", "depth": 0.85, "fit": "contain", "shadow": true },
  { "src": "assets/fg.png", "depth": 1.35, "fit": "cover", "opacity": 0.85 }
]
```
Higher `depth` moves faster during camera pans/zooms, creating crisp 2.5D depth.

#### Transitions (`transition.type` — applied entering the scene)
`cut` · `crossfade` · `zoom-in` · `zoom-out` · `slide-left` · `slide-right` · `slide-up` · `slide-down` · `wipe-left` · `wipe-right` · `circle-reveal` · `flash-white` · `flash-black`

#### Overlay Types (`overlays[].type`)
- `title` — bold display headline (`*word*` highlights in `accentColor`). `anim`: `slide-up` | `fade` | `pop` | `mask-reveal`.
- `subtitle` — secondary line or descriptor text.
- `lower-third` — animated vertical accent bar + `title` + `subtitle`.
- `badge` — crisp rounded pill tag (`text`, optional `bg`, `color`).
- `callout` — animated pulsing ring + angled leader line + `text` label pointing at `(x, y)` with `dx`, `dy` label offset.
- `counter` — smooth numeric count-up (`from`, `to`, `prefix`, `suffix`, `decimals`, `label`).
- `shape` — `line` (horizontal draw-on rule) or `brackets` (animated corner viewfinder brackets).

For bespoke per-frame animations beyond `scenes.json`, add a `custom.js` file in the project defining `window.MOTION_CUSTOM = (ctx, info) => { ... }` where `info` exposes `{ t, localT, progress, scene, sceneIndex, width, height }`.

### 4. Verify, QA, and Render
Always validate and **visually inspect** the contact sheet before delivering:
```bash
# 1. Check assets, timeline, and errors
node SKILL/scripts/render.mjs <project_dir> check

# 2. Generate time-stamped contact sheet & inspect it visually
node SKILL/scripts/render.mjs <project_dir> sheet review/sheet.jpg 0.5 6

# 3. Inspect key full-res frames if needed
node SKILL/scripts/render.mjs <project_dir> frames review/frames "0.5,2.2,4.5"

# 4. Render final MP4 (add --audio <path> if music/voiceover provided)
node SKILL/scripts/render.mjs <project_dir> video renders/animation.mp4
```
Optional flags:
- `--draft` — faster lower-CRF preview encode
- `--gif` — also exports an optimized looping `.gif` next to the `.mp4`
- `--audio <file>` — mixes/loops background audio with gentle fade-in/out and `-shortest`
- `--fps <n>` — override framerate from `scenes.json`
- `--start <sec>` / `--end <sec>` — render a slice for quick iteration

### 5. QA Checklist (before delivering)
Open `review/sheet.jpg` and confirm:
- No cropped faces or awkward edge clipping (switch to `contain-blur` or adjust `focus` if needed).
- All images loaded sharp with no black gaps during pans/zooms.
- Text is crisp, high-contrast, inside safe margins, and never overlaps the main subject awkwardly.
- Transitions land smoothly without flicker or abrupt jumps.
- Final MP4 exists, plays cleanly, and matches requested dimensions/duration.

### 6. Deliver
Share the rendered MP4 path (and GIF/preview frame if helpful), summarize the camera moves, transitions, and overlays used, and offer quick adjustments (pacing, typography, colors, aspect ratio, or adding music).
