// Envoltorio con promesas sobre dos workers: uno para análisis y otro para time-stretch,
// así un stretch largo no bloquea el análisis de canciones nuevas.
const mk = () => new Worker(new URL('./analysis-worker.js', import.meta.url));
const workers = { analyze: mk(), stretch: mk() };
let seq = 0;
const pending = new Map();

for (const w of Object.values(workers)) {
  w.onmessage = (e) => {
    const { id, ok, result, error } = e.data;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    ok ? p.resolve(result) : p.reject(new Error(error));
  };
  w.onerror = (e) => console.error('worker', e);
}

function call(kind, msg, transfer) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    workers[kind].postMessage({ ...msg, id }, transfer);
  });
}

export function analyzeBuffer(buffer) {
  const n = buffer.length, nc = buffer.numberOfChannels, mono = new Float32Array(n);
  for (let c = 0; c < nc; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i]; }
  const k = 1 / nc;
  for (let i = 0; i < n; i++) mono[i] *= k;
  return call('analyze', { type: 'analyze', mono, sampleRate: buffer.sampleRate }, [mono.buffer]);
}

export function stretchBuffer(buffer, rate) {
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(new Float32Array(buffer.getChannelData(c)));
  return call('stretch', { type: 'stretch', channels, rate }, channels.map((c) => c.buffer));
}
