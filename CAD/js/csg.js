import { BufferGeometry, Float32BufferAttribute, Matrix4, Vector3 } from 'three';
import ManifoldModule from '../vendor/manifold/manifold.js';

/**
 * Solid boolean operations backed by Manifold (WASM).
 *
 * Manifold guarantees a closed, oriented 2-manifold result, which also makes
 * the engineering drawing's hidden-line topology reliable. Three.js primitive
 * geometries are welded and cleaned before being handed to the kernel.
 */

export const BOOLEAN_OPS = {
  union: {
    label: '并集',
    symbol: '∪',
    tip: '合并所选实体',
  },
  subtract: {
    label: '差集',
    symbol: '−',
    tip: '从第一个实体中减去其余实体',
  },
  intersect: {
    label: '交集',
    symbol: '∩',
    tip: '保留所选实体的公共部分',
  },
};

const WELD_EPSILON = 1e-6;
const SMOOTH_CREASE_COS = Math.cos((34 * Math.PI) / 180);

let kernelPromise = null;

function getKernel() {
  if (!kernelPromise) {
    kernelPromise = ManifoldModule({
      locateFile: (file) => new URL(`../vendor/manifold/${file}`, import.meta.url).href,
    }).then((module) => {
      module.setup();
      return module;
    });
  }
  return kernelPromise;
}

/** Start downloading/initialising the WASM kernel without blocking boot. */
export function warmupBooleanEngine() {
  return getKernel().then(() => true).catch((error) => {
    console.error('[Manifold] warmup failed', error);
    return false;
  });
}

function localToWorldGeometry(geometry, matrixWorld) {
  const pos = geometry.attributes.position;
  if (!pos) throw new Error('几何体没有顶点数据');
  const matrix = new Matrix4().copy(matrixWorld);
  const v = new Vector3();
  const world = new Float32Array(pos.count * 3);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];

  for (let i = 0; i < pos.count; i += 1) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(matrix);
    world[i * 3] = v.x;
    world[i * 3 + 1] = v.y;
    world[i * 3 + 2] = v.z;
    if (v.x < min[0]) min[0] = v.x;
    if (v.y < min[1]) min[1] = v.y;
    if (v.z < min[2]) min[2] = v.z;
    if (v.x > max[0]) max[0] = v.x;
    if (v.y > max[1]) max[1] = v.y;
    if (v.z > max[2]) max[2] = v.z;
  }

  const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
  const tolerance = Math.max(WELD_EPSILON, Math.min(0.01, diagonal * 1e-6));
  const cellSize = tolerance;
  const cellMap = new Map();
  const verts = [];
  const remap = new Uint32Array(pos.count);
  const findCell = (x, y, z) => `${x},${y},${z}`;

  for (let i = 0; i < pos.count; i += 1) {
    const x = world[i * 3];
    const y = world[i * 3 + 1];
    const z = world[i * 3 + 2];
    const cx = Math.floor(x / cellSize);
    const cy = Math.floor(y / cellSize);
    const cz = Math.floor(z / cellSize);
    let id = -1;

    for (let xx = cx - 1; xx <= cx + 1 && id < 0; xx += 1) {
      for (let yy = cy - 1; yy <= cy + 1 && id < 0; yy += 1) {
        for (let zz = cz - 1; zz <= cz + 1 && id < 0; zz += 1) {
          const bucket = cellMap.get(findCell(xx, yy, zz));
          if (!bucket) continue;
          for (const candidate of bucket) {
            const dx = verts[candidate * 3] - x;
            const dy = verts[candidate * 3 + 1] - y;
            const dz = verts[candidate * 3 + 2] - z;
            if (dx * dx + dy * dy + dz * dz <= tolerance * tolerance) {
              id = candidate;
              break;
            }
          }
        }
      }
    }

    if (id < 0) {
      id = verts.length / 3;
      verts.push(x, y, z);
      const key = findCell(cx, cy, cz);
      if (!cellMap.has(key)) cellMap.set(key, []);
      cellMap.get(key).push(id);
    }
    remap[i] = id;
  }

  const index = geometry.index;
  const indexCount = index ? index.count : pos.count;
  const reverseWinding = matrix.determinant() < 0;
  const triVerts = [];

  for (let i = 0; i < indexCount; i += 3) {
    const ia = index ? index.getX(i) : i;
    const ib = index ? index.getX(i + 1) : i + 1;
    const ic = index ? index.getX(i + 2) : i + 2;
    let a = remap[ia];
    let b = remap[ib];
    let c = remap[ic];
    if (a === b || b === c || c === a) continue;

    const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2];
    const bx = verts[b * 3], by = verts[b * 3 + 1], bz = verts[b * 3 + 2];
    const cx = verts[c * 3], cy = verts[c * 3 + 1], cz = verts[c * 3 + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    if (nx * nx + ny * ny + nz * nz < 1e-14) continue;

    if (reverseWinding) [b, c] = [c, b];
    triVerts.push(a, b, c);
  }

  return {
    verts: new Float32Array(verts),
    triVerts: new Uint32Array(triVerts),
    triangleCount: triVerts.length / 3,
  };
}

function makeInputManifold(kernel, object) {
  object.updateWorldMatrix(true, false);
  const converted = localToWorldGeometry(object.geometry, object.matrixWorld);
  if (!converted.triangleCount) throw new Error('几何体没有有效三角面');

  const mesh = new kernel.Mesh({
    numProp: 3,
    vertProperties: converted.verts,
    triVerts: converted.triVerts,
  });

  try {
    return new kernel.Manifold(mesh);
  } catch (firstError) {
    // Best-effort repair for nearly-manifold meshes (common with OBJ/STL).
    try {
      const changed = mesh.merge();
      if (changed) return new kernel.Manifold(mesh);
    } catch {
      // Fall through to the descriptive error below.
    }
    const name = object.name ? `“${object.name}”` : '所选实体';
    throw new Error(`${name}不是封闭的流形网格，无法参与布尔运算。请先修复破面或缝隙。`);
  }
}

/**
 * Build a renderable non-indexed geometry with crease-aware smooth normals.
 */
function manifoldToGeometry(meshData) {
  const { vertProperties, triVerts, numProp } = meshData;
  const triCount = triVerts.length / 3;
  if (!triCount) throw new Error('布尔运算结果为空');

  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);
  const faceNormals = new Float32Array(triCount * 3);
  const faceAreas = new Float32Array(triCount);
  const vertexFaces = new Array(vertProperties.length / numProp);

  const vx = (i) => vertProperties[i * numProp];
  const vy = (i) => vertProperties[i * numProp + 1];
  const vz = (i) => vertProperties[i * numProp + 2];

  for (let t = 0; t < triCount; t += 1) {
    const ia = triVerts[t * 3];
    const ib = triVerts[t * 3 + 1];
    const ic = triVerts[t * 3 + 2];
    const ax = vx(ia), ay = vy(ia), az = vz(ia);
    const bx = vx(ib), by = vy(ib), bz = vz(ib);
    const cx = vx(ic), cy = vy(ic), cz = vz(ic);
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    faceNormals[t * 3] = nx;
    faceNormals[t * 3 + 1] = ny;
    faceNormals[t * 3 + 2] = nz;
    faceAreas[t] = length * 0.5;

    for (const vertex of [ia, ib, ic]) {
      if (!vertexFaces[vertex]) vertexFaces[vertex] = [];
      vertexFaces[vertex].push(t);
    }
  }

  for (let t = 0; t < triCount; t += 1) {
    const nx = faceNormals[t * 3];
    const ny = faceNormals[t * 3 + 1];
    const nz = faceNormals[t * 3 + 2];
    const corners = [triVerts[t * 3], triVerts[t * 3 + 1], triVerts[t * 3 + 2]];

    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = corners[corner];
      let sx = 0, sy = 0, sz = 0;
      const faces = vertexFaces[vertex] || [];
      for (const otherFace of faces) {
        const ox = faceNormals[otherFace * 3];
        const oy = faceNormals[otherFace * 3 + 1];
        const oz = faceNormals[otherFace * 3 + 2];
        const dot = nx * ox + ny * oy + nz * oz;
        if (dot < SMOOTH_CREASE_COS) continue;
        const weight = faceAreas[otherFace] || 1;
        sx += ox * weight;
        sy += oy * weight;
        sz += oz * weight;
      }
      let smoothLen = Math.hypot(sx, sy, sz);
      if (smoothLen < 1e-9) {
        sx = nx; sy = ny; sz = nz; smoothLen = 1;
      }
      sx /= smoothLen;
      sy /= smoothLen;
      sz /= smoothLen;

      const out = t * 9 + corner * 3;
      positions[out] = vx(vertex);
      positions[out + 1] = vy(vertex);
      positions[out + 2] = vz(vertex);
      normals[out] = sx;
      normals[out + 1] = sy;
      normals[out + 2] = sz;
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.clearGroups();
  return geometry;
}

/**
 * Evaluate a chain of boolean operations.
 * @param {THREE.Mesh[]} objects selection order
 * @param {'union'|'subtract'|'intersect'} op
 * @returns {Promise<THREE.BufferGeometry>}
 */
export async function booleanObjects(objects, op) {
  if (!Array.isArray(objects) || objects.length < 2) {
    throw new Error('布尔运算至少需要选择两个实体');
  }
  if (!BOOLEAN_OPS[op]) throw new Error('未知的布尔运算');

  const vertices = objects.reduce(
    (sum, object) => sum + (object.geometry?.attributes?.position?.count || 0),
    0,
  );
  if (vertices > 500000) {
    throw new Error('模型顶点数量过多，请降低分段后再进行布尔运算。');
  }

  let kernel;
  try {
    kernel = await getKernel();
  } catch (error) {
    console.error('[Manifold]', error);
    throw new Error('几何内核加载失败，请刷新页面后重试。');
  }

  const { Manifold } = kernel;
  const allocated = new Set();
  const track = (manifold) => {
    allocated.add(manifold);
    return manifold;
  };

  try {
    const inputs = objects.map((object) => track(makeInputManifold(kernel, object)));
    let result;

    if (op === 'union') {
      result = track(Manifold.union(inputs));
    } else if (op === 'subtract') {
      result = track(Manifold.difference(inputs));
    } else if (op === 'intersect') {
      result = track(Manifold.intersection(inputs));
    } else {
      throw new Error('未知的布尔运算');
    }

    if (!result || result.isEmpty?.()) throw new Error('布尔运算结果为空');
    const meshData = result.getMesh();
    if (!meshData.triVerts?.length) throw new Error('布尔运算结果为空');
    return manifoldToGeometry(meshData);
  } catch (error) {
    console.error('[Boolean]', error);
    if (error?.message?.includes('流形') || error?.message?.includes('封闭')) throw error;
    throw new Error(`布尔运算失败：${error?.message || '请检查实体是否封闭'}`);
  } finally {
    for (const manifold of allocated) {
      try {
        manifold.delete();
      } catch {
        // Ignore double-delete during cleanup.
      }
    }
  }
}
