// Turns one HEIC photo into a JPEG for images.js, in a worker thread: a big or broken picture can only slow or crash this
// worker, never the server. Gets { buf, max, maxPixels }, answers { jpg } or { error }.
import { parentPort, workerData } from 'node:worker_threads';
import { heicToJpegHere } from './images.js';

try {
  const jpg = await heicToJpegHere(Buffer.from(workerData.buf), workerData.max, workerData.maxPixels);
  parentPort.postMessage({ jpg });
} catch (e) {
  parentPort.postMessage({ error: e.message });
}
