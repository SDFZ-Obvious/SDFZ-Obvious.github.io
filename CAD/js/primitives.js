import {
  BoxGeometry,
  CylinderGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';

/**
 * Parametric primitive definitions.  Every numeric parameter is exposed in the
 * inspector and rebuilt into real geometry as the user drags or types.
 */
export const PRIMITIVES = {
  box: {
    label: '六面体',
    hint: '长 · 宽 · 高',
    icon: 'box',
    params: [
      { key: 'width', label: '长度 X', short: 'X', min: 1, max: 600, step: 1, default: 90, unit: 'mm' },
      { key: 'height', label: '高度 Y', short: 'Y', min: 1, max: 600, step: 1, default: 55, unit: 'mm' },
      { key: 'depth', label: '宽度 Z', short: 'Z', min: 1, max: 600, step: 1, default: 70, unit: 'mm' },
    ],
  },
  prism: {
    label: '正 n 棱柱',
    hint: 'n 边等棱柱',
    icon: 'prism',
    params: [
      { key: 'sides', label: '边数 n', min: 3, max: 64, step: 1, default: 6, integer: true },
      { key: 'radius', label: '外接圆半径 R', min: 2, max: 400, step: 1, default: 42, unit: 'mm' },
      { key: 'height', label: '高度 h', min: 1, max: 600, step: 1, default: 70, unit: 'mm' },
    ],
  },
  pyramid: {
    label: '正 n 棱锥',
    hint: 'n 边等棱锥',
    icon: 'pyramid',
    params: [
      { key: 'sides', label: '边数 n', min: 3, max: 64, step: 1, default: 4, integer: true },
      { key: 'radius', label: '外接圆半径 R', min: 2, max: 400, step: 1, default: 48, unit: 'mm' },
      { key: 'height', label: '高度 h', min: 1, max: 600, step: 1, default: 78, unit: 'mm' },
    ],
  },
  frustum: {
    label: '正 n 棱台',
    hint: 'n 边截锥体',
    icon: 'frustum',
    params: [
      { key: 'sides', label: '边数 n', min: 3, max: 64, step: 1, default: 6, integer: true },
      { key: 'radiusTop', label: '顶部半径 R₁', min: 0.5, max: 400, step: 1, default: 26, unit: 'mm' },
      { key: 'radiusBottom', label: '底部半径 R₂', min: 0.5, max: 400, step: 1, default: 44, unit: 'mm' },
      { key: 'height', label: '高度 h', min: 1, max: 600, step: 1, default: 62, unit: 'mm' },
    ],
  },
  cylinder: {
    label: '圆柱',
    hint: '回转体',
    icon: 'cylinder',
    params: [
      { key: 'radius', label: '半径 R', min: 1, max: 400, step: 1, default: 36, unit: 'mm' },
      { key: 'height', label: '高度 h', min: 1, max: 600, step: 1, default: 76, unit: 'mm' },
      { key: 'segments', label: '圆周分段', min: 12, max: 128, step: 1, default: 64, integer: true, advanced: true },
    ],
  },
  cone: {
    label: '圆锥',
    hint: '回转锥体',
    icon: 'cone',
    params: [
      { key: 'radius', label: '底面半径 R', min: 1, max: 400, step: 1, default: 40, unit: 'mm' },
      { key: 'height', label: '高度 h', min: 1, max: 600, step: 1, default: 82, unit: 'mm' },
      { key: 'segments', label: '圆周分段', min: 12, max: 128, step: 1, default: 64, integer: true, advanced: true },
    ],
  },
  roundFrustum: {
    label: '圆台',
    hint: '截头圆锥',
    icon: 'roundFrustum',
    params: [
      { key: 'radiusTop', label: '顶部半径 R₁', min: 0.5, max: 400, step: 1, default: 23, unit: 'mm' },
      { key: 'radiusBottom', label: '底部半径 R₂', min: 0.5, max: 400, step: 1, default: 43, unit: 'mm' },
      { key: 'height', label: '高度 h', min: 1, max: 600, step: 1, default: 64, unit: 'mm' },
      { key: 'segments', label: '圆周分段', min: 12, max: 128, step: 1, default: 64, integer: true, advanced: true },
    ],
  },
  sphere: {
    label: '球',
    hint: '球面体',
    icon: 'sphere',
    params: [
      { key: 'radius', label: '半径 R', min: 1, max: 400, step: 1, default: 42, unit: 'mm' },
      { key: 'widthSegments', label: '经向分段', min: 12, max: 128, step: 1, default: 48, integer: true, advanced: true },
      { key: 'heightSegments', label: '纬向分段', min: 8, max: 96, step: 1, default: 32, integer: true, advanced: true },
    ],
  },
  torus: {
    label: '圆环',
    hint: '回转环体',
    icon: 'torus',
    params: [
      { key: 'radius', label: '中心半径 R', min: 3, max: 400, step: 1, default: 45, unit: 'mm' },
      { key: 'tube', label: '截面半径 r', min: 1, max: 200, step: 1, default: 14, unit: 'mm' },
      { key: 'radialSegments', label: '截面分段', min: 8, max: 64, step: 1, default: 24, integer: true, advanced: true },
      { key: 'tubularSegments', label: '圆周分段', min: 12, max: 160, step: 1, default: 80, integer: true, advanced: true },
    ],
  },
};

export function defaultParams(type) {
  const out = {};
  for (const def of PRIMITIVES[type].params) out[def.key] = def.default;
  return out;
}

function clampParam(def, value) {
  let v = Number(value);
  if (!Number.isFinite(v)) v = def.default;
  v = Math.min(def.max, Math.max(def.min, v));
  if (def.integer) v = Math.round(v);
  return v;
}

export function normalizeParams(type, params) {
  const def = PRIMITIVES[type];
  if (!def) return { ...params };
  const out = {};
  for (const p of def.params) out[p.key] = clampParam(p, params?.[p.key] ?? p.default);
  return out;
}

export function geometryHeight(type, params) {
  if (type === 'box') return params.height;
  if (type === 'sphere') return params.radius * 2;
  if (type === 'torus') return params.tube * 2;
  return params.height;
}

/** Geometry is centred at its local origin; the app lifts it onto the grid. */
export function buildGeometry(type, rawParams) {
  const p = normalizeParams(type, rawParams);
  let geometry;

  switch (type) {
    case 'box':
      geometry = new BoxGeometry(p.width, p.height, p.depth, 1, 1, 1);
      break;
    case 'prism':
      geometry = new CylinderGeometry(p.radius, p.radius, p.height, p.sides, 1, false);
      geometry.rotateY(Math.PI / p.sides);
      break;
    case 'pyramid':
      geometry = new CylinderGeometry(0, p.radius, p.height, p.sides, 1, false);
      geometry.rotateY(Math.PI / p.sides);
      break;
    case 'frustum':
      geometry = new CylinderGeometry(p.radiusTop, p.radiusBottom, p.height, p.sides, 1, false);
      geometry.rotateY(Math.PI / p.sides);
      break;
    case 'cylinder':
      geometry = new CylinderGeometry(p.radius, p.radius, p.height, p.segments, 1, false);
      break;
    case 'cone':
      geometry = new CylinderGeometry(0, p.radius, p.height, p.segments, 1, false);
      break;
    case 'roundFrustum':
      geometry = new CylinderGeometry(p.radiusTop, p.radiusBottom, p.height, p.segments, 1, false);
      break;
    case 'sphere':
      geometry = new SphereGeometry(p.radius, p.widthSegments, p.heightSegments);
      break;
    case 'torus':
      geometry = new TorusGeometry(p.radius, p.tube, p.radialSegments, p.tubularSegments);
      geometry.rotateX(Math.PI / 2);
      break;
    default:
      geometry = new BoxGeometry(50, 50, 50);
  }

  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.primitiveType = type;
  geometry.userData.primitiveParams = p;
  return { geometry, params: p };
}

/** Default seat height so new solids rest on the ground reference plane. */
export function restHeight(type, params) {
  if (type === 'box') return params.height / 2;
  if (type === 'sphere') return params.radius;
  if (type === 'torus') return params.tube;
  return params.height / 2;
}

/** Icon-friendly, stable colour for each new solid. */
export const SOLID_COLORS = [
  '#8fa1b6',
  '#d58a54',
  '#69a58e',
  '#c7796d',
  '#7f8bc4',
  '#b7a06b',
];

export function projectExtents(geometry, matrixWorld) {
  const bbox = geometry.boundingBox;
  if (!bbox) return null;
  const pts = [];
  for (let i = 0; i < 8; i += 1) {
    pts.push(new Vector3(
      i & 1 ? bbox.max.x : bbox.min.x,
      i & 2 ? bbox.max.y : bbox.min.y,
      i & 4 ? bbox.max.z : bbox.min.z,
    ).applyMatrix4(matrixWorld));
  }
  return pts;
}
