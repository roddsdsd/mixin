import { $, clamp, mod, fmtTime, interpPoints, LANES, hexA, uid, SNAP_BEATS, drawBeatLines, drawWave } from './util.js';
import { trackRate, projectEnd, clampFades } from './state.js';

export const HEAD_W = 330, ROW_H = 104, LANE_H = 80;

export function layout(project) {
  let y = 0;
  const rows = [];
  for (const t of project.tracks) {
    const r = { track: t, y, h: ROW_H, laneY: null };
    y += ROW_H;
    if (t.autoShown) { r.laneY = y; y += LANE_H; }
    rows.push(r);
  }
  return { rows, height: y };
}

export class Timeline {
  constructor(app) {
    this.app = app;
    this.canvas = $('#tl-canvas'); this.g = this.canvas.getContext('2d');
    this.ruler = $('#ruler'); this.rg = this.ruler.getContext('2d');
    this.wrap = $('#tl-canvas-wrap'); this.body = $('#tl-body');
    this.w = 800; this.h = 300; this.drag = null; this.rdrag = null; this.hoverPt = null;
    new ResizeObserver(() => this.resize()).observe(this.body);

    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('pointercancel', (e) => this.onUp(e));
    c.addEventListener('contextmenu', (e) => this.onContext(e));
    c.addEventListener('dblclick', (e) => this.onDbl(e));
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    const r = this.ruler;
    r.addEventListener('pointerdown', (e) => this.onRDown(e));
    r.addEventListener('pointermove', (e) => this.onRMove(e));
    r.addEventListener('pointerup', (e) => this.onRUp(e));
    r.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
  }
  get ui() { return this.app.ui; }
  get p() { return this.app.store.project; }
  t0() { return this.ui.scrollX / this.ui.pps; }
  xOf(t) { return (t - this.t0()) * this.ui.pps; }
  tOf(x) { return x / this.ui.pps + this.t0(); }
  contentDur() { return Math.max(projectEnd(this.p), this.p.targetLength) + 60; }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(100, this.wrap.clientWidth || this.body.clientWidth - HEAD_W);
    const L = layout(this.p);
    const h = Math.max(L.height + 90, this.body.clientHeight);
    if (w !== this.w || h !== this.h || this.canvas.width !== Math.round(w * dpr)) {
      this.w = w; this.h = h;
      this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
      this.ruler.width = Math.round(w * dpr); this.ruler.height = Math.round(34 * dpr);
      this.ruler.style.width = w + 'px'; this.ruler.style.height = '34px';
    }
    this.app.updateScrollbar();
    this.draw();
  }

  gridStep() {
    const beat = 60 / this.p.bpm, pps = this.ui.pps;
    for (const m of [1, 2, 4, 8, 16, 32, 64, 128]) if (beat * m * pps >= 7) return { beat, step: beat * m };
    return { beat, step: beat * 256 };
  }

  // ---------------- dibujo ----------------
  draw() {
    const g = this.g, dpr = window.devicePixelRatio || 1;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.w, H = this.h, p = this.p, ui = this.ui;
    g.fillStyle = '#121419'; g.fillRect(0, 0, W, H);
    const L = layout(p);
    for (const r of L.rows) {
      g.fillStyle = r.track.id === ui.selTrack ? '#1c2029' : '#171a20';
      g.fillRect(0, r.y, W, r.h);
      if (r.laneY != null) { g.fillStyle = '#101216'; g.fillRect(0, r.laneY, W, LANE_H); }
    }
    const xt = this.xOf(p.targetLength);
    if (xt < W) { g.fillStyle = 'rgba(255,70,70,0.06)'; g.fillRect(Math.max(0, xt), 0, W, H); }
    this.drawGrid(g, 0, H);
    if (p.loop.enabled) {
      const x0 = this.xOf(p.loop.start), x1 = this.xOf(p.loop.end);
      g.fillStyle = 'rgba(77,171,247,0.08)'; g.fillRect(x0, 0, x1 - x0, H);
      g.fillStyle = 'rgba(77,171,247,0.5)'; g.fillRect(Math.round(x0), 0, 1, H); g.fillRect(Math.round(x1), 0, 1, H);
    }
    for (const r of L.rows) {
      g.fillStyle = '#262a33'; g.fillRect(0, r.y + r.h - 1, W, 1);
      if (r.laneY != null) g.fillRect(0, r.laneY + LANE_H - 1, W, 1);
    }
    if (xt >= 0 && xt <= W) { g.fillStyle = 'rgba(255,90,90,0.8)'; g.fillRect(Math.round(xt), 0, 1, H); }
    for (const r of L.rows) {
      for (const c of r.track.clips) this.drawClip(g, r, c);
      if (r.laneY != null) this.drawLane(g, r);
    }
    if (this.cutHover) {
      const x = Math.round(this.xOf(this.cutHover.t)), r = this.cutHover.r;
      g.fillStyle = '#ff3b3b'; g.fillRect(x - 1, r.y, 2, r.h);
      g.font = '11px system-ui'; g.fillText('✂ ' + fmtTime(this.cutHover.t), x + 4, r.y + r.h - 22);
    }
    if (!p.tracks.length) {
      g.fillStyle = '#5c6575'; g.font = '15px system-ui'; g.textAlign = 'center';
      g.fillText('Arrastra aquí tus mp3 o usa «＋ Añadir canciones»', W / 2, 80);
      g.textAlign = 'left';
    } else if (L.height < H - 40) {
      g.fillStyle = '#3d4452'; g.font = '12px system-ui';
      g.fillText('Doble clic en un clip (o herramienta ✂, tecla C) para cortarlo en las líneas de la canción · Supr borra la parte seleccionada · usa S (solo) para escuchar una sola pista', 12, L.height + 26);
    }
    this.drawRuler();
  }

  // rejilla maestra de fondo (tenue): las líneas fuertes van dentro de cada clip, con el tempo de su canción
  drawGrid(g, y0, y1) {
    const beat = 60 / this.p.bpm;
    const k0 = Math.max(0, Math.floor(this.t0() / beat)), k1 = Math.ceil(this.tOf(this.w) / beat);
    drawBeatLines(g, k0, k1, (k) => this.xOf(k * beat), y0, y1 - y0, beat * this.ui.pps, 0.16);
  }

  drawClip(g, r, c) {
    const p = this.p, t = r.track, pps = this.ui.pps;
    const x0 = this.xOf(c.start), x1 = this.xOf(c.start + c.length);
    if (x1 < -2 || x0 > this.w + 2) return;
    const y = r.y + 3, h = r.h - 8, sel = c.id === this.ui.selClip;
    const rate = trackRate(p, t), asset = this.app.assets.get(t.fileId);
    g.save();
    g.beginPath(); g.roundRect(x0, y, x1 - x0, h, 4); g.clip();
    g.fillStyle = '#08090c'; g.fillRect(x0, y, x1 - x0, h);
    const vt0 = Math.max(c.start, this.t0()), vt1 = Math.min(c.start + c.length, this.tOf(this.w));
    const dimmed = t.mute || (p.tracks.some((o) => o.solo) && !t.solo);
    if (asset && asset.wave && this.ui.view !== 'spec') {
      const s0 = c.offset + (vt0 - c.start) * rate;
      const s1 = Math.min(c.offset + (vt1 - c.start) * rate, asset.duration);
      if (s1 > s0) {
        g.globalAlpha = dimmed ? 0.3 : 1;
        if (dimmed) g.save();
        drawWave(g, asset.wave, s0, s1, this.xOf(vt0), ((s1 - s0) / rate) * pps, y + 16, h - 18);
        if (dimmed) { g.restore(); g.fillStyle = 'rgba(8,9,12,0.6)'; g.fillRect(x0, y, x1 - x0, h); }
        g.globalAlpha = 1;
      }
    } else if (asset && asset.spec) {
      const S = asset.spec;
      const s0 = c.offset + (vt0 - c.start) * rate;
      const s1 = Math.min(c.offset + (vt1 - c.start) * rate, asset.duration);
      if (s1 > s0) {
        const sx = clamp(s0 * S.colRate, 0, S.cols - 1);
        const sw = clamp((s1 - s0) * S.colRate, 0.5, S.cols - sx);
        g.globalAlpha = (t.mute || (p.tracks.some((o) => o.solo) && !t.solo)) ? 0.3 : 1;
        g.drawImage(S.canvas, sx, 0, sw, S.rows, this.xOf(vt0), y, ((s1 - s0) / rate) * pps, h);
        g.globalAlpha = 1;
      }
    } else {
      g.fillStyle = '#6c7585'; g.font = '11px system-ui';
      g.fillText(asset ? (asset.status === 'missing' ? 'archivo no encontrado' : 'analizando…') : 'cargando…', x0 + 6, y + h / 2);
    }
    g.fillStyle = hexA(t.color, 0.1); g.fillRect(x0, y, x1 - x0, h);

    // líneas por periodo con el tempo propio de la canción: cada tiempo, 4, 8, 16 y 32 tiempos
    if (t.bpm > 0) {
      const P = 60 / t.bpm;
      const s0 = c.offset + (vt0 - c.start) * rate, s1 = c.offset + (vt1 - c.start) * rate;
      const k0 = Math.ceil((s0 - t.beatOffset) / P), k1 = Math.floor((s1 - t.beatOffset) / P);
      drawBeatLines(g, k0, k1, (k) => this.xOf(c.start + (t.beatOffset + k * P - c.offset) / rate), y + 18, h - 18, (P / rate) * pps, 1, y + h - 3);
    }
    // fades
    const fi = c.fadeIn || 0, fo = c.fadeOut || 0;
    const drawFade = (xa, xb, inward) => {
      g.beginPath(); g.moveTo(xa, y);
      for (let i = 0; i <= 24; i++) {
        const f = i / 24, v = Math.sin((Math.PI / 2) * (inward ? f : 1 - f));
        g.lineTo(xa + (xb - xa) * f, y + h - v * h);
      }
      g.lineTo(xb, y); g.closePath();
      g.fillStyle = 'rgba(0,0,0,0.55)'; g.fill();
      g.beginPath();
      for (let i = 0; i <= 24; i++) {
        const f = i / 24, v = Math.sin((Math.PI / 2) * (inward ? f : 1 - f));
        const X = xa + (xb - xa) * f, Y = y + h - v * h;
        i ? g.lineTo(X, Y) : g.moveTo(X, Y);
      }
      g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 1; g.stroke();
    };
    if (fi > 0) drawFade(x0, this.xOf(c.start + fi), true);
    if (fo > 0) drawFade(this.xOf(c.start + c.length - fo), x1, false);
    // zona más allá del final de la canción
    if (asset && asset.duration) {
      const endT = c.start + (asset.duration - c.offset) / rate;
      if (endT < c.start + c.length) {
        const xe = this.xOf(endT);
        g.fillStyle = 'rgba(255,0,0,0.12)'; g.fillRect(xe, y, x1 - xe, h);
      }
    }
    g.restore();

    g.strokeStyle = sel ? '#ffffff' : t.color; g.lineWidth = sel ? 2 : 1.2;
    g.beginPath(); g.roundRect(x0 + 0.5, y + 0.5, x1 - x0 - 1, h - 1, 4); g.stroke();
    // etiqueta
    const label = `${t.name}  ·  ${fmtTime(c.offset, 1)}→${fmtTime(c.offset + c.length * rate, 1)}${Math.abs(rate - 1) > 1e-4 ? '  ·  ' + (rate * 100).toFixed(1) + '%' : ''}`;
    g.font = '11px system-ui';
    const lx = Math.max(x0, 0) + 4, maxW = x1 - lx - 6;
    if (maxW > 20) {
      g.save(); g.beginPath(); g.rect(lx - 2, y, maxW + 4, 18); g.clip();
      const tw = Math.min(g.measureText(label).width, maxW);
      g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(lx - 2, y + 2, tw + 6, 15);
      g.fillStyle = '#fff'; g.fillText(label, lx + 1, y + 13);
      g.restore();
    }
    // tiradores de fade
    g.fillStyle = sel ? '#fff' : hexA(t.color, 0.9);
    const hx1 = this.xOf(c.start + fi), hx2 = this.xOf(c.start + c.length - fo);
    g.beginPath(); g.arc(clamp(hx1, x0 + 5, x1 - 5), y + 6, 4, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(clamp(hx2, x0 + 5, x1 - 5), y + 6, 4, 0, Math.PI * 2); g.fill();
  }

  laneY(r, v) {
    const d = LANES[r.track.autoLane];
    return r.laneY + 8 + (1 - (v - d.min) / (d.max - d.min)) * (LANE_H - 16);
  }
  laneV(r, y) {
    const d = LANES[r.track.autoLane];
    return clamp(d.min + (1 - (y - r.laneY - 8) / (LANE_H - 16)) * (d.max - d.min), d.min, d.max);
  }

  drawLane(g, r) {
    const t = r.track, lane = t.autoLane, d = LANES[lane], pts = t.auto[lane];
    const W = this.w;
    g.save(); g.beginPath(); g.rect(0, r.laneY, W, LANE_H); g.clip();
    g.setLineDash([3, 4]); g.strokeStyle = 'rgba(255,255,255,0.18)';
    g.beginPath(); g.moveTo(0, this.laneY(r, d.def) + 0.5); g.lineTo(W, this.laneY(r, d.def) + 0.5); g.stroke();
    g.setLineDash([]);
    g.fillStyle = '#56607a'; g.font = '10px system-ui';
    g.fillText(`${d.label}: ${d.fmt(d.max)}`, 4, r.laneY + 11);
    g.fillText(d.fmt(d.min), 4, r.laneY + LANE_H - 4);
    if (pts.length) {
      const t0 = this.t0(), t1 = this.tOf(W);
      g.beginPath();
      g.moveTo(0, this.laneY(r, interpPoints(pts, t0, d.def)));
      for (const pt of pts) g.lineTo(this.xOf(pt.t), this.laneY(r, pt.v));
      g.lineTo(W, this.laneY(r, interpPoints(pts, t1, d.def)));
      g.strokeStyle = t.color; g.lineWidth = 2; g.stroke();
      g.lineTo(W, r.laneY + LANE_H); g.lineTo(0, r.laneY + LANE_H); g.closePath();
      g.fillStyle = hexA(t.color, 0.12); g.fill();
      pts.forEach((pt, i) => {
        const x = this.xOf(pt.t), y = this.laneY(r, pt.v);
        if (x < -6 || x > W + 6) return;
        const hot = this.hoverPt && this.hoverPt.track === t && this.hoverPt.idx === i;
        g.beginPath(); g.arc(x, y, hot ? 5.5 : 4, 0, Math.PI * 2);
        g.fillStyle = hot ? '#fff' : t.color; g.fill();
        g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke();
        if (hot) {
          const txt = `${fmtTime(pt.t)}  ${d.fmt(pt.v)}`;
          g.font = '11px system-ui';
          const tw = g.measureText(txt).width;
          const tx = clamp(x + 8, 0, W - tw - 8), ty = clamp(y - 8, r.laneY + 14, r.laneY + LANE_H - 4);
          g.fillStyle = 'rgba(0,0,0,0.8)'; g.fillRect(tx - 3, ty - 11, tw + 6, 15);
          g.fillStyle = '#fff'; g.fillText(txt, tx, ty);
        }
      });
    } else {
      g.fillStyle = '#4a5263'; g.font = '11px system-ui';
      g.fillText('Clic para añadir puntos de automatización de ' + d.label.toLowerCase(), 70, r.laneY + LANE_H / 2 + 4);
    }
    g.restore();
  }

  drawRuler() {
    const g = this.rg, dpr = window.devicePixelRatio || 1, W = this.w, H = 34, p = this.p, pps = this.ui.pps;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#171a20'; g.fillRect(0, 0, W, H);
    const L = p.loop, lx0 = this.xOf(L.start), lx1 = this.xOf(L.end);
    g.fillStyle = L.enabled ? 'rgba(77,171,247,0.45)' : 'rgba(140,150,170,0.18)';
    g.fillRect(lx0, 0, lx1 - lx0, 13);
    g.fillStyle = L.enabled ? '#4dabf7' : '#6b7385';
    g.fillRect(Math.round(lx0) - 1, 0, 3, 13); g.fillRect(Math.round(lx1) - 1, 0, 3, 13);
    const xt = this.xOf(p.targetLength);
    const beat = 60 / p.bpm, bar = beat * 4;
    let every = 1;
    for (const n of [1, 2, 4, 8, 16, 32, 64, 128]) { every = n; if (bar * n * pps >= 34) break; }
    const t0 = this.t0(), t1 = this.tOf(W);
    g.font = '10px system-ui'; g.fillStyle = '#9aa3b5';
    for (let i = Math.max(0, Math.floor(t0 / (bar * every))); i * bar * every <= t1; i++) {
      const x = Math.round(this.xOf(i * bar * every));
      g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(x, 13, 1, 8);
      g.fillStyle = '#c3cad8'; g.fillText(String(i * every + 1), x + 3, 22);
    }
    let ts = 1;
    for (const n of [1, 2, 5, 10, 15, 30, 60, 120, 300]) { ts = n; if (n * pps >= 55) break; }
    g.fillStyle = '#717a8c';
    for (let i = Math.max(0, Math.floor(t0 / ts)); i * ts <= t1; i++) {
      const x = Math.round(this.xOf(i * ts));
      g.fillRect(x, 28, 1, 6);
      g.fillText(fmtTime(i * ts, 0), x + 3, 33);
    }
    if (xt >= -40 && xt <= W) {
      g.fillStyle = '#ff6b6b'; g.fillRect(Math.round(xt), 0, 2, H);
      g.fillText('objetivo ' + fmtTime(p.targetLength, 0), xt + 4, 10);
    }
    const end = projectEnd(p), xe = this.xOf(end);
    if (end > 0 && xe >= 0 && xe <= W) { g.fillStyle = '#69db7c'; g.fillRect(Math.round(xe), 13, 2, H - 13); }
  }

  // ---------------- ajuste a la rejilla ----------------
  // ajusta un tiempo de la canción (s) a su propia rejilla
  snapSong(tr, s, e) {
    const n = SNAP_BEATS[this.ui.snap];
    if (!(tr.bpm > 0) || !n || (e && e.shiftKey)) return s;
    const g = (60 / tr.bpm) * n;
    return tr.beatOffset + Math.round((s - tr.beatOffset) / g) * g;
  }
  // ajusta un instante t de la mezcla, dentro del clip c, a las líneas de su canción
  snapInClip(tr, c, t, e) {
    if (!(tr.bpm > 0)) return this.snapT(t, e);
    const rate = trackRate(this.p, tr);
    return c.start + (this.snapSong(tr, c.offset + (t - c.start) * rate, e) - c.offset) / rate;
  }
  splitClip(tr, c, t) {
    if (t <= c.start + 0.02 || t >= c.start + c.length - 0.02) return null;
    const rate = trackRate(this.p, tr), cut = t - c.start;
    const n = { id: uid(), start: t, offset: c.offset + cut * rate, length: c.length - cut, fadeIn: 0, fadeOut: c.fadeOut || 0 };
    c.length = cut; c.fadeOut = 0; clampFades(c); clampFades(n);
    tr.clips.push(n);
    return n;
  }
  snapT(t, e) {
    const gs = this.app.gridSize();
    if (!gs || (e && e.shiftKey)) return t;
    return Math.round(t / gs) * gs;
  }
  // Ajuste "con fase": hace coincidir un tiempo (o el 1 del compás) del clip con la rejilla maestra.
  snapClipStart(ns, tr, c, e) {
    const gs = this.app.gridSize();
    if (!gs || (e && e.shiftKey)) return ns;
    if (tr.bpm > 0) {
      const rate = trackRate(this.p, tr);
      const Psrc = (60 / tr.bpm) * Math.max(1, SNAP_BEATS[this.ui.snap] || 1);
      const phi = mod(tr.beatOffset - c.offset, Psrc) / rate;
      return Math.round((ns + phi) / gs) * gs - phi;
    }
    return Math.round(ns / gs) * gs;
  }

  // ---------------- interacción en pistas ----------------
  local(e, el = this.canvas) { const b = el.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; }

  hit(x, y) {
    const L = layout(this.p);
    for (const r of L.rows) {
      if (y >= r.y && y < r.y + r.h) {
        const tr = r.track, cy = r.y + 3, ch = r.h - 8;
        for (let i = tr.clips.length - 1; i >= 0; i--) {
          const c = tr.clips[i];
          const x0 = this.xOf(c.start), x1 = this.xOf(c.start + c.length);
          if (x < x0 - 5 || x > x1 + 5 || y < cy || y > cy + ch) continue;
          if (y < cy + 14) {
            const hx1 = clamp(this.xOf(c.start + (c.fadeIn || 0)), x0 + 5, x1 - 5);
            const hx2 = clamp(this.xOf(c.start + c.length - (c.fadeOut || 0)), x0 + 5, x1 - 5);
            if (Math.abs(x - hx2) <= 6) return { kind: 'clip', part: 'fadeOut', r, c };
            if (Math.abs(x - hx1) <= 6) return { kind: 'clip', part: 'fadeIn', r, c };
          }
          if (Math.abs(x - x0) <= 5 && x1 - x0 > 16) return { kind: 'clip', part: 'left', r, c };
          if (Math.abs(x - x1) <= 5) return { kind: 'clip', part: 'right', r, c };
          if (x >= x0 && x <= x1) return { kind: 'clip', part: 'body', r, c };
        }
        return { kind: 'row', r };
      }
      if (r.laneY != null && y >= r.laneY && y < r.laneY + LANE_H) {
        const pts = r.track.auto[r.track.autoLane];
        let idx = -1, bd = 8;
        pts.forEach((pt, i) => {
          const d = Math.hypot(this.xOf(pt.t) - x, this.laneY(r, pt.v) - y);
          if (d < bd) { bd = d; idx = i; }
        });
        return { kind: 'lane', r, idx };
      }
    }
    return { kind: 'empty' };
  }

  onDown(e) {
    if (e.button !== 0) return;
    const { x, y } = this.local(e), h = this.hit(x, y), t = this.tOf(x), app = this.app;
    this.canvas.setPointerCapture(e.pointerId);
    if (h.kind === 'clip' && (this.ui.tool === 'cut' || e.altKey && e.shiftKey)) {
      const n = this.splitClip(h.r.track, h.c, this.snapInClip(h.r.track, h.c, t, e));
      if (n) { app.selectClip(n.id, h.r.track.id); app.commit(true); }
      return;
    }
    if (h.kind === 'clip') {
      let c = h.c;
      if (h.part === 'body' && (e.altKey || e.ctrlKey)) {
        c = { ...c, id: uid() };
        h.r.track.clips.push(c);
      }
      app.selectClip(c.id, h.r.track.id);
      this.drag = { type: h.part, track: h.r.track, clip: c, t0: t, orig: { ...c }, moved: c !== h.c };
    } else if (h.kind === 'lane') {
      const tr = h.r.track, pts = tr.auto[tr.autoLane];
      app.selectTrack(tr.id);
      let idx = h.idx, moved = false;
      if (idx < 0) {
        const pt = { t: Math.max(0, this.snapT(t, e)), v: this.laneV(h.r, y) };
        idx = pts.findIndex((q) => q.t > pt.t);
        if (idx < 0) idx = pts.length;
        pts.splice(idx, 0, pt);
        moved = true;
      }
      this.drag = { type: 'point', track: tr, lane: tr.autoLane, idx, r: h.r, moved };
      this.hoverPt = { track: tr, idx };
    } else {
      if (h.kind === 'row') app.selectTrack(h.r.track.id);
      app.selectClip(null);
      app.seek(Math.max(0, this.snapT(t, e)));
      this.drag = { type: 'seek' };
    }
    app.redraw();
  }

  onMove(e) {
    const { x, y } = this.local(e), t = this.tOf(x), d = this.drag;
    if (!d) {
      const h = this.hit(x, y);
      const ch = this.ui.tool === 'cut' && h.kind === 'clip' ? { r: h.r, t: this.snapInClip(h.r.track, h.c, t, e) } : null;
      if (ch || this.cutHover) { this.cutHover = ch; this.draw(); }
      if (this.ui.tool === 'cut') { this.canvas.style.cursor = h.kind === 'clip' ? 'crosshair' : 'default'; return; }
      const cur = h.kind === 'clip' ? ({ body: 'grab', left: 'ew-resize', right: 'ew-resize', fadeIn: 'col-resize', fadeOut: 'col-resize' })[h.part]
        : h.kind === 'lane' ? (h.idx >= 0 ? 'move' : 'copy') : 'text';
      this.canvas.style.cursor = cur;
      const hp = h.kind === 'lane' && h.idx >= 0 ? { track: h.r.track, idx: h.idx } : null;
      if ((hp && (!this.hoverPt || this.hoverPt.idx !== hp.idx || this.hoverPt.track !== hp.track)) || (!hp && this.hoverPt)) { this.hoverPt = hp; this.draw(); }
      return;
    }
    const p = this.p, c = d.clip, o = d.orig;
    switch (d.type) {
      case 'body': {
        c.start = Math.max(0, this.snapClipStart(o.start + (t - d.t0), d.track, o, e));
        this.canvas.style.cursor = 'grabbing';
        break;
      }
      case 'left': {
        const rate = trackRate(p, d.track);
        const minStart = o.start - o.offset / rate;
        const ns = clamp(this.snapInClip(d.track, o, o.start + (t - d.t0), e), Math.max(0, minStart), o.start + o.length - 0.05);
        c.start = ns; c.offset = o.offset + (ns - o.start) * rate; c.length = o.start + o.length - ns;
        clampFades(c);
        break;
      }
      case 'right': {
        const rate = trackRate(p, d.track), a = this.app.assets.get(d.track.fileId);
        const maxEnd = a && a.duration ? o.start + (a.duration - o.offset) / rate : Infinity;
        const ne = clamp(this.snapInClip(d.track, o, o.start + o.length + (t - d.t0), e), o.start + 0.05, Math.max(o.start + 0.05, maxEnd));
        c.length = ne - o.start;
        clampFades(c);
        break;
      }
      case 'fadeIn': c.fadeIn = clamp(this.snapT(t, e) - c.start, 0, c.length - (c.fadeOut || 0)); break;
      case 'fadeOut': c.fadeOut = clamp(c.start + c.length - this.snapT(t, e), 0, c.length - (c.fadeIn || 0)); break;
      case 'point': {
        const pts = d.track.auto[d.lane], pt = pts[d.idx];
        const lo = d.idx > 0 ? pts[d.idx - 1].t : 0, hi = d.idx < pts.length - 1 ? pts[d.idx + 1].t : Infinity;
        pt.t = clamp(this.snapT(t, e), lo, hi);
        pt.v = this.laneV(d.r, y);
        break;
      }
      case 'seek':
        if (!this.app.engine.playing) this.app.seek(Math.max(0, this.snapT(t, e)));
        return;
    }
    d.moved = true;
    this.app.redraw();
  }

  onUp() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.moved && d.type !== 'seek') this.app.commit(true);
  }

  onContext(e) {
    e.preventDefault();
    const { x, y } = this.local(e), h = this.hit(x, y);
    if (h.kind === 'lane' && h.idx >= 0) {
      h.r.track.auto[h.r.track.autoLane].splice(h.idx, 1);
      this.hoverPt = null;
      this.app.commit(true);
    }
  }
  onDbl(e) {
    const { x, y } = this.local(e), h = this.hit(x, y);
    if (h.kind === 'clip' && h.part === 'body' && this.ui.tool !== 'cut') {
      const n = this.splitClip(h.r.track, h.c, this.snapInClip(h.r.track, h.c, this.tOf(x), e));
      if (n) { this.app.selectClip(n.id, h.r.track.id); this.app.commit(true); }
      return;
    }
    if (h.kind === 'lane' && h.idx >= 0) {
      h.r.track.auto[h.r.track.autoLane].splice(h.idx, 1);
      this.hoverPt = null;
      this.app.commit(true);
    }
  }

  onWheel(e) {
    const { x } = this.local(e, e.currentTarget);
    if (e.ctrlKey || e.metaKey || e.altKey) {
      e.preventDefault();
      this.app.setZoom(this.ui.pps * Math.exp(-e.deltaY * 0.0015), this.tOf(x), x);
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.currentTarget === this.ruler) {
      e.preventDefault();
      this.app.scrollTo(this.ui.scrollX + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY));
    }
  }

  // ---------------- regla: posición y región de ciclo ----------------
  onRDown(e) {
    if (e.button !== 0) return;
    const { x, y } = this.local(e, this.ruler), t = this.tOf(x), L = this.p.loop;
    this.ruler.setPointerCapture(e.pointerId);
    const xs = this.xOf(L.start), xe = this.xOf(L.end);
    let type = 'new';
    if (Math.abs(x - xs) <= 6) type = 'ls';
    else if (Math.abs(x - xe) <= 6) type = 'le';
    else if (y < 13 && x > xs && x < xe) type = 'lm';
    this.rdrag = { type, x0: x, t0: t, orig: { ...L }, moved: false };
  }
  onRMove(e) {
    const { x, y } = this.local(e, this.ruler), t = this.tOf(x), d = this.rdrag, L = this.p.loop;
    if (!d) {
      const xs = this.xOf(L.start), xe = this.xOf(L.end);
      this.ruler.style.cursor = Math.abs(x - xs) <= 6 || Math.abs(x - xe) <= 6 ? 'ew-resize' : (y < 13 && x > xs && x < xe ? 'grab' : 'pointer');
      return;
    }
    if (d.type === 'new' && !d.moved && Math.abs(x - d.x0) < 4) return;
    d.moved = true;
    const o = d.orig;
    if (d.type === 'ls') L.start = clamp(this.snapT(t, e), 0, L.end - 0.05);
    else if (d.type === 'le') L.end = Math.max(L.start + 0.05, this.snapT(t, e));
    else if (d.type === 'lm') {
      const dt = this.snapT(o.start + (t - d.t0), e) - o.start;
      const s = Math.max(0, o.start + dt);
      L.start = s; L.end = s + (o.end - o.start);
    } else {
      const a = this.snapT(d.t0, e), b = this.snapT(t, e);
      L.start = Math.max(0, Math.min(a, b)); L.end = Math.max(a, b);
      if (L.end - L.start < 0.05) return;
      L.enabled = true;
    }
    this.app.redraw();
    this.app.updateTransport();
  }
  onRUp(e) {
    const d = this.rdrag;
    this.rdrag = null;
    if (!d) return;
    if (!d.moved) {
      const { x } = this.local(e, this.ruler);
      this.app.seek(Math.max(0, this.snapT(this.tOf(x), e)));
      return;
    }
    this.app.commit(true);
  }
}
