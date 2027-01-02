(() => {
  'use strict';

  const isCapture = new URLSearchParams(location.search).has('capture');
  if (isCapture) document.body.classList.add('capture');

  const PMG = {
    ready: false,
    error: null,
    config: null,
    images: new Map(),
    scenes: [],
    duration: 0,
    width: 1080,
    height: 1920,
    fps: 30,
  };
  window.PMG = PMG;

  const cv = document.getElementById('cv');
  const ctx = cv.getContext('2d');
  const bufA = document.createElement('canvas');
  const ctxA = bufA.getContext('2d');
  const bufB = document.createElement('canvas');
  const ctxB = bufB.getContext('2d');
  let grainTile = null;
  let particles = [];

  // ---------- Easing & math helpers ----------
  const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0 || 1e-6));
    return t * t * (3 - 2 * t);
  };
  const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t), 3);
  const easeInOutCubic = (t) => {
    t = clamp(t);
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  };
  const easeOutQuart = (t) => 1 - Math.pow(1 - clamp(t), 4);
  const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * clamp(t)));
  const easeOutBack = (t) => {
    t = clamp(t);
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  };

  // Deterministic PRNG for particles and grain
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildGrainTile() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const g = c.getContext('2d');
    const img = g.createImageData(256, 256);
    const rng = mulberry32(4219);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.floor(rng() * 255);
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  function buildParticles(count) {
    const rng = mulberry32(1337);
    const out = [];
    for (let i = 0; i < count; i++) {
      out.push({
        x: rng(),
        y: rng(),
        r: 0.002 + rng() * 0.007,
        vx: (rng() - 0.5) * 0.012,
        vy: -0.008 - rng() * 0.018,
        alpha: 0.14 + rng() * 0.32,
        phase: rng() * Math.PI * 2,
      });
    }
    return out;
  }

  function loadImage(src) {
    if (PMG.images.has(src)) return Promise.resolve(PMG.images.get(src));
    return new Promise((res, rej) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        PMG.images.set(src, img);
        res(img);
      };
      img.onerror = () => rej(new Error(`Failed to load image: ${src}`));
      img.src = src;
    });
  }

  // ---------- Image cover/contain math ----------
  function drawFitImage(c, img, dx, dy, dw, dh, fit = 'cover', focusX = 0.5, focusY = 0.5) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    if (fit === 'contain') {
      const s = Math.min(dw / iw, dh / ih);
      const w = iw * s;
      const h = ih * s;
      const x = dx + (dw - w) * focusX;
      const y = dy + (dh - h) * focusY;
      c.drawImage(img, 0, 0, iw, ih, x, y, w, h);
    } else {
      const s = Math.max(dw / iw, dh / ih);
      const sw = dw / s;
      const sh = dh / s;
      const sx = clamp((iw - sw) * focusX, 0, Math.max(0, iw - sw));
      const sy = clamp((ih - sh) * focusY, 0, Math.max(0, ih - sh));
      c.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
    }
  }

  function roundedRectPath(c, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rad, y);
    c.arcTo(x + w, y, x + w, y + h, rad);
    c.arcTo(x + w, y + h, x, y + h, rad);
    c.arcTo(x, y + h, x, y, rad);
    c.arcTo(x, y, x + w, y, rad);
    c.closePath();
  }

  // ---------- Camera presets ----------
  function computeCamera(type, p, intensity = 1, focus = [0.5, 0.5]) {
    const k = intensity;
    const e = easeInOutCubic(p);
    let scale = 1;
    let tx = 0; // normalized fraction of canvas width
    let ty = 0; // normalized fraction of canvas height
    let rot = 0; // radians

    switch (type) {
      case 'zoom-in':
        scale = lerp(1.0, 1.0 + 0.14 * k, e);
        break;
      case 'zoom-out':
        scale = lerp(1.0 + 0.15 * k, 1.0, e);
        break;
      case 'pan-left':
        scale = 1.0 + 0.12 * k;
        tx = lerp(0.045 * k, -0.045 * k, e);
        break;
      case 'pan-right':
        scale = 1.0 + 0.12 * k;
        tx = lerp(-0.045 * k, 0.045 * k, e);
        break;
      case 'pan-up':
        scale = 1.0 + 0.12 * k;
        ty = lerp(0.045 * k, -0.045 * k, e);
        break;
      case 'pan-down':
        scale = 1.0 + 0.12 * k;
        ty = lerp(-0.045 * k, 0.045 * k, e);
        break;
      case 'push-left':
        scale = lerp(1.02, 1.02 + 0.16 * k, e);
        tx = lerp(0.03 * k, -0.035 * k, e);
        break;
      case 'push-right':
        scale = lerp(1.02, 1.02 + 0.16 * k, e);
        tx = lerp(-0.03 * k, 0.035 * k, e);
        break;
      case 'ken-burns-tl-br':
        scale = lerp(1.06, 1.06 + 0.14 * k, e);
        tx = lerp(0.035 * k, -0.035 * k, e);
        ty = lerp(0.03 * k, -0.03 * k, e);
        break;
      case 'ken-burns-br-tl':
        scale = lerp(1.06 + 0.14 * k, 1.06, e);
        tx = lerp(-0.035 * k, 0.035 * k, e);
        ty = lerp(-0.03 * k, 0.03 * k, e);
        break;
      case 'punch-zoom': {
        const hit = easeOutExpo(clamp(p / 0.28));
        const drift = easeInOutCubic(p);
        scale = lerp(1.0, 1.0 + 0.16 * k, hit) + drift * 0.04 * k;
        break;
      }
      case 'orbit': {
        const ang = p * Math.PI * 2;
        scale = 1.0 + 0.12 * k;
        tx = Math.sin(ang) * 0.028 * k;
        ty = Math.cos(ang) * 0.018 * k;
        rot = Math.sin(ang) * 0.008 * k;
        break;
      }
      case 'float': {
        const wave = Math.sin(p * Math.PI * 2);
        scale = 1.04 + 0.035 * k * (0.5 + 0.5 * Math.sin(p * Math.PI));
        ty = wave * 0.014 * k;
        rot = Math.sin(p * Math.PI * 2 + 0.7) * 0.012 * k;
        break;
      }
      case 'static':
      default:
        scale = 1.0;
        break;
    }

    return { scale, tx, ty, rot, fx: focus[0] ?? 0.5, fy: focus[1] ?? 0.5 };
  }

  function gradeFilter(grade) {
    if (!grade) return 'none';
    const parts = [];
    if (grade.brightness != null) parts.push(`brightness(${grade.brightness})`);
    if (grade.contrast != null) parts.push(`contrast(${grade.contrast})`);
    if (grade.saturate != null) parts.push(`saturate(${grade.saturate})`);
    if (grade.sepia != null) parts.push(`sepia(${grade.sepia})`);
    if (grade.hueRotate != null) parts.push(`hue-rotate(${grade.hueRotate}deg)`);
    if (grade.grayscale != null) parts.push(`grayscale(${grade.grayscale})`);
    return parts.length ? parts.join(' ') : 'none';
  }

  // ---------- Scene renderer ----------
  function renderSceneTo(c, scene, localT, globalT) {
    const W = PMG.width;
    const H = PMG.height;
    const dur = scene.duration;
    const p = clamp(localT / (dur || 1));
    const cfg = PMG.config;
    const focus = scene.focus || [0.5, 0.5];
    const cam = computeCamera(scene.camera || 'zoom-in', p, scene.intensity ?? 1, focus);

    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = scene.background || cfg.background || '#0b0d12';
    c.fillRect(0, 0, W, H);

    const filterStr = gradeFilter(scene.grade);

    // 2.5D multi-layer parallax mode
    if (Array.isArray(scene.layers) && scene.layers.length > 0) {
      for (const layer of scene.layers) {
        const img = PMG.images.get(layer.src);
        if (!img) continue;
        const depth = layer.depth ?? 1;
        const baseScale = layer.scale ?? 1;
        const ls = (1 + (cam.scale - 1) * depth) * baseScale;
        const ltx = cam.tx * W * depth;
        const lty = cam.ty * H * depth;
        const lrot = cam.rot * depth;
        c.save();
        c.globalAlpha = layer.opacity ?? 1;
        c.filter = filterStr;
        if (layer.shadow) {
          c.shadowColor = 'rgba(0,0,0,0.45)';
          c.shadowBlur = Math.round(W * 0.04);
          c.shadowOffsetY = Math.round(H * 0.012);
        }
        c.translate(W * cam.fx + ltx, H * cam.fy + lty);
        c.rotate(lrot);
        c.scale(ls, ls);
        c.translate(-W * cam.fx, -H * cam.fy);
        drawFitImage(c, img, 0, 0, W, H, layer.fit || 'cover', 0.5, 0.5);
        c.restore();
      }
    } else {
      const img = PMG.images.get(scene.image);
      const frameMode = scene.frame || 'bleed';

      if (img) {
        if (frameMode === 'bleed') {
          c.save();
          c.filter = filterStr;
          c.translate(W * cam.fx + cam.tx * W, H * cam.fy + cam.ty * H);
          c.rotate(cam.rot);
          c.scale(cam.scale, cam.scale);
          c.translate(-W * cam.fx, -H * cam.fy);
          drawFitImage(c, img, 0, 0, W, H, 'cover', focus[0], focus[1]);
          c.restore();
        } else if (frameMode === 'contain-blur') {
          // Soft blurred backdrop
          c.save();
          c.filter = `blur(${Math.round(Math.min(W, H) * 0.032)}px) brightness(0.45) saturate(1.15)`;
          const bs = 1.18 + (cam.scale - 1) * 0.35;
          c.translate(W / 2, H / 2);
          c.scale(bs, bs);
          c.translate(-W / 2, -H / 2);
          drawFitImage(c, img, 0, 0, W, H, 'cover', 0.5, 0.5);
          c.restore();

          // Sharp foreground image with gentle shadow
          const iw = img.naturalWidth || img.width;
          const ih = img.naturalHeight || img.height;
          const pad = Math.min(W, H) * 0.04;
          const maxW = W - pad * 2;
          const maxH = H - pad * 2;
          const fitS = Math.min(maxW / iw, maxH / ih);
          const rw = iw * fitS;
          const rh = ih * fitS;
          const rx = (W - rw) / 2;
          const ry = (H - rh) / 2;

          c.save();
          c.translate(W / 2 + cam.tx * W * 0.6, H / 2 + cam.ty * H * 0.6);
          c.rotate(cam.rot * 0.6);
          const fs = lerp(1.0, cam.scale, 0.72);
          c.scale(fs, fs);
          c.translate(-W / 2, -H / 2);
          c.shadowColor = 'rgba(0,0,0,0.58)';
          c.shadowBlur = Math.round(Math.min(W, H) * 0.045);
          c.shadowOffsetY = Math.round(Math.min(W, H) * 0.015);
          c.fillStyle = '#000';
          roundedRectPath(c, rx, ry, rw, rh, 14);
          c.fill();
          c.shadowColor = 'transparent';
          c.save();
          roundedRectPath(c, rx, ry, rw, rh, 14);
          c.clip();
          c.filter = filterStr;
          c.drawImage(img, rx, ry, rw, rh);
          c.restore();
          c.strokeStyle = 'rgba(255,255,255,0.16)';
          c.lineWidth = 2;
          roundedRectPath(c, rx, ry, rw, rh, 14);
          c.stroke();
          c.restore();
        } else if (frameMode === 'card' || frameMode === 'polaroid') {
          // Moody blurred ambient backdrop
          c.save();
          c.filter = `blur(${Math.round(Math.min(W, H) * 0.04)}px) brightness(0.38) saturate(1.1)`;
          c.translate(W / 2, H / 2);
          c.scale(1.25, 1.25);
          c.translate(-W / 2, -H / 2);
          drawFitImage(c, img, 0, 0, W, H, 'cover', 0.5, 0.5);
          c.restore();

          const enter = easeOutBack(clamp(localT / 0.55));
          const isPol = frameMode === 'polaroid';
          const cw = W * (W >= H ? 0.62 : 0.78);
          const ch = Math.min(H * (isPol ? 0.68 : 0.72), cw * (isPol ? 1.18 : (img.naturalHeight / img.naturalWidth || 1.1)));
          const bx = (W - cw) / 2;
          const by = (H - ch) / 2 - H * 0.02;
          const pad = isPol ? Math.round(cw * 0.055) : Math.round(cw * 0.02);
          const botPad = isPol ? Math.round(cw * 0.19) : pad;
          const radius = isPol ? 6 : 22;

          const baseRot = (scene.tilt ?? (isPol ? -0.032 : -0.015)) + cam.rot * 0.8 + Math.sin(p * Math.PI * 2) * 0.008;
          const s = lerp(0.88, 1.0, enter) * lerp(1.0, cam.scale, 0.35);

          c.save();
          c.translate(W / 2 + cam.tx * W * 0.5, H / 2 + cam.ty * H * 0.5 + (1 - enter) * H * 0.06);
          c.rotate(baseRot);
          c.scale(s, s);
          c.translate(-W / 2, -H / 2);

          c.shadowColor = 'rgba(0,0,0,0.62)';
          c.shadowBlur = Math.round(Math.min(W, H) * 0.06);
          c.shadowOffsetY = Math.round(Math.min(W, H) * 0.024);
          c.fillStyle = isPol ? '#f4f1ea' : 'rgba(255,255,255,0.92)';
          roundedRectPath(c, bx, by, cw, ch, radius);
          c.fill();
          c.shadowColor = 'transparent';

          const ix = bx + pad;
          const iy = by + pad;
          const iwBox = cw - pad * 2;
          const ihBox = ch - pad - botPad;
          c.save();
          roundedRectPath(c, ix, iy, iwBox, ihBox, isPol ? 2 : 14);
          c.clip();
          c.filter = filterStr;
          const innerScale = 1.0 + (cam.scale - 1.0) * 0.55;
          c.translate(ix + iwBox / 2, iy + ihBox / 2);
          c.scale(innerScale, innerScale);
          c.translate(-(ix + iwBox / 2), -(iy + ihBox / 2));
          drawFitImage(c, img, ix, iy, iwBox, ihBox, 'cover', focus[0], focus[1]);
          c.restore();

          if (isPol && scene.caption) {
            c.fillStyle = '#22242a';
            c.font = `600 ${Math.round(cw * 0.058)}px Georgia, 'Times New Roman', serif`;
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(scene.caption, bx + cw / 2, by + ch - botPad / 2);
          }
          c.restore();
        } else if (frameMode === 'film') {
          c.fillStyle = '#07080b';
          c.fillRect(0, 0, W, H);
          const marginX = W * 0.07;
          const marginY = H * 0.1;
          const fw = W - marginX * 2;
          const fh = H - marginY * 2;
          c.save();
          roundedRectPath(c, marginX, marginY, fw, fh, 10);
          c.clip();
          c.filter = filterStr;
          c.translate(W * cam.fx + cam.tx * W, H * cam.fy + cam.ty * H);
          c.rotate(cam.rot);
          c.scale(cam.scale, cam.scale);
          c.translate(-W * cam.fx, -H * cam.fy);
          drawFitImage(c, img, marginX, marginY, fw, fh, 'cover', focus[0], focus[1]);
          c.restore();

          // Subtle sprocket holes
          c.fillStyle = 'rgba(255,255,255,0.12)';
          const holes = 10;
          const step = H / holes;
          for (let i = 0; i < holes; i++) {
            const hy = i * step + step * 0.3;
            roundedRectPath(c, W * 0.018, hy, W * 0.032, step * 0.42, 4);
            c.fill();
            roundedRectPath(c, W * 0.95, hy, W * 0.032, step * 0.42, 4);
            c.fill();
          }
        }
      }
    }

    // Optional gradient scrim for text readability
    if (scene.scrim) {
      if (scene.scrim === 'bottom' || scene.scrim === true) {
        const g = c.createLinearGradient(0, H * 0.45, 0, H);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(0.55, 'rgba(0,0,0,0.38)');
        g.addColorStop(1, 'rgba(0,0,0,0.78)');
        c.fillStyle = g;
        c.fillRect(0, 0, W, H);
      } else if (scene.scrim === 'top') {
        const g = c.createLinearGradient(0, 0, 0, H * 0.55);
        g.addColorStop(0, 'rgba(0,0,0,0.72)');
        g.addColorStop(0.6, 'rgba(0,0,0,0.28)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = g;
        c.fillRect(0, 0, W, H);
      } else if (scene.scrim === 'full') {
        c.fillStyle = 'rgba(0,0,0,0.32)';
        c.fillRect(0, 0, W, H);
      }
    }

    // Scene overlays
    if (Array.isArray(scene.overlays)) {
      for (const ov of scene.overlays) {
        drawOverlay(c, ov, localT, dur, cfg);
      }
    }

    // Optional user custom.js hook
    if (typeof window.MOTION_CUSTOM === 'function') {
      c.save();
      window.MOTION_CUSTOM(c, {
        t: globalT,
        localT,
        progress: p,
        scene,
        sceneIndex: scene._index,
        width: W,
        height: H,
      });
      c.restore();
    }

    c.restore();
  }

  // ---------- Rich text with *accent* words ----------
  function parseRichTokens(text) {
    const tokens = [];
    const re = /(\*[^*]+\*)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) tokens.push({ text: text.slice(last, m.index), accent: false });
      tokens.push({ text: m[1].slice(1, -1), accent: true });
      last = re.lastIndex;
    }
    if (last < text.length) tokens.push({ text: text.slice(last), accent: false });
    return tokens;
  }

  function drawRichText(c, text, x, y, font, color, accentColor, align = 'center', maxWidth = 0) {
    c.font = font;
    c.textBaseline = 'alphabetic';
    const tokens = parseRichTokens(text);
    const totalW = tokens.reduce((sum, tk) => sum + c.measureText(tk.text).width, 0);
    const scaleX = maxWidth > 0 && totalW > maxWidth ? maxWidth / totalW : 1;

    c.save();
    c.translate(x, y);
    if (scaleX < 1) c.scale(scaleX, scaleX);
    let cursor = align === 'center' ? -totalW / 2 : align === 'right' ? -totalW : 0;
    c.textAlign = 'left';
    for (const tk of tokens) {
      c.fillStyle = tk.accent ? accentColor : color;
      c.fillText(tk.text, cursor, 0);
      cursor += c.measureText(tk.text).width;
    }
    c.restore();
  }

  // ---------- Overlay drawer ----------
  function drawOverlay(c, ov, localT, sceneDur, cfg) {
    const W = PMG.width;
    const H = PMG.height;
    const start = ov.start ?? 0.25;
    const end = ov.end ?? Math.max(start + 0.5, sceneDur - 0.15);
    const fadeIn = ov.fadeIn ?? 0.5;
    const fadeOut = ov.fadeOut ?? 0.35;
    if (localT < start || localT > end) return;

    const enterRaw = clamp((localT - start) / fadeIn);
    const exitRaw = clamp((end - localT) / fadeOut);
    const enter = easeOutCubic(enterRaw);
    const alpha = Math.min(enter, exitRaw);
    const accent = ov.accentColor || cfg.accentColor || '#f5b841';
    const fontFam = ov.fontFamily || cfg.fontFamily || "system-ui, -apple-system, sans-serif";
    const x = (ov.x ?? 0.5) * W;
    const y = (ov.y ?? 0.78) * H;
    const align = ov.align || 'center';

    c.save();
    c.globalAlpha = alpha;

    if (ov.type === 'title') {
      const size = ov.size ?? Math.round(Math.min(W, H) * 0.068);
      const anim = ov.anim || 'slide-up';
      const lines = String(ov.text || '').split('\n');
      const lh = size * (ov.lineHeight ?? 1.12);
      const font = `${ov.weight || 800} ${size}px ${fontFam}`;

      lines.forEach((line, idx) => {
        const stag = clamp((localT - (start + idx * 0.08)) / fadeIn);
        const e = anim === 'pop' ? easeOutBack(stag) : easeOutQuart(stag);
        const ly = y + (idx - (lines.length - 1) / 2) * lh;
        c.save();
        c.globalAlpha = Math.min(easeOutCubic(stag), exitRaw);
        c.shadowColor = 'rgba(0,0,0,0.48)';
        c.shadowBlur = Math.round(size * 0.25);
        c.shadowOffsetY = Math.round(size * 0.06);

        if (anim === 'mask-reveal') {
          c.beginPath();
          c.rect(0, ly - size * 1.1, W, size * 1.45);
          c.clip();
          drawRichText(c, line, x, ly + (1 - e) * size * 1.1, font, ov.color || '#ffffff', accent, align, W * 0.88);
        } else if (anim === 'pop') {
          c.translate(x, ly);
          c.scale(lerp(0.76, 1, e), lerp(0.76, 1, e));
          drawRichText(c, line, 0, 0, font, ov.color || '#ffffff', accent, align, W * 0.88);
        } else if (anim === 'fade') {
          drawRichText(c, line, x, ly, font, ov.color || '#ffffff', accent, align, W * 0.88);
        } else {
          drawRichText(c, line, x, ly + (1 - e) * size * 0.55, font, ov.color || '#ffffff', accent, align, W * 0.88);
        }
        c.restore();
      });
    } else if (ov.type === 'subtitle') {
      const size = ov.size ?? Math.round(Math.min(W, H) * 0.032);
      const font = `${ov.weight || 500} ${size}px ${fontFam}`;
      const dy = (1 - easeOutQuart(enterRaw)) * size * 0.6;
      c.shadowColor = 'rgba(0,0,0,0.55)';
      c.shadowBlur = Math.round(size * 0.3);
      drawRichText(c, String(ov.text || ''), x, y + dy, font, ov.color || 'rgba(255,255,255,0.9)', accent, align, W * 0.86);
    } else if (ov.type === 'badge') {
      const size = ov.size ?? Math.round(Math.min(W, H) * 0.022);
      const font = `700 ${size}px ${fontFam}`;
      c.font = font;
      const text = String(ov.text || '').toUpperCase();
      const tw = c.measureText(text).width;
      const px = size * 0.95;
      const py = size * 0.5;
      const bw = tw + px * 2;
      const bh = size + py * 1.65;
      const pop = easeOutBack(enterRaw);
      const bx = align === 'center' ? x - bw / 2 : align === 'right' ? x - bw : x;
      const by = y - bh / 2;

      c.translate(bx + bw / 2, by + bh / 2);
      c.scale(lerp(0.8, 1, pop), lerp(0.8, 1, pop));
      c.fillStyle = ov.bg || accent;
      roundedRectPath(c, -bw / 2, -bh / 2, bw, bh, bh / 2);
      c.fill();
      c.fillStyle = ov.color || '#0b0d12';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(text, 0, 1);
    } else if (ov.type === 'lower-third') {
      const e = easeOutQuart(enterRaw);
      const titleSize = ov.size ?? Math.round(Math.min(W, H) * 0.038);
      const subSize = Math.round(titleSize * 0.62);
      const barH = titleSize * 2.05;
      const slideX = (1 - e) * -W * 0.06;
      const bx = (ov.x ?? 0.07) * W + slideX;
      const by = (ov.y ?? 0.82) * H;

      c.fillStyle = 'rgba(10,12,18,0.68)';
      c.font = `700 ${titleSize}px ${fontFam}`;
      const w1 = c.measureText(String(ov.title || '')).width;
      c.font = `500 ${subSize}px ${fontFam}`;
      const w2 = c.measureText(String(ov.subtitle || '')).width;
      const cardW = Math.max(w1, w2) + titleSize * 1.5;

      roundedRectPath(c, bx, by, cardW * clamp(e * 1.15), barH, 10);
      c.fill();
      c.fillStyle = accent;
      c.fillRect(bx, by, Math.max(6, Math.round(titleSize * 0.16)), barH * e);

      c.globalAlpha = Math.min(clamp((enterRaw - 0.15) / 0.7), exitRaw);
      c.textAlign = 'left';
      c.textBaseline = 'top';
      c.fillStyle = '#fff';
      c.font = `700 ${titleSize}px ${fontFam}`;
      c.fillText(String(ov.title || ''), bx + titleSize * 0.62, by + titleSize * 0.24);
      if (ov.subtitle) {
        c.fillStyle = 'rgba(255,255,255,0.82)';
        c.font = `500 ${subSize}px ${fontFam}`;
        c.fillText(String(ov.subtitle), bx + titleSize * 0.62, by + titleSize * 1.2);
      }
    } else if (ov.type === 'callout') {
      const dx = (ov.dx ?? 0.14) * W;
      const dy = (ov.dy ?? -0.1) * H;
      const pulse = 1 + 0.18 * Math.sin((localT - start) * Math.PI * 2.2);
      const rDot = Math.max(8, Math.round(Math.min(W, H) * 0.01));

      // Pulsing target ring
      c.strokeStyle = accent;
      c.lineWidth = 3;
      c.beginPath();
      c.arc(x, y, rDot * 2.2 * pulse, 0, Math.PI * 2);
      c.stroke();

      c.fillStyle = accent;
      c.beginPath();
      c.arc(x, y, rDot, 0, Math.PI * 2);
      c.fill();

      // Animated leader line
      const lp = easeOutQuart(clamp((localT - start) / 0.45));
      const ex = x + dx * lp;
      const ey = y + dy * lp;
      c.strokeStyle = ov.color || '#ffffff';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(ex, ey);
      c.stroke();

      // Label pill
      if (lp > 0.65) {
        const size = ov.size ?? Math.round(Math.min(W, H) * 0.025);
        c.font = `700 ${size}px ${fontFam}`;
        const label = String(ov.text || '');
        const tw = c.measureText(label).width;
        const padX = size * 0.7;
        const pillH = size * 1.9;
        const pillW = tw + padX * 2;
        const px = dx >= 0 ? ex : ex - pillW;
        const py = ey - pillH / 2;

        c.globalAlpha = Math.min(clamp((lp - 0.65) / 0.35), exitRaw);
        c.fillStyle = 'rgba(11,13,18,0.85)';
        roundedRectPath(c, px, py, pillW, pillH, 10);
        c.fill();
        c.strokeStyle = accent;
        c.lineWidth = 2;
        roundedRectPath(c, px, py, pillW, pillH, 10);
        c.stroke();
        c.fillStyle = '#fff';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(label, px + pillW / 2, py + pillH / 2 + 1);
      }
    } else if (ov.type === 'counter') {
      const countDur = ov.countDuration ?? Math.max(0.6, (end - start) * 0.65);
      const cp = easeOutQuart(clamp((localT - start) / countDur));
      const val = lerp(ov.from ?? 0, ov.to ?? 100, cp);
      const dec = ov.decimals ?? 0;
      const numStr = `${ov.prefix || ''}${val.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}${ov.suffix || ''}`;
      const size = ov.size ?? Math.round(Math.min(W, H) * 0.095);
      c.fillStyle = ov.color || accent;
      c.font = `800 ${size}px ${fontFam}`;
      c.textAlign = align;
      c.textBaseline = 'middle';
      c.shadowColor = 'rgba(0,0,0,0.45)';
      c.shadowBlur = Math.round(size * 0.2);
      c.fillText(numStr, x, y);
      if (ov.label) {
        c.fillStyle = 'rgba(255,255,255,0.88)';
        c.font = `600 ${Math.round(size * 0.26)}px ${fontFam}`;
        c.fillText(String(ov.label).toUpperCase(), x, y + size * 0.65);
      }
    } else if (ov.type === 'shape') {
      const shape = ov.shape || 'line';
      const e = easeOutQuart(enterRaw);
      c.strokeStyle = ov.color || accent;
      c.lineWidth = ov.lineWidth ?? 4;
      if (shape === 'line') {
        const len = (ov.length ?? 0.24) * W * e;
        c.beginPath();
        c.moveTo(x - len / 2, y);
        c.lineTo(x + len / 2, y);
        c.stroke();
      } else if (shape === 'brackets') {
        const bw = (ov.width ?? 0.84) * W;
        const bh = (ov.height ?? 0.78) * H;
        const arm = Math.min(bw, bh) * 0.07 * e;
        const lx = x - bw / 2;
        const rx = x + bw / 2;
        const ty = y - bh / 2;
        const by = y + bh / 2;
        c.beginPath();
        c.moveTo(lx, ty + arm); c.lineTo(lx, ty); c.lineTo(lx + arm, ty);
        c.moveTo(rx - arm, ty); c.lineTo(rx, ty); c.lineTo(rx, ty + arm);
        c.moveTo(lx, by - arm); c.lineTo(lx, by); c.lineTo(lx + arm, by);
        c.moveTo(rx - arm, by); c.lineTo(rx, by); c.lineTo(rx, by - arm);
        c.stroke();
      }
    }

    c.restore();
  }

  // ---------- Transitions ----------
  function compositeTransition(c, trans, progress) {
    const W = PMG.width;
    const H = PMG.height;
    const type = trans?.type || 'crossfade';
    const e = easeInOutCubic(progress);

    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);

    switch (type) {
      case 'cut':
        c.drawImage(progress >= 0.5 ? bufB : bufA, 0, 0);
        break;
      case 'crossfade':
        c.drawImage(bufA, 0, 0);
        c.globalAlpha = e;
        c.drawImage(bufB, 0, 0);
        break;
      case 'zoom-in': {
        const sA = lerp(1.0, 1.35, e);
        c.save();
        c.globalAlpha = 1 - e;
        c.translate(W / 2, H / 2); c.scale(sA, sA); c.translate(-W / 2, -H / 2);
        c.drawImage(bufA, 0, 0);
        c.restore();
        const sB = lerp(0.84, 1.0, e);
        c.save();
        c.globalAlpha = e;
        c.translate(W / 2, H / 2); c.scale(sB, sB); c.translate(-W / 2, -H / 2);
        c.drawImage(bufB, 0, 0);
        c.restore();
        break;
      }
      case 'zoom-out': {
        const sA = lerp(1.0, 0.8, e);
        c.save();
        c.globalAlpha = 1 - e;
        c.translate(W / 2, H / 2); c.scale(sA, sA); c.translate(-W / 2, -H / 2);
        c.drawImage(bufA, 0, 0);
        c.restore();
        const sB = lerp(1.3, 1.0, e);
        c.save();
        c.globalAlpha = e;
        c.translate(W / 2, H / 2); c.scale(sB, sB); c.translate(-W / 2, -H / 2);
        c.drawImage(bufB, 0, 0);
        c.restore();
        break;
      }
      case 'slide-left':
        c.drawImage(bufA, -e * W, 0);
        c.drawImage(bufB, (1 - e) * W, 0);
        break;
      case 'slide-right':
        c.drawImage(bufA, e * W, 0);
        c.drawImage(bufB, -(1 - e) * W, 0);
        break;
      case 'slide-up':
        c.drawImage(bufA, 0, -e * H);
        c.drawImage(bufB, 0, (1 - e) * H);
        break;
      case 'slide-down':
        c.drawImage(bufA, 0, e * H);
        c.drawImage(bufB, 0, -(1 - e) * H);
        break;
      case 'wipe-left':
        c.drawImage(bufA, 0, 0);
        c.beginPath();
        c.rect(W * (1 - e), 0, W * e, H);
        c.clip();
        c.drawImage(bufB, 0, 0);
        break;
      case 'wipe-right':
        c.drawImage(bufA, 0, 0);
        c.beginPath();
        c.rect(0, 0, W * e, H);
        c.clip();
        c.drawImage(bufB, 0, 0);
        break;
      case 'circle-reveal': {
        c.drawImage(bufA, 0, 0);
        const maxR = Math.hypot(W, H) * 0.55;
        c.beginPath();
        c.arc(W / 2, H / 2, maxR * e, 0, Math.PI * 2);
        c.clip();
        c.drawImage(bufB, 0, 0);
        break;
      }
      case 'flash-white':
      case 'flash-black': {
        c.drawImage(progress < 0.5 ? bufA : bufB, 0, 0);
        const peak = 1 - Math.abs(progress - 0.5) * 2;
        c.globalAlpha = easeOutCubic(peak);
        c.fillStyle = type === 'flash-white' ? '#ffffff' : '#000000';
        c.fillRect(0, 0, W, H);
        break;
      }
      default:
        c.drawImage(bufA, 0, 0);
        c.globalAlpha = e;
        c.drawImage(bufB, 0, 0);
    }
    c.restore();
  }

  // ---------- Global atmosphere & finishing FX ----------
  function drawGlobalFX(c, t) {
    const W = PMG.width;
    const H = PMG.height;
    const fx = PMG.config.fx || {};

    if (fx.lightLeak && fx.lightLeak > 0) {
      const lx = W * (0.2 + 0.6 * (0.5 + 0.5 * Math.sin(t * 0.35)));
      const ly = H * (0.15 + 0.3 * Math.cos(t * 0.27));
      const g = c.createRadialGradient(lx, ly, 0, lx, ly, Math.max(W, H) * 0.72);
      g.addColorStop(0, `rgba(255, 196, 118, ${fx.lightLeak})`);
      g.addColorStop(0.5, `rgba(255, 128, 72, ${fx.lightLeak * 0.35})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.save();
      c.globalCompositeOperation = 'screen';
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
      c.restore();
    }

    if (particles.length > 0) {
      c.save();
      c.globalCompositeOperation = 'screen';
      for (const pt of particles) {
        const px = ((pt.x + pt.vx * t) % 1 + 1) % 1;
        const py = ((pt.y + pt.vy * t) % 1 + 1) % 1;
        const twinkle = 0.55 + 0.45 * Math.sin(t * 1.9 + pt.phase);
        const rad = pt.r * Math.min(W, H);
        c.fillStyle = `rgba(255, 244, 214, ${(pt.alpha * twinkle).toFixed(3)})`;
        c.beginPath();
        c.arc(px * W, py * H, rad, 0, Math.PI * 2);
        c.fill();
      }
      c.restore();
    }

    if (fx.vignette && fx.vignette > 0) {
      const g = c.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.28, W / 2, H / 2, Math.hypot(W, H) * 0.56);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${fx.vignette})`);
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
    }

    if (fx.grain && fx.grain > 0 && grainTile) {
      const ox = Math.floor((t * 97) % 256);
      const oy = Math.floor((t * 131) % 256);
      c.save();
      c.globalAlpha = fx.grain;
      c.globalCompositeOperation = 'overlay';
      const pat = c.createPattern(grainTile, 'repeat');
      c.translate(-ox, -oy);
      c.fillStyle = pat;
      c.fillRect(ox, oy, W, H);
      c.restore();
    }

    if (fx.letterbox && fx.letterbox > 0) {
      const bh = Math.round(H * fx.letterbox);
      c.fillStyle = '#000';
      c.fillRect(0, 0, W, bh);
      c.fillRect(0, H - bh, W, bh);
    }

    if (fx.progressBar) {
      const barH = Math.max(4, Math.round(H * 0.004));
      const prog = clamp(t / (PMG.duration || 1));
      c.fillStyle = 'rgba(255,255,255,0.2)';
      c.fillRect(0, H - barH, W, barH);
      c.fillStyle = PMG.config.accentColor || '#f5b841';
      c.fillRect(0, H - barH, W * prog, barH);
    }
  }

  // ---------- Main draw entrypoint ----------
  function draw(t) {
    t = clamp(t, 0, PMG.duration);
    const W = PMG.width;
    const H = PMG.height;

    // Locate active scene (iterate backwards so overlapping incoming scene wins during transitions)
    let activeIdx = PMG.scenes.length - 1;
    for (let i = PMG.scenes.length - 1; i >= 0; i--) {
      if (t >= PMG.scenes[i]._start && t < PMG.scenes[i]._end) {
        activeIdx = i;
        break;
      }
    }
    const cur = PMG.scenes[activeIdx];
    const localT = t - cur._start;
    const transDur = activeIdx > 0 ? Math.min(cur.transition?.duration ?? 0.55, cur.duration * 0.45, PMG.scenes[activeIdx - 1].duration * 0.45) : 0;

    if (activeIdx > 0 && transDur > 0 && localT < transDur && cur.transition?.type !== 'cut') {
      const prev = PMG.scenes[activeIdx - 1];
      const prevLocal = prev.duration - (transDur - localT);
      renderSceneTo(ctxA, prev, clamp(prevLocal, 0, prev.duration), t);
      renderSceneTo(ctxB, cur, localT, t);
      compositeTransition(ctx, cur.transition, localT / transDur);
    } else {
      renderSceneTo(ctx, cur, localT, t);
    }

    drawGlobalFX(ctx, t);
  }

  PMG.draw = draw;
  PMG.frame = (t, quality = 0.92, stamp = false) => {
    draw(t);
    if (stamp) {
      const W = PMG.width;
      const fs = Math.max(24, Math.round(W * 0.036));
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.72)';
      ctx.fillRect(0, 0, fs * 4.4, fs * 1.45);
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${fs}px monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${Number(t).toFixed(2)}s`, fs * 0.35, fs * 0.75);
      ctx.restore();
    }
    return cv.toDataURL('image/jpeg', quality);
  };
  PMG.info = () => ({
    width: PMG.width,
    height: PMG.height,
    fps: PMG.fps,
    duration: PMG.duration,
    scenes: PMG.scenes.map((s) => ({
      index: s._index,
      start: s._start,
      end: s._end,
      duration: s.duration,
      frame: s.frame || 'bleed',
      camera: s.camera || 'zoom-in',
      transition: s.transition?.type || 'cut',
      assets: Array.isArray(s.layers) ? s.layers.map((l) => l.src) : s.image ? [s.image] : [],
    })),
  });

  // ---------- Boot ----------
  async function boot() {
    try {
      const resp = await fetch('scenes.json', { cache: 'no-store' });
      if (!resp.ok) throw new Error(`Failed to fetch scenes.json (${resp.status})`);
      const cfg = await resp.json();
      PMG.config = cfg;
      PMG.width = cfg.width || 1080;
      PMG.height = cfg.height || 1920;
      PMG.fps = cfg.fps || 30;

      cv.width = bufA.width = bufB.width = PMG.width;
      cv.height = bufA.height = bufB.height = PMG.height;

      grainTile = buildGrainTile();
      particles = buildParticles(cfg.fx?.particles ?? 0);

      // Compute timeline (scenes overlap by transition duration when > 0)
      const rawScenes = Array.isArray(cfg.scenes) ? cfg.scenes : [];
      if (!rawScenes.length) throw new Error('scenes.json has no scenes');

      let cursor = 0;
      const toLoad = new Set();
      PMG.scenes = rawScenes.map((s, idx) => {
        const dur = Math.max(0.5, Number(s.duration || 4));
        const prevDur = idx > 0 ? Math.max(0.5, Number(rawScenes[idx - 1].duration || 4)) : dur;
        const transDur = idx > 0 && s.transition?.type !== 'cut' ? Math.min(Number(s.transition?.duration ?? 0.55), dur * 0.45, prevDur * 0.45) : 0;
        const start = idx === 0 ? 0 : Math.max(0, cursor - transDur);
        const end = start + dur;
        cursor = end;
        if (s.image) toLoad.add(s.image);
        if (Array.isArray(s.layers)) s.layers.forEach((l) => l.src && toLoad.add(l.src));
        return { ...s, duration: dur, _index: idx, _start: start, _end: end };
      });
      PMG.duration = cursor;

      await Promise.all([...toLoad].map((src) => loadImage(src)));
      if (document.fonts?.ready) await document.fonts.ready;

      draw(0);
      PMG.ready = true;

      // Interactive browser preview controls
      if (!isCapture) {
        const playBtn = document.getElementById('playBtn');
        const scrub = document.getElementById('scrub');
        const timeLbl = document.getElementById('timeLbl');
        let playing = true;
        let t = 0;
        let last = performance.now();
        playBtn.onclick = () => {
          playing = !playing;
          playBtn.textContent = playing ? 'Pause' : 'Play';
          last = performance.now();
        };
        scrub.oninput = () => {
          t = Number(scrub.value) * PMG.duration;
          draw(t);
          timeLbl.textContent = `${t.toFixed(2)}s`;
        };
        const tick = (now) => {
          const dt = (now - last) / 1000;
          last = now;
          if (playing) {
            t = (t + dt) % PMG.duration;
            draw(t);
            scrub.value = String(t / PMG.duration);
            timeLbl.textContent = `${t.toFixed(2)}s`;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }
    } catch (err) {
      PMG.error = err.message || String(err);
      console.error('PMG boot error:', err);
    }
  }

  boot();
})();
