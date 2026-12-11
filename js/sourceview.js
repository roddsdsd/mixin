import { $, clamp, mod, fmtTime, uid, SNAP_BEATS, drawBeatLines, drawWave } from './util.js';
import { trackRate, projectEnd } from './state.js';

export class SourceView {
  constructor(app) {
    this.app = app;
    this.canvas = $('#src-canvas'); this.g = this.canvas.getContext('2d');
    this.w = 800; this.h = 190; this.drag = null; this.hoverX = null; this.taps = [];
    new ResizeObserver(() => this.resize()).observe(this.canvas);
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('pointerleave', () => { this.hoverX = null; this.draw(); });
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    $('#src-tools').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) this.action(b.dataset.act); });
    $('#src-bpm').addEventListener('change', (e) => {
      const t = this.track(), v = parseFloat(e.target.value);
      if (t && v >= 40 && v <= 250) { t.bpm = v; this.app.commit(true); }
    });
  }
  get p() { return this.app.store.project; }
  get ui() { return this.app.ui; }
  track() { return this.p.tracks.find((t) => t.id === this.ui.selTrack) || null; }
  asset(t) { const a = t && this.app.assets.get(t.fileId); return a && a.duration ? a : null; }

  resize() {
    const dpr = window.devicePixelRatio || 1, b = this.canvas.getBoundingClientRect();
    if (!b.width) return;
    this.w = b.width; this.h = b.height;
    this.canvas.width = Math.round(b.width * dpr); this.canvas.height = Math.round(b.height * dpr);
    this.draw();
  }
  view(t, a) {
    let v = this.ui.srcView[t.id];
    if (!v) v = this.ui.srcView[t.id] = { start: 0, dur: a.duration };
    v.dur = clamp(v.dur, 1, a.duration);
    v.start = clamp(v.start, 0, Math.max(0, a.duration - v.dur));
    return v;
  }
  xOf(s, v) { return ((s - v.start) / v.dur) * this.w; }
  sOf(x, v) { return v.start + (x / this.w) * v.dur; }
  snapS(s, t, e) {
    if (!t.bpm || (e && e.shiftKey) || this.ui.snap === 'off') return s;
    const P = 60 / t.bpm;
    const g = P * (SNAP_BEATS[this.ui.snap] || 1);
    return t.beatOffset + Math.round((s - t.beatOffset) / g) * g;
  }

  updateTools() {
    const t = this.track(), a = this.asset(t);
    $('#src-name').textContent = t ? t.name : 'Ninguna pista seleccionada';
    $('#src-info').textContent = t && a ? `${fmtTime(a.duration)}${a.confidence ? ' · confianza BPM ' + (a.confidence > 6 ? 'alta' : a.confidence > 3 ? 'media' : 'baja') : ''}` : (t ? (this.app.assets.get(t.fileId)?.status === 'missing' ? 'archivo no encontrado: vuelve a añadir el mp3' : 'cargando / analizando…') : '');
    const bpmIn = $('#src-bpm');
    if (document.activeElement !== bpmIn) bpmIn.value = t && t.bpm ? t.bpm.toFixed(2) : '';
    const sel = t && this.ui.srcSel[t.id];
    let txt = 'Arrastra sobre la onda para seleccionar un fragmento';
    if (t && sel) {
      const len = sel.s1 - sel.s0;
      txt = `Selección ${fmtTime(sel.s0)} – ${fmtTime(sel.s1)} (${len.toFixed(2)} s`;
      if (t.bpm) { const bars = len / (240 / t.bpm); txt += ` · ${+bars.toFixed(2)} compases`; }
      txt += ')';
    }
    $('#src-sel').textContent = txt;
    const pv = this.app.engine.preview;
    $('#btn-preview').textContent = pv ? '■ Parar escucha' : (sel ? '▶ Escuchar selección (ciclo)' : '▶ Escuchar desde cursor');
    $('#btn-preview').classList.toggle('on', !!pv);
  }

  draw() {
    this.updateTools();
    const g = this.g, dpr = window.devicePixelRatio || 1, W = this.w, H = this.h;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0b0c10'; g.fillRect(0, 0, W, H);
    const t = this.track(), a = this.asset(t);
    if (!t || !a) {
      g.fillStyle = '#5c6575'; g.font = '13px system-ui';
      g.fillText(t ? 'Cargando…' : 'Añade canciones y selecciona una pista para ver su espectrograma completo aquí', 14, H / 2);
      return;
    }
    const v = this.view(t, a), S = a.spec;
    if (a.wave && this.ui.view !== 'spec') {
      g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(0, Math.round(H / 2), W, 1);
      drawWave(g, a.wave, v.start, v.start + v.dur, 0, W, 8, H - 16);
    } else if (S) {
      const sx = v.start * S.colRate, sw = Math.min(S.cols - sx, v.dur * S.colRate);
      g.drawImage(S.canvas, sx, 0, sw, S.rows, 0, 0, (sw / S.colRate / v.dur) * W, H);
      // etiquetas de frecuencia
      g.font = '10px system-ui'; g.fillStyle = 'rgba(255,255,255,0.55)';
      for (const f of [50, 100, 250, 500, 1000, 2500, 5000, 10000]) {
        const y = H * (1 - Math.log(f / S.fmin) / Math.log(S.fmax / S.fmin));
        g.fillRect(0, y, 6, 1);
        g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), 8, y + 3);
      }
    }
    // líneas por periodo (1, 4, 8, 16, 32 tiempos) de la canción
    if (t.bpm) {
      const P = 60 / t.bpm;
      const k0 = Math.ceil((v.start - t.beatOffset) / P), k1 = Math.floor((v.start + v.dur - t.beatOffset) / P);
      drawBeatLines(g, k0, k1, (k) => this.xOf(t.beatOffset + k * P, v), 0, H, (P / v.dur) * W, 1, H - 4);
    }
    // partes ya usadas en la mezcla
    const rate = trackRate(this.p, t);
    for (const c of t.clips) {
      const x0 = this.xOf(c.offset, v), x1 = this.xOf(c.offset + c.length * rate, v);
      g.fillStyle = t.color; g.globalAlpha = c.id === this.ui.selClip ? 1 : 0.6;
      g.fillRect(x0, 0, x1 - x0, 5);
      g.globalAlpha = 1;
    }
    // selección
    const sel = this.ui.srcSel[t.id];
    if (sel) {
      const x0 = this.xOf(sel.s0, v), x1 = this.xOf(sel.s1, v);
      g.fillStyle = 'rgba(255,255,255,0.13)'; g.fillRect(x0, 0, x1 - x0, H);
      g.fillStyle = '#ffd43b'; g.fillRect(Math.round(x0), 0, 2, H); g.fillRect(Math.round(x1) - 1, 0, 2, H);
    }
    // cursor y escucha
    const cur = this.ui.srcCursor[t.id];
    if (cur != null) { g.fillStyle = '#ff922b'; g.fillRect(Math.round(this.xOf(cur, v)), 0, 1, H); }
    const pv = this.app.engine.preview;
    if (pv && pv.trackId === t.id) {
      const pp = this.app.engine.previewPos();
      g.fillStyle = '#69db7c'; g.fillRect(Math.round(this.xOf(pp, v)) - 1, 0, 2, H);
    }
    if (this.hoverX != null) {
      const s = this.sOf(this.hoverX, v);
      const txt = fmtTime(s) + (t.bpm ? `  ·  compás ${Math.floor((s - t.beatOffset) / (240 / t.bpm)) + 1}` : '');
      g.font = '11px system-ui';
      const tw = g.measureText(txt).width, tx = clamp(this.hoverX + 8, 0, W - tw - 10);
      g.fillStyle = 'rgba(0,0,0,0.75)'; g.fillRect(tx - 3, 8, tw + 6, 16);
      g.fillStyle = '#fff'; g.fillText(txt, tx, 20);
    }
    // mini mapa (cuando hay zoom)
    if (v.dur < a.duration - 0.01) {
      g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(0, H - 3, W, 3);
      g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect((v.start / a.duration) * W, H - 3, Math.max(4, (v.dur / a.duration) * W), 3);
    }
  }

  local(e) { const b = this.canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; }

  onDown(e) {
    if (e.button !== 0) return;
    const t = this.track(), a = this.asset(t);
    if (!a) return;
    const v = this.view(t, a), { x } = this.local(e), s = this.sOf(x, v);
    this.canvas.setPointerCapture(e.pointerId);
    const sel = this.ui.srcSel[t.id];
    let type = 'new';
    if (sel && Math.abs(x - this.xOf(sel.s0, v)) <= 6) type = 's0';
    else if (sel && Math.abs(x - this.xOf(sel.s1, v)) <= 6) type = 's1';
    this.drag = { type, x0: x, s0: s, moved: false, t };
  }
  onMove(e) {
    const { x } = this.local(e);
    this.hoverX = x;
    const d = this.drag, t = this.track(), a = this.asset(t);
    if (!a) return;
    const v = this.view(t, a);
    if (!d) {
      const sel = this.ui.srcSel[t.id];
      this.canvas.style.cursor = sel && (Math.abs(x - this.xOf(sel.s0, v)) <= 6 || Math.abs(x - this.xOf(sel.s1, v)) <= 6) ? 'ew-resize' : 'crosshair';
      this.draw();
      return;
    }
    if (d.type === 'new' && !d.moved && Math.abs(x - d.x0) < 4) return;
    d.moved = true;
    const s = clamp(this.snapS(this.sOf(x, v), t, e), 0, a.duration);
    let sel = this.ui.srcSel[t.id];
    if (d.type === 'new') {
      const s0 = clamp(this.snapS(d.s0, t, e), 0, a.duration);
      sel = { s0: Math.min(s0, s), s1: Math.max(s0, s) };
    } else if (d.type === 's0') sel = { s0: Math.min(s, sel.s1 - 0.05), s1: sel.s1 };
    else sel = { s0: sel.s0, s1: Math.max(s, sel.s0 + 0.05) };
    this.ui.srcSel[t.id] = sel;
    this.draw();
  }
  onUp(e) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const t = d.t, a = this.asset(t);
    if (!a) return;
    if (!d.moved) {
      const v = this.view(t, a), s = clamp(this.sOf(this.local(e).x, v), 0, a.duration);
      this.ui.srcCursor[t.id] = s;
      const sel = this.ui.srcSel[t.id];
      if (sel && (s < sel.s0 || s > sel.s1)) delete this.ui.srcSel[t.id];
      const pv = this.app.engine.preview;
      if (pv && !pv.loop && pv.trackId === t.id) this.app.engine.startPreview(t, s, a.duration, false);
    } else {
      const sel = this.ui.srcSel[t.id];
      if (sel && sel.s1 - sel.s0 < 0.05) delete this.ui.srcSel[t.id];
      else if (sel) this.ui.srcCursor[t.id] = sel.s0;
      const pv = this.app.engine.preview;
      if (pv && pv.loop && pv.trackId === t.id && sel) this.app.engine.startPreview(t, sel.s0, sel.s1, true);
    }
    this.draw();
  }
  onWheel(e) {
    const t = this.track(), a = this.asset(t);
    if (!a) return;
    e.preventDefault();
    const v = this.view(t, a), { x } = this.local(e);
    if (e.ctrlKey || e.metaKey || e.altKey) {
      const s = this.sOf(x, v);
      v.dur = clamp(v.dur * Math.exp(e.deltaY * 0.0015), 1, a.duration);
      v.start = s - (x / this.w) * v.dur;
    } else {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      v.start += (d / this.w) * v.dur;
    }
    this.draw();
  }

  // ---------------- acciones ----------------
  action(act) {
    const app = this.app, t = this.track(), a = this.asset(t);
    if (!t) return app.status('Selecciona una pista primero');
    const P = t.bpm ? 60 / t.bpm : null;
    const sel = this.ui.srcSel[t.id];
    switch (act) {
      case 'zoom-sel':
        if (a && sel) { const v = this.view(t, a); const pad = (sel.s1 - sel.s0) * 0.15; v.start = sel.s0 - pad; v.dur = sel.s1 - sel.s0 + 2 * pad; }
        else if (a) { const v = this.view(t, a); v.start = 0; v.dur = a.duration; }
        return this.draw();
      case 'bpm-x2': if (t.bpm) { t.bpm *= 2; app.commit(true); } return;
      case 'bpm-half': if (t.bpm) { t.bpm /= 2; app.commit(true); } return;
      case 'tap': {
        const now = performance.now();
        if (this.taps.length && now - this.taps[this.taps.length - 1] > 2000) this.taps = [];
        this.taps.push(now);
        if (this.taps.length > 12) this.taps.shift();
        if (this.taps.length >= 4) {
          const iv = (this.taps[this.taps.length - 1] - this.taps[0]) / (this.taps.length - 1);
          t.bpm = Math.round((60000 / iv) * 100) / 100;
          app.commit(true);
        } else app.status(`Tap: ${this.taps.length}/4…`);
        return;
      }
      case 'redetect': return app.reanalyze(t);
      case 'grid-prev': if (P) { t.beatOffset -= P; app.commit(true); } return;
      case 'grid-next': if (P) { t.beatOffset += P; app.commit(true); } return;
      case 'grid-m': t.beatOffset -= 0.01; return app.commit(true);
      case 'grid-p': t.beatOffset += 0.01; return app.commit(true);
      case 'grid-here': {
        const cur = this.ui.srcCursor[t.id];
        if (cur == null) return app.status('Haz clic en la onda para poner el cursor donde está el «1» de un compás');
        t.beatOffset = cur;
        return app.commit(true);
      }
      case 'preview': {
        const eng = app.engine;
        if (eng.preview) { eng.stopPreview(); return this.draw(); }
        if (!a) return;
        if (sel) eng.startPreview(t, sel.s0, sel.s1, true);
        else eng.startPreview(t, this.ui.srcCursor[t.id] || 0, a.duration, false);
        return this.draw();
      }
      case 'insert-cursor':
      case 'insert-end':
      case 'insert-full': {
        if (!a) return app.status('La canción todavía no está cargada');
        let s0, s1;
        if (act === 'insert-full') { s0 = 0; s1 = a.duration; }
        else if (sel) { s0 = sel.s0; s1 = sel.s1; }
        else return app.status('Primero selecciona un fragmento arrastrando sobre el espectrograma');
        const rate = trackRate(this.p, t);
        const c = { id: uid(), start: 0, offset: s0, length: (s1 - s0) / rate, fadeIn: 0, fadeOut: 0 };
        let start = act === 'insert-end' ? projectEnd(this.p) : app.engine.position();
        start = Math.max(0, app.timeline.snapClipStart(start, t, c, null));
        c.start = start;
        t.clips.push(c);
        app.selectClip(c.id, t.id);
        app.commit(true);
        app.status(`Clip insertado en ${fmtTime(start)}`);
        return;
      }
    }
  }
}
