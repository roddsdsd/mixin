import { $, $$, clamp, uid, fmtTime, parseTime, debounce, download, fmtDb, SNAP_BEATS } from './util.js';
import { Store, newProject, newTrack, normalizeProject, projectEnd, findClip, trackRate, clampFades } from './state.js';
import { Engine } from './engine.js';
import { Timeline, HEAD_W } from './timeline.js';
import { SourceView } from './sourceview.js';
import { renderHeads, drawMeters, drawMeter, tempoInfo, moveTrack } from './heads.js';
import { analyzeBuffer } from './analyzer.js';
import { encodeWav } from './wav.js';
import * as db from './storage.js';

const ANALYSIS_V = 4;
const store = new Store();
const engine = new Engine(store);
const ui = { view: localStorage.getItem('mezcla-view') || 'wave', pps: 6, scrollX: 0, selTrack: null, selClip: null, snap: 'bar', tool: 'select', follow: true, srcSel: {}, srcView: {}, srcCursor: {} };
const assets = new Map();       // fileId → { name, status, duration, spec, confidence }
const assetJobs = new Map();    // fileId → Promise

const app = { store, engine, ui, assets, meters: null };
window.mezcla = app;            // para depurar desde la consola

// ---------------- estado / mensajes ----------------
let statusT;
app.status = (msg, ms = 4000) => {
  const el = $('#status');
  el.textContent = msg;
  clearTimeout(statusT);
  if (ms) statusT = setTimeout(() => { el.textContent = ''; }, ms);
};

app.commit = (restart) => {
  const changed = store.commit();
  if (!changed) app.renderAll();
  if (restart) engine.restart();
};

app.redraw = () => { timeline.draw(); source.draw(); updateClipbar(); };

app.renderAll = () => {
  const p = store.project;
  if (ui.selTrack && !p.tracks.some((t) => t.id === ui.selTrack)) ui.selTrack = p.tracks[0]?.id || null;
  if (!ui.selTrack && p.tracks.length) ui.selTrack = p.tracks[0].id;
  if (ui.selClip && !findClip(p, ui.selClip)) ui.selClip = null;
  engine.sync();
  renderHeads(app);
  timeline.resize();
  source.draw();
  app.updateTransport();
  updateClipbar();
};

app.selectTrack = (id) => {
  if (ui.selTrack === id) return;
  ui.selTrack = id;
  renderHeads(app);
  timeline.draw();
  source.draw();
};
app.selectClip = (clipId, trackId) => {
  ui.selClip = clipId;
  if (trackId && trackId !== ui.selTrack) app.selectTrack(trackId);
  updateClipbar();
};
app.seek = (t) => { engine.seek(t); updatePlayhead(); };
app.gridSize = () => {
  return (60 / store.project.bpm) * (SNAP_BEATS[ui.snap] || 0);
};

// ---------------- zoom / scroll ----------------
const ZMIN = 0.5, ZMAX = 600;
app.setZoom = (pps, anchorT, anchorX) => {
  ui.pps = clamp(pps, ZMIN, ZMAX);
  if (anchorT != null) ui.scrollX = anchorT * ui.pps - anchorX;
  $('#zoom').value = Math.round((Math.log(ui.pps / ZMIN) / Math.log(ZMAX / ZMIN)) * 1000);
  app.scrollTo(ui.scrollX);
};
app.scrollTo = (sx) => {
  const max = Math.max(0, timeline.contentDur() * ui.pps - timeline.w);
  ui.scrollX = clamp(sx, 0, max);
  app.updateScrollbar();
  timeline.draw();
  updatePlayhead();
};
app.updateScrollbar = () => {
  const hs = $('#hscroll');
  const max = Math.max(0, timeline.contentDur() * ui.pps - timeline.w);
  hs.max = Math.round(max);
  hs.value = Math.round(ui.scrollX);
  hs.disabled = max <= 0;
};

// ---------------- carga de audio ----------------
function buildLut() {
  const stops = [[0, 0, 0, 4], [0.2, 40, 11, 84], [0.4, 101, 21, 110], [0.6, 159, 42, 99], [0.75, 212, 72, 66], [0.88, 245, 125, 21], [1, 252, 255, 164]];
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const v = Math.pow(i / 255, 1.25);
    let k = 0;
    while (k < stops.length - 2 && v > stops[k + 1][0]) k++;
    const a = stops[k], b = stops[k + 1], f = clamp((v - a[0]) / (b[0] - a[0]), 0, 1);
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = a[c + 1] + (b[c + 1] - a[c + 1]) * f;
  }
  return lut;
}
const LUT = buildLut();
function specCanvas(an) {
  const c = document.createElement('canvas');
  c.width = an.cols; c.height = an.rows;
  const g = c.getContext('2d'), img = g.createImageData(an.cols, an.rows), d = img.data, s = an.spec;
  for (let i = 0, j = 0; i < s.length; i++, j += 4) {
    const v = s[i] * 3;
    d[j] = LUT[v]; d[j + 1] = LUT[v + 1]; d[j + 2] = LUT[v + 2]; d[j + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return { canvas: c, cols: an.cols, rows: an.rows, colRate: an.colRate, fmin: an.fmin, fmax: an.fmax };
}

let busy = 0;
function setBusy(delta, msg) {
  busy += delta;
  $('#busy').hidden = busy <= 0;
  if (msg) $('#busy').textContent = msg;
}

function ensureAsset(fileId) {
  if (assetJobs.has(fileId)) return assetJobs.get(fileId);
  const job = (async () => {
    const a = assets.get(fileId) || { status: 'loading' };
    assets.set(fileId, a);
    const rec = await db.get('files', fileId);
    if (!rec) { a.status = 'missing'; assetJobs.delete(fileId); return a; }
    a.name = rec.name;
    setBusy(1, `Decodificando ${rec.name}…`);
    try {
      const buffer = await engine.ctx.decodeAudioData(rec.data.slice(0));
      engine.buffers.set(fileId, buffer);
      a.duration = buffer.duration;
      fillTracks(fileId, buffer.duration);
      a.status = 'analyzing';
      app.renderAll();
      let an = await db.get('analysis', fileId);
      if (!an || an.v !== ANALYSIS_V) {
        setBusy(0, `Analizando ${rec.name} (espectrograma y BPM)…`);
        an = await analyzeBuffer(buffer);
        an.v = ANALYSIS_V;
        await db.put('analysis', fileId, an);
      }
      applyAnalysis(fileId, an);
    } catch (err) {
      console.error(err);
      a.status = 'error';
      app.status(`No se pudo leer ${rec.name}: ${err.message}`, 8000);
    } finally { setBusy(-1); }
    return a;
  })();
  assetJobs.set(fileId, job);
  return job;
}

// Una pista recién cargada muestra la canción completa (a su velocidad original), lista para cortarla.
function fillTracks(fileId, duration) {
  let changed = false;
  for (const t of store.project.tracks) {
    if (t.fileId !== fileId || t.clips.length || t.autoFilled) continue;
    t.autoFilled = true;
    t.tempoMode = 'off';
    t.clips.push({ id: uid(), start: 0, offset: 0, length: duration, fadeIn: 0, fadeOut: 0 });
    changed = true;
  }
  if (changed) store.commit();
}

function applyAnalysis(fileId, an) {
  const a = assets.get(fileId);
  a.spec = specCanvas(an);
  a.wave = an.wave && an.wave.length ? { data: an.wave, rate: an.waveRate, offset: an.waveOffset, frames: an.wave.length / 3 } : null;
  a.bpm = an.bpm; a.beatOffset = an.beatOffset; a.confidence = an.confidence;
  a.status = 'ready';
  const p = store.project;
  let changed = false;
  for (const t of p.tracks) {
    if (t.fileId === fileId && !t.bpm) {
      t.bpm = an.bpm; t.beatOffset = an.beatOffset; changed = true;
      if (!p.bpmLocked && p.tracks.filter((o) => o.bpm).length === 1) p.bpm = Math.round(an.bpm * 100) / 100;
    }
  }
  if (changed) { store.commit(); engine.restart(); }
  app.renderAll();
}

app.reanalyze = async (t) => {
  const buffer = engine.buffers.get(t.fileId);
  if (!buffer) return;
  setBusy(1, `Re-analizando ${t.name}…`);
  try {
    const an = await analyzeBuffer(buffer);
    an.v = ANALYSIS_V;
    await db.put('analysis', t.fileId, an);
    applyAnalysis(t.fileId, an);
    t.bpm = an.bpm; t.beatOffset = an.beatOffset;
    app.commit(true);
    app.status(`BPM detectado: ${an.bpm}`);
  } finally { setBusy(-1); }
};

async function addFiles(files) {
  files = [...files].filter((f) => /audio|mpeg|mp3|wav|ogg|flac|m4a|aac/i.test(f.type + f.name));
  if (!files.length) return;
  const p = store.project;
  for (const f of files) {
    // si hay una pista a la que le falta justo este archivo, se re-vincula
    const orphan = p.tracks.find((t) => t.fileName === f.name && !engine.buffers.has(t.fileId));
    const fileId = orphan ? orphan.fileId : uid();
    const data = await f.arrayBuffer();
    await db.put('files', fileId, { name: f.name, type: f.type, data });
    assets.delete(fileId); assetJobs.delete(fileId);
    if (!orphan) {
      const t = newTrack(fileId, f.name, p.tracks.length);
      p.tracks.push(t);
      ui.selTrack = t.id;
      store.commit();
    }
    ensureAsset(fileId);
  }
  if (p.tracks.length > 12) app.status('Muchas pistas: el navegador puede ir justo de memoria', 6000);
}

// ---------------- persistencia ----------------
const saveSoon = debounce(() => { db.put('kv', 'project', store.project).catch((e) => console.error(e)); }, 400);
store.on((type) => {
  app.renderAll();
  saveSoon();
  if (type === 'replace') {
    engine.restart();
    for (const t of store.project.tracks) ensureAsset(t.fileId);
  }
});
engine.on((type) => {
  if (type === 'state') { updateTransportButtons(); updatePlayhead(); }
  if (type === 'preview') source.draw();
  if (type === 'stretch') refreshTempoLabels();
});
function refreshTempoLabels() {
  const heads = $$('#tl-heads .th');
  const tracks = store.project.tracks;
  heads.forEach((h, i) => { const s = h.querySelector('.th-bpm'); if (s && tracks[i] && !s.querySelector('.warn')) s.textContent = tempoInfo(app, tracks[i]); });
}

async function boot() {
  try {
    const saved = await db.get('kv', 'project');
    if (saved) store.replace(saved);
    // limpiar archivos que ya no usa ningún proyecto
    const used = new Set(store.project.tracks.map((t) => t.fileId));
    for (const k of await db.keys('files')) if (!used.has(k)) { db.del('files', k); db.del('analysis', k); }
  } catch (e) { console.error(e); app.status('No se pudo abrir el almacenamiento local: ' + e.message, 8000); }
  app.renderAll();
  app.setZoom(ui.pps);
}

// ---------------- transporte ----------------
app.updateTransport = () => {
  const p = store.project;
  if (document.activeElement !== $('#master-bpm')) $('#master-bpm').value = p.bpm;
  if (document.activeElement !== $('#target-len')) $('#target-len').value = fmtTime(p.targetLength, 0);
  if (document.activeElement !== $('#proj-name')) $('#proj-name').value = p.name;
  $('#btn-loop').classList.toggle('on', p.loop.enabled);
  $('#btn-metro').classList.toggle('on', p.metronome);
  $('#btn-limiter').classList.toggle('on', p.master.limiter);
  $('#btn-follow').classList.toggle('on', ui.follow);
  $('#master-gain').value = p.master.gain;
  $('#master-gain-val').textContent = fmtDb(p.master.gain);
  const end = projectEnd(p), diff = end - p.targetLength;
  $('#mix-len').innerHTML = `Mezcla: <b>${fmtTime(end, 1)}</b> <span class="${Math.abs(diff) < 1 ? 'ok' : diff > 0 ? 'over' : 'under'}">(${diff >= 0 ? '+' : '−'}${fmtTime(Math.abs(diff), 1)})</span>`;
  $('#loop-info').textContent = `${fmtTime(p.loop.start)} – ${fmtTime(p.loop.end)} (${((p.loop.end - p.loop.start) / (240 / p.bpm)).toFixed(2).replace(/\.00$/, '')} comp.)`;
  $('#btn-undo').disabled = !store.undoStack.length;
  $('#btn-redo').disabled = !store.redoStack.length;
  updateTransportButtons();
};
function updateTransportButtons() {
  $('#btn-play').textContent = engine.playing ? '⏸' : '▶';
  $('#btn-play').classList.toggle('on', engine.playing);
}

function updatePlayhead() {
  const pos = engine.position(), x = timeline.xOf(pos), ph = $('#playhead');
  const visible = x >= 0 && x <= timeline.w;
  ph.style.display = visible ? 'block' : 'none';
  ph.style.transform = `translateX(${x + HEAD_W}px)`;
  ph.style.height = ($('#tl-top').offsetHeight + $('#tl-body').clientHeight) + 'px';
  $('#pos').textContent = fmtTime(pos);
  const beat = 60 / store.project.bpm;
  const b = Math.floor(pos / beat + 1e-6);
  $('#posbar').textContent = `${Math.floor(b / 4) + 1}.${(b % 4) + 1}`;
}

const masterBuf = new Float32Array(2048);
let masterPeak = 0;
function frame() {
  if (engine.playing) {
    const pos = engine.position(), x = timeline.xOf(pos);
    if (ui.follow && (x > timeline.w * 0.92 || x < 0)) app.scrollTo(pos * ui.pps - timeline.w * 0.08);
  }
  updatePlayhead();
  if (engine.preview) source.draw();
  drawMeters(app);
  engine.master.an.getFloatTimeDomainData(masterBuf);
  let pk = 0;
  for (let i = 0; i < masterBuf.length; i++) { const a = Math.abs(masterBuf[i]); if (a > pk) pk = a; }
  masterPeak = Math.max(pk, masterPeak * 0.92);
  drawMeter($('#master-meter'), masterPeak, true);
  requestAnimationFrame(frame);
}

// ---------------- clip seleccionado ----------------
function updateClipbar() {
  const f = findClip(store.project, ui.selClip);
  const box = $('#clipbar');
  box.classList.toggle('empty', !f);
  if (!f) { $('#clip-info').textContent = 'Ningún clip seleccionado — haz clic en un clip de la línea de tiempo'; return; }
  const { track: t, clip: c } = f, rate = trackRate(store.project, t);
  const bars = c.length / (240 / store.project.bpm);
  $('#clip-info').innerHTML = `<b style="color:${t.color}">${t.name}</b> · en mezcla ${fmtTime(c.start)} → ${fmtTime(c.start + c.length)} · ${c.length.toFixed(2)} s (${+bars.toFixed(2)} comp.) · canción ${fmtTime(c.offset)} → ${fmtTime(c.offset + c.length * rate)}`;
  if (document.activeElement !== $('#clip-fi')) $('#clip-fi').value = (+c.fadeIn || 0).toFixed(2);
  if (document.activeElement !== $('#clip-fo')) $('#clip-fo').value = (+c.fadeOut || 0).toFixed(2);
}

function clipAction(act) {
  const p = store.project, f = findClip(p, ui.selClip);
  if (act === 'split') return splitAtPlayhead();
  if (!f) return app.status('Selecciona un clip primero');
  const { track: t, clip: c } = f;
  if (act === 'del') {
    t.clips = t.clips.filter((x) => x.id !== c.id);
    ui.selClip = null;
  } else if (act === 'dup') {
    const n = { ...c, id: uid(), start: c.start + c.length };
    t.clips.push(n);
    ui.selClip = n.id;
  } else if (act === 'xfade') {
    const cs = c.start, ce = c.start + c.length;
    let changed = false;
    for (const o of p.tracks) {
      if (o === t) continue;
      for (const oc of o.clips) {
        const os = oc.start, oe = oc.start + oc.length;
        if (os < cs && oe > cs && oe < ce) { const ov = oe - cs; c.fadeIn = ov; oc.fadeOut = ov; clampFades(oc); changed = true; }
        if (os > cs && os < ce && oe > ce) { const ov = ce - os; c.fadeOut = ov; oc.fadeIn = ov; clampFades(oc); changed = true; }
      }
    }
    clampFades(c);
    if (!changed) return app.status('No hay clips de otras pistas que se superpongan al inicio o al final de este clip');
    app.status('Crossfade aplicado en las zonas superpuestas');
  } else if (act === 'keep') {
    const L = p.loop;
    if (!(L.end - L.start > 0.05)) return app.status('Primero marca una región arrastrando sobre la regla');
    if (c.start >= L.end || c.start + c.length <= L.start) return app.status('El clip no toca la región de ciclo');
    const right = timeline.splitClip(t, c, L.end);     // c queda [inicio, fin de región]
    const mid = timeline.splitClip(t, c, L.start);     // c queda antes de la región, mid = la región
    const drop = new Set([right, mid ? c : null].filter(Boolean));
    t.clips = t.clips.filter((x) => !drop.has(x));
    ui.selClip = (mid || c).id;
  } else if (act === 'goto') {
    return app.seek(c.start);
  } else if (act === 'loop') {
    p.loop.start = c.start; p.loop.end = c.start + c.length; p.loop.enabled = true;
  }
  app.commit(true);
}

function splitAtPlayhead() {
  const p = store.project, pos = engine.position();
  let targets = [];
  const f = findClip(p, ui.selClip);
  if (f && pos > f.clip.start + 0.01 && pos < f.clip.start + f.clip.length - 0.01) targets = [f];
  else {
    const t = p.tracks.find((x) => x.id === ui.selTrack);
    if (t) targets = t.clips.filter((c) => pos > c.start + 0.01 && pos < c.start + c.length - 0.01).map((c) => ({ track: t, clip: c }));
  }
  if (!targets.length) return app.status('Coloca el cursor de reproducción dentro de un clip (del clip o pista seleccionada) para dividirlo');
  for (const { track: t, clip: c } of targets) {
    const n = timeline.splitClip(t, c, pos);
    if (n) ui.selClip = n.id;
  }
  app.commit(true);
}

// ---------------- exportación / proyecto ----------------
async function exportWav(which) {
  const p = store.project;
  let a = 0, b = projectEnd(p);
  if (which === 'loop') { a = p.loop.start; b = p.loop.end; }
  if (!(b - a > 0.1)) return app.status(which === 'loop' ? 'Define primero una región de ciclo en la regla' : 'No hay clips en la mezcla');
  setBusy(1, 'Preparando render…');
  try {
    const buf = await engine.render(a, b, (f) => setBusy(0, `Renderizando… ${Math.round(f * 100)}%`));
    setBusy(0, 'Codificando WAV…');
    await new Promise((r) => setTimeout(r, 30));
    const safe = (p.name || 'mezcla').replace(/[^\w\-áéíóúñÁÉÍÓÚÑ ]+/g, '_');
    download(encodeWav(buf), `${safe}${which === 'loop' ? '-loop' : ''}.wav`);
    let pk = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > pk) pk = v; } }
    app.status(`Exportado ${fmtTime(b - a)} · pico ${pk > 0 ? (20 * Math.log10(pk)).toFixed(1) : '-∞'} dBFS`, 8000);
  } catch (e) {
    console.error(e);
    app.status('Error al exportar: ' + e.message, 8000);
  } finally { setBusy(-1); }
}

function saveJson() {
  const p = store.project;
  download(new Blob([JSON.stringify(p, null, 1)], { type: 'application/json' }), `${(p.name || 'mezcla').replace(/[^\w\- ]+/g, '_')}.mezcla.json`);
}
async function openJson(file) {
  try {
    const p = normalizeProject(JSON.parse(await file.text()));
    engine.pause();
    store.replace(p);
    const missing = [];
    for (const t of p.tracks) { const a = await ensureAsset(t.fileId); if (a.status === 'missing') missing.push(t.fileName); }
    if (missing.length) app.status('Faltan archivos (añádelos con «Añadir canciones», se vinculan por nombre): ' + missing.join(', '), 15000);
  } catch (e) { app.status('Proyecto no válido: ' + e.message, 8000); }
}

// ---------------- eventos de la interfaz ----------------
const timeline = new Timeline(app);
const source = new SourceView(app);
app.timeline = timeline;
app.source = source;

$('#btn-add').onclick = () => $('#file-input').click();
$('#file-input').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
$('#btn-undo').onclick = () => store.undo();
$('#btn-redo').onclick = () => store.redo();
$('#btn-export-mix').onclick = () => exportWav('mix');
$('#btn-export-loop').onclick = () => exportWav('loop');
$('#btn-save').onclick = saveJson;
$('#btn-open').onclick = () => $('#proj-input').click();
$('#proj-input').onchange = (e) => { if (e.target.files[0]) openJson(e.target.files[0]); e.target.value = ''; };
$('#btn-new').onclick = () => {
  if (!confirm('¿Empezar un proyecto nuevo? Se borrará el proyecto actual del navegador (guarda antes un .json si lo quieres conservar).')) return;
  engine.pause(); engine.pos = 0;
  store.replace(newProject());
};
$('#btn-help').onclick = () => { $('#help').hidden = false; };
$('#help').onclick = (e) => { if (e.target.id === 'help' || e.target.closest('.close')) $('#help').hidden = true; };
$('#proj-name').onchange = (e) => { store.project.name = e.target.value; app.commit(false); };

$('#btn-play').onclick = () => engine.toggle();
$('#btn-stop').onclick = () => engine.stop();
$('#btn-home').onclick = () => app.seek(store.project.loop.enabled ? store.project.loop.start : 0);
$('#btn-loop').onclick = () => { const L = store.project.loop; L.enabled = !L.enabled; app.commit(true); };
$('#btn-metro').onclick = () => { store.project.metronome = !store.project.metronome; app.commit(true); };
$('#btn-follow').onclick = () => { ui.follow = !ui.follow; app.updateTransport(); };
$('#btn-limiter').onclick = () => { store.project.master.limiter = !store.project.master.limiter; app.commit(false); };
$('#master-gain').oninput = (e) => { store.project.master.gain = +e.target.value; $('#master-gain-val').textContent = fmtDb(+e.target.value); engine.sync(); };
$('#master-gain').onchange = () => app.commit(false);
$('#master-gain').ondblclick = () => { store.project.master.gain = 0; app.commit(false); };
$('#master-bpm').onchange = (e) => {
  const v = parseFloat(e.target.value), p = store.project;
  if (!(v >= 40 && v <= 250)) return app.updateTransport();
  // al cambiar el BPM maestro todo se reescala para conservar los compases (como en un DAW):
  // los clips sincronizados siguen tocando el mismo fragmento de la canción, sólo más rápido o lento
  const k = p.bpm / v;
  for (const t of p.tracks) {
    const synced = t.tempoMode === 'sync' && t.bpm > 0;
    for (const c of t.clips) {
      c.start *= k;
      if (synced) { c.length *= k; c.fadeIn *= k; c.fadeOut *= k; }
    }
    for (const lane of Object.values(t.auto)) for (const pt of lane) pt.t *= k;
  }
  p.loop.start *= k; p.loop.end *= k;
  engine.pos *= k;
  p.bpm = v; p.bpmLocked = true;
  app.commit(true);
};
$('#target-len').onchange = (e) => {
  const v = parseTime(e.target.value);
  if (v > 0) { store.project.targetLength = v; app.commit(false); } else app.updateTransport();
};
$('#snap').onchange = (e) => { ui.snap = e.target.value; e.target.blur(); };
$('#zoom').oninput = (e) => {
  const pps = ZMIN * Math.pow(ZMAX / ZMIN, +e.target.value / 1000);
  const pos = engine.position(), x = timeline.xOf(pos);
  const anchor = x >= 0 && x <= timeline.w ? [pos, x] : [timeline.tOf(timeline.w / 2), timeline.w / 2];
  app.setZoom(pps, anchor[0], anchor[1]);
};
$('#btn-fit').onclick = () => {
  const dur = Math.max(projectEnd(store.project), store.project.targetLength) + 10;
  app.setZoom(timeline.w / dur, 0, 0);
};
function setTool(tool) {
  ui.tool = tool;
  $('#btn-cut').classList.toggle('on', tool === 'cut');
  timeline.cutHover = null;
  timeline.draw();
  if (tool === 'cut') app.status('Tijeras: clic sobre un clip para cortarlo (se ajusta a las líneas de la canción; Shift = libre). C o V para salir', 6000);
}
$('#view-mode').value = ui.view;
$('#view-mode').onchange = (e) => { ui.view = e.target.value; localStorage.setItem('mezcla-view', ui.view); e.target.blur(); app.redraw(); };
$('#btn-cut').onclick = () => setTool(ui.tool === 'cut' ? 'select' : 'cut');
$('#hscroll').oninput = (e) => app.scrollTo(+e.target.value);
$('#btn-src-toggle').onclick = () => {
  $('#source').classList.toggle('collapsed');
  $('#btn-src-toggle').textContent = $('#source').classList.contains('collapsed') ? '▸' : '▾';
  setTimeout(() => timeline.resize(), 0);
};
$('#btn-preview').onclick = () => source.action('preview');
$('#clipbar').addEventListener('click', (e) => { const b = e.target.closest('[data-clip]'); if (b) clipAction(b.dataset.clip); });
for (const [id, key] of [['#clip-fi', 'fadeIn'], ['#clip-fo', 'fadeOut']]) {
  $(id).onchange = (e) => {
    const f = findClip(store.project, ui.selClip);
    if (!f) return;
    f.clip[key] = Math.max(0, parseFloat(e.target.value) || 0);
    if (key === 'fadeIn') f.clip.fadeIn = Math.min(f.clip.fadeIn, f.clip.length - f.clip.fadeOut);
    else f.clip.fadeOut = Math.min(f.clip.fadeOut, f.clip.length - f.clip.fadeIn);
    app.commit(true);
  };
}
$('#btn-fade-bars').onclick = () => {
  const f = findClip(store.project, ui.selClip);
  if (!f) return app.status('Selecciona un clip primero');
  const bar = 240 / store.project.bpm, n = parseFloat(prompt('Fades de cuántos compases (entrada y salida)?', '4'));
  if (!(n >= 0)) return;
  f.clip.fadeIn = f.clip.fadeOut = n * bar;
  clampFades(f.clip);
  app.commit(true);
};

// arrastrar y soltar archivos
window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropping'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dropping');
  const files = [...e.dataTransfer.files];
  const json = files.find((f) => f.name.endsWith('.json'));
  if (json) openJson(json); else addFiles(files);
});

// atajos de teclado
window.addEventListener('keydown', (e) => {
  const tg = e.target instanceof Element ? e.target : document.body;
  const typing = tg.matches('input[type=text], input[type=number], input:not([type]), textarea, select');
  if (typing) { if (e.key === 'Enter' || e.key === 'Escape') tg.blur(); return; }
  if (tg.matches('input[type=range], button')) tg.blur();
  const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && k === 'z' && !e.shiftKey) { e.preventDefault(); store.undo(); return; }
  if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); store.redo(); return; }
  if (ctrl && k === 'd') { e.preventDefault(); clipAction('dup'); return; }
  if (ctrl && k === 's') { e.preventDefault(); saveJson(); return; }
  if (ctrl) return;
  if (e.code === 'Space') { e.preventDefault(); if (engine.preview) { engine.stopPreview(); } else engine.toggle(); return; }
  switch (k) {
    case 'home': app.seek(0); break;
    case 'escape': engine.stopPreview(); engine.stop(); break;
    case 'l': $('#btn-loop').click(); break;
    case 's': splitAtPlayhead(); break;
    case 'c': setTool(ui.tool === 'cut' ? 'select' : 'cut'); break;
    case 'v': setTool('select'); break;
    case 'delete': case 'backspace': clipAction('del'); break;
    case 'm': { const t = store.project.tracks.find((x) => x.id === ui.selTrack); if (t) { t.mute = !t.mute; app.commit(false); } break; }
    case 'p': source.action('preview'); break;
    case 'i': source.action('insert-cursor'); break;
    case 'arrowup': case 'arrowdown': {
      const t = store.project.tracks.find((x) => x.id === ui.selTrack);
      if (e.altKey && t) { e.preventDefault(); moveTrack(app, t, k === 'arrowup' ? -1 : 1); }
      break;
    }
    case 'arrowleft': case 'arrowright': {
      const bar = 240 / store.project.bpm, step = e.shiftKey ? 60 / store.project.bpm : bar;
      const pos = engine.position(), dir = k === 'arrowleft' ? -1 : 1;
      app.seek(Math.max(0, Math.round(pos / step + dir * 0.51) * step));
      e.preventDefault();
      break;
    }
    case '+': case '=': app.setZoom(ui.pps * 1.4, timeline.tOf(timeline.w / 2), timeline.w / 2); break;
    case '-': app.setZoom(ui.pps / 1.4, timeline.tOf(timeline.w / 2), timeline.w / 2); break;
    default: return;
  }
});

window.addEventListener('beforeunload', () => { db.put('kv', 'project', store.project); });

boot();
requestAnimationFrame(frame);
