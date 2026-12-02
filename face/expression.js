// expression.js: the expression on a face, read by rule from its shape.
//
// What this is: the face model gives 52 shape coefficients (how far the mouth corners are
// raised, the brows lowered, the jaw open, and so on). A handful of hand-written rules turn
// them into seven expression classes, and a softmax turns the scores into shares that sum to 1.
// It reads the expression that is on the face. It is not a trained emotion model, and it does
// not know what the person feels.

const EXPRESSIONS = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'fearful', 'disgusted'];

// name -> score, from the model's list of coefficients
function toMap(categories) {
  const m = Object.create(null);
  for (const c of categories) m[c.categoryName] = c.score;
  return m;
}
const g = (m, k) => m[k] || 0;

function softmax(scores, temp = 2.2) {
  const vals = EXPRESSIONS.map((e) => (scores[e] || 0) * temp);
  const max = Math.max(...vals);
  const exp = vals.map((v) => Math.exp(v - max));
  const sum = exp.reduce((a, b) => a + b, 0) || 1;
  const out = {};
  EXPRESSIONS.forEach((e, i) => { out[e] = exp[i] / sum; });
  return out;
}

export function readExpression(blendshapeCategories) {
  if (!blendshapeCategories || !blendshapeCategories.length) return null;
  const m = toMap(blendshapeCategories);

  const smile = g(m, 'mouthSmileLeft') + g(m, 'mouthSmileRight');
  const frown = g(m, 'mouthFrownLeft') + g(m, 'mouthFrownRight');
  const browDown = g(m, 'browDownLeft') + g(m, 'browDownRight');
  const browInner = g(m, 'browInnerUp');
  const browOuter = g(m, 'browOuterUpLeft') + g(m, 'browOuterUpRight');
  const eyeWide = g(m, 'eyeWideLeft') + g(m, 'eyeWideRight');
  const jawOpen = g(m, 'jawOpen');
  const noseSneer = g(m, 'noseSneerLeft') + g(m, 'noseSneerRight');
  const upperUp = g(m, 'mouthUpperUpLeft') + g(m, 'mouthUpperUpRight');
  const stretch = g(m, 'mouthStretchLeft') + g(m, 'mouthStretchRight');
  const press = g(m, 'mouthPressLeft') + g(m, 'mouthPressRight');

  const raw = {
    neutral: 0.35,
    happy: smile,
    sad: frown + 0.5 * browInner,
    angry: browDown + 0.5 * noseSneer + 0.4 * press,
    surprised: 0.5 * browInner + 0.5 * browOuter + jawOpen + 0.5 * eyeWide,
    fearful: eyeWide + browInner + 0.6 * stretch,
    disgusted: noseSneer + 0.7 * upperUp,
  };

  const shares = softmax(raw);
  let dominant = 'neutral', best = -1;
  for (const e of EXPRESSIONS) if (shares[e] > best) { best = shares[e]; dominant = e; }

  return { dominant, share: best, shares, order: EXPRESSIONS };
}

export { EXPRESSIONS };
