export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const mod = (a, n) => ((a % n) + n) % n;
export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
export const dbToGain = (db) => (db <= -48 ? 0 : Math.pow(10, db / 20));

export function fmtTime(t, dec = 2) {
  const neg = t < 0; t = Math.abs(t);
  let m = Math.floor(t / 60), s = t - m * 60;
  if (+s.toFixed(dec) >= 60) { m += 1; s = 0; }
  return (neg ? '-' : '') + m + ':' + s.toFixed(dec).padStart(dec ? 3 + dec : 2, '0');
}

export function parseTime(str) {
  str = String(str).trim().replace(',', '.');
  if (!str) return NaN;
  if (str.includes(':')) { const [m, s] = str.split(':'); return (+m) * 60 + (+s); }
  return +str;
}

export function interpPoints(pts, t, def) {
  if (!pts || !pts.length) return def;
  if (t <= pts[0].t) return pts[0].v;
  const last = pts[pts.length - 1];
  if (t >= last.t) return last.v;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid].t <= t) lo = mid; else hi = mid; }
  const a = pts[lo], b = pts[hi];
  return a.v + (b.v - a.v) * ((t - a.t) / (b.t - a.t || 1));
}

// Filtro tipo DJ: valor -1..0 = pasa-bajos, 0..1 = pasa-altos.
export function filterFreqs(v) {
  return { lp: v < 0 ? 20000 * Math.pow(10, 3 * v) : 20000, hp: v > 0 ? 20 * Math.pow(10, 3 * v) : 10 };
}
export const fmtHz = (f) => (f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 0 : 1) + 'k' : Math.round(f) + '');
export function fmtFilter(v) {
  if (Math.abs(v) < 0.01) return 'abierto';
  const f = filterFreqs(v);
  return v < 0 ? 'LP ' + fmtHz(f.lp) : 'HP ' + fmtHz(f.hp);
}
export const fmtDb = (v) => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB';

export const LANES = {
  volume: { label: 'Volumen', min: 0, max: 1.5, def: 1, fmt: (v) => (v <= 0.001 ? '-∞ dB' : fmtDb(20 * Math.log10(v))) },
  low: { label: 'Graves', min: -24, max: 12, def: 0, fmt: fmtDb },
  mid: { label: 'Medios', min: -24, max: 12, def: 0, fmt: fmtDb },
  high: { label: 'Agudos', min: -24, max: 12, def: 0, fmt: fmtDb },
  filter: { label: 'Filtro', min: -1, max: 1, def: 0, fmt: fmtFilter },
};

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// Ajuste a rejilla, en tiempos (beats)
export const SNAP_BEATS = { off: 0, quarter: 0.25, half: 0.5, beat: 1, bar: 4, b8: 8, b16: 16, b32: 32 };

// Líneas por periodo: cada 32, 16, 8, 4 tiempos y cada tiempo
export const BEAT_LEVELS = [
  { n: 32, rgb: '255,80,80', a: 0.95, w: 2 },
  { n: 16, rgb: '255,212,59', a: 0.85, w: 2 },
  { n: 8, rgb: '77,171,247', a: 0.8, w: 1 },
  { n: 4, rgb: '255,255,255', a: 0.4, w: 1 },
  { n: 1, rgb: '255,255,255', a: 0.13, w: 1 },
];
export function beatLevel(k) {
  for (const L of BEAT_LEVELS) if (mod(k, L.n) === 0) return L;
  return BEAT_LEVELS[BEAT_LEVELS.length - 1];
}
// Dibuja las líneas de los tiempos k0..k1 (k = índice de tiempo; k=0 es un «1» de compás).
export function drawBeatLines(g, k0, k1, xOfK, y, h, ppb, alphaMul = 1, labelY = null) {
  let minN = 0;
  for (const n of [1, 4, 8, 16, 32]) if (n * ppb >= 6) { minN = n; break; }
  if (!minN) return;
  const ks = Math.ceil(k0 / minN) * minN;
  if ((k1 - ks) / minN > 6000) return;
  for (let k = ks; k <= k1; k += minN) {
    const L = beatLevel(k);
    g.fillStyle = `rgba(${L.rgb},${L.a * alphaMul})`;
    g.fillRect(Math.round(xOfK(k)) - (L.w > 1 ? 1 : 0), y, L.w, h);
  }
  if (labelY == null) return;
  let ln = 0;
  for (const n of [4, 8, 16, 32, 64, 128, 256]) if (n * ppb >= 34) { ln = n; break; }
  if (!ln) return;
  g.font = '10px system-ui';
  for (let k = Math.max(0, Math.ceil(k0 / ln) * ln); k <= k1; k += ln) {
    const L = beatLevel(k), x = Math.round(xOfK(k)), txt = 'c' + (k / 4 + 1);
    const tw = g.measureText(txt).width;
    g.fillStyle = 'rgba(0,0,0,0.65)'; g.fillRect(x + 2, labelY - 10, tw + 5, 12);
    g.fillStyle = L.n >= 8 ? `rgb(${L.rgb})` : '#ddd'; g.fillText(txt, x + 4, labelY);
  }
}

// Forma de onda de 3 bandas: naranja = graves (bombo), azul = medios (melodía), blanco = agudos (hats).
export const WAVE_COLORS = ['#ff8a1f', '#2f7dff', '#f4f4f4'];
// Dibuja la parte [s0, s1] (segundos de la canción) en el rectángulo x0..x0+wPx, y..y+h.
export function drawWave(g, W, s0, s1, x0, wPx, y, h, clipX0 = -Infinity, clipX1 = Infinity) {
  if (!W || !W.frames || s1 <= s0 || wPx <= 0) return;
  const yc = y + h / 2, amp = h / 2 - 1, d = W.data, n = W.frames;
  const xa = Math.max(Math.floor(x0), Math.floor(clipX0)), xb = Math.min(Math.ceil(x0 + wPx), Math.ceil(clipX1));
  const fpp = ((s1 - s0) * W.rate) / wPx;           // frames por píxel
  for (let b = 0; b < 3; b++) {
    g.fillStyle = WAVE_COLORS[b];
    g.globalAlpha = b === 2 ? 0.9 : 1;
    g.beginPath();
    for (let x = xa; x < xb; x++) {
      const sa = s0 + ((x - x0) / wPx) * (s1 - s0);
      let fa = (sa - W.offset) * W.rate, v = 0;
      if (fpp <= 1) {
        const i = Math.floor(fa), f = fa - i;
        if (i < 0 || i >= n - 1) continue;
        v = d[i * 3 + b] * (1 - f) + d[(i + 1) * 3 + b] * f;
      } else {
        let i0 = Math.max(0, Math.floor(fa)), i1 = Math.min(n, Math.floor(fa + fpp) + 1);
        for (let i = i0; i < i1; i++) { const q = d[i * 3 + b]; if (q > v) v = q; }
      }
      const hh = (v / 255) * amp;
      if (hh >= 0.5) g.rect(x, yc - hh, 1, hh * 2);
    }
    g.fill();
  }
  g.globalAlpha = 1;
}
