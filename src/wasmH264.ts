// H.264 encoding without WebCodecs. Figma's plugin window is not a secure
// context, so `VideoEncoder` does not exist there; this bundled WebAssembly
// encoder (h264-mp4-encoder, MIT) runs anywhere WebAssembly does.
//
// The encoder is about 1.7 MB unpacked. It ships gzipped (see
// scripts/h264WasmPlugin.cjs) and is only unpacked, compiled and started when
// an MP4 export needs it.
import type { H264MP4Encoder } from 'h264-mp4-encoder';

interface H264Module {
  createH264MP4Encoder(): Promise<H264MP4Encoder>;
}

// Measured on ProtoVid screenshots at 1080p: speed 10 (fastest) and QP 22 keep
// UI text sharp (about 43 dB PSNR) and cost roughly 0.1 s per frame at 1080p
// and 0.3 s at 4K on an Apple silicon Mac.
const SPEED = 10;
const QUANTIZATION = 22;
const KEYFRAME_INTERVAL = 20;

let modulePromise: Promise<H264Module> | null = null;
let outputCounter = 0;

async function gunzipBase64(base64: string): Promise<Uint8Array> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unpackModule(): Promise<H264Module> {
  const { glueGzipBase64, wasmGzipBase64 } = await import('protovid:h264-encoder');
  const [glue, wasm] = await Promise.all([gunzipBase64(glueGzipBase64), gunzipBase64(wasmGzipBase64)]);
  const module: { exports: H264Module | null } = { exports: null };
  // The encoder already needs eval (its Emscripten bindings use new Function),
  // which Figma's plugin window allows.
  new Function('module', '__protovidWasm', new TextDecoder().decode(glue))(module, wasm);
  if (!module.exports || typeof module.exports.createH264MP4Encoder !== 'function') {
    throw new Error('The bundled H.264 encoder did not load');
  }
  return module.exports;
}

function loadModule(): Promise<H264Module> {
  if (!modulePromise) {
    modulePromise = unpackModule();
    // Let a later export try again after a failed load.
    modulePromise.catch(() => { modulePromise = null; });
  }
  return modulePromise;
}

export interface WasmH264Session {
  addFrameRgba(pixels: Uint8ClampedArray | Uint8Array): void;
  /** Finishes the video and returns its MP4 bytes. */
  finish(): Uint8Array;
  dispose(): void;
}

export async function createWasmH264Session(width: number, height: number, fps: number): Promise<WasmH264Session> {
  if (width % 2 || height % 2) throw new Error('H.264 frame size must be even');
  const encoder = await (await loadModule()).createH264MP4Encoder();
  const outputFilename = `protovid-${Date.now()}-${outputCounter++}.mp4`;
  try {
    encoder.width = width;
    encoder.height = height;
    encoder.frameRate = fps;
    encoder.speed = SPEED;
    encoder.quantizationParameter = QUANTIZATION;
    encoder.groupOfPictures = KEYFRAME_INTERVAL;
    encoder.outputFilename = outputFilename;
    encoder.initialize();
  } catch (error) {
    // No session is returned, so free the encoder here.
    try { encoder.delete(); } catch (_deleteError) { /* keep the original error */ }
    throw error;
  }

  let disposed = false;
  return {
    addFrameRgba(pixels) {
      encoder.addFrameRgba(pixels);
    },
    finish() {
      encoder.finalize();
      const bytes = encoder.FS.readFile(outputFilename);
      try { encoder.FS.unlink(outputFilename); } catch (_error) { /* already gone */ }
      return bytes;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try { encoder.FS.unlink(outputFilename); } catch (_error) { /* never written */ }
      encoder.delete();
    },
  };
}
