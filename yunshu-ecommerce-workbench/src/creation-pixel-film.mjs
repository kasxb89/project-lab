const TAU = Math.PI * 2;
const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;
const smooth = (a, b, value) => { const q = Math.max(0, Math.min(1, (value - a) / (b - a))); return q * q * (3 - 2 * q); };
export const FILM_STEP_SECONDS = 4.6;
export const FILM_LOOP_SECONDS = FILM_STEP_SECONDS * 3;

/** Three frames travel the same vertical path. At the wrap they are fully faded. */
export function filmFramePositions(seconds = 0) {
  const step = Math.max(0, Number(seconds) || 0) / FILM_STEP_SECONDS;
  return [0, -1, 1].map((offset, index) => ({ index, position: mod(offset + step + 1.5, 3) - 1.5 }))
    .sort((a, b) => Math.abs(b.position) - Math.abs(a.position));
}

/** The selected 1+5 film motion. Inputs are actual references, never sample outputs. */
export function createPixelFilm(canvas, sources = [], { onReady = () => {} } = {}) {
  const c = canvas.getContext('2d', { alpha: false });
  if (!c) throw new Error('Canvas 2D is unavailable');
  let disposed = false, seed = 725903;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const references = sources.filter(source => source && typeof source.url === 'string' && /^image\/|^video\//.test(source.mime || '')).slice(0, 3);
  const photos = references.map(source => {
    const video = source.mime.startsWith('video/'), media = video ? document.createElement('video') : new Image();
    const entry = { media, video, ready: false, failed: false };
    const ready = () => { if (!disposed) { entry.ready = true; onReady(); } };
    const failed = () => { if (!disposed) { entry.failed = true; onReady(); } };
    if (video) {
      // A paused reference frame: no autoplay, playback audio, upload or provider request.
      media.preload = 'metadata'; media.muted = true; media.playsInline = true;
      media.onloadedmetadata = () => { if (!disposed) { try { media.currentTime = Math.min(.08, Number.isFinite(media.duration) ? media.duration / 2 : .08); } catch { /* loadeddata can supply the first frame. */ } } };
      media.onloadeddata = ready; media.onseeked = ready;
    } else { media.decoding = 'async'; media.onload = ready; }
    media.onerror = failed; media.src = source.url;
    return entry;
  });
  const pixels = Array.from({ length: 220 }, (_, i) => {
    const side = i % 2 ? 1 : -1;
    return { side, x: side < 0 ? 13 + random() * 68 : 213 + random() * 79, y: 105 + random() * 160, targetY: 129 + random() * 112,
      phase: random() * TAU, speed: .22 + random() * .35, size: 1.1 + random() * 2.65, alpha: .12 + random() * .38 };
  });
  function rounded(x, y, w, h, r = 2) { c.beginPath(); c.roundRect(x, y, w, h, r); }
  function photo(index, x, y, w, h) {
    const entry = photos.length ? photos[index % photos.length] : undefined;
    const image = entry?.media, width = entry?.video ? image.videoWidth : image?.naturalWidth, height = entry?.video ? image.videoHeight : image?.naturalHeight;
    if (!entry?.ready || !width || !height) {
      c.save(); c.fillStyle = '#f3f6fb'; c.fillRect(x, y, w, h);
      c.fillStyle = '#66758a'; c.font = '500 8px system-ui,sans-serif'; c.textAlign = 'center';
      c.fillText(!entry ? '未提供参考素材' : entry.failed ? '参考素材未载入' : '正在读取参考素材', x + w / 2, y + h / 2 + 3); c.restore();
      return;
    }
    const scale = Math.max(w / width, h / height), dw = width * scale, dh = height * scale;
    c.save(); rounded(x, y, w, h, 1.2); c.clip(); c.drawImage(image, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh); c.restore();
  }
  function silk(t) {
    const glow = c.createRadialGradient(176, 161, 4, 153, 171, 210);
    glow.addColorStop(0, '#eef5ff'); glow.addColorStop(.5, '#f7f9ff'); glow.addColorStop(1, '#ffffff');
    c.fillStyle = glow; c.fillRect(-30, -30, 370, 410);
    for (let i = 0; i < 5; i++) {
      const y = 42 + i * 66 + Math.sin(t * .19 + i * .76) * 12, lift = Math.sin(t * .23 + i * .52) * 16;
      c.save(); c.filter = 'blur(9px)'; c.lineWidth = 22; c.strokeStyle = `rgba(165,184,219,${.055 + (i % 2) * .015})`;
      c.beginPath(); c.moveTo(-35, y + 65); c.bezierCurveTo(52, y - 7 + lift, 181, y + 72 - lift, 346, y - 41); c.stroke(); c.restore();
      c.save(); c.filter = 'blur(4px)'; c.lineWidth = 9; c.strokeStyle = 'rgba(255,255,255,.9)';
      c.beginPath(); c.moveTo(-35, y + 53); c.bezierCurveTo(67, y - 21 + lift, 180, y + 58 - lift, 346, y - 53); c.stroke(); c.restore();
    }
  }
  function particleLayer(t, focus, foreground) {
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i]; if ((i % 5 === 0) !== foreground) continue;
      const pull = focus * (.58 + (Math.sin(p.phase) + 1) * .13), targetX = p.side < 0 ? 35 - Math.sin(p.phase) * 8 : 220 + Math.sin(p.phase) * 8;
      const x = p.x * (1 - pull) + targetX * pull + Math.sin(t * p.speed + p.phase) * 4, y = p.y * (1 - pull) + p.targetY * pull + Math.cos(t * p.speed + p.phase) * 4;
      c.globalAlpha = p.alpha * (.63 + Math.sin(t * .7 + p.phase) * .24) * (foreground ? .9 : 1);
      c.fillStyle = i % 3 ? '#68a6ff' : '#a0c8ff'; c.fillRect(x, y, p.size, p.size);
    }
    c.globalAlpha = 1;
  }
  function frame(index, position, t, focus) {
    const distance = Math.abs(position), opacity = 1 - smooth(1.08, 1.5, distance); if (opacity < .005) return;
    const main = 1 - smooth(.02, .94, distance), w = 120 + 54 * main, h = 88 + 32 * main;
    const left = -w / 2, top = -h / 2, tilt = Math.sin(t * .34 + index * 1.7) * .009, x = 202 - 75 * main, y = 180 + 109 * position;
    c.save(); c.globalAlpha = opacity; c.translate(x, y); c.transform(1, -.10 + .175 * main + tilt, -.11 - tilt, 1, 0, 0);
    c.shadowColor = main > .5 ? '#657d9b29' : '#8090ac24'; c.shadowBlur = 15 + 4 * main; c.shadowOffsetY = 9 + 2 * main;
    rounded(left, top, w, h, 3); c.fillStyle = '#fff'; c.fill(); c.shadowColor = 'transparent';
    const paper = c.createLinearGradient(left, top, left + w, top + h); paper.addColorStop(0, '#fff'); paper.addColorStop(.5, '#ffffff'); paper.addColorStop(1, '#ecf0f7');
    c.fillStyle = paper; c.fill(); c.strokeStyle = '#dfe6f2a6'; c.lineWidth = .6; c.stroke();
    const pad = 11 + 2 * main, head = 15 + 3 * main, foot = 8 + 2 * main;
    c.fillStyle = '#f5f7fa'; rounded(left + pad, top + head, w - pad * 2, h - head - foot, 1); c.fill();
    photo(index, left + pad, top + head, w - pad * 2, h - head - foot);
    for (let i = 0; i < 7; i++) {
      const sy = top + 5 + i * (h - 13) / 6;
      c.fillStyle = '#dbe3ee'; rounded(left + 3.1, sy, 5, 6, 1); c.fill(); c.fillStyle = '#edf1f8'; rounded(left + 3.7, sy + .4, 4.4, 5.2, .8); c.fill();
      c.fillStyle = '#edf1f8'; rounded(left + w - 8.1, sy, 5, 6, 1); c.fill();
    }
    const entry = photos.length ? photos[index % photos.length] : undefined;
    c.fillStyle = '#577cb1'; c.font = `600 ${6.2 + main}px system-ui,sans-serif`; c.textAlign = 'left';
    c.fillText(entry?.video ? '原片参考画面' : '参考素材', left + pad + 8, top + head * .68); c.fillStyle = '#70a4f1'; c.fillRect(left + pad + 1, top + head * .30, 3, 4);
    if (main > .02) {
      const length = 12, inset = -2;
      c.save(); c.globalAlpha = opacity * main * (.60 + focus * .38); c.strokeStyle = '#6da5ff'; c.lineWidth = 1.3; c.shadowColor = '#72aaff9c'; c.shadowBlur = 5;
      for (const [cx, cy, dx, dy] of [[left + inset, top + inset, 1, 1], [left + w - inset, top + inset, -1, 1], [left + inset, top + h - inset, 1, -1], [left + w - inset, top + h - inset, -1, -1]]) {
        c.beginPath(); c.moveTo(cx, cy + dy * length); c.lineTo(cx, cy); c.lineTo(cx + dx * length, cy); c.stroke();
      }
      c.restore();
    }
    c.restore();
  }
  return {
    draw(tSeconds = 0) {
      if (disposed) return;
      const t = Math.max(0, Number(tSeconds) || 0), w = canvas.width, h = canvas.height; if (!w || !h) return;
      c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; c.fillStyle = '#fff'; c.fillRect(0, 0, w, h);
      const scale = Math.min(w / 292, h / 350); c.translate((w - 310 * scale) / 2, (h - 350 * scale) / 2); c.scale(scale, scale);
      const phase = mod(t / FILM_STEP_SECONDS, 1), focus = .38 + .62 * (1 - Math.sin(phase * Math.PI));
      silk(t); particleLayer(t, focus, false);
      for (const item of filmFramePositions(t)) frame(item.index, item.position, t, focus);
      particleLayer(t, focus, true);
      const edge = c.createLinearGradient(0, 0, 0, 350); edge.addColorStop(0, '#ffffffb3'); edge.addColorStop(.08, '#ffffff00'); edge.addColorStop(.91, '#ffffff00'); edge.addColorStop(1, '#ffffffcc');
      c.fillStyle = edge; c.fillRect(-30, -30, 370, 410);
    },
    dispose() {
      disposed = true;
      for (const { media, video } of photos) {
        media.onload = media.onerror = null;
        if (video) { media.onloadedmetadata = media.onloadeddata = media.onseeked = null; media.pause(); }
        media.removeAttribute('src'); if (video) media.load();
      }
    },
  };
}
