import { uid } from './util.js';

export const COLORS = ['#ff6b6b', '#4dabf7', '#69db7c', '#ffd43b', '#da77f2', '#ff922b', '#3bc9db', '#f783ac', '#a9e34b', '#9775fa', '#20c997', '#fab005'];
export const emptyAuto = () => ({ volume: [], low: [], mid: [], high: [], filter: [] });

export function newProject() {
  return {
    version: 1,
    name: 'Mi mezcla',
    bpm: 124,
    bpmLocked: false,          // true cuando el usuario fija el BPM maestro a mano
    targetLength: 420,         // 7 minutos
    loop: { enabled: false, start: 0, end: 15.4839 },
    metronome: false,
    master: { gain: 0, limiter: true },
    tracks: [],
  };
}

export function newTrack(fileId, fileName, index) {
  return {
    id: uid(), fileId, fileName,
    name: String(fileName).replace(/\.[^.]+$/, ''),
    color: COLORS[index % COLORS.length],
    bpm: null, beatOffset: 0,  // beatOffset = tiempo (s) de un tiempo fuerte (1 del compás) en la canción original
    tempoMode: 'off',          // sync = ajustar al BPM maestro, off = velocidad original, manual = porcentaje
    manualRate: 1, keylock: true,
    gain: 0, pan: 0, mute: false, solo: false,
    eq: { low: 0, mid: 0, high: 0 }, filter: 0,
    clips: [],                 // { id, start (s en la mezcla), offset (s en la canción), length (s en la mezcla), fadeIn, fadeOut }
    auto: emptyAuto(),         // carriles de automatización: [{ t (s en la mezcla), v }]
    autoShown: false, autoLane: 'volume',
  };
}

export function normalizeProject(p) {
  const d = newProject();
  const out = { ...d, ...p, loop: { ...d.loop, ...(p.loop || {}) }, master: { ...d.master, ...(p.master || {}) } };
  out.tracks = (p.tracks || []).map((t, i) => {
    const base = newTrack(t.fileId, t.fileName || t.name || 'pista', i);
    const tr = { ...base, ...t, eq: { ...base.eq, ...(t.eq || {}) }, auto: { ...emptyAuto(), ...(t.auto || {}) } };
    tr.clips = (t.clips || []).map((c) => ({ fadeIn: 0, fadeOut: 0, ...c, id: c.id || uid() }));
    for (const k of Object.keys(tr.auto)) tr.auto[k] = [...tr.auto[k]].sort((a, b) => a.t - b.t);
    return tr;
  });
  return out;
}

export function trackRate(project, track) {
  if (track.tempoMode === 'sync' && track.bpm > 0) {
    // a la octava más cercana: una canción de 147 con maestro a 80 se toma como 73.5 (×1.09), no ×0.54
    let r = project.bpm / track.bpm;
    while (r > Math.SQRT2) r /= 2;
    while (r < Math.SQRT1_2) r *= 2;
    return r;
  }
  if (track.tempoMode === 'manual') return track.manualRate > 0 ? track.manualRate : 1;
  return 1;
}

export function projectEnd(project) {
  let e = 0;
  for (const t of project.tracks) for (const c of t.clips) e = Math.max(e, c.start + c.length);
  return e;
}

export function findClip(project, clipId) {
  if (!clipId) return null;
  for (const t of project.tracks) {
    const c = t.clips.find((c) => c.id === clipId);
    if (c) return { track: t, clip: c };
  }
  return null;
}

export function clampFades(c) {
  c.fadeIn = Math.max(0, c.fadeIn || 0);
  c.fadeOut = Math.max(0, c.fadeOut || 0);
  const s = c.fadeIn + c.fadeOut;
  if (s > c.length) { const k = c.length / s; c.fadeIn *= k; c.fadeOut *= k; }
}

// Historial de deshacer basado en instantáneas JSON (el proyecto es ligero: el audio vive aparte).
export class Store {
  constructor() {
    this.project = newProject();
    this.undoStack = []; this.redoStack = [];
    this.snap = JSON.stringify(this.project);
    this.listeners = new Set();
  }
  on(fn) { this.listeners.add(fn); }
  emit(type) { for (const fn of this.listeners) fn(type); }
  commit() {
    const s = JSON.stringify(this.project);
    if (s === this.snap) return false;
    this.undoStack.push(this.snap);
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack.length = 0;
    this.snap = s;
    this.emit('commit');
    return true;
  }
  undo() {
    if (!this.undoStack.length) return;
    this.redoStack.push(this.snap);
    this.snap = this.undoStack.pop();
    this.project = JSON.parse(this.snap);
    this.emit('replace');
  }
  redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(this.snap);
    this.snap = this.redoStack.pop();
    this.project = JSON.parse(this.snap);
    this.emit('replace');
  }
  replace(p) {
    this.project = normalizeProject(p);
    this.snap = JSON.stringify(this.project);
    this.undoStack = []; this.redoStack = [];
    this.emit('replace');
  }
}
