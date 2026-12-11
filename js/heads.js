import { $, fmtFilter, fmtDb, LANES } from './util.js';
import { trackRate } from './state.js';
import { ROW_H, LANE_H, layout } from './timeline.js';

const SLIDERS = [
  { k: 'gain', label: 'Vol', min: -48, max: 6, step: 0.5, def: 0, get: (t) => t.gain, set: (t, v) => (t.gain = v), fmt: (v) => (v <= -48 ? '-∞' : fmtDb(v)) },
  { k: 'pan', label: 'Pan', min: -1, max: 1, step: 0.02, def: 0, get: (t) => t.pan, set: (t, v) => (t.pan = v), fmt: (v) => (Math.abs(v) < 0.01 ? 'C' : (v < 0 ? 'I ' : 'D ') + Math.round(Math.abs(v) * 100)) },
  { k: 'filter', label: 'Filtro', min: -1, max: 1, step: 0.01, def: 0, get: (t) => t.filter, set: (t, v) => (t.filter = v), fmt: fmtFilter },
  { k: 'low', label: 'Graves', min: -24, max: 12, step: 0.5, def: 0, get: (t) => t.eq.low, set: (t, v) => (t.eq.low = v), fmt: fmtDb },
  { k: 'mid', label: 'Medios', min: -24, max: 12, step: 0.5, def: 0, get: (t) => t.eq.mid, set: (t, v) => (t.eq.mid = v), fmt: fmtDb },
  { k: 'high', label: 'Agudos', min: -24, max: 12, step: 0.5, def: 0, get: (t) => t.eq.high, set: (t, v) => (t.eq.high = v), fmt: fmtDb },
];
const TIPS = {
  gain: 'Volumen de la pista (doble clic: 0 dB)',
  pan: 'Panorama (doble clic: centro)',
  filter: 'Filtro DJ: izquierda = pasa-bajos, derecha = pasa-altos (doble clic: abierto)',
  low: 'Graves, estante en 220 Hz (doble clic: 0)',
  mid: 'Medios, campana en 1 kHz (doble clic: 0)',
  high: 'Agudos, estante en 4 kHz (doble clic: 0)',
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function tempoInfo(app, t) {
  const p = app.store.project, rate = trackRate(p, t);
  const bpm = t.bpm ? t.bpm.toFixed(2) : '?';
  let s = `${bpm} BPM`;
  if (Math.abs(rate - 1) > 1e-4) s += ` → ${(rate * 100).toFixed(1)}%`;
  if (t.keylock && Math.abs(rate - 1) > 1e-4 && app.engine.isStretching(t.fileId, rate)) s += ' ⏳';
  return s;
}

export function renderHeads(app) {
  const box = $('#tl-heads'), p = app.store.project, ui = app.ui;
  box.innerHTML = '';
  app.meters = new Map();
  for (const r of layout(p).rows) {
    const t = r.track;
    const el = document.createElement('div');
    el.className = 'th' + (t.id === ui.selTrack ? ' sel' : '');
    el.style.height = ROW_H + 'px';
    el.style.setProperty('--c', t.color);
    const missing = !app.engine.buffers.has(t.fileId) && app.assets.get(t.fileId)?.status === 'missing';
    el.innerHTML = `
      <div class="th-row1">
        <span class="grip" title="Arrastra para cambiar el orden (o Alt+↑/↓)">⠿</span>
        <input class="th-name" value="${esc(t.name)}" title="${esc(t.fileName || '')}">
        <button class="tb m ${t.mute ? 'on' : ''}" title="Silenciar">M</button>
        <button class="tb s ${t.solo ? 'on' : ''}" title="Solo">S</button>
        <button class="tb a ${t.autoShown ? 'on' : ''}" title="Mostrar automatización">A</button>
        <button class="tb x" title="Eliminar pista">✕</button>
      </div>
      <div class="th-grid">
        ${SLIDERS.map((s) => `<label class="sl" title="${TIPS[s.k]}"><span class="sl-top"><b>${s.label}</b><i data-v="${s.k}">${s.fmt(s.get(t))}</i></span>
          <input type="range" data-k="${s.k}" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.get(t)}"></label>`).join('')}
      </div>
      <div class="th-row3">
        <select data-k="tempoMode" title="Cómo se ajusta el tempo de esta pista">
          <option value="sync" ${t.tempoMode === 'sync' ? 'selected' : ''}>Sync BPM</option>
          <option value="off" ${t.tempoMode === 'off' ? 'selected' : ''}>Original</option>
          <option value="manual" ${t.tempoMode === 'manual' ? 'selected' : ''}>Manual %</option>
        </select>
        ${t.tempoMode === 'manual' ? `<input type="number" class="pct" data-k="pct" step="0.1" min="50" max="200" value="${(t.manualRate * 100).toFixed(1)}">` : ''}
        <label class="kl" title="Keylock: cambia el tempo sin cambiar el tono (time-stretch)"><input type="checkbox" data-k="keylock" ${t.keylock ? 'checked' : ''}>Tono fijo</label>
        <span class="th-bpm">${missing ? '<span class="warn">falta el archivo</span>' : tempoInfo(app, t)}</span>
      </div>
      <canvas class="th-meter" width="6" height="${ROW_H - 10}"></canvas>`;
    box.appendChild(el);
    app.meters.set(t.id, el.querySelector('.th-meter'));
    wireHead(app, el, t);

    if (r.laneY != null) {
      const lh = document.createElement('div');
      lh.className = 'lh';
      lh.style.height = LANE_H + 'px';
      lh.style.setProperty('--c', t.color);
      lh.innerHTML = `
        <div class="lh-row">Automatización
          <select class="lane-sel">${Object.entries(LANES).map(([k, d]) => `<option value="${k}" ${k === t.autoLane ? 'selected' : ''}>${d.label}${t.auto[k].length ? ' (' + t.auto[k].length + ')' : ''}</option>`).join('')}</select>
          <button class="lane-clear" title="Borrar todos los puntos de este carril">Borrar</button>
        </div>
        <div class="hint">Clic: añadir · arrastrar: mover · doble clic / clic der.: borrar · Shift: sin ajuste. Se suma a los controles de arriba.</div>`;
      lh.querySelector('.lane-sel').addEventListener('change', (e) => { t.autoLane = e.target.value; app.commit(false); });
      lh.querySelector('.lane-clear').addEventListener('click', () => { t.auto[t.autoLane] = []; app.commit(true); });
      box.appendChild(lh);
    }
  }
}

// Reordenar canales arrastrando el asa ⠿
function startReorder(app, e, t) {
  e.preventDefault();
  const box = $('#tl-heads'), p = app.store.project;
  const from = p.tracks.indexOf(t);
  const rows = layout(p).rows;
  const line = document.createElement('div');
  line.className = 'reorder-line';
  box.appendChild(line);
  const ghost = e.target.closest('.th');
  ghost.classList.add('dragging');
  let to = from;
  const move = (ev) => {
    const y = ev.clientY - box.getBoundingClientRect().top;
    to = rows.length;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], h = r.laneY != null ? r.h + (r.laneY - r.y - r.h) + 80 : r.h;
      if (y < r.y + h / 2) { to = i; break; }
    }
    line.style.top = (to < rows.length ? rows[to].y : layout(p).height) - 1 + 'px';
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    line.remove();
    ghost.classList.remove('dragging');
    let dest = to > from ? to - 1 : to;
    if (dest !== from) {
      p.tracks.splice(from, 1);
      p.tracks.splice(dest, 0, t);
      app.commit(false);
    }
  };
  move(e);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

export function moveTrack(app, t, dir) {
  const p = app.store.project, i = p.tracks.indexOf(t), j = i + dir;
  if (i < 0 || j < 0 || j >= p.tracks.length) return;
  p.tracks.splice(i, 1);
  p.tracks.splice(j, 0, t);
  app.commit(false);
}

function wireHead(app, el, t) {
  el.querySelector('.grip').addEventListener('pointerdown', (e) => startReorder(app, e, t));
  el.addEventListener('pointerdown', (e) => {
    if (app.ui.selTrack !== t.id && !e.target.closest('button.x')) {
      app.ui.selTrack = t.id;
      for (const h of document.querySelectorAll('.th')) h.classList.toggle('sel', h === el);
      app.redraw();
    }
  });
  el.querySelector('.th-name').addEventListener('change', (e) => { t.name = e.target.value.trim() || t.name; app.commit(false); });
  el.querySelector('.m').addEventListener('click', () => { t.mute = !t.mute; app.commit(false); });
  el.querySelector('.s').addEventListener('click', (e) => {
    if (e.ctrlKey) for (const o of app.store.project.tracks) o.solo = false;
    t.solo = !t.solo;
    app.commit(false);
  });
  el.querySelector('.a').addEventListener('click', () => { t.autoShown = !t.autoShown; app.commit(false); });
  el.querySelector('.x').addEventListener('click', () => {
    if (!confirm(`¿Eliminar la pista «${t.name}» y sus clips? (se puede deshacer con Ctrl+Z)`)) return;
    const p = app.store.project;
    p.tracks = p.tracks.filter((o) => o.id !== t.id);
    if (app.ui.selTrack === t.id) app.ui.selTrack = p.tracks[0]?.id || null;
    app.commit(true);
  });
  for (const s of SLIDERS) {
    const inp = el.querySelector(`input[data-k="${s.k}"]`), out = el.querySelector(`i[data-v="${s.k}"]`);
    inp.addEventListener('input', () => { s.set(t, +inp.value); out.textContent = s.fmt(+inp.value); app.engine.sync(); });
    inp.addEventListener('change', () => app.commit(false));
    inp.addEventListener('dblclick', () => { s.set(t, s.def); inp.value = s.def; out.textContent = s.fmt(s.def); app.engine.sync(); app.commit(false); });
  }
  el.querySelector('select[data-k="tempoMode"]').addEventListener('change', (e) => {
    t.tempoMode = e.target.value;
    if (t.tempoMode === 'sync' && !t.bpm) app.status('Esta pista aún no tiene BPM: detéctalo o escríbelo en el visor de arriba');
    app.commit(true);
  });
  const pct = el.querySelector('input[data-k="pct"]');
  if (pct) pct.addEventListener('change', () => { const v = +pct.value; if (v >= 25 && v <= 400) t.manualRate = v / 100; app.commit(true); });
  el.querySelector('input[data-k="keylock"]').addEventListener('change', (e) => { t.keylock = e.target.checked; app.commit(true); });
}

// Medidores de nivel por pista (pico, con caída suave)
const peaks = new Map();
const tmp = new Float32Array(1024);
export function drawMeters(app) {
  if (!app.meters) return;
  for (const [id, cv] of app.meters) {
    const ch = app.engine.chains.get(id);
    if (!ch) continue;
    ch.an.getFloatTimeDomainData(tmp);
    let pk = 0;
    for (let i = 0; i < tmp.length; i++) { const a = Math.abs(tmp[i]); if (a > pk) pk = a; }
    const prev = peaks.get(id) || 0;
    const v = Math.max(pk, prev * 0.9);
    peaks.set(id, v);
    drawMeter(cv, v);
  }
}
export function drawMeter(cv, v, horizontal = false) {
  const g = cv.getContext('2d'), W = cv.width, H = cv.height;
  g.fillStyle = '#0a0b0e'; g.fillRect(0, 0, W, H);
  const db = v > 0 ? 20 * Math.log10(v) : -100;
  const f = Math.max(0, Math.min(1, (db + 48) / 48));
  g.fillStyle = db > -0.5 ? '#ff4d4d' : db > -6 ? '#ffd43b' : '#51cf66';
  if (horizontal) g.fillRect(0, 0, W * f, H);
  else g.fillRect(0, H * (1 - f), W, H * f);
}
