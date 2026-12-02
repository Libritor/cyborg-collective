// landmarks.js: the face model (MediaPipe FaceLandmarker) and the geometry read from its points.
// One model feeds everything on the page: where the skin is (for the pulse), how open the eyes
// are, and the face-shape coefficients the expression is read from. The library and the model
// are kept beside this page (vendor/mediapipe), so nothing is fetched from another site.

const HERE = new URL('./vendor/mediapipe/', import.meta.url);
const VISION_MODULE = new URL('vision_bundle.mjs', HERE).href;
const WASM = new URL('wasm', HERE).href;
const MODEL = new URL('face_landmarker.task', HERE).href;

// Landmark index sets (MediaPipe canonical face, 478 points).
export const FOREHEAD = [10, 67, 69, 104, 108, 151, 337, 299, 333, 297, 338, 109, 9];
export const LEFT_CHEEK = [50, 101, 118, 117, 123, 205];
export const RIGHT_CHEEK = [280, 330, 347, 346, 352, 425];

// Eye landmarks for the eye aspect ratio.
export const LEFT_EYE = { h: [33, 133], v: [[159, 145], [158, 153]] };
export const RIGHT_EYE = { h: [362, 263], v: [[386, 374], [385, 380]] };

// Loads the library and the model. The graphics card is tried first; where it cannot be had the
// model runs on the processor. `prefer` ('gpu' | 'cpu') skips the first try. Returns
// { landmarker, delegate }; throws when neither works, and the caller then reads the pulse from
// the middle of the picture instead.
export async function createFaceLandmarker({ numFaces = 1, prefer = 'gpu' } = {}) {
  const { FaceLandmarker, FilesetResolver } = await import(VISION_MODULE);
  const resolver = await FilesetResolver.forVisionTasks(WASM);
  const make = (delegate) => FaceLandmarker.createFromOptions(resolver, {
    baseOptions: { modelAssetPath: MODEL, delegate },
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: false,
    runningMode: 'VIDEO',
    numFaces,
  });
  if (prefer !== 'cpu') {
    try { return { landmarker: await make('GPU'), delegate: 'GPU' }; } catch (_) { /* fall through to the processor */ }
  }
  return { landmarker: await make('CPU'), delegate: 'CPU' };
}

// Axis-aligned bounding box (normalised 0..1) of a set of landmark indices, inset by `inset` on
// each side to stay inside the skin.
export function landmarkBox(landmarks, indices, inset = 0.12) {
  let minX = 1, minY = 1, maxX = 0, maxY = 0;
  for (const idx of indices) {
    const p = landmarks[idx];
    if (!p) continue;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  return {
    x: minX + w * inset,
    y: minY + h * inset,
    w: w * (1 - 2 * inset),
    h: h * (1 - 2 * inset),
  };
}

// The whole face's box: used to pick the largest face when several are in the picture.
export function faceBounds(landmarks) {
  let minX = 1, minY = 1, maxX = 0, maxY = 0;
  for (const p of landmarks) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Eye aspect ratio for one eye (does not change with distance; about 0.30 open, under 0.18 closed).
function eyeEAR(landmarks, eye) {
  const horiz = dist(landmarks[eye.h[0]], landmarks[eye.h[1]]);
  if (horiz === 0) return 0;
  let vert = 0;
  for (const [a, b] of eye.v) vert += dist(landmarks[a], landmarks[b]);
  vert /= eye.v.length;
  return vert / horiz;
}

export function averageEAR(landmarks) {
  return 0.5 * (eyeEAR(landmarks, LEFT_EYE) + eyeEAR(landmarks, RIGHT_EYE));
}
