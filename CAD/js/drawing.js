import { Matrix3 } from 'three';

const SHARP_COS = Math.cos((26 * Math.PI) / 180);
const CIRCULAR_TYPES = new Set(['cylinder', 'cone', 'roundFrustum', 'sphere', 'torus']);

const STANDARD_SCALES = [5, 4, 2.5, 2, 1, 0.5, 0.4, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005];

const VIEW_SETS = {
  first: [
    {
      key: 'front', label: '主视图', en: 'FRONT',
      u: [1, 0, 0], v: [0, 1, 0], dir: [0, 0, 1], place: 'front',
    },
    {
      key: 'top', label: '俯视图', en: 'TOP',
      u: [1, 0, 0], v: [0, 0, 1], dir: [0, 1, 0], place: 'below',
    },
    {
      key: 'side', label: '左视图', en: 'LEFT',
      u: [0, 0, 1], v: [0, 1, 0], dir: [-1, 0, 0], place: 'right',
    },
  ],
  third: [
    {
      key: 'front', label: '主视图', en: 'FRONT',
      u: [1, 0, 0], v: [0, 1, 0], dir: [0, 0, 1], place: 'front',
    },
    {
      key: 'top', label: '俯视图', en: 'TOP',
      u: [1, 0, 0], v: [0, 0, -1], dir: [0, 1, 0], place: 'above',
    },
    {
      key: 'side', label: '右视图', en: 'RIGHT',
      u: [0, 0, -1], v: [0, 1, 0], dir: [1, 0, 0], place: 'right',
    },
  ],
};

export function projectionLabel(method) {
  return method === 'third' ? '第三角法' : '第一角法';
}

function fmtScale(scale) {
  if (!Number.isFinite(scale) || scale <= 0) return '1:1';
  if (scale >= 1) {
    const n = Math.round(scale * 100) / 100;
    return Number.isInteger(n) ? `${n}:1` : `${n}:1`;
  }
  const inv = Math.round((1 / scale) * 100) / 100;
  return `1:${Number.isInteger(inv) ? inv : inv}`;
}

function fmtLen(value) {
  if (!Number.isFinite(value)) return '0';
  const a = Math.abs(value);
  if (a < 0.05) return '0';
  if (a < 10) {
    const n = Math.round(value * 100) / 100;
    return `${Number.isInteger(n) ? n : n.toFixed(2)}`;
  }
  const n = Math.round(value * 10) / 10;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function num(v) {
  if (!Number.isFinite(v)) return '0';
  const n = Math.round(v * 100) / 100;
  return Number.isInteger(n) ? String(n) : String(n);
}

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v));
}

function roundKey(x) {
  // CSG split vertices can differ by a few ten-thousandths of a millimetre;
  // weld a little more generously so coplanar faces do not turn into false
  // boundary edges in the drawing.
  return Math.round(x * 10000);
}

/**
 * Local geometry analysis is expensive and transform-independent, so it is
 * cached by geometry instance. Duplicate vertices are welded spatially, which
 * makes STL soups and indexed CAD meshes behave the same.
 */
function analyzeGeometry(geometry, cache) {
  if (!geometry) throw new Error('几何体缺失');
  if (cache.has(geometry)) return cache.get(geometry);

  const position = geometry.attributes.position;
  if (!position) throw new Error('几何体没有顶点坐标');
  const index = geometry.index;
  const count = index ? index.count : position.count;
  if (count < 3) throw new Error('几何体三角面不足');

  const vertexMap = new Map();
  const vertices = [];
  const edgeMap = new Map();
  const triPositions = [];
  const triNormals = [];

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];

  function vertexId(x, y, z) {
    const key = `${roundKey(x)},${roundKey(y)},${roundKey(z)}`;
    let id = vertexMap.get(key);
    if (id === undefined) {
      id = vertices.length / 3;
      vertexMap.set(key, id);
      vertices.push(x, y, z);
      if (x < min[0]) min[0] = x;
      if (y < min[1]) min[1] = y;
      if (z < min[2]) min[2] = z;
      if (x > max[0]) max[0] = x;
      if (y > max[1]) max[1] = y;
      if (z > max[2]) max[2] = z;
    }
    return id;
  }

  function addEdge(ia, ib, n) {
    let a = ia;
    let b = ib;
    if (a > b) [a, b] = [b, a];
    const key = a < b ? `${a}:${b}` : '';
    if (!key) return;
    const ax = vertices[a * 3], ay = vertices[a * 3 + 1], az = vertices[a * 3 + 2];
    const bx = vertices[b * 3], by = vertices[b * 3 + 1], bz = vertices[b * 3 + 2];
    const existing = edgeMap.get(key);
    if (!existing) {
      edgeMap.set(key, {
        aId: a, bId: b,
        ax, ay, az, bx, by, bz,
        n1x: n[0], n1y: n[1], n1z: n[2],
        n2x: 0, n2y: 0, n2z: 0,
        count: 1, sharp: false,
      });
      return;
    }
    existing.count += 1;
    const d1 = existing.n1x * n[0] + existing.n1y * n[1] + existing.n1z * n[2];
    if (d1 < SHARP_COS) existing.sharp = true;
    existing.n2x = n[0];
    existing.n2y = n[1];
    existing.n2z = n[2];
  }

  for (let i = 0; i < count; i += 3) {
    const ia = index ? index.getX(i) : i;
    const ib = index ? index.getX(i + 1) : i + 1;
    const ic = index ? index.getX(i + 2) : i + 2;
    const ax = position.getX(ia), ay = position.getY(ia), az = position.getZ(ia);
    const bx = position.getX(ib), by = position.getY(ib), bz = position.getZ(ib);
    const cx = position.getX(ic), cy = position.getY(ic), cz = position.getZ(ic);

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-9) continue;
    nx /= nl; ny /= nl; nz /= nl;

    const ida = vertexId(ax, ay, az);
    const idb = vertexId(bx, by, bz);
    const idc = vertexId(cx, cy, cz);
    if (ida === idb || idb === idc || ida === idc) continue;

    triPositions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    triNormals.push(nx, ny, nz);
    const normal = [nx, ny, nz];
    addEdge(ida, idb, normal);
    addEdge(idb, idc, normal);
    addEdge(idc, ida, normal);
  }

  const edges = [];
  let boundaryCount = 0;
  for (const edge of edgeMap.values()) {
    if (edge.count === 1) boundaryCount += 1;
    edges.push(edge);
  }

  // CSG libraries frequently leave T-junctions on otherwise flat faces. Those
  // are topologically open edges but not real model edges. When the mesh is
  // dominated by such cracks, rely on silhouette/sharp topology instead of
  // drawing every split triangle.
  const includeBoundaryEdges = boundaryCount <= Math.max(6, (triPositions.length / 9) * 0.08);
  for (const edge of edges) {
    if (edge.count === 1) edge.sharp = includeBoundaryEdges;
  }

  const circles = detectCircularLoops(edges);
  if (!triPositions.length) throw new Error('几何体没有有效三角面');
  const bbox = {
    min: [min[0], min[1], min[2]],
    max: [max[0], max[1], max[2]],
  };
  const center = [
    (min[0] + max[0]) / 2,
    (min[1] + max[1]) / 2,
    (min[2] + max[2]) / 2,
  ];
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];

  const result = {
    positions: new Float32Array(triPositions),
    normals: new Float32Array(triNormals),
    edges,
    circles,
    triangleCount: triPositions.length / 9,
    bbox,
    center,
    size,
    diag: Math.hypot(size[0], size[1], size[2]) || 1,
  };
  cache.set(geometry, result);
  return result;
}

/**
 * Find closed rings of sharp edges that are planar circles. These are usually
 * hole rims and their centre marks belong on a standards-compliant drawing.
 */
function detectCircularLoops(edges) {
  const usable = edges.filter((edge) => edge.sharp && edge.count === 2);
  if (!usable.length) return [];

  const adjacency = new Map();
  const vertexPosition = new Map();
  for (let i = 0; i < usable.length; i += 1) {
    const edge = usable[i];
    vertexPosition.set(edge.aId, [edge.ax, edge.ay, edge.az]);
    vertexPosition.set(edge.bId, [edge.bx, edge.by, edge.bz]);
    for (const id of [edge.aId, edge.bId]) {
      if (!adjacency.has(id)) adjacency.set(id, []);
      adjacency.get(id).push(i);
    }
  }

  const visitedEdges = new Uint8Array(usable.length);
  const circles = [];

  for (let seed = 0; seed < usable.length; seed += 1) {
    if (visitedEdges[seed]) continue;
    const stack = [seed];
    const component = [];
    visitedEdges[seed] = 1;
    while (stack.length) {
      const edgeIndex = stack.pop();
      const edge = usable[edgeIndex];
      component.push(edgeIndex);
      for (const vertexId of [edge.aId, edge.bId]) {
        for (const next of adjacency.get(vertexId) || []) {
          if (!visitedEdges[next]) {
            visitedEdges[next] = 1;
            stack.push(next);
          }
        }
      }
    }

    if (component.length < 8) continue;
    const vertexIds = new Set();
    let allDegreeTwo = true;
    for (const edgeIndex of component) {
      const edge = usable[edgeIndex];
      vertexIds.add(edge.aId);
      vertexIds.add(edge.bId);
    }
    if (vertexIds.size !== component.length) continue;
    for (const vertexId of vertexIds) {
      if ((adjacency.get(vertexId) || []).length !== 2) {
        allDegreeTwo = false;
        break;
      }
    }
    if (!allDegreeTwo) continue;

    const points = Array.from(vertexIds, (vertexId) => vertexPosition.get(vertexId)).filter(Boolean);
    if (points.length !== vertexIds.size || points.length < 8) continue;

    const center = [0, 0, 0];
    for (const point of points) {
      center[0] += point[0];
      center[1] += point[1];
      center[2] += point[2];
    }
    center[0] /= points.length;
    center[1] /= points.length;
    center[2] /= points.length;

    const normals = [];
    for (const edgeIndex of component) {
      const edge = usable[edgeIndex];
      for (const normal of [[edge.n1x, edge.n1y, edge.n1z], [edge.n2x, edge.n2y, edge.n2z]]) {
        if (normals.some((existing) => (
          Math.abs(existing[0] * normal[0] + existing[1] * normal[1] + existing[2] * normal[2]) > 0.995
        ))) continue;
        normals.push(normal);
      }
    }

    for (const normal of normals) {
      let planar = true;
      const radii = [];
      for (const point of points) {
        const dx = point[0] - center[0];
        const dy = point[1] - center[1];
        const dz = point[2] - center[2];
        const planeDistance = Math.abs(dx * normal[0] + dy * normal[1] + dz * normal[2]);
        const radial = Math.hypot(dx, dy, dz);
        radii.push(radial);
        if (planeDistance > Math.max(0.03, radial * 0.04)) {
          planar = false;
          break;
        }
      }
      if (!planar) continue;
      const meanRadius = radii.reduce((sum, value) => sum + value, 0) / radii.length;
      if (meanRadius < 1e-4) continue;
      const deviation = Math.max(...radii.map((value) => Math.abs(value - meanRadius))) / meanRadius;
      if (deviation > 0.055) continue;
      circles.push({
        center,
        radius: meanRadius,
        normal: [normal[0], normal[1], normal[2]],
        points,
      });
      break;
    }
  }

  return circles;
}

function makeViewRecord(def) {
  return {
    def,
    label: def.label,
    en: def.en,
    tris: [],
    edgeCandidates: [],
    segments: [],
    centerlines: [],
    objRanges: new Map(),
    bbox: null,
    visibleCount: 0,
    hiddenCount: 0,
  };
}

/* -------------------------------------------------------------------------
   Symmetry axes
   ------------------------------------------------------------------------- */

/**
 * The projected feature/silhouette linework is a good proxy for the 2D figure
 * seen in a view. It is deduplicated (front and back edges often overlap in an
 * orthographic projection) and then tested for reflection symmetry.
 */
function addLineworkSegment(shape, ax, ay, bx, by) {
  const length = Math.hypot(bx - ax, by - ay);
  if (!Number.isFinite(length) || length < 1e-6) return;
  const q = 10000;
  let x1 = Math.round(ax * q);
  let y1 = Math.round(ay * q);
  let x2 = Math.round(bx * q);
  let y2 = Math.round(by * q);
  if (x1 > x2 || (x1 === x2 && y1 > y2)) {
    [x1, x2] = [x2, x1];
    [y1, y2] = [y2, y1];
  }
  const key = `${x1},${y1},${x2},${y2}`;
  if (shape.segmentKeys.has(key)) return;
  shape.segmentKeys.add(key);
  shape.segments.push([ax, ay, bx, by]);

  const addPoint = (x, y) => {
    const pk = `${Math.round(x * q)},${Math.round(y * q)}`;
    if (shape.pointKeys.has(pk)) return;
    shape.pointKeys.add(pk);
    shape.points.push([x, y]);
  };
  addPoint(ax, ay);
  addPoint(bx, by);
}

function segmentDistanceSq(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 <= 1e-20) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  let t = ((px - ax) * vx + (py - ay) * vy) / len2;
  t = clamp(t, 0, 1);
  const dx = px - (ax + vx * t);
  const dy = py - (ay + vy * t);
  return dx * dx + dy * dy;
}

function buildLineworkGrid(shape) {
  const cell = Math.max(shape.tol * 5, shape.span / 30);
  const originU = shape.minU - shape.tol * 2;
  const originV = shape.minV - shape.tol * 2;
  const grid = new Map();
  for (let index = 0; index < shape.segments.length; index += 1) {
    const [ax, ay, bx, by] = shape.segments[index];
    const minX = Math.min(ax, bx) - shape.tol;
    const maxX = Math.max(ax, bx) + shape.tol;
    const minY = Math.min(ay, by) - shape.tol;
    const maxY = Math.max(ay, by) + shape.tol;
    const ix0 = Math.floor((minX - originU) / cell);
    const ix1 = Math.floor((maxX - originU) / cell);
    const iy0 = Math.floor((minY - originV) / cell);
    const iy1 = Math.floor((maxY - originV) / cell);
    for (let ix = ix0; ix <= ix1; ix += 1) {
      for (let iy = iy0; iy <= iy1; iy += 1) {
        const key = `${ix},${iy}`;
        let list = grid.get(key);
        if (!list) {
          list = [];
          grid.set(key, list);
        }
        list.push(index);
      }
    }
  }
  shape.grid = { grid, cell, originU, originV };
}

function prepareLineworkShape(shape) {
  if (shape.prepared) return shape.prepared;
  if (shape.segments.length < 3 || shape.points.length < 3) {
    shape.prepared = false;
    return false;
  }
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const [u, v] of shape.points) {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  shape.minU = minU;
  shape.maxU = maxU;
  shape.minV = minV;
  shape.maxV = maxV;
  shape.width = maxU - minU;
  shape.height = maxV - minV;
  shape.span = Math.max(shape.width, shape.height, 1e-6);
  shape.tol = Math.max(0.02, Math.min(1.0, shape.span * 0.0012));
  buildLineworkGrid(shape);
  shape.prepared = true;
  return true;
}

function lineworkHasSegmentNear(shape, u, v) {
  const { grid, cell, originU, originV } = shape.grid;
  const ix = Math.floor((u - originU) / cell);
  const iy = Math.floor((v - originV) / cell);
  const toleranceSq = shape.tol * shape.tol;
  for (let ox = -1; ox <= 1; ox += 1) {
    for (let oy = -1; oy <= 1; oy += 1) {
      const list = grid.get(`${ix + ox},${iy + oy}`);
      if (!list) continue;
      for (const index of list) {
        const [ax, ay, bx, by] = shape.segments[index];
        if (segmentDistanceSq(u, v, ax, ay, bx, by) <= toleranceSq) return true;
      }
    }
  }
  return false;
}

function findLineworkSymmetry(shape, dx, dy) {
  if (!prepareLineworkShape(shape)) return null;
  const length = Math.hypot(dx, dy);
  if (length < 1e-6) return null;
  const ux = dx / length;
  const uy = dy / length;
  const nx = -uy;
  const ny = ux;

  let offsetMin = Infinity;
  let offsetMax = -Infinity;
  for (const [u, v] of shape.points) {
    const n = u * nx + v * ny;
    if (n < offsetMin) offsetMin = n;
    if (n > offsetMax) offsetMax = n;
  }
  if (offsetMax - offsetMin < shape.tol * 2) return null;
  const offset = (offsetMin + offsetMax) / 2;

  for (const [ax, ay, bx, by] of shape.segments) {
    const segmentLength = Math.hypot(bx - ax, by - ay);
    const steps = clamp(
      Math.ceil(segmentLength / Math.max(shape.tol * 5, shape.span * 0.015)),
      2,
      12,
    );
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const px = ax + (bx - ax) * t;
      const py = ay + (by - ay) * t;
      const signed = px * nx + py * ny - offset;
      const rx = px - 2 * signed * nx;
      const ry = py - 2 * signed * ny;
      if (!lineworkHasSegmentNear(shape, rx, ry)) return null;
    }
  }

  let tMin = Infinity;
  let tMax = -Infinity;
  for (const [u, v] of shape.points) {
    const t = u * ux + v * uy;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
  }
  if (!Number.isFinite(tMin) || tMax - tMin < shape.tol * 2) return null;

  return {
    dx: ux,
    dy: uy,
    offset,
    au: offset * nx + ux * tMin,
    av: offset * ny + uy * tMin,
    bu: offset * nx + ux * tMax,
    bv: offset * ny + uy * tMax,
  };
}

function pushUniqueDirection(directions, dx, dy) {
  const length = Math.hypot(dx, dy);
  if (length < 1e-6) return;
  const ux = dx / length;
  const uy = dy / length;
  for (const [ex, ey] of directions) {
    if (Math.abs(ex * ux + ey * uy) > 0.9995) return;
  }
  directions.push([ux, uy]);
}

function centerlineCoversAxis(view, axis, objectTolerance) {
  const axisLength = Math.hypot(axis.bu - axis.au, axis.bv - axis.av);
  if (axisLength < 1e-6) return false;
  const midU = (axis.au + axis.bu) / 2;
  const midV = (axis.av + axis.bv) / 2;
  // The line's equation, used to detect coincident longer centre lines.
  const nx = -axis.dy;
  const ny = axis.dx;
  const offset = midU * nx + midV * ny;
  const coverTol = Math.max(objectTolerance * 3, 0.04);

  for (const line of view.centerlines) {
    if (line.kind === 'cross') {
      if (Math.abs(axis.dx) < 0.02) {
        const armLength = line.vMax - line.vMin;
        if (armLength >= axisLength * 0.7 && Math.abs(midU - line.u) <= coverTol) return true;
      } else if (Math.abs(axis.dy) < 0.02) {
        const armLength = line.uMax - line.uMin;
        if (armLength >= axisLength * 0.7 && Math.abs(midV - line.v) <= coverTol) return true;
      }
    } else {
      const ex = line.bu - line.au;
      const ey = line.bv - line.av;
      const existingLength = Math.hypot(ex, ey);
      if (existingLength < 1e-6) continue;
      if (Math.abs((ex / existingLength) * axis.dx + (ey / existingLength) * axis.dy) < 0.999) continue;
      const existingMidU = (line.au + line.bu) / 2;
      const existingMidV = (line.av + line.bv) / 2;
      if (Math.abs(existingMidU * nx + existingMidV * ny - offset) > coverTol) continue;
      if (existingLength >= axisLength * 0.7) return true;
    }
  }
  return false;
}

function hasFullCenterlineCross(view, shape) {
  for (const line of view.centerlines) {
    if (line.kind !== 'cross') continue;
    if ((line.uMax - line.uMin) >= shape.width * 0.82
      && (line.vMax - line.vMin) >= shape.height * 0.82) return true;
  }
  return false;
}

function makeOccluder(view, diagonal) {
  if (!view.tris.length) return () => false;
  const N = clamp(Math.ceil(Math.sqrt(view.tris.length) * 1.1), 24, 76);
  const spanU = view.bbox.uMax - view.bbox.uMin || 1;
  const spanV = view.bbox.vMax - view.bbox.vMin || 1;
  const grid = new Array(N * N);
  const { uMin, vMin } = view.bbox;

  for (const tri of view.tris) {
    const ix0 = clamp(Math.floor(((tri.minU - uMin) / spanU) * N), 0, N - 1);
    const ix1 = clamp(Math.floor(((tri.maxU - uMin) / spanU) * N), 0, N - 1);
    const iy0 = clamp(Math.floor(((tri.minV - vMin) / spanV) * N), 0, N - 1);
    const iy1 = clamp(Math.floor(((tri.maxV - vMin) / spanV) * N), 0, N - 1);
    for (let iy = iy0; iy <= iy1; iy += 1) {
      for (let ix = ix0; ix <= ix1; ix += 1) {
        const idx = iy * N + ix;
        if (!grid[idx]) grid[idx] = [];
        grid[idx].push(tri);
      }
    }
  }

  const tolerance = Math.max(diagonal * 0.00022, 8e-5);

  return function occluded(u, v, depth) {
    const ix = clamp(Math.floor(((u - uMin) / spanU) * N), 0, N - 1);
    const iy = clamp(Math.floor(((v - vMin) / spanV) * N), 0, N - 1);
    const list = grid[iy * N + ix];
    if (!list) return false;
    for (let i = 0; i < list.length; i += 1) {
      const t = list[i];
      if (t.depthMax <= depth + tolerance) continue;
      const denom = (t.v1 - t.v2) * (t.u0 - t.u2) + (t.u2 - t.u1) * (t.v0 - t.v2);
      if (Math.abs(denom) < 1e-10) continue;
      const w0 = ((t.v1 - t.v2) * (u - t.u2) + (t.u2 - t.u1) * (v - t.v2)) / denom;
      if (w0 < -1e-7) continue;
      const w1 = ((t.v2 - t.v0) * (u - t.u2) + (t.u0 - t.u2) * (v - t.v2)) / denom;
      if (w1 < -1e-7) continue;
      const w2 = 1 - w0 - w1;
      if (w2 < -1e-7) continue;
      const triDepth = w0 * t.d0 + w1 * t.d1 + w2 * t.d2;
      if (triDepth > depth + tolerance) return true;
    }
    return false;
  };
}

function splitEdgeVisibility(a, b, depthA, depthB, occluded, diagonal) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-8) return [];
  const step = Math.max(diagonal / 120, 1e-7);
  const samples = clamp(Math.ceil(len / step), 6, 160);

  const hiddenAt = (t) => {
    const u = a[0] + (b[0] - a[0]) * t;
    const v = a[1] + (b[1] - a[1]) * t;
    const d = depthA + (depthB - depthA) * t;
    return occluded(u, v, d);
  };

  const flags = new Array(samples + 1);
  for (let i = 0; i <= samples; i += 1) flags[i] = hiddenAt(i / samples);

  const points = [{ t: 0, hidden: flags[0] }];
  for (let i = 0; i < samples; i += 1) {
    if (flags[i] === flags[i + 1]) continue;
    let lo = i / samples;
    let hi = (i + 1) / samples;
    const state = flags[i];
    for (let k = 0; k < 9; k += 1) {
      const mid = (lo + hi) / 2;
      if (hiddenAt(mid) === state) lo = mid;
      else hi = mid;
    }
    points.push({ t: (lo + hi) / 2, hidden: flags[i + 1] });
  }

  const out = [];
  for (let i = 0; i < points.length; i += 1) {
    const t0 = points[i].t;
    const t1 = i + 1 < points.length ? points[i + 1].t : 1;
    if (t1 - t0 < 1e-6) continue;
    out.push({
      a: [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0],
      b: [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1],
      hidden: points[i].hidden,
    });
  }
  return out;
}

/* -------------------------------------------------------------------------
   Interpenetration curves (相贯线)
   ------------------------------------------------------------------------- */

const MAX_INTERSECTION_TESTS = 2_500_000;
const MAX_INTERSECTION_SEGMENTS = 24_000;
const BVH_LEAF_SIZE = 8;
const geometryAnalysisCache = new WeakMap();

function worldBoxFromGeometry(mesh, data) {
  const m = mesh.matrixWorld.elements;
  const b = data.bbox;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < 8; i += 1) {
    const x = i & 1 ? b.max[0] : b.min[0];
    const y = i & 2 ? b.max[1] : b.min[1];
    const z = i & 4 ? b.max[2] : b.min[2];
    const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wz < minZ) minZ = wz;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
    if (wz > maxZ) maxZ = wz;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

/**
 * Builds a compact AABB tree over a mesh's world-space triangles. It is only
 * constructed for objects whose coarse bounds overlap another object.
 */
function buildWorldTriangleBVH(mesh, data) {
  const src = data.positions;
  const count = data.triangleCount;
  if (!count) return null;
  const m = mesh.matrixWorld.elements;
  const positions = new Float32Array(count * 9);
  const normals = new Float32Array(count * 3);
  const triMin = new Float32Array(count * 3);
  const triMax = new Float32Array(count * 3);
  const centroids = new Float32Array(count * 3);
  const order = new Uint32Array(count);

  for (let t = 0; t < count; t += 1) {
    const si = t * 9;
    const out = t * 9;
    for (let v = 0; v < 3; v += 1) {
      const x = src[si + v * 3];
      const y = src[si + v * 3 + 1];
      const z = src[si + v * 3 + 2];
      const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
      positions[out + v * 3] = wx;
      positions[out + v * 3 + 1] = wy;
      positions[out + v * 3 + 2] = wz;
    }
    const abx = positions[out + 3] - positions[out];
    const aby = positions[out + 4] - positions[out + 1];
    const abz = positions[out + 5] - positions[out + 2];
    const acx = positions[out + 6] - positions[out];
    const acy = positions[out + 7] - positions[out + 1];
    const acz = positions[out + 8] - positions[out + 2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    normals[t * 3] = nx / nl;
    normals[t * 3 + 1] = ny / nl;
    normals[t * 3 + 2] = nz / nl;

    const x0 = positions[out], y0 = positions[out + 1], z0 = positions[out + 2];
    const x1 = positions[out + 3], y1 = positions[out + 4], z1 = positions[out + 5];
    const x2 = positions[out + 6], y2 = positions[out + 7], z2 = positions[out + 8];
    triMin[t * 3] = Math.min(x0, x1, x2);
    triMin[t * 3 + 1] = Math.min(y0, y1, y2);
    triMin[t * 3 + 2] = Math.min(z0, z1, z2);
    triMax[t * 3] = Math.max(x0, x1, x2);
    triMax[t * 3 + 1] = Math.max(y0, y1, y2);
    triMax[t * 3 + 2] = Math.max(z0, z1, z2);
    centroids[t * 3] = (x0 + x1 + x2) / 3;
    centroids[t * 3 + 1] = (y0 + y1 + y2) / 3;
    centroids[t * 3 + 2] = (z0 + z1 + z2) / 3;
    order[t] = t;
  }

  const nodes = [];
  const build = (start, end) => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = start; i < end; i += 1) {
      const t = order[i];
      minX = Math.min(minX, triMin[t * 3]);
      minY = Math.min(minY, triMin[t * 3 + 1]);
      minZ = Math.min(minZ, triMin[t * 3 + 2]);
      maxX = Math.max(maxX, triMax[t * 3]);
      maxY = Math.max(maxY, triMax[t * 3 + 1]);
      maxZ = Math.max(maxZ, triMax[t * 3 + 2]);
    }
    const nodeIndex = nodes.length;
    const node = { minX, minY, minZ, maxX, maxY, maxZ, start, end, left: -1, right: -1 };
    nodes.push(node);
    if (end - start <= BVH_LEAF_SIZE) return nodeIndex;

    const ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const slice = Array.from(order.subarray(start, end));
    slice.sort((a, b) => centroids[a * 3 + axis] - centroids[b * 3 + axis]);
    order.set(slice, start);
    const mid = (start + end) >> 1;
    node.left = build(start, mid);
    node.right = build(mid, end);
    return nodeIndex;
  };

  const root = build(0, count);
  return { positions, normals, triMin, triMax, nodes, root, order, count };
}

function nodeBoxesOverlap(a, b, eps = 0) {
  return a.minX <= b.maxX + eps && a.maxX >= b.minX - eps
    && a.minY <= b.maxY + eps && a.maxY >= b.minY - eps
    && a.minZ <= b.maxZ + eps && a.maxZ >= b.minZ - eps;
}

function triangleBoxesOverlap(a, ia, b, ib, eps) {
  return a.triMin[ia * 3] <= b.triMax[ib * 3] + eps
    && a.triMax[ia * 3] >= b.triMin[ib * 3] - eps
    && a.triMin[ia * 3 + 1] <= b.triMax[ib * 3 + 1] + eps
    && a.triMax[ia * 3 + 1] >= b.triMin[ib * 3 + 1] - eps
    && a.triMin[ia * 3 + 2] <= b.triMax[ib * 3 + 2] + eps
    && a.triMax[ia * 3 + 2] >= b.triMin[ib * 3 + 2] - eps;
}

function pointInTriangle3D(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const v0x = cx - ax, v0y = cy - ay, v0z = cz - az;
  const v1x = bx - ax, v1y = by - ay, v1z = bz - az;
  const v2x = px - ax, v2y = py - ay, v2z = pz - az;
  const dot00 = v0x * v0x + v0y * v0y + v0z * v0z;
  const dot01 = v0x * v1x + v0y * v1y + v0z * v1z;
  const dot02 = v0x * v2x + v0y * v2y + v0z * v2z;
  const dot11 = v1x * v1x + v1y * v1y + v1z * v1z;
  const dot12 = v1x * v2x + v1y * v2y + v1z * v2z;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-20) return false;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  const tol = 1e-6;
  return u >= -tol && v >= -tol && u + v <= 1 + tol;
}

/**
 * A robust edge/plane clipping test that returns the line segment shared by
 * two non-coplanar triangles. Coplanar overlaps are deliberately ignored: they
 * are surface contacts, not intersection curves.
 */
function triangleTriangleSegment(a, ia, b, ib, eps, out) {
  const ao = ia * 9;
  const bo = ib * 9;
  const ax = a.positions[ao], ay = a.positions[ao + 1], az = a.positions[ao + 2];
  const bx = a.positions[ao + 3], by = a.positions[ao + 4], bz = a.positions[ao + 5];
  const cx = a.positions[ao + 6], cy = a.positions[ao + 7], cz = a.positions[ao + 8];
  const ux = b.positions[bo], uy = b.positions[bo + 1], uz = b.positions[bo + 2];
  const vx = b.positions[bo + 3], vy = b.positions[bo + 4], vz = b.positions[bo + 5];
  const wx = b.positions[bo + 6], wy = b.positions[bo + 7], wz = b.positions[bo + 8];

  const nax = a.normals[ia * 3], nay = a.normals[ia * 3 + 1], naz = a.normals[ia * 3 + 2];
  const nbx = b.normals[ib * 3], nby = b.normals[ib * 3 + 1], nbz = b.normals[ib * 3 + 2];

  // Signed distances of B's vertices to A's plane.
  const db0 = nax * (ux - ax) + nay * (uy - ay) + naz * (uz - az);
  const db1 = nax * (vx - ax) + nay * (vy - ay) + naz * (vz - az);
  const db2 = nax * (wx - ax) + nay * (wy - ay) + naz * (wz - az);
  if ((db0 > eps && db1 > eps && db2 > eps) || (db0 < -eps && db1 < -eps && db2 < -eps)) return false;

  // Signed distances of A's vertices to B's plane.
  const da0 = nbx * (ax - ux) + nby * (ay - uy) + nbz * (az - uz);
  const da1 = nbx * (bx - ux) + nby * (by - uy) + nbz * (bz - uz);
  const da2 = nbx * (cx - ux) + nby * (cy - uy) + nbz * (cz - uz);
  if ((da0 > eps && da1 > eps && da2 > eps) || (da0 < -eps && da1 < -eps && da2 < -eps)) return false;

  // Coplanar (or almost coplanar) faces meet over an area, not a curve.
  if (Math.abs(db0) <= eps && Math.abs(db1) <= eps && Math.abs(db2) <= eps) return false;
  if (Math.abs(da0) <= eps && Math.abs(da1) <= eps && Math.abs(da2) <= eps) return false;

  const candidates = [];
  const tryAdd = (x, y, z) => {
    if (!pointInTriangle3D(x, y, z, ax, ay, az, bx, by, bz, cx, cy, cz)) return;
    if (!pointInTriangle3D(x, y, z, ux, uy, uz, vx, vy, vz, wx, wy, wz)) return;
    for (let i = 0; i < candidates.length; i += 1) {
      const dx = candidates[i][0] - x;
      const dy = candidates[i][1] - y;
      const dz = candidates[i][2] - z;
      if (dx * dx + dy * dy + dz * dz <= eps * eps * 4) return;
    }
    candidates.push([x, y, z]);
  };

  const addEdgePlanePoints = (p0, p1, d0, d1) => {
    const near0 = Math.abs(d0) <= eps;
    const near1 = Math.abs(d1) <= eps;
    if (near0) tryAdd(p0[0], p0[1], p0[2]);
    if (near1) tryAdd(p1[0], p1[1], p1[2]);
    if ((d0 > eps && d1 < -eps) || (d0 < -eps && d1 > eps)) {
      const t = d0 / (d0 - d1);
      const x = p0[0] + (p1[0] - p0[0]) * t;
      const y = p0[1] + (p1[1] - p0[1]) * t;
      const z = p0[2] + (p1[2] - p0[2]) * t;
      tryAdd(x, y, z);
    }
  };

  const A = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]];
  const B = [[ux, uy, uz], [vx, vy, vz], [wx, wy, wz]];
  const dA = [da0, da1, da2];
  const dB = [db0, db1, db2];
  addEdgePlanePoints(A[0], A[1], dA[0], dA[1]);
  addEdgePlanePoints(A[1], A[2], dA[1], dA[2]);
  addEdgePlanePoints(A[2], A[0], dA[2], dA[0]);
  addEdgePlanePoints(B[0], B[1], dB[0], dB[1]);
  addEdgePlanePoints(B[1], B[2], dB[1], dB[2]);
  addEdgePlanePoints(B[2], B[0], dB[2], dB[0]);

  if (candidates.length < 2) return false;
  let best = -1;
  let first = 0;
  let second = 1;
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const dx = candidates[i][0] - candidates[j][0];
      const dy = candidates[i][1] - candidates[j][1];
      const dz = candidates[i][2] - candidates[j][2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > best) {
        best = d2;
        first = i;
        second = j;
      }
    }
  }
  if (best <= eps * eps * 4) return false;
  out[0] = candidates[first][0];
  out[1] = candidates[first][1];
  out[2] = candidates[first][2];
  out[3] = candidates[second][0];
  out[4] = candidates[second][1];
  out[5] = candidates[second][2];
  return true;
}

/**
 * Find visible/hidden intersection curves between every pair of intersecting
 * visible objects. These are the 相贯线 shown on engineering drawings.
 */
function findInterpenetrationSegments(geoms, diagonal) {
  if (geoms.length < 2) return [];
  const boxes = geoms.map(({ mesh, data }) => worldBoxFromGeometry(mesh, data));
  const activePairs = [];
  for (let i = 0; i < geoms.length; i += 1) {
    for (let j = i + 1; j < geoms.length; j += 1) {
      if (nodeBoxesOverlap(boxes[i], boxes[j])) activePairs.push([i, j]);
    }
  }
  if (!activePairs.length) return [];

  const eps = Math.max(1e-4, diagonal * 2e-5);
  const worldSets = new Map();
  const getSet = (index) => {
    if (!worldSets.has(index)) {
      const { mesh, data } = geoms[index];
      worldSets.set(index, buildWorldTriangleBVH(mesh, data));
    }
    return worldSets.get(index);
  };

  const segments = [];
  const seen = new Set();
  const segmentOut = new Float64Array(6);
  const quant = Math.max(1e-4, diagonal * 2e-6);
  let tests = 0;
  let capped = false;

  const keyFor = (a, b) => {
    let x1 = a[0], y1 = a[1], z1 = a[2], x2 = b[0], y2 = b[1], z2 = b[2];
    if (x1 > x2 || (x1 === x2 && (y1 > y2 || (y1 === y2 && z1 > z2)))) {
      [x1, x2] = [x2, x1];
      [y1, y2] = [y2, y1];
      [z1, z2] = [z2, z1];
    }
    return `${Math.round(x1 / quant)},${Math.round(y1 / quant)},${Math.round(z1 / quant)},`
      + `${Math.round(x2 / quant)},${Math.round(y2 / quant)},${Math.round(z2 / quant)}`;
  };

  for (const [objectA, objectB] of activePairs) {
    if (tests >= MAX_INTERSECTION_TESTS || segments.length >= MAX_INTERSECTION_SEGMENTS) {
      capped = true;
      break;
    }
    const setA = getSet(objectA);
    const setB = getSet(objectB);
    if (!setA || !setB) continue;
    const stack = [[setA.root, setB.root]];
    while (stack.length) {
      if (tests >= MAX_INTERSECTION_TESTS) {
        capped = true;
        break;
      }
      const [nodeAIndex, nodeBIndex] = stack.pop();
      const nodeA = setA.nodes[nodeAIndex];
      const nodeB = setB.nodes[nodeBIndex];
      if (!nodeBoxesOverlap(nodeA, nodeB, eps)) continue;
      const leafA = nodeA.left < 0;
      const leafB = nodeB.left < 0;
      if (leafA && leafB) {
        for (let ia = nodeA.start; ia < nodeA.end; ia += 1) {
          const triA = setA.order[ia];
          for (let ib = nodeB.start; ib < nodeB.end; ib += 1) {
            const triB = setB.order[ib];
            tests += 1;
            if (tests >= MAX_INTERSECTION_TESTS) {
              capped = true;
              break;
            }
            if (!triangleBoxesOverlap(setA, triA, setB, triB, eps)) continue;
            if (!triangleTriangleSegment(setA, triA, setB, triB, eps, segmentOut)) continue;
            const a = [segmentOut[0], segmentOut[1], segmentOut[2]];
            const b = [segmentOut[3], segmentOut[4], segmentOut[5]];
            const key = keyFor(a, b);
            if (seen.has(key)) continue;
            seen.add(key);
            segments.push({ a, b });
            if (segments.length >= MAX_INTERSECTION_SEGMENTS) {
              capped = true;
              break;
            }
          }
          if (capped) break;
        }
      } else if (leafA) {
        if (nodeB.left >= 0) stack.push([nodeAIndex, nodeB.left], [nodeAIndex, nodeB.right]);
      } else if (leafB) {
        if (nodeA.left >= 0) stack.push([nodeA.left, nodeBIndex], [nodeA.right, nodeBIndex]);
      } else {
        stack.push(
          [nodeA.left, nodeB.left],
          [nodeA.left, nodeB.right],
          [nodeA.right, nodeB.left],
          [nodeA.right, nodeB.right],
        );
      }
    }
    if (capped) break;
  }

  if (capped) {
    console.warn('[Drawing] Intersection-curve budget reached; some 相贯线 may be omitted.');
  }
  return segments;
}

/**
 * Compute the interpenetration curves between two or more meshes in world
 * space. Boolean operations use this to remember the 相贯线 of their input
 * bodies, because a fused CSG mesh no longer carries that feature explicitly.
 */
export function computeIntersectionCurves(meshes) {
  if (!Array.isArray(meshes) || meshes.length < 2) return [];
  const geoms = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < meshes.length; i += 1) {
    const mesh = meshes[i];
    if (!mesh?.geometry) continue;
    mesh.updateWorldMatrix(true, false);
    let data;
    try {
      data = analyzeGeometry(mesh.geometry, geometryAnalysisCache);
    } catch {
      continue;
    }
    geoms.push({
      item: { id: `boolean-input-${i}`, type: 'import', mesh },
      mesh,
      data,
    });
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const bbox = mesh.geometry.boundingBox;
    const m = mesh.matrixWorld.elements;
    for (let c = 0; c < 8; c += 1) {
      const x = c & 1 ? bbox.max.x : bbox.min.x;
      const y = c & 2 ? bbox.max.y : bbox.min.y;
      const z = c & 4 ? bbox.max.z : bbox.min.z;
      const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wz < minZ) minZ = wz;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
      if (wz > maxZ) maxZ = wz;
    }
  }
  if (geoms.length < 2) return [];
  const diagonal = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  return findInterpenetrationSegments(geoms, diagonal);
}

/**
 * Builds the projection once. The resulting core can be rendered at any size,
 * both for the A3 sheet and for the live thumbnail.
 */
export class DrawingEngine {
  constructor() {
    this.geometryCache = geometryAnalysisCache;
  }

  build(entries, projection = 'first', options = {}) {
    const method = projection === 'third' ? 'third' : 'first';
    const defs = VIEW_SETS[method];
    const drawables = (entries || []).filter((item) => item && item.mesh && item.mesh.visible && item.mesh.geometry);
    if (!drawables.length) {
      return {
        empty: true, projection: method, views: [], extents: { x: 0, y: 0, z: 0 },
        diag: 1, triCount: 0, edgeCount: 0, intersectionCount: 0, objectCount: 0,
      };
    }

    const views = defs.map((def) => makeViewRecord(def));
    const viewByKey = Object.fromEntries(views.map((v) => [v.def.key, v]));
    const geoms = [];
    let triCount = 0;
    let edgeCount = 0;

    for (const item of drawables) {
      const mesh = item.mesh;
      mesh.updateWorldMatrix(true, false);
      let data;
      try {
        data = analyzeGeometry(mesh.geometry, this.geometryCache);
      } catch (err) {
        console.warn('Drawing skipped object:', item.name, err);
        continue;
      }
      geoms.push({ item, mesh, data });
      triCount += data.triangleCount;
    }

    if (!geoms.length) {
      return {
        empty: true, projection: method, views: [], extents: { x: 0, y: 0, z: 0 },
        diag: 1, triCount: 0, edgeCount: 0, intersectionCount: 0, objectCount: 0,
      };
    }

    if (triCount > 240000) {
      throw new Error(`模型三角面过多（${triCount.toLocaleString()}），工程图生成已停止。请降低分段或简化模型。`);
    }

    const matrix = new Matrix3();
    const lineworkShapes = new Map();
    for (const entry of geoms) {
      const { item, mesh, data } = entry;
      const m = mesh.matrixWorld.elements;
      const detSign = mesh.matrixWorld.determinant() < 0 ? -1 : 1;
      matrix.getNormalMatrix(mesh.matrixWorld);
      const nme = matrix.elements;

      for (const view of views) {
        const [ux, uy, uz] = view.def.u;
        const [vx, vy, vz] = view.def.v;
        const [dx, dy, dz] = view.def.dir;
        const qx = nme[0] * dx + nme[1] * dy + nme[2] * dz;
        const qy = nme[3] * dx + nme[4] * dy + nme[5] * dz;
        const qz = nme[6] * dx + nme[7] * dy + nme[8] * dz;

        const project = (x, y, z) => {
          const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
          const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
          const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
          return [
            ux * wx + uy * wy + uz * wz,
            vx * wx + vy * wy + vz * wz,
            dx * wx + dy * wy + dz * wz,
          ];
        };

        let viewShapes = lineworkShapes.get(view.def.key);
        if (!viewShapes) {
          viewShapes = new Map();
          lineworkShapes.set(view.def.key, viewShapes);
        }
        const linework = {
          all: {
            segments: [],
            segmentKeys: new Set(),
            points: [],
            pointKeys: new Set(),
          },
          outline: {
            segments: [],
            segmentKeys: new Set(),
            points: [],
            pointKeys: new Set(),
          },
        };
        viewShapes.set(item.id, linework);

        const range = { uMin: Infinity, uMax: -Infinity, vMin: Infinity, vMax: -Infinity };
        const localTris = data.positions;
        for (let i = 0; i < localTris.length; i += 9) {
          const A = project(localTris[i], localTris[i + 1], localTris[i + 2]);
          const B = project(localTris[i + 3], localTris[i + 4], localTris[i + 5]);
          const C = project(localTris[i + 6], localTris[i + 7], localTris[i + 8]);
          const d0 = A[2], d1 = B[2], d2 = C[2];
          const depthMax = Math.max(d0, d1, d2);
          const minU = Math.min(A[0], B[0], C[0]);
          const maxU = Math.max(A[0], B[0], C[0]);
          const minV = Math.min(A[1], B[1], C[1]);
          const maxV = Math.max(A[1], B[1], C[1]);
          const area2 = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
          if (Math.abs(area2) < 1e-12) continue;

          view.tris.push({
            u0: A[0], v0: A[1], d0,
            u1: B[0], v1: B[1], d1,
            u2: C[0], v2: C[1], d2,
            minU, maxU, minV, maxV, depthMax,
          });
          if (minU < range.uMin) range.uMin = minU;
          if (maxU > range.uMax) range.uMax = maxU;
          if (minV < range.vMin) range.vMin = minV;
          if (maxV > range.vMax) range.vMax = maxV;
        }

        if (range.uMin === Infinity) continue;
        if (!view.objRanges.has(item.id)) {
          view.objRanges.set(item.id, { ...range });
        } else {
          const r = view.objRanges.get(item.id);
          r.uMin = Math.min(r.uMin, range.uMin);
          r.uMax = Math.max(r.uMax, range.uMax);
          r.vMin = Math.min(r.vMin, range.vMin);
          r.vMax = Math.max(r.vMax, range.vMax);
        }

        // Feature and silhouette edges for this view.
        for (const edge of data.edges) {
          const f1 = (edge.n1x * qx + edge.n1y * qy + edge.n1z * qz) * detSign > 0;
          const f2 = edge.count > 1
            ? (edge.n2x * qx + edge.n2y * qy + edge.n2z * qz) * detSign > 0
            : f1;
          const silhouette = edge.count > 1 && f1 !== f2;
          if (!edge.sharp && !silhouette) continue;
          const A = project(edge.ax, edge.ay, edge.az);
          const B = project(edge.bx, edge.by, edge.bz);
          if (Math.hypot(A[0] - B[0], A[1] - B[1]) < 1e-6) continue;
          view.edgeCandidates.push({
            a: [A[0], A[1]],
            b: [B[0], B[1]],
            dA: A[2],
            dB: B[2],
          });
          addLineworkSegment(linework.all, A[0], A[1], B[0], B[1]);
          if (silhouette) addLineworkSegment(linework.outline, A[0], A[1], B[0], B[1]);
        }
      }
    }

    let edgeTotal = 0;
    let globalExtents = { x: 0, y: 0, z: 0 };
    for (const view of views) {
      if (!view.objRanges.size) {
        view.bbox = { uMin: 0, uMax: 1, vMin: 0, vMax: 1 };
        continue;
      }
      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
      for (const r of view.objRanges.values()) {
        uMin = Math.min(uMin, r.uMin);
        uMax = Math.max(uMax, r.uMax);
        vMin = Math.min(vMin, r.vMin);
        vMax = Math.max(vMax, r.vMax);
      }
      if (uMax - uMin < 1e-7) uMax = uMin + 1e-7;
      if (vMax - vMin < 1e-7) vMax = vMin + 1e-7;
      view.bbox = { uMin, uMax, vMin, vMax };
    }

    globalExtents = {
      x: views[0].bbox.uMax - views[0].bbox.uMin,
      y: views[0].bbox.vMax - views[0].bbox.vMin,
      z: Math.max(
        views[1].bbox.vMax - views[1].bbox.vMin,
        views[2].bbox.uMax - views[2].bbox.uMin,
      ),
    };
    const globalDiag = Math.hypot(globalExtents.x, globalExtents.y, globalExtents.z) || 1;

    // Interpenetration curves between separate, visibly overlapping bodies.
    // They are generated geometrically so drawings do not require the user to
    // boolean the parts just to see a standards-compliant 相贯线.
    const interpenetrationSegments = findInterpenetrationSegments(geoms, globalDiag);
    if (interpenetrationSegments.length) {
      for (const view of views) {
        if (!view.objRanges.size) continue;
        const [ux, uy, uz] = view.def.u;
        const [vx, vy, vz] = view.def.v;
        const [dx, dy, dz] = view.def.dir;
        for (const segment of interpenetrationSegments) {
          const { a, b } = segment;
          const au = ux * a[0] + uy * a[1] + uz * a[2];
          const av = vx * a[0] + vy * a[1] + vz * a[2];
          const ad = dx * a[0] + dy * a[1] + dz * a[2];
          const bu = ux * b[0] + uy * b[1] + uz * b[2];
          const bv = vx * b[0] + vy * b[1] + vz * b[2];
          const bd = dx * b[0] + dy * b[1] + dz * b[2];
          if (Math.hypot(au - bu, av - bv) < 1e-6) continue;
          view.edgeCandidates.push({
            a: [au, av],
            b: [bu, bv],
            dA: ad,
            dB: bd,
            kind: 'intersection',
          });
        }
      }
    }

    // Curves carried by boolean results (retained from their input bodies).
    let embeddedJunctionCount = 0;
    for (const entry of geoms) {
      const { item, mesh } = entry;
      if (!item.junctionCurves?.length) continue;
      mesh.updateWorldMatrix(true, false);
      const m = mesh.matrixWorld.elements;
      embeddedJunctionCount += item.junctionCurves.length;
      for (const view of views) {
        if (!view.objRanges.has(item.id)) continue;
        const [ux, uy, uz] = view.def.u;
        const [vx, vy, vz] = view.def.v;
        const [dx, dy, dz] = view.def.dir;
        for (const segment of item.junctionCurves) {
          const points = [segment.a, segment.b];
          const projected = points.map((p) => {
            const wx = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
            const wy = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
            const wz = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
            return [
              ux * wx + uy * wy + uz * wz,
              vx * wx + vy * wy + vz * wz,
              dx * wx + dy * wy + dz * wz,
            ];
          });
          if (Math.hypot(projected[0][0] - projected[1][0], projected[0][1] - projected[1][1]) < 1e-6) continue;
          view.edgeCandidates.push({
            a: [projected[0][0], projected[0][1]],
            b: [projected[1][0], projected[1][1]],
            dA: projected[0][2],
            dB: projected[1][2],
            kind: 'intersection',
          });
        }
      }
    }

    for (const view of views) {
      if (!view.objRanges.size) continue;
      const occluded = makeOccluder(view, globalDiag);
      for (const edge of view.edgeCandidates) {
        const pieces = splitEdgeVisibility(edge.a, edge.b, edge.dA, edge.dB, occluded, globalDiag);
        for (const piece of pieces) {
          piece.kind = edge.kind || 'edge';
          view.segments.push(piece);
          if (piece.hidden) {
            view.hiddenCount += 1;
          } else {
            view.visibleCount += 1;
          }
        }
        edgeTotal += 1;
      }
    }

    // Engineering centre lines for revolved primitives.
    for (const entry of geoms) {
      const { item, mesh, data } = entry;
      if (!CIRCULAR_TYPES.has(item.type)) continue;
      const centerLocal = data.center;
      const halfY = Math.max(data.size[1] / 2, data.diag * 0.002);
      const isSphere = item.type === 'sphere';

      for (const view of views) {
        const range = view.objRanges.get(item.id);
        if (!range) continue;
        const [ux, uy, uz] = view.def.u;
        const [vx, vy, vz] = view.def.v;
        const m = mesh.matrixWorld.elements;
        const project = (x, y, z) => {
          const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
          const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
          const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
          return [ux * wx + uy * wy + uz * wz, vx * wx + vy * wy + vz * wz];
        };
        const A = project(centerLocal[0], centerLocal[1] - halfY, centerLocal[2]);
        const B = project(centerLocal[0], centerLocal[1] + halfY, centerLocal[2]);
        const axisLen = Math.hypot(B[0] - A[0], B[1] - A[1]);
        const objSpan = Math.hypot(range.uMax - range.uMin, range.vMax - range.vMin);
        if (isSphere || axisLen < objSpan * 0.02) {
          const uc = (range.uMin + range.uMax) / 2;
          const vc = (range.vMin + range.vMax) / 2;
          view.centerlines.push({ kind: 'cross', u: uc, v: vc, uMin: range.uMin, uMax: range.uMax, vMin: range.vMin, vMax: range.vMax });
        } else {
          view.centerlines.push({
            kind: 'line',
            au: A[0], av: A[1],
            bu: B[0], bv: B[1],
            u: (A[0] + B[0]) / 2,
            v: (A[1] + B[1]) / 2,
          });
        }
      }
    }

    // Automatic centre marks for circular rims on CSG results and imports.
    for (const entry of geoms) {
      const { item, mesh, data } = entry;
      if (CIRCULAR_TYPES.has(item.type) || !data.circles?.length) continue;
      mesh.updateWorldMatrix(true, false);
      const m = mesh.matrixWorld.elements;
      const nmat = new Matrix3().getNormalMatrix(mesh.matrixWorld);
      const detSign = mesh.matrixWorld.determinant() < 0 ? -1 : 1;

      for (const view of views) {
        if (!view.objRanges.has(item.id)) continue;
        const [ux, uy, uz] = view.def.u;
        const [vx, vy, vz] = view.def.v;
        const [dx, dy, dz] = view.def.dir;
        const project = (x, y, z) => {
          const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
          const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
          const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
          return [ux * wx + uy * wy + uz * wz, vx * wx + vy * wy + vz * wz];
        };

        for (const circle of data.circles) {
          const [nx, ny, nz] = circle.normal;
          const wnx = (nmat.elements[0] * nx + nmat.elements[3] * ny + nmat.elements[6] * nz) * detSign;
          const wny = (nmat.elements[1] * nx + nmat.elements[4] * ny + nmat.elements[7] * nz) * detSign;
          const wnz = (nmat.elements[2] * nx + nmat.elements[5] * ny + nmat.elements[8] * nz) * detSign;
          const facing = Math.abs(wnx * dx + wny * dy + wnz * dz);
          if (facing < 0.84) continue;

          let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
          for (const point of circle.points) {
            const p = project(point[0], point[1], point[2]);
            if (p[0] < uMin) uMin = p[0];
            if (p[0] > uMax) uMax = p[0];
            if (p[1] < vMin) vMin = p[1];
            if (p[1] > vMax) vMax = p[1];
          }
          if (!Number.isFinite(uMin) || uMax - uMin < 0.05 || vMax - vMin < 0.05) continue;
          view.centerlines.push({
            kind: 'cross',
            u: (uMin + uMax) / 2,
            v: (vMin + vMax) / 2,
            uMin, uMax, vMin, vMax,
          });
        }
      }
    }

    // Symmetry axes for every symmetric projected figure, including plates,
    // prisms, pyramids and boolean/imported bodies. Circular primitives keep
    // their standard centre marks from above to avoid drawing every symmetry
    // axis of an approximated circle.
    for (const entry of geoms) {
      const { item, mesh } = entry;
      const m = mesh.matrixWorld.elements;
      for (const view of views) {
        if (!view.objRanges.has(item.id)) continue;
        const linework = lineworkShapes.get(view.def.key)?.get(item.id);
        if (!linework) continue;
        // Symmetry belongs to the outer projected figure. Internal feature
        // edges (hole walls, step edges) must not cancel an otherwise valid
        // symmetry axis; fall back to full linework if a view has no
        // sufficiently complete silhouette.
        const shape = linework.outline.segments.length >= 3 ? linework.outline : linework.all;
        if (shape.segments.length < 3 || shape.segments.length > 12000) continue;
        if (!prepareLineworkShape(shape)) continue;
        if (hasFullCenterlineCross(view, shape)) continue;

        const directions = [];
        pushUniqueDirection(directions, 0, 1);
        pushUniqueDirection(directions, 1, 0);

        if (!CIRCULAR_TYPES.has(item.type)) {
          const projectDir = (x, y, z) => {
            const u = view.def.u[0] * x + view.def.u[1] * y + view.def.u[2] * z;
            const v = view.def.v[0] * x + view.def.v[1] * y + view.def.v[2] * z;
            if (Math.hypot(u, v) > 0.12) pushUniqueDirection(directions, u, v);
          };
          projectDir(m[0], m[1], m[2]);
          projectDir(m[4], m[5], m[6]);
          projectDir(m[8], m[9], m[10]);

          let meanU = 0;
          let meanV = 0;
          for (const [u, v] of shape.points) {
            meanU += u;
            meanV += v;
          }
          meanU /= shape.points.length;
          meanV /= shape.points.length;
          let cxx = 0;
          let cxy = 0;
          let cyy = 0;
          for (const [u, v] of shape.points) {
            const du = u - meanU;
            const dv = v - meanV;
            cxx += du * du;
            cxy += du * dv;
            cyy += dv * dv;
          }
          if (cxx + cyy > 1e-8) {
            const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
            pushUniqueDirection(directions, Math.cos(theta), Math.sin(theta));
            pushUniqueDirection(directions, -Math.sin(theta), Math.cos(theta));
          }
        }

        let added = 0;
        for (const [dx, dy] of directions) {
          if (added >= 2) break;
          const axis = findLineworkSymmetry(shape, dx, dy);
          if (!axis) continue;
          if (centerlineCoversAxis(view, axis, shape.tol)) continue;
          view.centerlines.push({
            kind: 'line',
            au: axis.au, av: axis.av,
            bu: axis.bu, bv: axis.bv,
            u: (axis.au + axis.bu) / 2,
            v: (axis.av + axis.bv) / 2,
          });
          added += 1;
        }
      }
    }

    for (const view of views) {
      if (!view.centerlines.length) continue;
      const seen = new Set();
      view.centerlines = view.centerlines.filter((line) => {
        if (line.kind !== 'cross') return true;
        const key = [
          Math.round(line.u * 20),
          Math.round(line.v * 20),
          Math.round((line.uMax - line.uMin) * 20),
          Math.round((line.vMax - line.vMin) * 20),
        ].join(':');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }

    return {
      empty: false,
      projection: method,
      views,
      extents: globalExtents,
      diag: globalDiag,
      triCount,
      edgeCount: edgeTotal,
      intersectionCount: interpenetrationSegments.length + embeddedJunctionCount,
      objectCount: drawables.length,
      generatedAt: new Date(),
    };
  }

  render(core, options = {}) {
    const mode = options.mode === 'thumb' ? 'thumb' : 'sheet';
    const withDimensions = mode === 'sheet' && options.dimensions !== false;
    const withHidden = options.hidden !== false;
    const withCenterlines = options.centerlines !== false;
    const projection = core?.projection || options.projection || 'first';

    if (!core || core.empty) {
      const w = mode === 'thumb' ? 320 : 420;
      const h = mode === 'thumb' ? 225 : 297;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="100%" height="100%" role="img" aria-label="暂无工程图"><rect width="${w}" height="${h}" fill="#ffffff"/><text x="${w / 2}" y="${h / 2}" text-anchor="middle" font-family="'Segoe UI','Microsoft YaHei',sans-serif" font-size="${mode === 'thumb' ? 8 : 6}" fill="#9aa4af">尚无可投影的实体</text></svg>`;
    }

    const isSheet = mode === 'sheet';
    const canvasW = isSheet ? 420 : 320;
    const canvasH = isSheet ? 297 : 225;
    // A3 layout: views use the free space left/above the title block. Keeping
    // the horizontal centre slightly left lets 1:1 fit where possible.
    const margin = isSheet
      ? { left: 25, top: 14, right: 355, bottom: 246 }
      : { left: 20, top: 16, right: 300, bottom: 198 };
    const area = {
      x: margin.left,
      y: margin.top,
      w: margin.right - margin.left,
      h: margin.bottom - margin.top,
    };
    const centerX = area.x + area.w / 2;
    const centerY = area.y + area.h / 2;
    const gap = isSheet ? 27 : 22;
    const ext = core.extents;
    const modelW = Math.max(ext.x, 1e-3);
    const modelH = Math.max(ext.y, 1e-3);
    const modelD = Math.max(ext.z, 1e-3);

    let scale = 1;
    if (isSheet) {
      const fitW = area.w - 8;
      const fitH = area.h - 4;
      for (const candidate of STANDARD_SCALES) {
        const bw = modelW * candidate + gap + modelD * candidate;
        const bh = modelH * candidate + gap + modelD * candidate;
        if (bw <= fitW && bh <= fitH) {
          scale = candidate;
          break;
        }
        scale = STANDARD_SCALES[STANDARD_SCALES.length - 1];
      }
    } else {
      const fitW = area.w;
      const fitH = area.h;
      const denomW = modelW + modelD;
      const denomH = modelH + modelD;
      scale = Math.min((fitW - gap) / denomW, (fitH - gap) / denomH);
      scale = clamp(scale, 0.002, 14);
    }

    const bw = modelW * scale + gap + modelD * scale;
    const bh = modelH * scale + gap + modelD * scale;
    const blockLeft = centerX - bw / 2;
    const blockTop = centerY - bh / 2;

    const front = core.views.find((v) => v.def.key === 'front');
    const top = core.views.find((v) => v.def.key === 'top');
    const side = core.views.find((v) => v.def.key === 'side');

    const frontCenterX = blockLeft + (modelW * scale) / 2;
    const sideCenterX = blockLeft + modelW * scale + gap + (modelD * scale) / 2;
    let frontCenterY;
    let topCenterY;
    if (projection === 'third') {
      topCenterY = blockTop + (modelD * scale) / 2;
      frontCenterY = blockTop + modelD * scale + gap + (modelH * scale) / 2;
    } else {
      frontCenterY = blockTop + (modelH * scale) / 2;
      topCenterY = blockTop + modelH * scale + gap + (modelD * scale) / 2;
    }

    const placements = new Map([
      [front, { cx: frontCenterX, cy: frontCenterY }],
      [top, { cx: frontCenterX, cy: topCenterY }],
      [side, { cx: sideCenterX, cy: frontCenterY }],
    ]);

    const renderedViews = [];
    for (const view of core.views) {
      const place = placements.get(view);
      if (!place) continue;
      const b = view.bbox;
      const uMid = (b.uMin + b.uMax) / 2;
      const vMid = (b.vMin + b.vMax) / 2;
      const tx = (u) => place.cx + (u - uMid) * scale;
      const ty = (v) => place.cy + (vMid - v) * scale;
      const pageBox = {
        left: tx(b.uMin),
        right: tx(b.uMax),
        top: ty(b.vMax),
        bottom: ty(b.vMin),
        cx: place.cx,
        cy: place.cy,
      };
      renderedViews.push({ view, pageBox, tx, ty, place });
    }

    const edgeWidth = isSheet ? 0.38 : 0.78;
    const hiddenWidth = isSheet ? 0.24 : 0.52;
    const centerWidth = isSheet ? 0.2 : 0.46;
    const dimWidth = isSheet ? 0.2 : 0.4;
    const fontMain = "'Segoe UI','Microsoft YaHei','PingFang SC','Noto Sans SC',Arial,sans-serif";
    const fontMono = "'Cascadia Mono','SFMono-Regular',Consolas,'Microsoft YaHei',monospace";

    const svg = [];
    svg.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasW} ${canvasH}" width="100%" height="100%" role="img" aria-label="零件三视图工程图">`);
    svg.push(`<style>
      .edge{fill:none;stroke:#1d2329;stroke-width:${edgeWidth};stroke-linecap:round;stroke-linejoin:round}
      .hidden{fill:none;stroke:#1d2329;stroke-width:${hiddenWidth};stroke-linecap:round;stroke-dasharray:${isSheet ? '2.2 1.25' : '3 1.8'};fill-rule:evenodd}
      .hidden-intersection{fill:none;stroke:#1d2329;stroke-width:${hiddenWidth};stroke-linecap:round;stroke-dasharray:${isSheet ? '2.8 1.35' : '3.6 1.7'}}
      .center{fill:none;stroke:#4b5560;stroke-width:${centerWidth};stroke-linecap:round;stroke-dasharray:${isSheet ? '7 1.6 1.1 1.6' : '8 2 1.4 2'}}
      .dim-line{fill:none;stroke:#2e3842;stroke-width:${dimWidth};stroke-linecap:round}
      .dimtext{font-family:${fontMain};font-size:${isSheet ? 3.1 : 4.3}px;fill:#161b20;font-weight:600;letter-spacing:.2px;paint-order:stroke;stroke:#ffffff;stroke-width:${isSheet ? 0.9 : 1.4};stroke-linejoin:round}
      .viewlabel{font-family:${fontMain};font-size:${isSheet ? 3.1 : 4.2}px;fill:#58636e;font-weight:600;letter-spacing:.55px}
      .viewsub{font-family:${fontMono};font-size:${isSheet ? 1.9 : 2.7}px;fill:#9a6c50;font-weight:600;letter-spacing:.8px}
      .note{font-family:${fontMain};font-size:2.35px;fill:#68737e;letter-spacing:.1px}
      .sheettext{font-family:${fontMain};fill:#1a2027}
      .mono{font-family:${fontMono}}
    </style>`);
    svg.push(`<rect width="${canvasW}" height="${canvasH}" fill="#ffffff"/>`);

    // Hidden contours first, centre lines, then internal intersection curves.
    // The last group is kept as its own dashed layer so a centreline cannot
    // obscure an invisible 相贯线; visible outlines still take precedence.
    for (const rv of renderedViews) {
      if (!withHidden) break;
      const path = this._segmentsToPath(
        rv.view.segments.filter((segment) => segment.hidden && segment.kind !== 'intersection'),
        true, rv.tx, rv.ty,
      );
      if (path) svg.push(`<path class="hidden" d="${path}"/>`);
    }
    if (withCenterlines) {
      for (const rv of renderedViews) {
        for (const line of rv.view.centerlines) {
          if (line.kind === 'cross') {
            const x1 = rv.tx(line.uMin);
            const x2 = rv.tx(line.uMax);
            const y1 = rv.ty(line.vMin);
            const y2 = rv.ty(line.vMax);
            const cx = rv.tx(line.u);
            const cy = rv.ty(line.v);
            const pad = isSheet ? 3 : 3.6;
            svg.push(`<path class="center" d="M${num(x1 - pad)} ${num(cy)}L${num(x2 + pad)} ${num(cy)}M${num(cx)} ${num(y1 - pad)}L${num(cx)} ${num(y2 + pad)}"/>`);
          } else {
            let dx = rv.tx(line.bu) - rv.tx(line.au);
            let dy = rv.ty(line.bv) - rv.ty(line.av);
            const len = Math.hypot(dx, dy) || 1;
            dx /= len; dy /= len;
            const pad = isSheet ? 3 : 3.6;
            const x1 = rv.tx(line.au) - dx * pad;
            const y1 = rv.ty(line.av) - dy * pad;
            const x2 = rv.tx(line.bu) + dx * pad;
            const y2 = rv.ty(line.bv) + dy * pad;
            svg.push(`<path class="center" d="M${num(x1)} ${num(y1)}L${num(x2)} ${num(y2)}"/>`);
          }
        }
      }
    }
    if (withHidden) {
      for (const rv of renderedViews) {
        const path = this._segmentsToPath(
          rv.view.segments.filter((segment) => segment.hidden && segment.kind === 'intersection'),
          true, rv.tx, rv.ty,
        );
        if (path) svg.push(`<path class="hidden-intersection" d="${path}"/>`);
      }
    }
    for (const rv of renderedViews) {
      const path = this._segmentsToPath(rv.view.segments, false, rv.tx, rv.ty);
      if (path) svg.push(`<path class="edge" d="${path}"/>`);
    }

    // View labels belong in the compact live thumbnail; a standard multi-view
    // sheet relies on its projection layout instead and stays uncluttered.
    if (!isSheet) {
      for (const rv of renderedViews) {
        const labelY = rv.pageBox.bottom + 9.5;
        svg.push(`<text class="viewlabel" x="${num(rv.pageBox.cx)}" y="${num(labelY)}" text-anchor="middle">${esc(rv.view.label)}</text>`);
      }
    }

    if (withDimensions) {
      const frontRV = renderedViews.find((rv) => rv.view.def.key === 'front');
      const sideRV = renderedViews.find((rv) => rv.view.def.key === 'side');
      const titleBlock = { left: 226, top: 244, right: 410, bottom: 286 };
      const collidesWithTitleBlock = (x1, x2, y) => (
        y + 3.5 > titleBlock.top
        && x2 > titleBlock.left
        && x1 < titleBlock.right
      );

      if (frontRV) {
        const pb = frontRV.pageBox;
        const widthVal = core.extents.x;
        const heightVal = core.extents.y;
        if (widthVal > 0.05) {
          const belowY = pb.bottom + 17.5;
          if (collidesWithTitleBlock(pb.left, pb.right, belowY)) {
            this._dimensionHorizontal(svg, pb.left, pb.right, pb.top - 13, widthVal, fontMain, pb.top, true);
          } else {
            this._dimensionHorizontal(svg, pb.left, pb.right, belowY, widthVal, fontMain, pb.bottom, false);
          }
        }
        if (heightVal > 0.05) {
          this._dimensionVertical(svg, pb.top, pb.bottom, pb.left - 16, heightVal, fontMain);
        }
      }
      if (sideRV) {
        const depthVal = core.extents.z;
        const pb = sideRV.pageBox;
        if (depthVal > 0.05) {
          const belowY = pb.bottom + 17.5;
          if (collidesWithTitleBlock(pb.left, pb.right, belowY)) {
            this._dimensionHorizontal(svg, pb.left, pb.right, pb.top - 13, depthVal, fontMain, pb.top, true);
          } else {
            this._dimensionHorizontal(svg, pb.left, pb.right, belowY, depthVal, fontMain, pb.bottom, false);
          }
        }
      }
    }

    if (isSheet) {
      this._renderSheetFurniture(svg, core, options, scale, {
        canvasW, canvasH, projection, fontMain, fontMono,
      });
    } else {
      svg.push(`<text x="${canvasW - 10}" y="${canvasH - 8}" text-anchor="end" font-family="${fontMono}" font-size="2.8" fill="#a7b0ba" letter-spacing=".6">LIVE PREVIEW · ${esc(projectionLabel(projection))}</text>`);
    }

    svg.push('</svg>');
    return svg.join('');
  }

  _segmentsToPath(segments, hidden, tx, ty) {
    let d = '';
    for (const seg of segments) {
      if (seg.hidden !== hidden) continue;
      const x1 = tx(seg.a[0]);
      const y1 = ty(seg.a[1]);
      const x2 = tx(seg.b[0]);
      const y2 = ty(seg.b[1]);
      if (Math.hypot(x2 - x1, y2 - y1) < 0.015) continue;
      d += `M${num(x1)} ${num(y1)}L${num(x2)} ${num(y2)}`;
    }
    return d;
  }

  _arrowPath(x, y, angle) {
    const len = 2.2;
    const half = 0.78;
    const x1 = x + len * Math.cos(angle);
    const y1 = y + len * Math.sin(angle);
    const px = -Math.sin(angle) * half;
    const py = Math.cos(angle) * half;
    return `M${num(x)} ${num(y)}L${num(x1 + px)} ${num(y1 + py)}L${num(x1 - px)} ${num(y1 - py)}Z`;
  }

  _dimensionHorizontal(svg, x1, x2, y, value, fontMain, refY, above = false) {
    if (x2 - x1 < 0.2) return;
    const dir = above ? -1 : 1;
    // Extension lines leave a small air gap at the object and overshoot the dim line.
    svg.push(`<path class="dim-line" d="M${num(x1)} ${num(refY + dir * 1.5)}L${num(x1)} ${num(y + dir * 2)}M${num(x2)} ${num(refY + dir * 1.5)}L${num(x2)} ${num(y + dir * 2)}"/>`);
    svg.push(`<path class="dim-line" d="M${num(x1)} ${num(y)}L${num(x2)} ${num(y)}"/>`);
    svg.push(`<path d="${this._arrowPath(x1, y, 0)}" fill="#2e3842"/>`);
    svg.push(`<path d="${this._arrowPath(x2, y, Math.PI)}" fill="#2e3842"/>`);
    const text = `${fmtLen(value)}`;
    svg.push(`<text class="dimtext" x="${num((x1 + x2) / 2)}" y="${num(y - 1.2)}" text-anchor="middle" font-family="${fontMain}">${text}</text>`);
  }

  _dimensionVertical(svg, yTop, yBottom, x, value, fontMain) {
    if (yBottom - yTop < 0.2) return;
    const refX = x + 16;
    svg.push(`<path class="dim-line" d="M${num(refX - 1.5)} ${num(yTop)}L${num(x - 2)} ${num(yTop)}M${num(refX - 1.5)} ${num(yBottom)}L${num(x - 2)} ${num(yBottom)}"/>`);
    svg.push(`<path class="dim-line" d="M${num(x)} ${num(yTop)}L${num(x)} ${num(yBottom)}"/>`);
    svg.push(`<path d="${this._arrowPath(x, yTop, Math.PI / 2)}" fill="#2e3842"/>`);
    svg.push(`<path d="${this._arrowPath(x, yBottom, -Math.PI / 2)}" fill="#2e3842"/>`);
    const text = `${fmtLen(value)}`;
    svg.push(`<text class="dimtext" transform="translate(${num(x - 1.2)} ${num((yTop + yBottom) / 2)}) rotate(-90)" text-anchor="middle" font-family="${fontMain}">${text}</text>`);
  }

  _renderSheetFurniture(svg, core, options, scale, meta) {
    const { canvasW, canvasH, projection, fontMain, fontMono } = meta;
    const frameX = 10;
    const frameY = 10;
    const frameW = canvasW - 20;
    const frameH = canvasH - 20;

    svg.push(`<rect x="${frameX}" y="${frameY}" width="${frameW}" height="${frameH}" fill="none" stroke="#1d2329" stroke-width="0.65"/>`);

    // Midpoint registration ticks on the sheet frame.
    const midX = canvasW / 2;
    const midY = canvasH / 2;
    svg.push(`<path d="M${midX - 2.2} ${frameY}H${midX + 2.2}M${midX - 2.2} ${frameY + frameH}H${midX + 2.2}M${frameX} ${midY - 2.2}V${midY + 2.2}M${frameX + frameW} ${midY - 2.2}V${midY + 2.2}" stroke="#6e7882" stroke-width=".45" fill="none"/>`);

    // Title block.
    const tbX = 228;
    const tbY = 246;
    const tbW = 180;
    const tbH = 38;
    svg.push(`<g>`);
    svg.push(`<rect x="${tbX}" y="${tbY}" width="${tbW}" height="${tbH}" fill="none" stroke="#1d2329" stroke-width=".5"/>`);
    svg.push(`<path d="M${tbX} ${tbY + 13}H${tbX + tbW}M${tbX} ${tbY + 26}H${tbX + tbW}M${tbX + 104} ${tbY}V${tbY + tbH}" stroke="#1d2329" stroke-width=".32" fill="none"/>`);

    const title = String(options.title || '零件工程图').slice(0, 15);
    const now = options.date || new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const compactDate = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const drawingNo = `LF-${compactDate}-${String(core.objectCount).padStart(2, '0')}`;

    svg.push(`<text x="${tbX + 4}" y="${tbY + 5.1}" font-family="${fontMain}" font-size="2.1" fill="#7a858f" letter-spacing=".7">名称 / TITLE</text>`);
    svg.push(`<text x="${tbX + 4}" y="${tbY + 11}" font-family="${fontMain}" font-size="3.9" fill="#1a2027" font-weight="700">${esc(title)}</text>`);
    svg.push(`<text x="${tbX + 4}" y="${tbY + 18.2}" font-family="${fontMain}" font-size="2.1" fill="#7a858f" letter-spacing=".7">图号 / DWG. NO.</text>`);
    svg.push(`<text x="${tbX + 35}" y="${tbY + 23.9}" font-family="${fontMono}" font-size="2.9" fill="#1a2027">${esc(drawingNo)}</text>`);
    svg.push(`<text x="${tbX + 4}" y="${tbY + 31.6}" font-family="${fontMain}" font-size="2.1" fill="#7a858f" letter-spacing=".7">投影法 / PROJECTION</text>`);
    svg.push(`<text x="${tbX + 40}" y="${tbY + 35.8}" font-family="${fontMain}" font-size="2.7" fill="#1a2027">${esc(projectionLabel(projection))}</text>`);
    svg.push(`<text x="${tbX + 85}" y="${tbY + 35.8}" font-family="${fontMain}" font-size="2.1" fill="#7a858f">单位</text>`);
    svg.push(`<text x="${tbX + 96}" y="${tbY + 35.8}" font-family="${fontMono}" font-size="2.7" fill="#1a2027">mm</text>`);

    svg.push(`<text x="${tbX + 108}" y="${tbY + 6}" font-family="${fontMain}" font-size="2.1" fill="#7a858f">比例 / SCALE</text>`);
    svg.push(`<text x="${tbX + 108}" y="${tbY + 12}" font-family="${fontMono}" font-size="4.2" fill="#1a2027" font-weight="700">${esc(fmtScale(scale))}</text>`);
    svg.push(`<text x="${tbX + 108}" y="${tbY + 18.8}" font-family="${fontMain}" font-size="2.1" fill="#7a858f">日期 / DATE</text>`);
    svg.push(`<text x="${tbX + 108}" y="${tbY + 24}" font-family="${fontMono}" font-size="2.8" fill="#1a2027">${esc(dateStr)}</text>`);
    svg.push(`<text x="${tbX + 108}" y="${tbY + 30.4}" font-family="${fontMain}" font-size="2.1" fill="#7a858f">设计 / DESIGNED BY</text>`);
    svg.push(`<text x="${tbX + 108}" y="${tbY + 35.8}" font-family="${fontMain}" font-size="2.8" fill="#1a2027" font-weight="600">LineForm 自动制图</text>`);
    svg.push(`<text x="${tbX + 174}" y="${tbY - 2.5}" text-anchor="end" font-family="${fontMono}" font-size="2" fill="#9a6c50" letter-spacing=".85">LINEFORM</text>`);
    svg.push(`</g>`);

    svg.push(`<text class="note" x="${frameX + 12}" y="${canvasH - 21}">未注尺寸单位：mm　·　未注公差按 GB/T 1804-m</text>`);
    svg.push(`<text class="note" x="${frameX + 12}" y="${canvasH - 16}">线型：粗实线—可见轮廓　虚线—不可见线　点画线—对称轴 / 中心线</text>`);
    svg.push(`<text class="note" x="${frameX + 12}" y="${canvasH - 11}">本图由 LINE FORM 根据三维模型自动生成，用于设计表达与校核。</text>`);
    svg.push(`<text x="${canvasW - 16}" y="${frameY + 7}" text-anchor="end" font-family="${fontMono}" font-size="2.3" fill="#9aa4af" letter-spacing=".8">A3 · ${canvasW} × ${canvasH} mm</text>`);
  }
}
