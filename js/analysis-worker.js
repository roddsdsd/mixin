'use strict';
// Worker de análisis: espectrograma, detección de BPM / fase de tiempos y time-stretch (WSOLA).
// Es un worker "clásico" (sin imports) para que también pueda probarse en Node.

function makeFFT(n) {
  const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  const bits = Math.log2(n) | 0;
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0, x = i;
    for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * cos[k] + im[l] * sin[k];
          const tim = im[l] * cos[k] - re[l] * sin[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  };
}
const fftCache = {};
function getFFT(n) { return fftCache[n] || (fftCache[n] = makeFFT(n)); }
function hann(n) { const w = new Float32Array(n); for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); return w; }

// ---------- Espectrograma (eje de frecuencia logarítmico) ----------
function spectrogram(mono, sr) {
  const N = 2048, half = N / 2, len = mono.length;
  let hop = Math.max(64, Math.round(sr / 50));            // ~50 columnas por segundo
  const MAXC = 30000;
  if (len / hop > MAXC) hop = Math.ceil(len / MAXC);
  const cols = Math.max(1, Math.ceil(len / hop));
  const rows = 200;
  const fft = getFFT(N), win = hann(N);
  const re = new Float32Array(N), im = new Float32Array(N), mag = new Float32Array(half + 1);
  const df = sr / N, fmin = 25, fmax = Math.min(18000, sr / 2 - df);
  const lo = new Float32Array(rows), hi = new Float32Array(rows);
  for (let r = 0; r < rows; r++) {
    lo[r] = fmin * Math.pow(fmax / fmin, r / rows) / df;
    hi[r] = fmin * Math.pow(fmax / fmin, (r + 1) / rows) / df;
  }
  const db = new Float32Array(cols * rows);
  let maxDb = -300;
  for (let c = 0; c < cols; c++) {
    const start = c * hop - half;
    for (let i = 0; i < N; i++) {
      const j = start + i;
      re[i] = j >= 0 && j < len ? mono[j] * win[i] : 0;
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k <= half; k++) mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    for (let r = 0; r < rows; r++) {
      const a = lo[r], b = hi[r];
      let v;
      if (b - a < 1) {
        const fc = (a + b) / 2, k = Math.floor(fc), f = fc - k;
        v = mag[k] * (1 - f) + mag[Math.min(half, k + 1)] * f;
      } else {
        v = 0;
        const k1 = Math.min(half, Math.ceil(b));
        for (let k = Math.floor(a); k <= k1; k++) if (mag[k] > v) v = mag[k];
      }
      const d = 20 * Math.log10(v + 1e-9);
      db[(rows - 1 - r) * cols + c] = d;
      if (d > maxDb) maxDb = d;
    }
  }
  const range = 80, floor = maxDb - range;
  const spec = new Uint8Array(cols * rows);
  for (let i = 0; i < spec.length; i++) {
    const v = (db[i] - floor) / range;
    spec[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255) | 0;
  }
  return { spec, cols, rows, colRate: sr / hop, fmin, fmax };
}

// ---------- Envolventes de onsets (spectral flux): completa y banda grave ----------
function onsetEnvelope(mono, sr) {
  const N = 1024, half = N / 2;
  const hop = Math.round(sr / 100);
  const fps = sr / hop;
  const frames = Math.floor((mono.length - N) / hop) + 1;
  if (frames < 10) return { env: new Float32Array(0), low: new Float32Array(0), fps, hop, half, wave: new Uint8Array(0) };
  const fft = getFFT(N), win = hann(N);
  const re = new Float32Array(N), im = new Float32Array(N);
  const binHz = sr / N;
  const kmax = Math.min(half, Math.round(6000 / binHz));
  const klow = Math.max(2, Math.round(180 / binHz));
  const prev = new Float32Array(kmax + 1);
  const rawF = new Float32Array(frames), rawL = new Float32Array(frames);
  // forma de onda de 3 bandas: graves (bombo) < 180 Hz, medios 180 Hz–3 kHz (melodía/voz), agudos > 3 kHz (hats)
  const kB1 = Math.max(1, Math.round(180 / binHz)), kB2 = Math.round(3000 / binHz);
  const bands = [new Float32Array(frames), new Float32Array(frames), new Float32Array(frames)];
  for (let f = 0; f < frames; f++) {
    const s = f * hop;
    for (let i = 0; i < N; i++) { re[i] = mono[s + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let bl = 0, bm = 0, bh = 0;
    for (let k = 1; k <= half; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      if (k <= kB1) bl += p; else if (k <= kB2) bm += p; else bh += p;
    }
    bands[0][f] = Math.sqrt(bl); bands[1][f] = Math.sqrt(bm); bands[2][f] = Math.sqrt(bh);
    let flux = 0, lowFlux = 0;
    for (let k = 1; k <= kmax; k++) {
      const m = Math.log1p(100 * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
      const d = m - prev[k];
      if (d > 0) { flux += d; if (k <= klow) lowFlux += d; }
      prev[k] = m;
    }
    rawF[f] = flux; rawL[f] = lowFlux;
  }
  const w = Math.max(1, Math.round(fps * 0.25));
  function detrend(raw) {
    const pre = new Float64Array(frames + 1);
    for (let i = 0; i < frames; i++) pre[i + 1] = pre[i] + raw[i];
    const out = new Float32Array(frames);
    let mean = 0;
    for (let i = 0; i < frames; i++) {
      const a = Math.max(0, i - w), b = Math.min(frames, i + w + 1);
      out[i] = Math.max(0, raw[i] - (pre[b] - pre[a]) / (b - a));
      mean += out[i];
    }
    mean = mean / frames || 1;
    for (let i = 0; i < frames; i++) out[i] /= mean;
    return out;
  }
  const full = detrend(rawF), low = detrend(rawL);
  const env = new Float32Array(frames);
  for (let i = 0; i < frames; i++) env[i] = full[i] + 2 * low[i];
  // normalizar cada banda por su percentil 99.5 y comprimir un poco para que se vea bien
  const wave = new Uint8Array(frames * 3);
  const weight = [1, 0.62, 0.45];
  for (let b = 0; b < 3; b++) {
    const sorted = Float32Array.from(bands[b]).sort();
    const ref = sorted[Math.floor(frames * 0.995)] || 1e-9;
    for (let i = 0; i < frames; i++) {
      const v = Math.min(1, Math.pow(bands[b][i] / ref, 0.8)) * weight[b];
      wave[i * 3 + b] = (v * 255) | 0;
    }
  }
  return { env, low, fps, hop, half, wave };
}

// ---------- Tempo + fase por búsqueda de peine ----------
function detectTempo(env, fps, lowEnv) {
  const L = env.length;
  if (L < fps * 4) return { bpm: 120, phase: 0, confidence: 0 };
  function score(bpm, phase) {
    const P = 60 * fps / bpm;
    let s = 0, n = 0;
    for (let t = phase; t < L - 1; t += P) { const i = t | 0, f = t - i; s += env[i] + (env[i + 1] - env[i]) * f; n++; }
    return n ? s / n : 0;
  }
  function bestPhase(bpm, from, to, step) {
    let best = { phase: from, s: -1 };
    for (let ph = from; ph < to; ph += step) {
      const p = ph < 0 ? ph + 60 * fps / bpm : ph;
      const s = score(bpm, p);
      if (s > best.s) best = { phase: p, s };
    }
    return best;
  }
  let best = { bpm: 120, phase: 0, s: -1 };
  for (let bpm = 70; bpm <= 180; bpm += 0.05) {
    const r = bestPhase(bpm, 0, 60 * fps / bpm, 1);
    if (r.s > best.s) best = { bpm, phase: r.phase, s: r.s };
  }
  // refinamiento fino
  const c = best;
  for (let bpm = c.bpm - 0.06; bpm <= c.bpm + 0.06; bpm += 0.002) {
    const r = bestPhase(bpm, c.phase - 1.5, c.phase + 1.5, 0.1);
    if (r.s > best.s) best = { bpm, phase: r.phase, s: r.s };
  }
  // preferir el doble si el tempo es muy lento y el doble puntúa casi igual
  if (best.bpm < 90) {
    const d = bestPhase(best.bpm * 2, 0, 60 * fps / (best.bpm * 2), 0.25);
    if (d.s >= best.s * 0.9) best = { bpm: best.bpm * 2, phase: d.phase, s: d.s };
  }
  // ajustar a entero si está muy cerca (la mayoría de la música electrónica usa BPM enteros)
  const ib = Math.round(best.bpm);
  if (Math.abs(ib - best.bpm) < 0.1) {
    const r = bestPhase(ib, 0, 60 * fps / ib, 0.1);
    if (r.s >= best.s * 0.97) best = { bpm: ib, phase: r.phase, s: r.s };
  }
  // fase: el bombo (banda grave) marca los tiempos fuertes; si no hay graves claros se mantiene la fase combinada
  if (lowEnv && lowEnv.length === L) {
    const P = 60 * fps / best.bpm;
    const scoreLow = (ph) => { let s = 0, n = 0; for (let t = ph; t < L - 1; t += P) { const i = t | 0, f = t - i; s += lowEnv[i] + (lowEnv[i + 1] - lowEnv[i]) * f; n++; } return n ? s / n : 0; };
    let bp = best.phase, bs = -1, sum = 0, cnt = 0;
    for (let ph = 0; ph < P; ph += 0.1) { const s = scoreLow(ph); sum += s; cnt++; if (s > bs) { bs = s; bp = ph; } }
    if (cnt && bs > 1.5 * (sum / cnt)) best.phase = bp;
  }
  let mean = 0; for (let i = 0; i < L; i++) mean += env[i]; mean /= L;
  return { bpm: Math.round(best.bpm * 1000) / 1000, phase: best.phase, confidence: mean > 0 ? best.s / mean : 0 };
}

// ---------- Time-stretch WSOLA (cambia tempo sin cambiar tono) ----------
// rate > 1 = más rápido (salida más corta). La muestra j de salida corresponde a j*rate de la entrada.
function wsola(channels, rate) {
  const W = 2048, Hs = W / 2, Ha = Hs * rate, tol = 512;
  const inLen = channels[0].length;
  const outLen = Math.max(1, Math.floor(inLen / rate));
  const nch = channels.length;
  const mono = new Float32Array(inLen);
  for (let c = 0; c < nch; c++) { const d = channels[c]; for (let i = 0; i < inLen; i++) mono[i] += d[i]; }
  const win = hann(W);
  const out = []; for (let c = 0; c < nch; c++) out.push(new Float32Array(outLen + W));
  const maxPos = inLen - W;
  if (maxPos <= 0) return channels.map(ch => new Float32Array(ch.subarray(0, outLen)));
  let prev = 0;
  for (let m = 0; m * Hs < outLen; m++) {
    const ideal = Math.round(m * Ha);
    let best = Math.min(ideal, maxPos);
    if (m > 0) {
      const nat = prev + Hs;
      if (nat + Hs <= inLen) {
        let bestC = -Infinity;
        for (let d = -tol; d <= tol; d += 4) {
          const cand = ideal + d;
          if (cand < 0 || cand > maxPos) continue;
          let s = 0;
          for (let i = 0; i < Hs; i += 8) s += mono[nat + i] * mono[cand + i];
          if (s > bestC) { bestC = s; best = cand; }
        }
        const center = best; bestC = -Infinity;
        for (let d = -3; d <= 3; d++) {
          const cand = center + d;
          if (cand < 0 || cand > maxPos) continue;
          let s = 0;
          for (let i = 0; i < Hs; i += 2) s += mono[nat + i] * mono[cand + i];
          if (s > bestC) { bestC = s; best = cand; }
        }
      }
    }
    best = Math.max(0, Math.min(maxPos, best));
    const o = m * Hs;
    for (let c = 0; c < nch; c++) {
      const src = channels[c], dst = out[c];
      for (let i = 0; i < W; i++) dst[o + i] += src[best + i] * win[i];
    }
    prev = best;
  }
  // la primera media ventana sólo recibe un solapamiento: compensar el fade-in de Hann
  for (let c = 0; c < nch; c++) for (let i = 0; i < Hs && i < outLen; i++) { const w = win[i]; if (w > 0.05) out[c][i] /= w; }
  return out.map(ch => ch.slice(0, outLen));
}

function analyze(mono, sr) {
  const sp = spectrogram(mono, sr);
  const on = onsetEnvelope(mono, sr);
  const tempo = detectTempo(on.env, on.fps, on.low);
  const beatOffset = (tempo.phase * on.hop + on.half) / sr;
  return { ...sp, bpm: tempo.bpm, beatOffset, confidence: tempo.confidence, wave: on.wave || new Uint8Array(0), waveRate: on.fps, waveOffset: on.half / sr };
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = (e) => {
    const m = e.data;
    try {
      if (m.type === 'analyze') {
        const r = analyze(m.mono, m.sampleRate);
        self.postMessage({ id: m.id, ok: true, result: r }, [r.spec.buffer, r.wave.buffer]);
      } else if (m.type === 'stretch') {
        const channels = wsola(m.channels, m.rate);
        self.postMessage({ id: m.id, ok: true, result: { channels } }, channels.map(c => c.buffer));
      } else throw new Error('tipo desconocido ' + m.type);
    } catch (err) {
      self.postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) });
    }
  };
}
