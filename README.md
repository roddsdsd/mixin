# Mezcla

Editor de mezclas en el navegador para armar un mix (objetivo: 7 min) a partir de unas 10 canciones en mp3.
No usa dependencias: es HTML y JavaScript con la Web Audio API, y un servidor estático mínimo en Node.

## Arrancar

Haz doble clic en `start.bat`, o ejecuta `node serve.mjs` y abre <http://localhost:5178> (mejor en Chrome o Edge).

Los mp3, el análisis y el proyecto se guardan en el navegador (IndexedDB), así que al recargar la página todo sigue ahí.
«Guardar .json» exporta el proyecto. Si abres ese .json en otro navegador, vuelve a añadir los mp3: se vinculan por nombre de archivo.

## Qué hace

- **Análisis automático** de cada canción: espectrograma (eje de frecuencia logarítmico), BPM y posición del «1» del compás.
- **Visor de fuente**: muestra la canción completa con su rejilla de compases. Ahí seleccionas un fragmento (se ajusta a los tiempos), lo escuchas en ciclo y lo insertas en la mezcla.
- **Línea de tiempo**: clips que puedes mover, recortar y copiar, con fades de potencia constante y «Crossfade auto». Cada clip muestra su espectrograma y los tiempos de su canción, para compararlos con la rejilla maestra.
- **Controles por pista**: volumen, pan, filtro DJ (pasa-bajos/pasa-altos), EQ de graves, medios y agudos, mute y solo, y un medidor de nivel.
- **Tempo**: BPM maestro. Cada pista puede ir en Sync (se ajusta al maestro), Original o Manual %. «Tono fijo» cambia el tempo sin cambiar el tono (time-stretch WSOLA, que se calcula en segundo plano).
- **Automatización** por pista: volumen, graves, medios, agudos y filtro. Se suma a los controles fijos.
- **Transporte**: reproducir y pausar, detener, ir a un punto, ciclo sin cortes (se arrastra sobre la regla) y metrónomo. Las ediciones se aplican al vuelo mientras suena.
- **Deshacer y rehacer**, y **exportar a WAV** (la mezcla completa o solo el ciclo).

Pulsa `?` en la aplicación para ver el flujo de trabajo y los atajos.

## Estructura

| Archivo | Contenido |
|---|---|
| `js/main.js` | Conexión de la interfaz, carga de archivos, persistencia, atajos y exportación |
| `js/state.js` | Modelo del proyecto y deshacer/rehacer |
| `js/engine.js` | Motor de audio: cadenas por pista, programación con ciclo, automatización y render offline |
| `js/timeline.js` | Línea de tiempo y regla (canvas) |
| `js/sourceview.js` | Visor de la canción original |
| `js/heads.js` | Cabeceras de pista (mezclador) |
| `js/analysis-worker.js` | Worker: FFT, espectrograma, detección de BPM y fase, y time-stretch |
| `js/storage.js` | IndexedDB |
| `js/wav.js` | Codificador WAV |

## Pendiente / ideas

- Automatización de tempo (rampas de BPM).
- Exportar a mp3.
- Marcadores con nombre en la línea de tiempo.
