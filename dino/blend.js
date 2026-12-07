// Blends dinosaurs into one creature, and makes the solid to print.
//
// Each dinosaur is a signed distance on one shared grid (dino/fields/, made by
// dino/tools/make_fields.py from the scans' print solids): negative inside,
// positive outside, in voxels. All face +x, have the same nose-to-tail length
// and stand on the same ground.
//
// A plain weighted average of two such shapes keeps only where they overlap,
// so legs and necks melt away. Instead the creature is a smooth union (a
// chimera): the dinosaur with the most weight is whole, and each other one is
// shrunk by how much less weight it has, so that only its biggest parts (a
// frill, a neck, a row of spikes) stand out of the first. Then only the
// largest connected piece is kept, so the print is one piece, and a thin base
// is added under it so it stands.
//
// Plain module: node tests it (dino/test_dino.mjs).

export const ERODE = 6 // voxels a dinosaur with almost no weight is shrunk by
export const SMOOTH = 3 // voxels over which two dinosaurs merge
export const PRINT_MM = 120 // longest side of the print

function smin(a, b, k) {
  const h = Math.min(1, Math.max(0, 0.5 + (0.5 * (b - a)) / k))
  return b * (1 - h) + a * h - k * h * (1 - h)
}

/** `fields`: Int8Array per dinosaur (value / step = voxels). `weights`: same order. */
export function blend(fields, weights, step) {
  const n = fields[0].length
  const top = Math.max(...weights)
  const used = weights.map((w, i) => [w, i]).filter(([w]) => w > 0)
  const out = new Float32Array(n)
  const shrink = used.map(([w]) => (1 - w / top) * ERODE)
  for (let v = 0; v < n; v++) {
    let f = Infinity
    for (let j = 0; j < used.length; j++) {
      const d = fields[used[j][1]][v] / step + shrink[j]
      f = f === Infinity ? d : smin(f, d, SMOOTH)
    }
    out[v] = f
  }
  return out
}

/** Keeps only the largest connected inside piece (6-neighbours). Returns how many pieces there were. */
export function keepLargest(f, dims) {
  const [nx, ny, nz] = dims
  const label = new Int32Array(f.length)
  const stack = new Int32Array(f.length)
  let pieces = 0
  let best = 0
  let bestSize = 0
  for (let s = 0; s < f.length; s++) {
    if (f[s] >= 0 || label[s]) continue
    pieces++
    let top = 0
    let size = 0
    stack[top++] = s
    label[s] = pieces
    while (top) {
      const v = stack[--top]
      size++
      const x = v % nx
      const y = ((v / nx) | 0) % ny
      const z = (v / (nx * ny)) | 0
      const near = [x > 0 ? v - 1 : -1, x < nx - 1 ? v + 1 : -1, y > 0 ? v - nx : -1, y < ny - 1 ? v + nx : -1,
        z > 0 ? v - nx * ny : -1, z < nz - 1 ? v + nx * ny : -1]
      for (const u of near) {
        if (u >= 0 && f[u] < 0 && !label[u]) {
          label[u] = pieces
          stack[top++] = u
        }
      }
    }
    if (size > bestSize) {
      bestSize = size
      best = pieces
    }
  }
  for (let v = 0; v < f.length; v++) if (f[v] < 0 && label[v] !== best) f[v] = 0.5
  return pieces
}

/**
 * A base under the creature: a rounded slab under its lower part, from
 * `groundIndex - thickness` to the ground plus a little, so the feet sink into it.
 */
export function addBase(f, dims, groundIndex, thickness = 2.5) {
  const [nx, ny, nz] = dims
  let x0 = nx
  let x1 = -1
  let z0 = nz
  let z1 = -1
  const lowTop = groundIndex + Math.round(ny * 0.2)
  for (let z = 0; z < nz; z++) {
    for (let y = groundIndex; y < Math.min(ny, lowTop); y++) {
      for (let x = 0; x < nx; x++) {
        if (f[x + nx * (y + ny * z)] < 0) {
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (z < z0) z0 = z
          if (z > z1) z1 = z
        }
      }
    }
  }
  if (x1 < 0) return false
  const pad = 3
  const cx = (x0 + x1) / 2
  const cz = (z0 + z1) / 2
  const hx = Math.min((x1 - x0) / 2 + pad, cx - 1, nx - 2 - cx)
  const hz = Math.min((z1 - z0) / 2 + pad, cz - 1, nz - 2 - cz)
  const r = Math.min(6, hx, hz)
  // Row 0 and 1 stay outside: the surface needs a row of outside below it.
  const yLo = Math.max(1.6, groundIndex - thickness)
  const yHi = groundIndex + 0.8
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      // Rounded rectangle, then the slab.
      const qx = Math.abs(x - cx) - (hx - r)
      const qz = Math.abs(z - cz) - (hz - r)
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - r
      for (let y = 0; y < ny; y++) {
        const d = Math.max(outside, yLo - y, y - yHi)
        const v = x + nx * (y + ny * z)
        if (d < f[v]) f[v] = d
      }
    }
  }
  return true
}

/**
 * The surface f = 0 as triangles (surface nets): one vertex per cell the
 * surface crosses, one quad per grid edge it crosses. Positions in grid units
 * (voxels). Closed when the border of the grid is outside.
 */
export function surfaceNets(f, dims) {
  const [nx, ny, nz] = dims
  const cellIndex = new Int32Array(nx * ny * nz).fill(-1)
  const pos = []
  const corner = new Float32Array(8)
  const offs = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]
  const at = (x, y, z) => f[x + nx * (y + ny * z)]
  for (let z = 0; z < nz - 1; z++) {
    for (let y = 0; y < ny - 1; y++) {
      for (let x = 0; x < nx - 1; x++) {
        let inside = 0
        for (let c = 0; c < 8; c++) {
          corner[c] = at(x + offs[c][0], y + offs[c][1], z + offs[c][2])
          if (corner[c] < 0) inside++
        }
        if (inside === 0 || inside === 8) continue
        let sx = 0
        let sy = 0
        let sz = 0
        let k = 0
        for (const [a, b] of edges) {
          const fa = corner[a]
          const fb = corner[b]
          if (fa < 0 === fb < 0) continue
          const t = fa / (fa - fb)
          sx += offs[a][0] + t * (offs[b][0] - offs[a][0])
          sy += offs[a][1] + t * (offs[b][1] - offs[a][1])
          sz += offs[a][2] + t * (offs[b][2] - offs[a][2])
          k++
        }
        cellIndex[x + nx * (y + ny * z)] = pos.length / 3
        pos.push(x + sx / k, y + sy / k, z + sz / k)
      }
    }
  }
  const tri = []
  const cell = (x, y, z) => cellIndex[x + nx * (y + ny * z)]
  const quad = (a, b, c, d, flip) => {
    if (flip) tri.push(a, c, b, a, d, c)
    else tri.push(a, b, c, a, c, d)
  }
  for (let z = 1; z < nz - 1; z++) {
    for (let y = 1; y < ny - 1; y++) {
      for (let x = 1; x < nx - 1; x++) {
        const f0 = at(x, y, z)
        const in0 = f0 < 0
        // Edge along x: cells round it vary in y and z.
        if (x < nx - 1 && in0 !== at(x + 1, y, z) < 0) {
          quad(cell(x, y - 1, z - 1), cell(x, y, z - 1), cell(x, y, z), cell(x, y - 1, z), !in0)
        }
        // Edge along y: cells vary in z and x.
        if (y < ny - 1 && in0 !== at(x, y + 1, z) < 0) {
          quad(cell(x - 1, y, z - 1), cell(x - 1, y, z), cell(x, y, z), cell(x, y, z - 1), !in0)
        }
        // Edge along z: cells vary in x and y.
        if (z < nz - 1 && in0 !== at(x, y, z + 1) < 0) {
          quad(cell(x - 1, y - 1, z), cell(x, y - 1, z), cell(x, y, z), cell(x - 1, y, z), !in0)
        }
      }
    }
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(tri) }
}

/** Signed volume of a closed mesh (positive when the triangles face outwards). */
export function volume(mesh) {
  const p = mesh.positions
  const ix = mesh.indices
  let v = 0
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3
    const b = ix[i + 1] * 3
    const c = ix[i + 2] * 3
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
  }
  return v / 6
}

/**
 * Edges of the mesh: `holes` = edges with one triangle (a gap), `pinches` =
 * edges with four (two sheets of the surface touch in one cell: surface nets
 * joins them; slicers accept it), `flipped` = edges used twice the same way.
 */
export function edgeReport(mesh) {
  const count = new Map()
  const ix = mesh.indices
  for (let i = 0; i < ix.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const a = ix[i + e]
      const b = ix[i + ((e + 1) % 3)]
      const key = a * 4294967296 + b
      count.set(key, (count.get(key) || 0) + 1)
    }
  }
  let holes = 0
  let pinches = 0
  let flipped = 0
  let edges = 0
  for (const [key, n] of count) {
    const a = Math.floor(key / 4294967296)
    const b = key - a * 4294967296
    const back = count.get(b * 4294967296 + a) || 0
    if (a > b && back) continue // counted from the other side
    edges++
    if (n !== back) {
      if (n + back === 1) holes++
      else flipped++
    } else if (n > 1) pinches++
  }
  return { edges, holes, pinches, flipped }
}

/** Every edge used by exactly two triangles, in opposite directions. */
export function isClosed(mesh) {
  const count = new Map()
  const ix = mesh.indices
  for (let i = 0; i < ix.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const a = ix[i + e]
      const b = ix[i + ((e + 1) % 3)]
      const key = a * 4294967296 + b
      count.set(key, (count.get(key) || 0) + 1)
    }
  }
  for (const [key, n] of count) {
    const a = Math.floor(key / 4294967296)
    const b = key - a * 4294967296
    if (n !== 1 || count.get(b * 4294967296 + a) !== 1) return false
  }
  return true
}

/**
 * Binary STL in millimetres, z up (y up in the grid), standing on z = 0,
 * longest horizontal side `mm` long. Returns { buffer, size: [x, y, z] mm }.
 */
export function toStl(mesh, mm = PRINT_MM) {
  const p = mesh.positions
  let lo = [Infinity, Infinity, Infinity]
  let hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[i + k])
      hi[k] = Math.max(hi[k], p[i + k])
    }
  }
  const scale = mm / Math.max(hi[0] - lo[0], hi[2] - lo[2])
  const cx = (lo[0] + hi[0]) / 2
  const cz = (lo[2] + hi[2]) / 2
  // grid (x, y up, z) -> print (x, -z, y): a turn about x, so the triangles still face out.
  const out = (i) => [(p[i] - cx) * scale, -(p[i + 2] - cz) * scale, (p[i + 1] - lo[1]) * scale]
  const ix = mesh.indices
  const n = ix.length / 3
  const buffer = new ArrayBuffer(84 + n * 50)
  const view = new DataView(buffer)
  const header = 'Dino Print: a creature chosen by a brain. Cyborg Collective.'
  for (let i = 0; i < Math.min(80, header.length); i++) view.setUint8(i, header.charCodeAt(i))
  view.setUint32(80, n, true)
  let o = 84
  for (let t = 0; t < n; t++) {
    const a = out(ix[t * 3] * 3)
    const b = out(ix[t * 3 + 1] * 3)
    const c = out(ix[t * 3 + 2] * 3)
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    const len = Math.hypot(...nrm) || 1
    for (const val of [...nrm.map((x) => x / len), ...a, ...b, ...c]) {
      view.setFloat32(o, val, true)
      o += 4
    }
    view.setUint16(o, 0, true)
    o += 2
  }
  return { buffer, size: [(hi[0] - lo[0]) * scale, (hi[2] - lo[2]) * scale, (hi[1] - lo[1]) * scale] }
}

/** The whole chain: weights to a closed mesh in grid units. */
export function makeCreature(fields, weights, meta) {
  const f = blend(fields, weights, meta.step)
  const pieces = keepLargest(f, meta.dims)
  const ground = Math.round(-meta.origin[1] / meta.voxel)
  addBase(f, meta.dims, ground)
  const mesh = surfaceNets(f, meta.dims)
  return { mesh, pieces }
}
