import { dbToGain, filterFreqs, interpPoints, LANES, clamp } from './util.js';
import { trackRate, projectEnd } from './state.js';
import { stretchBuffer } from './analyzer.js';

// ---------------- Grafo ----------------
// Por pista (persistente):  input → EQ graves → EQ medios → EQ agudos → LP → HP → fader → pan → master
// Por cada pasada de reproducción (efímero): fuente → fades del clip → automatización (vol/EQ/filtro) → input de la pista
// Así los controles fijos responden en vivo y la automatización se suma encima de ellos.

function buildMaster(ctx, master) {
  const input = ctx.createGain(), out = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -1.5; comp.knee.value = 0; comp.ratio.value = 20; comp.attack.value = 0.002; comp.release.value = 0.15;
  const an = ctx.createAnalyser(); an.fftSize = 2048;
  out.connect(an); out.connect(ctx.destination);
  const m = { input, out, comp, an, limiter: null };
  setMasterParams(ctx, m, master, false);
  return m;
}

function setParam(ctx, param, v, smooth) {
  if (!Number.isFinite(v)) return;
  if (!smooth) { param.value = v; return; }
  if (Math.abs(param.value - v) < 1e-5) return;
  param.cancelScheduledValues(ctx.currentTime);
  param.setTargetAtTime(v, ctx.currentTime, 0.015);
}

function setMasterParams(ctx, m, master, smooth) {
  setParam(ctx, m.input.gain, dbToGain(master.gain), smooth);
  if (m.limiter !== !!master.limiter) {
    m.input.disconnect(); m.comp.disconnect();
    if (master.limiter) { m.input.connect(m.comp); m.comp.connect(m.out); } else m.input.connect(m.out);
    m.limiter = !!master.limiter;
  }
}

function makeEq(ctx) {
  const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 220;
  const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.7;
  const high = ctx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 4000;
  return { low, mid, high };
}

function makeDjFilter(ctx) {
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.9; lp.frequency.value = 20000;
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.Q.value = 0.9; hp.frequency.value = 10;
  return { lp, hp };
}

function buildChain(ctx, out) {
  const input = ctx.createGain();
  const { low, mid, high } = makeEq(ctx);
  const { lp, hp } = makeDjFilter(ctx);
  const fader = ctx.createGain(), pan = ctx.createStereoPanner();
  const an = ctx.createAnalyser(); an.fftSize = 1024;
  input.connect(low); low.connect(mid); mid.connect(high); high.connect(lp); lp.connect(hp); hp.connect(fader); fader.connect(pan);
  pan.connect(out); pan.connect(an);
  return { input, low, mid, high, lp, hp, fader, pan, an, all: [input, low, mid, high, lp, hp, fader, pan, an] };
}

export function effectiveGain(project, track) {
  const anySolo = project.tracks.some((t) => t.solo);
  if (anySolo && !track.solo) return 0;
  if (track.mute) return 0;
  return dbToGain(track.gain);
}

function applyStatic(ctx, ch, t, p, smooth) {
  setParam(ctx, ch.low.gain, t.eq.low, smooth);
  setParam(ctx, ch.mid.gain, t.eq.mid, smooth);
  setParam(ctx, ch.high.gain, t.eq.high, smooth);
  const f = filterFreqs(t.filter);
  setParam(ctx, ch.lp.frequency, f.lp, smooth);
  setParam(ctx, ch.hp.frequency, f.hp, smooth);
  setParam(ctx, ch.fader.gain, effectiveGain(p, t), smooth);
  setParam(ctx, ch.pan.pan, t.pan, smooth);
}

// Programa un carril como rampas lineales entre puntos (subdividido si el mapeo no es lineal).
function scheduleLane(param, pts, map, a, b, toCtx, subdiv, def) {
  const times = [a];
  for (const p of pts) if (p.t > a && p.t < b) times.push(p.t);
  times.push(b);
  const val = (t) => map(interpPoints(pts, t, def));
  param.cancelScheduledValues(0);
  param.value = val(a);
  param.setValueAtTime(val(a), toCtx(a));
  for (let i = 1; i < times.length; i++) {
    const t0 = times[i - 1], t1 = times[i];
    for (let k = 1; k <= subdiv; k++) {
      const t = t0 + (t1 - t0) * (k / subdiv);
      param.linearRampToValueAtTime(val(t), toCtx(t));
    }
  }
}

// Fades de potencia constante (seno) para que los crossfades no tengan bache de volumen.
export function fadeGain(c, t) {
  let fi = c.fadeIn || 0, fo = c.fadeOut || 0;
  if (fi + fo > c.length) { const k = c.length / (fi + fo); fi *= k; fo *= k; }
  const cs = c.start, ce = c.start + c.length;
  let v = 1;
  if (fi > 0 && t < cs + fi) v = Math.min(v, Math.sin((Math.PI / 2) * clamp((t - cs) / fi, 0, 1)));
  if (fo > 0 && t > ce - fo) v = Math.min(v, Math.sin((Math.PI / 2) * clamp((ce - t) / fo, 0, 1)));
  return v;
}

function scheduleFades(param, c, o0, o1, toCtx) {
  let fi = c.fadeIn || 0, fo = c.fadeOut || 0;
  if (fi + fo > c.length) { const k = c.length / (fi + fo); fi *= k; fo *= k; }
  const cs = c.start, ce = c.start + c.length;
  const ts = new Set([o0, o1]);
  const addRange = (x0, x1) => { for (let i = 0; i <= 24; i++) { const t = x0 + (x1 - x0) * (i / 24); if (t > o0 && t < o1) ts.add(t); } };
  if (fi > 0) addRange(cs, cs + fi);
  if (fo > 0) addRange(ce - fo, ce);
  const times = [...ts].sort((x, y) => x - y);
  param.value = fadeGain(c, o0);
  param.setValueAtTime(fadeGain(c, o0), toCtx(o0));
  for (let i = 1; i < times.length; i++) param.linearRampToValueAtTime(fadeGain(c, times[i]), toCtx(times[i]));
}

// ---------------- Motor ----------------
export class Engine {
  constructor(store) {
    this.store = store;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    this.buffers = new Map();     // fileId → AudioBuffer original
    this.stretched = new Map();   // `${fileId}@${rate}` → { buffer, promise }
    this.master = buildMaster(this.ctx, store.project.master);
    this.chains = new Map();      // trackId → cadena
    this.playing = false; this.pos = 0; this.playFrom = 0;
    this.iters = []; this.timer = null;
    this.preview = null;
    this.listeners = new Set();
    this._restartT = null;
  }
  get project() { return this.store.project; }
  on(fn) { this.listeners.add(fn); }
  emit(type) { for (const fn of this.listeners) fn(type); }

  sync() {
    const p = this.project, ids = new Set(p.tracks.map((t) => t.id));
    for (const [id, ch] of this.chains) {
      if (!ids.has(id)) { for (const n of ch.all) n.disconnect(); this.chains.delete(id); }
    }
    for (const t of p.tracks) {
      let ch = this.chains.get(t.id);
      if (!ch) { ch = buildChain(this.ctx, this.master.input); this.chains.set(t.id, ch); applyStatic(this.ctx, ch, t, p, false); }
      else applyStatic(this.ctx, ch, t, p, true);
    }
    setMasterParams(this.ctx, this.master, p.master, true);
  }

  endTime() { return projectEnd(this.project) || this.project.targetLength; }

  // ---- buffers / keylock ----
  stretchKey(fileId, rate) { return fileId + '@' + rate.toFixed(5); }
  isStretching(fileId, rate) { const e = this.stretched.get(this.stretchKey(fileId, rate)); return !!(e && !e.buffer); }
  getStretched(fileId, rate) {
    const key = this.stretchKey(fileId, rate);
    let e = this.stretched.get(key);
    if (e) return e.promise;
    const buf = this.buffers.get(fileId);
    if (!buf) return Promise.resolve(null);
    e = { buffer: null, promise: null };
    this.stretched.set(key, e);
    e.promise = stretchBuffer(buf, rate).then(({ channels }) => {
      const ab = new AudioBuffer({ numberOfChannels: channels.length, length: channels[0].length, sampleRate: buf.sampleRate });
      channels.forEach((c, i) => ab.copyToChannel(c, i));
      e.buffer = ab;
      for (const [k, v] of this.stretched) if (k !== key && k.startsWith(fileId + '@') && v.buffer) this.stretched.delete(k);
      this.emit('stretch');
      this.restart();
      return ab;
    }).catch((err) => { console.error(err); this.stretched.delete(key); this.emit('stretch'); return null; });
    this.emit('stretch');
    return e.promise;
  }
  playbackBuffer(track, rate) {
    const buf = this.buffers.get(track.fileId);
    if (!track.keylock || Math.abs(rate - 1) < 1e-4) return { buffer: buf, playRate: rate, posScale: 1 };
    const e = this.stretched.get(this.stretchKey(track.fileId, rate));
    if (e && e.buffer) return { buffer: e.buffer, playRate: 1, posScale: 1 / rate };
    if (!e) this.getStretched(track.fileId, rate);
    return { buffer: buf, playRate: rate, posScale: 1 };   // mientras se calcula: cambio de velocidad normal
  }
  async ensureStretched() {
    const p = this.project, jobs = [];
    for (const t of p.tracks) {
      const r = trackRate(p, t);
      if (t.keylock && t.clips.length && Math.abs(r - 1) >= 1e-4 && this.buffers.has(t.fileId)) jobs.push(this.getStretched(t.fileId, r));
    }
    await Promise.all(jobs);
  }

  // ---- programación de un tramo [a, b) de la mezcla en el instante T del contexto ----
  schedule(ctx, chains, master, a, b, T, metronome) {
    const p = this.project, nodes = [];
    const toCtx = (t) => T + (t - a);
    for (const track of p.tracks) {
      const ch = chains.get(track.id), buf = this.buffers.get(track.fileId);
      if (!ch || !buf) continue;
      const clips = track.clips.filter((c) => c.start < b && c.start + c.length > a);
      if (!clips.length) continue;
      const rate = trackRate(p, track);
      const pb = this.playbackBuffer(track, rate);
      const A = track.auto;

      const vol = ctx.createGain(); nodes.push(vol);
      if (A.volume.length) scheduleLane(vol.gain, A.volume, (v) => v, a, b, toCtx, 1, LANES.volume.def);
      let last = vol;
      for (const band of ['low', 'mid', 'high']) {
        if (!A[band].length) continue;
        const f = ctx.createBiquadFilter();
        f.type = ch[band].type; f.frequency.value = ch[band].frequency.value; f.Q.value = ch[band].Q.value;
        scheduleLane(f.gain, A[band], (v) => v, a, b, toCtx, 1, 0);
        last.connect(f); last = f; nodes.push(f);
      }
      if (A.filter.length) {
        const { lp, hp } = makeDjFilter(ctx);
        scheduleLane(lp.frequency, A.filter, (v) => filterFreqs(v).lp, a, b, toCtx, 16, 0);
        scheduleLane(hp.frequency, A.filter, (v) => filterFreqs(v).hp, a, b, toCtx, 16, 0);
        last.connect(lp); lp.connect(hp); last = hp; nodes.push(lp, hp);
      }
      last.connect(ch.input);

      for (const c of clips) {
        const o0 = Math.max(a, c.start), o1 = Math.min(b, c.start + c.length);
        if (o1 - o0 < 0.003) continue;
        const srcPos = c.offset + (o0 - c.start) * rate;
        if (srcPos >= buf.duration - 0.001 || srcPos < -0.001) continue;
        const src = ctx.createBufferSource();
        src.buffer = pb.buffer; src.playbackRate.value = pb.playRate;
        const g = ctx.createGain();
        scheduleFades(g.gain, c, o0, o1, toCtx);
        src.connect(g); g.connect(vol);
        src.start(toCtx(o0), Math.max(0, srcPos * pb.posScale));
        src.stop(toCtx(o1));
        nodes.push(src, g);
      }
    }
    if (metronome) {
      const beat = 60 / p.bpm;
      for (let k = Math.ceil(a / beat - 1e-6); k * beat < b; k++) {
        const when = toCtx(k * beat);
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = k % 4 === 0 ? 1760 : 1100;
        g.gain.setValueAtTime(0, when);
        g.gain.linearRampToValueAtTime(0.3, when + 0.002);
        g.gain.exponentialRampToValueAtTime(0.001, when + 0.06);
        o.connect(g); g.connect(master.out);
        o.start(when); o.stop(when + 0.08);
        nodes.push(o, g);
      }
    }
    return nodes;
  }

  // ---- transporte ----
  loopActive() { const L = this.project.loop; return L.enabled && L.end - L.start > 0.05; }
  segEnd(from) {
    const L = this.project.loop;
    if (this.loopActive() && from < L.end - 0.001) return L.end;
    return Math.max(from, this.endTime());
  }
  pushIter(a, b, T) {
    const nodes = b > a ? this.schedule(this.ctx, this.chains, this.master, a, b, T, this.project.metronome) : [];
    this.iters.push({ a, b, T, nodes });
  }
  killIter(it) {
    for (const n of it.nodes) { try { if (n.stop) n.stop(); } catch (e) { /* ya detenido */ } try { n.disconnect(); } catch (e) { /* */ } }
  }
  killIters() { for (const it of this.iters) this.killIter(it); this.iters = []; }

  play(from = this.pos, isRestart = false) {
    this.stopPreview(false);
    if (!this.loopActive() && from >= this.endTime() - 0.01) from = 0;
    from = Math.max(0, from);
    this.killIters();
    this.ctx.resume();
    this.sync();
    this.playing = true;
    this.pos = from;
    if (!isRestart) this.playFrom = from;
    this.pushIter(from, this.segEnd(from), this.ctx.currentTime + 0.06);
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 40);
    this.emit('state');
  }
  tick() {
    if (!this.playing || !this.iters.length) return;
    const now = this.ctx.currentTime, L = this.project.loop;
    const last = this.iters[this.iters.length - 1];
    const lastEnd = last.T + (last.b - last.a);
    const looping = this.loopActive() && Math.abs(last.b - L.end) < 1e-6;
    if (looping) {
      if (lastEnd - now < 0.5) this.pushIter(L.start, L.end, lastEnd);
    } else if (now >= lastEnd) {
      this.pause();
      this.pos = last.b;
      this.emit('state');
      return;
    }
    while (this.iters.length > 1 && this.iters[0].T + (this.iters[0].b - this.iters[0].a) < now - 0.3) this.killIter(this.iters.shift());
  }
  position(compensate = true) {
    if (!this.playing) return this.pos;
    const lat = compensate ? (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) : 0;
    const now = this.ctx.currentTime - lat;
    for (let i = this.iters.length - 1; i >= 0; i--) {
      const it = this.iters[i];
      if (now >= it.T) return Math.min(it.b, it.a + (now - it.T));
    }
    return this.iters.length ? this.iters[0].a : this.pos;
  }
  pause() {
    if (this.playing) this.pos = this.position(false);
    this.killIters();
    this.playing = false;
    clearInterval(this.timer);
    this.emit('state');
  }
  toggle() { this.playing ? this.pause() : this.play(); }
  stop() {
    const wasPlaying = this.playing;
    this.pause();
    this.pos = wasPlaying ? this.playFrom : (this.loopActive() && this.pos !== this.project.loop.start ? this.project.loop.start : 0);
    this.emit('state');
  }
  seek(t) {
    t = Math.max(0, t);
    if (this.playing) this.play(t);
    else { this.pos = t; this.playFrom = t; this.emit('state'); }
  }
  // Re-programa desde la posición actual (tras editar clips, automatización, tempo...).
  restart() {
    if (!this.playing) return;
    clearTimeout(this._restartT);
    this._restartT = setTimeout(() => { if (this.playing) this.play(this.position(false), true); }, 30);
  }

  // ---- escucha previa de la canción original (visor de fuente) ----
  startPreview(track, s0, s1, loop) {
    const buf = this.buffers.get(track.fileId);
    if (!buf) return;
    if (this.playing) this.pause();
    this.stopPreview(false);
    this.ctx.resume();
    s0 = clamp(s0, 0, buf.duration - 0.01);
    if (!(s1 > s0 + 0.05)) { s1 = buf.duration; loop = false; }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.master.input);
    if (loop) { src.loop = true; src.loopStart = s0; src.loopEnd = s1; }
    const t = this.ctx.currentTime + 0.03;
    src.start(t, s0);
    if (!loop) src.stop(t + (s1 - s0));
    src.onended = () => { if (this.preview && this.preview.src === src) { this.preview = null; this.emit('preview'); } };
    this.preview = { src, trackId: track.id, s0, s1, loop, t };
    this.emit('preview');
  }
  previewPos() {
    const p = this.preview;
    if (!p) return null;
    const el = this.ctx.currentTime - p.t;
    if (el < 0) return p.s0;
    return p.loop ? p.s0 + (el % (p.s1 - p.s0)) : Math.min(p.s1, p.s0 + el);
  }
  stopPreview(emit = true) {
    if (!this.preview) return;
    const { src } = this.preview;
    this.preview = null;
    try { src.stop(); } catch (e) { /* */ }
    src.disconnect();
    if (emit) this.emit('preview');
  }

  // ---- render offline (exportación) ----
  async render(a, b, onProgress) {
    await this.ensureStretched();
    const p = this.project, sr = this.ctx.sampleRate;
    const off = new OfflineAudioContext(2, Math.max(1, Math.ceil((b - a) * sr)), sr);
    const m = buildMaster(off, p.master);
    const chains = new Map();
    for (const t of p.tracks) { const ch = buildChain(off, m.input); applyStatic(off, ch, t, p, false); chains.set(t.id, ch); }
    this.schedule(off, chains, m, a, b, 0, false);
    if (onProgress) {
      const iv = setInterval(() => onProgress(Math.min(1, off.currentTime / (b - a))), 250);
      try { return await off.startRendering(); } finally { clearInterval(iv); }
    }
    return off.startRendering();
  }
}
