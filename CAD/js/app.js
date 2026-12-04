import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

import {
  PRIMITIVES,
  SOLID_COLORS,
  buildGeometry,
  defaultParams,
  normalizeParams,
  restHeight,
} from './primitives.js';
import { BOOLEAN_OPS, booleanObjects, warmupBooleanEngine } from './csg.js';
import { DrawingEngine, projectionLabel, computeIntersectionCurves } from './drawing.js';

/* =========================================================
   Constants & state
   ========================================================= */

const CARD_LABELS = {
  prism: 'n 棱柱',
  pyramid: 'n 棱锥',
  frustum: 'n 棱台',
};

const TYPE_ICONS = {
  box: 'box',
  prism: 'prism',
  pyramid: 'pyramid',
  frustum: 'frustum',
  cylinder: 'cylinder',
  cone: 'cone',
  roundFrustum: 'round-frustum',
  sphere: 'sphere',
  torus: 'torus',
  csg: 'csg',
  import: 'imported',
};

const TYPE_NAMES = {
  box: '六面体',
  prism: '正 n 棱柱',
  pyramid: '正 n 棱锥',
  frustum: '正 n 棱台',
  cylinder: '圆柱',
  cone: '圆锥',
  roundFrustum: '圆台',
  sphere: '球',
  torus: '圆环',
  csg: 'CSG 实体',
  import: '导入网格',
};

const RENDER_LABELS = {
  shaded: '实体阴影',
  flat: '无阴影',
  wireframe: '线框',
  transparent: '半透明',
};

const MATERIAL_PRESETS = [
  { id: 'steel', name: '冷轧钢', code: 'COLD ROLLED STEEL', color: '#8494a5', metalness: 0.8, roughness: 0.33 },
  { id: 'aluminium', name: '阳极铝', code: 'ANODISED ALUMINIUM', color: '#b3bcc6', metalness: 0.6, roughness: 0.4 },
  { id: 'brass', name: '拉丝黄铜', code: 'BRUSHED BRASS', color: '#bc8d4c', metalness: 0.86, roughness: 0.3 },
  { id: 'graphite', name: '石墨黑', code: 'GRAPHITE', color: '#3c4550', metalness: 0.3, roughness: 0.64 },
  { id: 'ceramic', name: '陶瓷白', code: 'CERAMIC', color: '#dfd9cd', metalness: 0.02, roughness: 0.5 },
  { id: 'orange', name: '工程橙', code: 'SAFETY ORANGE', color: '#c66131', metalness: 0.14, roughness: 0.55 },
];

const DEFAULT_MATERIAL = {
  color: '#8fa1b6',
  metalness: 0.72,
  roughness: 0.36,
  opacity: 1,
};

const VIEW_DIRECTIONS = {
  iso: new THREE.Vector3(1, 0.74, 1.14).normalize(),
  front: new THREE.Vector3(0, 0, 1),
  top: new THREE.Vector3(0, 1, 0.018).normalize(),
  left: new THREE.Vector3(-1, 0, 0),
  right: new THREE.Vector3(1, 0, 0),
  back: new THREE.Vector3(0, 0, -1),
};

const AXIS_COLORS = {
  x: '#e36b5d',
  y: '#58bd91',
  z: '#5e8fe5',
};

const ROUNDED_PRIMITIVES = new Set(['cylinder', 'cone', 'roundFrustum', 'sphere', 'torus']);

// These primitives are polyhedra: every facet must render as a distinct
// planar face. Their materials use flat shading instead of smoothing normals
// across corners.
const POLYHEDRAL_TYPES = new Set(['box', 'prism', 'pyramid', 'frustum']);

const drawingEngine = new DrawingEngine();

const state = {
  objects: [],
  selection: [],
  nextId: 1,
  nameCounters: {},
  renderMode: 'shaded',
  theme: 'dark',
  gridVisible: true,
  showRefPlanes: false,
  transformMode: 'translate',
  transformSpace: 'world',
  snap: false,
  projection: 'first',
  drawingDims: true,
  drawingHidden: true,
  drawingCenters: true,
  drawingCore: null,
  drawingDirty: true,
  drawingError: null,
  drawingOpen: false,
  previewCollapsed: false,
  busy: false,
  multiSelect: false,
  booleanPreview: null,
  demoEntryId: null,
  lastDrawingError: null,
};

const dom = {};
let renderer;
let scene;
let camera;
let controls;
let transformControls;
let modelGroup;
let gridRoot;
let gridMesh;
let gridMaterial;
let shadowCatcher;
let contactShadowGroup;
let contactShadowMaterial;
let contactShadowGeometry;
let contactShadowTexture;
let referencePlanes;
let referenceMaterial;
let worldAxes;
let selectionHelper;
let envTexture;
let keyLight;
let fillLight;
let rimLight;
let hemiLight;
let raycaster;
let pointerDownInfo = null;
let cameraTween = null;
let lastAxisQuaternion = new THREE.Quaternion();
let lastAxisUpdate = 0;
let drawingTimer = null;
let drawingBuildToken = 0;
let projectSheetTimer = null;
let dragDepth = 0;
let confirmResolver = null;
let lastFocusedElement = null;
let toastId = 0;

const HISTORY_LIMIT = 40;
const history = {
  undo: [],
  redo: [],
  group: null,
  limit: HISTORY_LIMIT,
};
const trackedGeometries = new Set();

/* =========================================================
   Utilities
   ========================================================= */

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function svgIcon(name, cls = 'icon') {
  return `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function fmt(value, decimals = 1) {
  if (!Number.isFinite(value)) return '0';
  const p = 10 ** decimals;
  const rounded = Math.round(value * p) / p;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function compactNumber(value) {
  const n = Math.round(value);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function triangleCount(mesh) {
  const geo = mesh?.geometry;
  if (!geo?.attributes?.position) return 0;
  return Math.floor((geo.index ? geo.index.count : geo.attributes.position.count) / 3);
}

function sceneTriangleCount() {
  return state.objects.reduce((sum, entry) => sum + triangleCount(entry.mesh), 0);
}

function nextObjectId() {
  const id = `entity-${state.nextId}`;
  state.nextId += 1;
  return id;
}

function nextObjectName(type) {
  if (type === 'csg') {
    state.nameCounters.csg = (state.nameCounters.csg || 0) + 1;
    return `布尔实体 ${state.nameCounters.csg}`;
  }
  const label = TYPE_NAMES[type] || '实体';
  state.nameCounters[type] = (state.nameCounters[type] || 0) + 1;
  return `${label} ${state.nameCounters[type]}`;
}

function objectIcon(entry) {
  return TYPE_ICONS[entry.type] || 'box';
}

function getEntry(id) {
  return state.objects.find((entry) => entry.id === id) || null;
}

function selectedEntries() {
  return state.selection.map(getEntry).filter(Boolean);
}

function updateMultiSelectUI() {
  if (dom.multiSelectBtn) {
    dom.multiSelectBtn.classList.toggle('active', state.multiSelect);
    dom.multiSelectBtn.setAttribute('aria-pressed', String(state.multiSelect));
    dom.multiSelectBtn.disabled = state.busy || Boolean(state.booleanPreview);
  }
  document.body.classList.toggle('multi-select-mode', state.multiSelect);
}

function setMultiSelect(enabled, { announce = true } = {}) {
  const next = Boolean(enabled);
  if (state.multiSelect === next) {
    updateMultiSelectUI();
    return;
  }
  state.multiSelect = next;
  updateMultiSelectUI();
  renderSceneList();
  updateBooleanUI();
  if (announce) {
    showToast(
      next ? '多选模式已开启 · 依次点击实体加选' : '已退出多选模式',
      'info',
      1900,
    );
  }
}

function isTextEditing(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function isFreeTextEntry(target) {
  if (!target) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA') return true;
  if (target.tagName !== 'INPUT') return false;
  return ['text', 'search', 'email', 'url', 'tel', 'password'].includes(target.type);
}

function safeFilename(value, fallback = 'lineform-part') {
  const cleaned = String(value || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .slice(0, 60);
  return cleaned || fallback;
}

function getProjectName() {
  return (dom.projectName?.value || '').trim() || '未命名零件';
}

function updateDocumentTitle() {
  document.title = `${getProjectName()} · LineForm 线构`;
}

/* =========================================================
   Undo / redo history
   ========================================================= */

function cloneJson(value) {
  if (value == null) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

/**
 * A scene snapshot shares immutable geometry objects between history entries
 * and only stores editable state. This keeps undo cheap even for imported
 * meshes; geometry is released once no snapshot references it.
 */
function captureSceneSnapshot() {
  const objects = state.objects.map((entry) => {
    const mesh = entry.mesh;
    return {
      id: entry.id,
      type: entry.type,
      name: entry.name,
      geometry: mesh.geometry,
      params: entry.params ? { ...entry.params } : null,
      baseColor: entry.baseColor,
      metalness: entry.metalness,
      roughness: entry.roughness,
      opacity: entry.opacity,
      doubleSided: entry.doubleSided,
      flatShading: Boolean(entry.flatShading),
      visible: mesh.visible,
      autoGround: Boolean(entry.autoGround),
      source: cloneJson(entry.source),
      junctionCurves: cloneJson(entry.junctionCurves || []),
      position: mesh.position.toArray(),
      rotation: [mesh.rotation.x, mesh.rotation.y, mesh.rotation.z],
      scale: mesh.scale.toArray(),
    };
  });
  return {
    objects,
    selection: [...state.selection],
    projectName: dom.projectName?.value ?? '',
    nextId: state.nextId,
    nameCounters: { ...state.nameCounters },
    demoEntryId: state.demoEntryId,
    signature: sceneSignature(),
  };
}

function sceneSignature() {
  const objects = state.objects.map((entry) => {
    const mesh = entry.mesh;
    return [
      entry.id,
      entry.type,
      entry.name,
      mesh.geometry.uuid,
      mesh.visible,
      entry.autoGround,
      entry.flatShading,
      mesh.position.x, mesh.position.y, mesh.position.z,
      mesh.rotation.x, mesh.rotation.y, mesh.rotation.z,
      mesh.scale.x, mesh.scale.y, mesh.scale.z,
      entry.baseColor,
      entry.metalness,
      entry.roughness,
      entry.opacity,
      entry.doubleSided,
      entry.junctionCurves?.length || 0,
      entry.params ? Object.entries(entry.params).sort(([a], [b]) => a.localeCompare(b)) : null,
    ];
  });
  return JSON.stringify([dom.projectName?.value ?? '', objects]);
}

function updateHistoryUI() {
  if (!dom.undoBtn || !dom.redoBtn) return;
  dom.undoBtn.disabled = state.busy || history.undo.length === 0;
  dom.redoBtn.disabled = state.busy || history.redo.length === 0;
  dom.undoBtn.title = history.undo.length
    ? `撤销 (Ctrl+Z) · ${history.undo.length} 步`
    : '没有可撤销的操作';
  dom.redoBtn.title = history.redo.length
    ? `重做 (Ctrl+Y / Ctrl+Shift+Z) · ${history.redo.length} 步`
    : '没有可重做的操作';
}

function releaseUnreferencedGeometries() {
  const live = new Set();
  for (const entry of state.objects) {
    if (entry.mesh?.geometry) live.add(entry.mesh.geometry);
  }
  const snapshots = [...history.undo, ...history.redo];
  if (history.group?.snapshot) snapshots.push(history.group.snapshot);
  for (const snapshot of snapshots) {
    for (const record of snapshot.objects) {
      if (record.geometry) live.add(record.geometry);
    }
  }
  for (const geometry of [...trackedGeometries]) {
    if (live.has(geometry)) continue;
    try {
      geometry.dispose();
    } catch {
      // Rendering resources may already have been released.
    }
    trackedGeometries.delete(geometry);
  }
}

function pushHistorySnapshot(snapshot) {
  if (!snapshot) return;
  history.undo.push(snapshot);
  while (history.undo.length > history.limit) history.undo.shift();
  history.redo.length = 0;
  releaseUnreferencedGeometries();
  updateHistoryUI();
}

function commitDiscreteHistory(snapshot) {
  if (!snapshot) return false;
  if (snapshot.signature === sceneSignature()) return false;
  pushHistorySnapshot(snapshot);
  return true;
}

function beginDiscreteHistory() {
  endHistoryGroup();
  return captureSceneSnapshot();
}

function beginHistoryGroup(key) {
  if (history.group?.key === key) return;
  if (history.group) endHistoryGroup();
  history.group = {
    key,
    snapshot: captureSceneSnapshot(),
  };
}

function endHistoryGroup(key = null) {
  if (!history.group) return false;
  if (key && history.group.key !== key) return false;
  const snapshot = history.group.snapshot;
  history.group = null;
  if (snapshot.signature === sceneSignature()) return false;
  pushHistorySnapshot(snapshot);
  return true;
}

function resetHistory() {
  history.undo.length = 0;
  history.redo.length = 0;
  history.group = null;
  for (const entry of state.objects) {
    if (entry.mesh?.geometry) trackedGeometries.add(entry.mesh.geometry);
  }
  releaseUnreferencedGeometries();
  updateHistoryUI();
}

function removeCurrentObjectsForRestore() {
  if (transformControls) transformControls.detach();
  for (const entry of state.objects) {
    disposeWireOverlay(entry);
    if (entry.shadowPlane) {
      contactShadowGroup?.remove(entry.shadowPlane);
      entry.shadowPlane = null;
    }
    modelGroup.remove(entry.mesh);
    entry.mesh.material?.dispose();
    // Geometry is intentionally retained: snapshots may still reference it.
  }
  state.objects = [];
  state.selection = [];
}

function createEntryFromSnapshot(record) {
  const entry = {
    id: record.id,
    type: record.type,
    name: record.name,
    params: record.params ? { ...record.params } : null,
    baseColor: record.baseColor,
    metalness: record.metalness,
    roughness: record.roughness,
    opacity: record.opacity,
    doubleSided: Boolean(record.doubleSided),
    flatShading: Boolean(record.flatShading),
    visible: record.visible !== false,
    autoGround: Boolean(record.autoGround),
    source: cloneJson(record.source),
    junctionCurves: cloneJson(record.junctionCurves || []),
    mesh: null,
    material: null,
    shadowPlane: null,
    wireOverlay: null,
  };
  const material = createMaterial(entry);
  const mesh = new THREE.Mesh(record.geometry, material);
  mesh.position.fromArray(record.position);
  mesh.rotation.set(record.rotation[0], record.rotation[1], record.rotation[2]);
  mesh.scale.fromArray(record.scale);
  mesh.visible = entry.visible;
  mesh.name = entry.name;
  mesh.userData.entryId = entry.id;
  entry.mesh = mesh;
  entry.material = material;
  trackedGeometries.add(record.geometry);
  modelGroup.add(mesh);
  return entry;
}

function restoreSceneSnapshot(snapshot) {
  removeCurrentObjectsForRestore();
  state.nextId = snapshot.nextId;
  state.nameCounters = { ...snapshot.nameCounters };
  state.demoEntryId = snapshot.demoEntryId ?? null;
  dom.projectName.value = snapshot.projectName ?? '未命名零件';
  for (const record of snapshot.objects) {
    const entry = createEntryFromSnapshot(record);
    state.objects.push(entry);
    createContactShadow(entry);
    applyEntryAppearance(entry);
  }
  state.selection = snapshot.selection.filter((id) => state.objects.some((entry) => entry.id === id));
  state.drawingError = null;
  state.lastDrawingError = null;
  updateDocumentTitle();
  refreshSceneUI({ drawing: true });
  syncSelectionVisuals();
  scheduleDrawing(30);
  updateHistoryUI();
}

function undoScene() {
  if (state.busy || state.booleanPreview || transformControls?.dragging) return;
  endHistoryGroup();
  if (!history.undo.length) return;
  const current = captureSceneSnapshot();
  const target = history.undo.pop();
  history.redo.push(current);
  if (history.redo.length > history.limit) history.redo.shift();
  restoreSceneSnapshot(target);
  releaseUnreferencedGeometries();
  updateHistoryUI();
  showToast('已撤销上一步操作', 'info', 1500);
}

function redoScene() {
  if (state.busy || state.booleanPreview || transformControls?.dragging) return;
  endHistoryGroup();
  if (!history.redo.length) return;
  const current = captureSceneSnapshot();
  const target = history.redo.pop();
  history.undo.push(current);
  if (history.undo.length > history.limit) history.undo.shift();
  restoreSceneSnapshot(target);
  releaseUnreferencedGeometries();
  updateHistoryUI();
  showToast('已重做操作', 'info', 1500);
}

/* =========================================================
   Boot
   ========================================================= */

function cacheDom() {
  const ids = [
    'projectName', 'newBtn', 'importBtn', 'themeBtn', 'helpBtn', 'openDrawingBtn',
    'undoBtn', 'redoBtn',
    'leftDrawerBtn', 'rightDrawerBtn', 'primitiveGrid', 'booleanBar', 'booleanSelectionCount',
    'multiSelectBtn', 'booleanPreviewBar', 'booleanPreviewSymbol', 'booleanPreviewKicker',
    'booleanPreviewTitle', 'booleanPreviewSub', 'booleanPreviewLegend', 'booleanPreviewCancel',
    'booleanPreviewConfirm',
    'sceneList', 'sceneCount', 'clearSelectionBtn', 'stage', 'viewport',
    'gridToggle', 'refPlanesToggle', 'transformDock', 'spaceToggle', 'snapToggle',
    'axisWidget', 'axisGizmo', 'previewCard', 'previewProjection', 'previewCollapse',
    'previewExpand', 'previewSvg', 'previewMeta', 'emptyState', 'emptyImportBtn',
    'loadingOverlay', 'loadingTitle', 'loadingSub', 'dropOverlay', 'inspector',
    'closeRightDrawerBtn', 'statusMode', 'statusProjection', 'statusCounts', 'statusTris',
    'fileInput', 'toastStack', 'drawingModal', 'drawingTitle', 'drawingMethodTag',
    'drawingProjection', 'drawingDims', 'drawingHidden', 'drawingCenters', 'drawingSheet',
    'downloadSvgBtn', 'exportPngBtn', 'printBtn', 'closeDrawingBtn', 'drawingPaperWrap',
    'helpModal', 'confirmModal', 'confirmTitle', 'confirmMessage', 'confirmOkBtn',
    'confirmCancelBtn', 'drawerHelpBtn',
  ];
  for (const id of ids) dom[id] = $(id);
  dom.appHeader = document.querySelector('.app-header');
  dom.leftPanel = document.getElementById('leftPanel');
  dom.rightPanel = document.getElementById('rightPanel');
  dom.renderModeButtons = Array.from(document.querySelectorAll('[data-render-mode]'));
  dom.viewButtons = Array.from(document.querySelectorAll('[data-view]'));
  dom.transformModeButtons = Array.from(document.querySelectorAll('[data-transform-mode]'));
}

async function init() {
  cacheDom();

  let saved = null;
  try {
    saved = localStorage.getItem('lineform-theme');
  } catch {
    saved = null;
  }
  state.theme = saved === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = state.theme;

  renderPrimitiveGrid();

  try {
    setupThree();
    bindStaticEvents();
  } catch (error) {
    console.error(error);
    dom.loadingOverlay.hidden = false;
    dom.loadingTitle.textContent = '无法初始化 3D 视窗';
    dom.loadingSub.textContent = '请确认浏览器已启用硬件加速与 WebGL 2';
    dom.toastStack.innerHTML = '';
    showToast('3D 视窗初始化失败，请尝试更新浏览器或启用 WebGL。', 'error', 9000);
    return;
  }

  applyTheme(state.theme, { persist: true });
  warmupBooleanEngine();
  resizeViewport();
  updateRenderModeButtons();
  updateRenderModeUI();
  updateTransformDock();
  updateStatus();
  updateBooleanUI();
  updateEmptyState();
  renderSceneList();
  renderInspector();
  updatePreviewShell();
  updateHistoryUI();
  updateDocumentTitle();

  requestAnimationFrame(animate);
  bootStarterScene();
}

function bindStaticEvents() {
  dom.primitiveGrid.addEventListener('click', (event) => {
    const button = event.target.closest('[data-primitive]');
    if (!button) return;
    createPrimitive(button.dataset.primitive);
  });

  dom.emptyState.addEventListener('click', (event) => {
    const create = event.target.closest('[data-create]');
    if (create) createPrimitive(create.dataset.create);
  });

  dom.emptyImportBtn.addEventListener('click', () => dom.fileInput.click());
  dom.importBtn.addEventListener('click', () => dom.fileInput.click());
  dom.fileInput.addEventListener('change', () => {
    const files = dom.fileInput.files;
    if (files?.length) handleImportFiles(Array.from(files));
    dom.fileInput.value = '';
  });

  dom.undoBtn.addEventListener('click', undoScene);
  dom.redoBtn.addEventListener('click', redoScene);
  dom.newBtn.addEventListener('click', requestNewScene);
  dom.themeBtn.addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });
  dom.helpBtn.addEventListener('click', openHelp);
  dom.drawerHelpBtn.addEventListener('click', openHelp);
  dom.openDrawingBtn.addEventListener('click', openDrawingModal);

  dom.projectName.addEventListener('focus', () => {
    beginHistoryGroup('project-name');
  });
  dom.projectName.addEventListener('input', () => {
    beginHistoryGroup('project-name');
    updateDocumentTitle();
    dom.drawingTitle.textContent = getProjectName();
    if (state.drawingOpen) {
      clearTimeout(projectSheetTimer);
      projectSheetTimer = setTimeout(() => {
        if (state.drawingOpen) renderDrawingSheet();
      }, 260);
    }
  });
  dom.projectName.addEventListener('change', () => endHistoryGroup('project-name'));
  dom.projectName.addEventListener('blur', () => endHistoryGroup('project-name'));
  dom.projectName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') dom.projectName.blur();
  });

  dom.leftDrawerBtn.addEventListener('click', () => toggleDrawer('left'));
  dom.rightDrawerBtn.addEventListener('click', () => toggleDrawer('right'));
  dom.closeRightDrawerBtn.addEventListener('click', () => toggleDrawer(''));

  dom.booleanBar.addEventListener('click', (event) => {
    const button = event.target.closest('[data-op]');
    if (!button || button.disabled) return;
    startBooleanPreview(button.dataset.op, button);
  });

  dom.multiSelectBtn.addEventListener('click', () => {
    setMultiSelect(!state.multiSelect);
  });
  dom.booleanPreviewCancel.addEventListener('click', () => cancelBooleanPreview());
  dom.booleanPreviewConfirm.addEventListener('click', () => confirmBooleanPreview());

  dom.clearSelectionBtn.addEventListener('click', () => {
    setSelection([]);
  });

  dom.sceneList.addEventListener('click', (event) => {
    if (state.booleanPreview) return;
    const eye = event.target.closest('[data-action="visibility"]');
    const item = event.target.closest('[data-id]');
    if (!item) return;
    if (eye) {
      toggleObjectVisibility(item.dataset.id);
      return;
    }
    const additive = state.multiSelect || event.ctrlKey || event.metaKey || event.shiftKey;
    setSelection([item.dataset.id], { additive });
  });
  dom.sceneList.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (state.booleanPreview) return;
    const item = event.target.closest('[data-id]');
    if (!item) return;
    event.preventDefault();
    const additive = state.multiSelect || event.ctrlKey || event.metaKey || event.shiftKey;
    setSelection([item.dataset.id], { additive });
  });

  for (const button of dom.renderModeButtons) {
    button.addEventListener('click', () => setRenderMode(button.dataset.renderMode));
  }

  dom.gridToggle.addEventListener('click', () => {
    state.gridVisible = !state.gridVisible;
    if (gridRoot) gridRoot.visible = state.gridVisible;
    dom.gridToggle.classList.toggle('active', state.gridVisible);
    dom.gridToggle.setAttribute('aria-pressed', String(state.gridVisible));
    showToast(state.gridVisible ? '世界网格已显示' : '世界网格已隐藏', 'info', 1400);
  });

  dom.refPlanesToggle.addEventListener('click', () => {
    state.showRefPlanes = !state.showRefPlanes;
    if (referencePlanes) referencePlanes.visible = state.showRefPlanes;
    dom.refPlanesToggle.classList.toggle('active', state.showRefPlanes);
    dom.refPlanesToggle.setAttribute('aria-pressed', String(state.showRefPlanes));
  });

  dom.viewButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const view = button.dataset.view;
      if (view === 'fit') {
        focusContent();
        setActiveView(null);
        return;
      }
      setActiveView(view);
      focusContent({ direction: VIEW_DIRECTIONS[view] || VIEW_DIRECTIONS.iso });
    });
  });

  for (const button of dom.transformModeButtons) {
    button.addEventListener('click', () => setTransformMode(button.dataset.transformMode));
  }

  dom.spaceToggle.addEventListener('click', () => {
    state.transformSpace = state.transformSpace === 'world' ? 'local' : 'world';
    if (transformControls) transformControls.setSpace(state.transformSpace);
    dom.spaceToggle.textContent = state.transformSpace === 'world' ? '世界' : '局部';
    dom.spaceToggle.classList.toggle('is-local', state.transformSpace === 'local');
    dom.spaceToggle.title = state.transformSpace === 'world' ? '当前：世界坐标系，点击切换局部' : '当前：局部坐标系，点击切换世界';
  });

  dom.snapToggle.addEventListener('click', () => {
    state.snap = !state.snap;
    dom.snapToggle.classList.toggle('active', state.snap);
    dom.snapToggle.setAttribute('aria-pressed', String(state.snap));
    if (transformControls) {
      transformControls.translationSnap = state.snap ? 1 : null;
      transformControls.rotationSnap = state.snap ? THREE.MathUtils.degToRad(15) : null;
      transformControls.scaleSnap = state.snap ? 0.05 : null;
    }
    showToast(state.snap ? '磁性吸附：1 mm / 15° / 5%' : '磁性吸附已关闭', 'info', 1600);
  });

  dom.previewCollapse.addEventListener('click', () => {
    state.previewCollapsed = !state.previewCollapsed;
    dom.previewCard.classList.toggle('is-collapsed', state.previewCollapsed);
    dom.previewCollapse.title = state.previewCollapsed ? '展开缩略图' : '收起缩略图';
    dom.previewCollapse.setAttribute('aria-label', state.previewCollapsed ? '展开缩略图' : '收起缩略图');
  });

  dom.previewExpand.addEventListener('click', () => {
    if (state.previewCollapsed) {
      state.previewCollapsed = false;
      dom.previewCard.classList.remove('is-collapsed');
    }
    openDrawingModal();
  });

  bindDrawingModalEvents();
  bindHelpAndConfirmEvents();
  bindDropEvents();
  bindKeyboardEvents();
  bindStagePointerEvents();

  if (window.ResizeObserver) {
    new ResizeObserver(() => resizeViewport()).observe(dom.viewport);
  }
  window.addEventListener('resize', resizeViewport);
}

/* =========================================================
   Three.js scene
   ========================================================= */

function setupThree() {
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.98;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.setAttribute('aria-label', '三维建模视窗，左键旋转，右键平移，滚轮缩放');
  dom.viewport.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(38, 1, 0.5, 8000);
  camera.position.set(220, 175, 260);
  camera.lookAt(0, 35, 0);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 32, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.minDistance = 12;
  controls.maxDistance = 3000;
  controls.maxPolarAngle = Math.PI * 0.975;
  controls.minPolarAngle = 0.005;
  controls.screenSpacePanning = true;
  controls.zoomToCursor = true;
  controls.addEventListener('start', () => {
    if (!cameraTween) setActiveView(null);
  });

  raycaster = new THREE.Raycaster();
  modelGroup = new THREE.Group();
  modelGroup.name = 'MODEL';
  scene.add(modelGroup);

  setupEnvironment();
  setupLights();
  buildGrid();
  buildContactShadowResources();
  buildReferencePlanes();
  buildWorldAxes();

  selectionHelper = new THREE.Box3Helper(new THREE.Box3(), 0xff8a4c);
  selectionHelper.visible = false;
  selectionHelper.material.transparent = true;
  selectionHelper.material.opacity = 0.58;
  selectionHelper.material.depthTest = false;
  selectionHelper.material.depthWrite = false;
  selectionHelper.material.toneMapped = false;
  selectionHelper.renderOrder = 30;
  scene.add(selectionHelper);

  transformControls = new TransformControls(camera, renderer.domElement);
  transformControls.setSize(0.82);
  transformControls.setMode('translate');
  transformControls.setSpace('world');
  transformControls.enabled = true;
  scene.add(transformControls);

  transformControls.addEventListener('dragging-changed', (event) => {
    controls.enabled = !event.value;
    const entryId = transformControls.object?.userData?.entryId;
    if (event.value) {
      if (entryId) beginHistoryGroup(`transform:${entryId}`);
    } else {
      syncTransformFieldsFromSelection();
      updateSelectionHelper();
      scheduleDrawing(60);
      if (entryId) endHistoryGroup(`transform:${entryId}`);
    }
  });

  transformControls.addEventListener('objectChange', () => {
    const entry = getEntry(transformControls.object?.userData?.entryId);
    if (entry) entry.autoGround = false;
    syncTransformFieldsFromSelection();
    updateSelectionHelper();
    scheduleDrawing(110);
  });

  transformControls.addEventListener('change', () => {
    // TransformControls may hide its gizmo near the camera; keep the state fresh.
  });

  setTransformMode(state.transformMode);
  updateTransformDock();
}

function setupEnvironment() {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new RoomEnvironment(renderer);
    envTexture = pmrem.fromScene(envScene, 0.04).texture;
    scene.environment = envTexture;
    envScene.traverse((child) => {
      if (child.geometry) child.geometry.dispose?.();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose?.());
        else child.material.dispose?.();
      }
    });
    pmrem.dispose();
  } catch (error) {
    console.warn('Environment unavailable:', error);
  }
}

function setupLights() {
  hemiLight = new THREE.HemisphereLight(0xc9dcf1, 0x15191e, 0.56);
  scene.add(hemiLight);

  keyLight = new THREE.DirectionalLight(0xfff0df, 1.9);
  keyLight.position.set(260, 380, 290);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.left = -340;
  keyLight.shadow.camera.right = 340;
  keyLight.shadow.camera.top = 340;
  keyLight.shadow.camera.bottom = -340;
  keyLight.shadow.camera.near = 20;
  keyLight.shadow.camera.far = 1400;
  keyLight.shadow.bias = -0.00025;
  keyLight.shadow.normalBias = 0.045;
  keyLight.target.position.set(0, 20, 0);
  scene.add(keyLight);
  scene.add(keyLight.target);

  fillLight = new THREE.DirectionalLight(0x9dc4ff, 0.64);
  fillLight.position.set(-260, 170, -130);
  scene.add(fillLight);

  rimLight = new THREE.DirectionalLight(0xffb887, 0.4);
  rimLight.position.set(-170, 250, 250);
  scene.add(rimLight);
}

function buildGrid() {
  gridRoot = new THREE.Group();
  gridRoot.name = 'WORLD_GRID';
  scene.add(gridRoot);

  gridMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uMinorColor: { value: new THREE.Color('#293642') },
      uMajorColor: { value: new THREE.Color('#445567') },
      uOpacity: { value: 0.68 },
      uFadeStart: { value: 240 },
      uFadeEnd: { value: 920 },
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorld = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uMinorColor;
      uniform vec3 uMajorColor;
      uniform float uOpacity;
      uniform float uFadeStart;
      uniform float uFadeEnd;
      varying vec3 vWorld;

      float gridMask(vec2 coord, float spacing, float width) {
        vec2 c = coord / spacing;
        vec2 grid = abs(fract(c - 0.5) - 0.5) / fwidth(c);
        float line = min(grid.x, grid.y);
        return 1.0 - smoothstep(0.0, width, line);
      }

      void main() {
        float minor = gridMask(vWorld.xz, 10.0, 1.15);
        float major = gridMask(vWorld.xz, 50.0, 1.35);
        vec3 color = mix(uMinorColor, uMajorColor, major);
        float alpha = max(minor * 0.30, major * 0.68);
        float dist = distance(vWorld.xz, cameraPosition.xz);
        alpha *= 1.0 - smoothstep(uFadeStart, uFadeEnd, dist);
        alpha *= uOpacity;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(color, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const gridPlane = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), gridMaterial);
  gridPlane.rotation.x = -Math.PI / 2;
  gridPlane.position.y = 0;
  gridPlane.renderOrder = -4;
  gridRoot.add(gridPlane);
  gridMesh = gridPlane;

  shadowCatcher = new THREE.Mesh(
    new THREE.PlaneGeometry(1500, 1500),
    new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.25, transparent: true, depthWrite: false }),
  );
  shadowCatcher.rotation.x = -Math.PI / 2;
  shadowCatcher.position.y = 0.008;
  shadowCatcher.receiveShadow = true;
  shadowCatcher.renderOrder = -3;
  scene.add(shadowCatcher);

  const centerLines = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-900, 0.02, 0), new THREE.Vector3(900, 0.02, 0),
    new THREE.Vector3(0, 0.02, -900), new THREE.Vector3(0, 0.02, 900),
  ]);
  const centerColors = new Float32Array([
    0.62, 0.27, 0.23, 0.62, 0.27, 0.23,
    0.22, 0.37, 0.61, 0.22, 0.37, 0.61,
  ]);
  centerLines.setAttribute('color', new THREE.BufferAttribute(centerColors, 3));
  const centerGrid = new THREE.LineSegments(
    centerLines,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.65, depthWrite: false }),
  );
  centerGrid.renderOrder = -2;
  gridRoot.add(centerGrid);
}

function buildContactShadowResources() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(128, 128, 4, 128, 128, 128);
  gradient.addColorStop(0, 'rgba(0, 0, 0, 0.7)');
  gradient.addColorStop(0.44, 'rgba(0, 0, 0, 0.42)');
  gradient.addColorStop(0.78, 'rgba(0, 0, 0, 0.12)');
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 256, 256);
  contactShadowTexture = new THREE.CanvasTexture(canvas);
  contactShadowTexture.colorSpace = THREE.SRGBColorSpace;
  contactShadowMaterial = new THREE.MeshBasicMaterial({
    map: contactShadowTexture,
    transparent: true,
    opacity: state.theme === 'dark' ? 0.44 : 0.22,
    depthWrite: false,
    toneMapped: false,
  });
  contactShadowGeometry = new THREE.PlaneGeometry(1, 1);
  contactShadowGroup = new THREE.Group();
  contactShadowGroup.name = 'CONTACT_SHADOWS';
  contactShadowGroup.renderOrder = 1;
  scene.add(contactShadowGroup);
}

function createContactShadow(entry) {
  if (!contactShadowGroup || entry.shadowPlane) return;
  const plane = new THREE.Mesh(contactShadowGeometry, contactShadowMaterial);
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = 0.018;
  plane.renderOrder = 1;
  plane.userData.entryId = entry.id;
  plane.matrixAutoUpdate = true;
  entry.shadowPlane = plane;
  contactShadowGroup.add(plane);
  updateContactShadow(entry);
}

function updateContactShadow(entry) {
  if (!entry?.shadowPlane) return;
  const plane = entry.shadowPlane;
  if (!entry.mesh.visible || state.renderMode !== 'shaded') {
    plane.visible = false;
    return;
  }
  entry.mesh.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(entry.mesh);
  if (box.isEmpty()) {
    plane.visible = false;
    return;
  }
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  plane.visible = true;
  plane.position.set(center.x, 0.018, center.z);
  plane.scale.set(
    Math.max(8, size.x * 1.32 + 6),
    Math.max(8, size.z * 1.32 + 6),
    1,
  );
  plane.rotation.x = -Math.PI / 2;
}

function updateAllContactShadows() {
  if (!contactShadowGroup) return;
  for (const entry of state.objects) {
    if (!entry.shadowPlane) createContactShadow(entry);
    updateContactShadow(entry);
  }
}

function buildReferencePlanes() {
  const positions = [];
  const half = 260;
  const height = 310;
  const step = 52;

  // XY datum plane at Z = 0, from the ground up.
  for (let x = -half; x <= half; x += step) {
    positions.push(x, 0, 0, x, height, 0);
  }
  for (let y = 0; y <= height; y += step) {
    positions.push(-half, y, 0, half, y, 0);
  }
  // YZ datum plane at X = 0.
  for (let z = -half; z <= half; z += step) {
    positions.push(0, 0, z, 0, height, z);
  }
  for (let y = 0; y <= height; y += step) {
    positions.push(0, y, -half, 0, y, half);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  referenceMaterial = new THREE.LineBasicMaterial({
    color: 0x73879b,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    toneMapped: false,
  });
  referencePlanes = new THREE.LineSegments(geometry, referenceMaterial);
  referencePlanes.visible = state.showRefPlanes;
  referencePlanes.renderOrder = -1;
  scene.add(referencePlanes);
}

function makeLabelSprite(text, color) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);
  ctx.font = '700 74px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, 64, 68);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(15, 15, 1);
  sprite.renderOrder = 25;
  return sprite;
}

function buildWorldAxes() {
  worldAxes = new THREE.Group();
  worldAxes.name = 'WORLD_AXES';
  const length = 68;

  const axes = [
    { dir: new THREE.Vector3(1, 0, 0), color: 0xe36b5d, label: 'X', pos: new THREE.Vector3(length + 7, 4, 0) },
    { dir: new THREE.Vector3(0, 1, 0), color: 0x58bd91, label: 'Y', pos: new THREE.Vector3(0, length + 7, 0) },
    { dir: new THREE.Vector3(0, 0, 1), color: 0x5e8fe5, label: 'Z', pos: new THREE.Vector3(0, 4, length + 7) },
  ];

  for (const axis of axes) {
    const arrow = new THREE.ArrowHelper(axis.dir, new THREE.Vector3(0, 0.05, 0), length, axis.color, 7, 3.2);
    arrow.line.material.transparent = true;
    arrow.line.material.opacity = 0.52;
    arrow.line.material.depthWrite = false;
    arrow.line.material.toneMapped = false;
    arrow.cone.material.transparent = true;
    arrow.cone.material.opacity = 0.7;
    arrow.cone.material.depthWrite = false;
    arrow.cone.material.toneMapped = false;
    arrow.renderOrder = 12;
    worldAxes.add(arrow);

    const label = makeLabelSprite(axis.label, `#${axis.color.toString(16).padStart(6, '0')}`);
    label.position.copy(axis.pos);
    label.scale.set(9, 9, 1);
    worldAxes.add(label);
  }

  const origin = new THREE.Mesh(
    new THREE.SphereGeometry(1.5, 12, 10),
    new THREE.MeshBasicMaterial({ color: 0xdce6ef, toneMapped: false }),
  );
  origin.position.y = 0.05;
  origin.renderOrder = 13;
  worldAxes.add(origin);
  scene.add(worldAxes);
}

function resizeViewport() {
  if (!renderer || !camera) return;
  const width = Math.max(1, dom.viewport.clientWidth);
  const height = Math.max(1, dom.viewport.clientHeight);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function animate(time) {
  requestAnimationFrame(animate);
  if (!renderer || !scene || !camera) return;

  if (cameraTween) {
    const elapsed = time - cameraTween.start;
    const t = Math.min(1, elapsed / cameraTween.duration);
    const eased = 1 - (1 - t) ** 3;
    camera.position.lerpVectors(cameraTween.fromPos, cameraTween.toPos, eased);
    controls.target.lerpVectors(cameraTween.fromTarget, cameraTween.toTarget, eased);
    camera.lookAt(controls.target);
    if (t >= 1) {
      cameraTween = null;
      controls.enabled = true;
      controls.update();
    }
  } else {
    controls.update();
  }

  if (time - lastAxisUpdate > 45) {
    updateAxisWidget();
    lastAxisUpdate = time;
  }

  renderer.render(scene, camera);
}

/* =========================================================
   Camera helpers
   ========================================================= */

function boundsForEntries(entries) {
  const box = new THREE.Box3();
  let has = false;
  for (const entry of entries) {
    if (!entry?.mesh || !entry.mesh.visible) continue;
    entry.mesh.updateWorldMatrix(true, true);
    box.expandByObject(entry.mesh);
    has = true;
  }
  if (!has) {
    box.set(new THREE.Vector3(-45, 0, -45), new THREE.Vector3(45, 60, 45));
  }
  return box;
}

function focusEntries(entries, direction = null, animate = true) {
  const box = boundsForEntries(entries);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const dir = (direction ? direction.clone() : camera.position.clone().sub(controls.target)).normalize();
  if (dir.lengthSq() < 0.0001) dir.set(1, 0.75, 1.2).normalize();

  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(camera.aspect, 0.2));
  const fitFov = Math.min(vFov, hFov);
  const radius = Math.max(sphere.radius, 18);
  const distance = Math.min(2600, Math.max(30, (radius / Math.sin(fitFov / 2)) * 1.34));
  const target = sphere.center.clone();
  const position = target.clone().addScaledVector(dir, distance);

  if (!animate) {
    cameraTween = null;
    camera.position.copy(position);
    controls.target.copy(target);
    controls.enabled = true;
    controls.update();
    camera.lookAt(target);
    return;
  }

  cameraTween = {
    fromPos: camera.position.clone(),
    toPos: position,
    fromTarget: controls.target.clone(),
    toTarget: target,
    start: performance.now(),
    duration: 460,
  };
  controls.enabled = false;
}

function focusContent(options = {}) {
  const entries = state.selection.length
    ? selectedEntries()
    : state.objects.filter((entry) => entry.mesh.visible);
  focusEntries(entries.length ? entries : state.objects, options.direction || null, options.animate !== false);
}

function focusEntry(entry, animate = true) {
  if (!entry) return;
  focusEntries([entry], null, animate);
}

function setActiveView(view) {
  dom.viewButtons.forEach((button) => {
    button.classList.toggle('is-active', Boolean(view) && button.dataset.view === view);
  });
}

function updateAxisWidget(force = false) {
  if (!dom.axisGizmo || !camera) return;
  const now = performance.now();
  if (!force && now - lastAxisUpdate < 45) return;
  if (!force && camera.quaternion.angleTo(lastAxisQuaternion) < 0.0035) return;
  lastAxisQuaternion.copy(camera.quaternion);
  lastAxisUpdate = now;

  const center = 54;
  const length = 34;
  const inv = camera.quaternion.clone().invert();
  const rawAxes = [
    { v: new THREE.Vector3(1, 0, 0), label: 'X', color: AXIS_COLORS.x },
    { v: new THREE.Vector3(0, 1, 0), label: 'Y', color: AXIS_COLORS.y },
    { v: new THREE.Vector3(0, 0, 1), label: 'Z', color: AXIS_COLORS.z },
  ];

  const projected = rawAxes.map((axis) => {
    const v = axis.v.clone().applyQuaternion(inv);
    return {
      ...axis,
      x: v.x,
      y: v.y,
      z: v.z,
    };
  }).sort((a, b) => a.z - b.z);

  let content = `<circle cx="${center}" cy="${center}" r="33.5" fill="none" stroke="#8a96a3" stroke-width="0.55" stroke-dasharray="1 3.4" opacity=".25"/>`;
  content += `<circle cx="${center}" cy="${center}" r="2.2" fill="#8a96a3" opacity=".7"/>`;

  for (const axis of projected) {
    const projectedLen = Math.hypot(axis.x, axis.y);
    const depthFade = 0.44 + Math.max(0, axis.z) * 0.46 + 0.16;
    const opacity = Math.min(1, depthFade);
    if (projectedLen < 0.025) {
      content += `<circle cx="${center}" cy="${center}" r="4" fill="none" stroke="${axis.color}" stroke-width="1.4" opacity="${(opacity * 0.75).toFixed(2)}"/>`;
      continue;
    }
    const dx = axis.x / projectedLen;
    const dy = -axis.y / projectedLen;
    const endX = center + dx * length;
    const endY = center + dy * length;
    const headBaseX = endX - dx * 5.2;
    const headBaseY = endY - dy * 5.2;
    const px = -dy * 2.5;
    const py = dx * 2.5;
    const labelR = length + 10;
    content += `<line x1="${center}" y1="${center}" x2="${(headBaseX).toFixed(2)}" y2="${(headBaseY).toFixed(2)}" stroke="${axis.color}" stroke-width="1.7" stroke-linecap="round" opacity="${opacity.toFixed(2)}"/>`;
    content += `<path d="M${endX.toFixed(2)} ${endY.toFixed(2)}L${(headBaseX + px).toFixed(2)} ${(headBaseY + py).toFixed(2)}L${(headBaseX - px).toFixed(2)} ${(headBaseY - py).toFixed(2)}Z" fill="${axis.color}" opacity="${opacity.toFixed(2)}"/>`;
    content += `<text x="${(center + dx * labelR).toFixed(2)}" y="${(center + dy * labelR + 3.1).toFixed(2)}" text-anchor="middle" font-family="'Cascadia Mono',Consolas,monospace" font-size="9.5" font-weight="700" fill="${axis.color}" opacity="${Math.max(0.55, opacity).toFixed(2)}">${axis.label}</text>`;
  }

  dom.axisGizmo.innerHTML = content;
}

/* =========================================================
   Materials & render modes
   ========================================================= */

function findMaterialPreset(entry) {
  return MATERIAL_PRESETS.find((preset) => (
    preset.color.toLowerCase() === entry.baseColor.toLowerCase()
    && Math.abs(preset.metalness - entry.metalness) < 0.005
    && Math.abs(preset.roughness - entry.roughness) < 0.005
  )) || null;
}

function createMaterial(entry) {
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(entry.baseColor),
    metalness: entry.metalness,
    roughness: entry.roughness,
    envMapIntensity: 0.58,
    flatShading: Boolean(entry.flatShading),
    side: entry.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    transparent: entry.opacity < 1,
    opacity: entry.opacity,
    depthWrite: entry.opacity >= 1,
  });
  material.name = `${entry.name || 'material'}-PBR`;
  return material;
}

function applyEntryAppearance(entry) {
  if (!entry?.mesh?.material) return;
  const mesh = entry.mesh;
  const material = mesh.material;
  const mode = state.renderMode;
  const selected = state.selection.includes(entry.id);
  const side = entry.doubleSided ? THREE.DoubleSide : THREE.FrontSide;

  let wireframe = false;
  let transparent = entry.opacity < 1;
  let opacity = entry.opacity;
  let depthWrite = entry.opacity >= 1;
  let materialSide = side;
  let castShadow = true;

  if (mode === 'flat') {
    castShadow = false;
  } else if (mode === 'wireframe') {
    castShadow = false;
  } else if (mode === 'transparent') {
    transparent = true;
    opacity = Math.min(0.38, Math.max(0.2, entry.opacity * 0.56));
    depthWrite = false;
    materialSide = THREE.DoubleSide;
    castShadow = false;
  }

  const needsUpdate = material.wireframe !== wireframe
    || material.transparent !== transparent
    || material.side !== materialSide
    || material.flatShading !== Boolean(entry.flatShading);

  material.wireframe = wireframe;
  material.transparent = transparent;
  material.opacity = opacity;
  material.depthWrite = depthWrite;
  material.side = materialSide;
  material.flatShading = Boolean(entry.flatShading);
  material.metalness = entry.metalness;
  material.roughness = entry.roughness;
  material.color.set(entry.baseColor);
  material.envMapIntensity = state.theme === 'dark' ? 0.58 : 0.5;
  material.visible = mode !== 'wireframe';

  if (material.emissive) {
    material.emissive.set(selected ? '#ff8a4c' : '#000000');
    material.emissiveIntensity = selected ? 0.045 : 0;
  }

  if (needsUpdate) material.needsUpdate = true;

  if (mode === 'wireframe') {
    ensureWireOverlay(entry);
    if (entry.wireOverlay) {
      const wireColor = new THREE.Color(entry.baseColor);
      if (state.theme === 'dark') wireColor.lerp(new THREE.Color('#e8eef4'), 0.18);
      else wireColor.offsetHSL(0, 0, -0.04);
      entry.wireOverlay.visible = entry.mesh.visible;
      entry.wireOverlay.material.color.copy(wireColor);
      entry.wireOverlay.material.opacity = state.theme === 'dark' ? 0.92 : 0.88;
      entry.wireOverlay.material.needsUpdate = true;
    }
  } else if (entry.wireOverlay) {
    entry.wireOverlay.visible = false;
  }

  mesh.castShadow = state.renderMode === 'shaded' && entry.mesh.visible;
  mesh.receiveShadow = state.renderMode === 'shaded';
  mesh.renderOrder = mode === 'transparent' ? 3 : 0;
}

function ensureWireOverlay(entry) {
  const geometry = entry.mesh.geometry;
  if (!geometry) return;
  const needsNew = !entry.wireOverlay || entry.wireOverlay.userData.geometryUuid !== geometry.uuid;
  if (needsNew) {
    disposeWireOverlay(entry);
    let edgeGeometry;
    try {
      if (ROUNDED_PRIMITIVES.has(entry.type)) {
        edgeGeometry = new THREE.WireframeGeometry(geometry);
      } else {
        edgeGeometry = new THREE.EdgesGeometry(geometry, 18);
      }
    } catch (error) {
      console.warn('Wireframe overlay failed', error);
      return;
    }
    const material = new THREE.LineBasicMaterial({
      color: entry.baseColor,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      toneMapped: false,
    });
    const overlay = new THREE.LineSegments(edgeGeometry, material);
    overlay.name = 'wire-overlay';
    overlay.renderOrder = 2;
    overlay.frustumCulled = false;
    overlay.userData.geometryUuid = geometry.uuid;
    entry.mesh.add(overlay);
    entry.wireOverlay = overlay;
  }
}

function disposeWireOverlay(entry) {
  if (!entry?.wireOverlay) return;
  const overlay = entry.wireOverlay;
  entry.mesh.remove(overlay);
  overlay.geometry?.dispose();
  overlay.material?.dispose();
  entry.wireOverlay = null;
}

function applyAllAppearance() {
  for (const entry of state.objects) applyEntryAppearance(entry);
  if (shadowCatcher) shadowCatcher.visible = state.renderMode === 'shaded';
  if (renderer) renderer.shadowMap.enabled = state.renderMode === 'shaded';
  if (contactShadowGroup) contactShadowGroup.visible = state.renderMode === 'shaded';
  updateAllContactShadows();
}

function setRenderMode(mode) {
  if (!RENDER_LABELS[mode] || mode === state.renderMode) return;
  state.renderMode = mode;
  if (dom.statusMode) dom.statusMode.textContent = RENDER_LABELS[mode];
  updateRenderModeButtons();
  updateTransformDock();
  applyAllAppearance();
}

function updateRenderModeButtons() {
  for (const button of dom.renderModeButtons) {
    button.classList.toggle('active', button.dataset.renderMode === state.renderMode);
  }
  updateRenderModeUI();
}

function updateRenderModeUI() {
  if (dom.statusMode) dom.statusMode.textContent = RENDER_LABELS[state.renderMode];
  if (dom.snapToggle) {
    dom.snapToggle.classList.toggle('active', state.snap);
    dom.snapToggle.setAttribute('aria-pressed', String(state.snap));
  }
}

/* =========================================================
   Primitive creation & scene management
   ========================================================= */

function makeEntryBase(type, name, geometry, materialProps, position = new THREE.Vector3()) {
  const entry = {
    id: nextObjectId(),
    type,
    name,
    params: null,
    baseColor: materialProps.color,
    metalness: materialProps.metalness,
    roughness: materialProps.roughness,
    opacity: materialProps.opacity,
    doubleSided: Boolean(materialProps.doubleSided),
    flatShading: POLYHEDRAL_TYPES.has(type),
    visible: true,
    autoGround: false,
    source: materialProps.source || null,
    junctionCurves: [],
    mesh: null,
  };
  const material = createMaterial(entry);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.copy(position);
  mesh.userData.entryId = entry.id;
  entry.mesh = mesh;
  entry.material = material;
  trackedGeometries.add(geometry);
  return entry;
}

function addEntryToScene(entry) {
  modelGroup.add(entry.mesh);
  state.objects.push(entry);
  createContactShadow(entry);
  return entry;
}

function createPrimitive(type, options = {}) {
  const definition = PRIMITIVES[type];
  if (!definition) return null;
  if (state.busy || state.booleanPreview) return null;
  const historyPre = beginDiscreteHistory();

  const params = options.params ? normalizeParams(type, options.params) : defaultParams(type);
  const { geometry } = buildGeometry(type, params);
  const color = options.color || SOLID_COLORS[state.objects.length % SOLID_COLORS.length];
  const entry = makeEntryBase(
    type,
    options.name || nextObjectName(type),
    geometry,
    {
      color,
      metalness: 0.68,
      roughness: 0.36,
      opacity: 1,
    },
    new THREE.Vector3(0, restHeight(type, params), 0),
  );
  entry.params = params;
  entry.autoGround = true;
  addEntryToScene(entry);
  applyEntryAppearance(entry);

  state.selection = [entry.id];
  const wasEmpty = state.objects.length === 1;
  refreshSceneUI({ drawing: true, immediateDrawing: false });
  syncSelectionVisuals();

  if (wasEmpty) {
    focusEntry(entry, false);
  }

  scheduleDrawing(30);
  commitDiscreteHistory(historyPre);
  closeDrawers();
  showToast(`${definition.label}已添加到场景`, 'success', 1800);
  return entry;
}

function applyGeometryUpdate(entry) {
  if (!entry || !state.objects.includes(entry)) return;
  let built;
  try {
    built = buildGeometry(entry.type, entry.params);
  } catch (error) {
    console.error(error);
    showToast(`参数无效：${error.message}`, 'error');
    return;
  }
  if (entry.wireOverlay) disposeWireOverlay(entry);
  entry.mesh.geometry = built.geometry;
  entry.params = built.params;
  trackedGeometries.add(built.geometry);
  // The previous geometry is retained while any undo snapshot still references it.

  // Keep an untouched, ground-seated primitive seated on the datum plane as
  // its parameters grow or shrink.
  if (entry.autoGround) {
    built.geometry.computeBoundingBox();
    if (built.geometry.boundingBox) {
      entry.mesh.position.y = -built.geometry.boundingBox.min.y;
    }
  }

  entry.mesh.updateMatrixWorld(true);
  if (state.renderMode === 'wireframe') applyEntryAppearance(entry);
  updateSelectionHelper();
  syncTransformFieldsFromSelection();
  updateStatus();
  renderSceneList();
  syncInspectorGeometryMeta();
  scheduleDrawing(100);
}

function deleteEntry(entry, { refresh = true } = {}) {
  if (!entry) return;
  if (transformControls?.object === entry.mesh) transformControls.detach();
  disposeWireOverlay(entry);
  modelGroup.remove(entry.mesh);
  if (entry.shadowPlane) {
    contactShadowGroup?.remove(entry.shadowPlane);
    entry.shadowPlane = null;
  }
  // Geometry stays alive for history snapshots and is collected when no
  // current or historical scene references it.
  entry.mesh.material?.dispose();
  state.objects = state.objects.filter((item) => item !== entry);
  state.selection = state.selection.filter((id) => id !== entry.id);
  if (refresh) {
    refreshSceneUI({ drawing: true });
    syncSelectionVisuals();
    scheduleDrawing(30);
  }
}

function deleteSelected() {
  if (state.booleanPreview || !state.selection.length) return;
  const historyPre = beginDiscreteHistory();
  const entries = selectedEntries();
  const count = entries.length;
  if (transformControls) transformControls.detach();
  for (const entry of entries) deleteEntry(entry, { refresh: false });
  state.selection = [];
  refreshSceneUI({ drawing: true });
  syncSelectionVisuals();
  scheduleDrawing(20);
  commitDiscreteHistory(historyPre);
  showToast(`已删除 ${count} 个实体`, 'info', 1800);
}

function toggleObjectVisibility(id) {
  const entry = getEntry(id);
  if (!entry) return;
  const historyPre = beginDiscreteHistory();
  entry.mesh.visible = !entry.mesh.visible;
  entry.visible = entry.mesh.visible;
  if (!entry.visible) {
    state.selection = state.selection.filter((selectedId) => selectedId !== id);
  }
  entry.mesh.castShadow = state.renderMode === 'shaded' && entry.visible;
  applyEntryAppearance(entry);
  refreshSceneUI({ drawing: true });
  syncSelectionVisuals();
  scheduleDrawing(40);
  commitDiscreteHistory(historyPre);
}

async function buildBooleanResult(entries, operation) {
  const primary = entries[0];
  const materialProps = {
    color: primary.baseColor,
    metalness: primary.metalness,
    roughness: primary.roughness,
    opacity: primary.opacity,
    doubleSided: primary.doubleSided,
  };
  let geometry = null;
  try {
    geometry = await booleanObjects(entries.map((entry) => entry.mesh), operation);
    if (!geometry?.attributes?.position?.count) {
      throw new Error('布尔结果为空，请检查实体是否相交或封闭');
    }
    geometry.computeBoundingBox();
    if (!geometry.boundingBox) throw new Error('无法计算布尔结果边界');
    const center = new THREE.Vector3();
    geometry.boundingBox.getCenter(center);
    geometry.translate(-center.x, -center.y, -center.z);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    // A fused result no longer exposes which portions came from which input.
    // Retain the input-to-input 相贯线 in result-local coordinates for every
    // projection.
    let directJunctions = [];
    try {
      directJunctions = computeIntersectionCurves(entries.map((entry) => entry.mesh));
    } catch (error) {
      console.warn('[Boolean] intersection-curve extraction failed', error);
    }
    const inheritedJunctions = [];
    if (operation === 'union') {
      for (const entry of entries) {
        if (!entry.junctionCurves?.length) continue;
        entry.mesh.updateWorldMatrix(true, false);
        const m = entry.mesh.matrixWorld.elements;
        for (const segment of entry.junctionCurves) {
          const a = [
            m[0] * segment.a[0] + m[4] * segment.a[1] + m[8] * segment.a[2] + m[12],
            m[1] * segment.a[0] + m[5] * segment.a[1] + m[9] * segment.a[2] + m[13],
            m[2] * segment.a[0] + m[6] * segment.a[1] + m[10] * segment.a[2] + m[14],
          ];
          const b = [
            m[0] * segment.b[0] + m[4] * segment.b[1] + m[8] * segment.b[2] + m[12],
            m[1] * segment.b[0] + m[5] * segment.b[1] + m[9] * segment.b[2] + m[13],
            m[2] * segment.b[0] + m[6] * segment.b[1] + m[10] * segment.b[2] + m[14],
          ];
          inheritedJunctions.push({ a, b });
        }
      }
    }
    const toLocalJunction = (segment) => ({
      a: [segment.a[0] - center.x, segment.a[1] - center.y, segment.a[2] - center.z],
      b: [segment.b[0] - center.x, segment.b[1] - center.y, segment.b[2] - center.z],
    });

    return {
      geometry,
      center,
      materialProps,
      inputIds: entries.map((entry) => entry.id),
      baseName: primary.name,
      inputCount: entries.length,
      flatShading: entries.every((entry) => entry.flatShading),
      source: { operation, count: entries.length },
      junctionCurves: [...directJunctions, ...inheritedJunctions].map(toLocalJunction),
    };
  } catch (error) {
    geometry?.dispose();
    throw error;
  }
}

function setBooleanPreviewLock(locked) {
  document.body.classList.toggle('boolean-preview', locked);
  for (const element of [dom.appHeader, dom.leftPanel, dom.rightPanel]) {
    if (!element) continue;
    if (locked) element.setAttribute('inert', '');
    else element.removeAttribute('inert');
  }
  if (locked) {
    closeDrawers();
    transformControls?.detach();
    if (selectionHelper) selectionHelper.visible = false;
  }
}

function booleanPreviewPalette() {
  const dark = state.theme === 'dark';
  return {
    result: dark ? '#ff9b63' : '#d55b22',
    remove: dark ? '#e27569' : '#c95349',
    neutral: dark ? '#a8b7c5' : '#6f7d89',
  };
}

function makeBooleanGhostMaterial(color, opacity) {
  return new THREE.MeshStandardMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide,
    metalness: 0.08,
    roughness: 0.58,
    envMapIntensity: 0.55,
    emissive: color,
    emissiveIntensity: 0.075,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
}

function makeBooleanPreviewResultMaterial(preview) {
  const props = preview.data.materialProps;
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(props.color),
    metalness: props.metalness,
    roughness: props.roughness,
    envMapIntensity: state.theme === 'dark' ? 0.58 : 0.5,
    flatShading: Boolean(preview.data.flatShading),
    side: props.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    transparent: false,
    opacity: 1,
    depthWrite: true,
    emissive: new THREE.Color('#ff8a4c'),
    emissiveIntensity: 0.018,
  });
}

function createBooleanPreviewVisuals(preview) {
  const entries = preview.inputIds.map(getEntry).filter(Boolean);
  const palette = booleanPreviewPalette();
  const group = new THREE.Group();
  group.name = 'boolean-preview';
  preview.group = group;
  preview.materials = [];
  preview.ownedGeometries = [];
  preview.originalStates = [];

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    preview.originalStates.push({
      entry,
      visible: entry.mesh.visible,
      shadowVisible: entry.shadowPlane ? entry.shadowPlane.visible : null,
    });
    entry.mesh.visible = false;
    if (entry.shadowPlane) entry.shadowPlane.visible = false;

    // Union is clearest as the finished ghost alone. For subtraction show
    // only the cutters; for intersection show the input volumes that will be
    // removed. The orange result ghost is always the final shape.
    const showInputGhost = preview.operation === 'intersect'
      || (preview.operation === 'subtract' && index > 0);
    if (!showInputGhost) continue;

    let color = palette.remove;
    let opacity = 0.1;
    let edgeOpacity = 0.36;
    if (preview.operation === 'subtract') {
      opacity = 0.18;
      edgeOpacity = 0.68;
    }

    const material = makeBooleanGhostMaterial(color, opacity);
    const ghost = new THREE.Mesh(entry.mesh.geometry, material);
    ghost.name = `boolean-preview-input-${index + 1}`;
    ghost.position.copy(entry.mesh.position);
    ghost.quaternion.copy(entry.mesh.quaternion);
    ghost.scale.copy(entry.mesh.scale);
    ghost.castShadow = false;
    ghost.receiveShadow = false;
    ghost.frustumCulled = false;
    ghost.renderOrder = 5;
    ghost.userData.booleanPreview = true;
    group.add(ghost);
    preview.materials.push(material);

    const inputTriangles = (entry.mesh.geometry.index?.count || entry.mesh.geometry.attributes.position.count) / 3;
    if (inputTriangles <= 50000) {
      try {
        const edgeGeometry = new THREE.EdgesGeometry(entry.mesh.geometry, 28);
        const edgeMaterial = new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: edgeOpacity,
          depthWrite: false,
          toneMapped: false,
        });
        const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial);
        edges.position.copy(entry.mesh.position);
        edges.quaternion.copy(entry.mesh.quaternion);
        edges.scale.copy(entry.mesh.scale);
        edges.frustumCulled = false;
        edges.renderOrder = 7;
        group.add(edges);
        preview.ownedGeometries.push(edgeGeometry);
        preview.materials.push(edgeMaterial);
      } catch (error) {
        console.warn('[BooleanPreview] input edge overlay failed', error);
      }
    }
  }

  const resultMaterial = makeBooleanPreviewResultMaterial(preview);
  const resultMesh = new THREE.Mesh(preview.data.geometry, resultMaterial);
  resultMesh.name = 'boolean-preview-result';
  resultMesh.position.copy(preview.data.center);
  resultMesh.castShadow = false;
  resultMesh.receiveShadow = false;
  resultMesh.frustumCulled = false;
  resultMesh.renderOrder = 10;
  resultMesh.userData.booleanPreview = true;
  group.add(resultMesh);
  preview.materials.push(resultMaterial);

  const triangleCount = (preview.data.geometry.index?.count || preview.data.geometry.attributes.position.count) / 3;
  if (triangleCount <= 70000) {
    try {
      const edgeGeometry = new THREE.EdgesGeometry(preview.data.geometry, 30);
      const edgeMaterial = new THREE.LineBasicMaterial({
        color: palette.result,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        toneMapped: false,
      });
      const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial);
      edges.position.copy(preview.data.center);
      edges.frustumCulled = false;
      edges.renderOrder = 11;
      group.add(edges);
      preview.ownedGeometries.push(edgeGeometry);
      preview.materials.push(edgeMaterial);
    } catch (error) {
      console.warn('[BooleanPreview] edge overlay failed', error);
    }
  }

  modelGroup.add(group);
  if (selectionHelper) selectionHelper.visible = false;
  transformControls?.detach();
}

function disposeBooleanPreview(preview, {
  keepResultGeometry = false,
  restoreFocus = false,
  refreshUI = true,
} = {}) {
  if (!preview) return;
  const data = preview.data;
  for (const item of preview.originalStates || []) {
    if (!item.entry?.mesh) continue;
    item.entry.mesh.visible = item.visible;
    if (item.entry.shadowPlane && item.shadowVisible !== null) {
      item.entry.shadowPlane.visible = item.shadowVisible;
    }
  }
  if (preview.group) {
    if (preview.group.parent) preview.group.parent.remove(preview.group);
    for (const material of preview.materials || []) material.dispose?.();
    for (const geometry of preview.ownedGeometries || []) geometry.dispose?.();
  }
  if (data?.geometry && !keepResultGeometry) data.geometry.dispose();
  const returnFocus = preview.returnFocus;
  state.booleanPreview = null;
  dom.booleanPreviewBar.hidden = true;
  setBooleanPreviewLock(false);
  if (refreshUI) {
    syncSelectionVisuals();
  } else {
    updateBooleanUI();
    updateTransformDock();
  }
  updateHistoryUI();
  if (restoreFocus && returnFocus?.isConnected && typeof returnFocus.focus === 'function') {
    requestAnimationFrame(() => {
      try {
        returnFocus.focus({ preventScroll: true });
      } catch {
        // Focus restoration is best-effort.
      }
    });
  }
}

function updateBooleanPreviewBar(preview) {
  const op = preview.op;
  const count = preview.inputCount;
  dom.booleanPreviewSymbol.textContent = op.symbol;
  dom.booleanPreviewKicker.textContent = `BOOLEAN PREVIEW · ${op.label}`;
  dom.booleanPreviewTitle.textContent = `${op.label}预览`;
  if (preview.operation === 'subtract') {
    dom.booleanPreviewSub.textContent = `从「${preview.baseName}」减去 ${count - 1} 个实体 · 拖动视窗检查结果`;
    dom.booleanPreviewLegend.innerHTML = `
      <span class="boolean-preview-legend-item"><i class="boolean-preview-dot remove"></i>半透明红 = 将移除</span>
      <span class="boolean-preview-legend-item"><i class="boolean-preview-dot"></i>实心 = 保留结果</span>
    `;
  } else if (preview.operation === 'intersect') {
    dom.booleanPreviewSub.textContent = `${count} 个实体的公共体积 · 拖动视窗检查结果`;
    dom.booleanPreviewLegend.innerHTML = `
      <span class="boolean-preview-legend-item"><i class="boolean-preview-dot remove"></i>半透明 = 将移除</span>
      <span class="boolean-preview-legend-item"><i class="boolean-preview-dot"></i>实心 = 保留交集</span>
    `;
  } else {
    dom.booleanPreviewSub.textContent = `合并 ${count} 个实体 · 拖动视窗检查结果`;
    dom.booleanPreviewLegend.innerHTML = `
      <span class="boolean-preview-legend-item"><i class="boolean-preview-dot"></i>实心 = 并集结果</span>
    `;
  }
  dom.booleanPreviewConfirm.textContent = `执行${op.label}`;
}

async function startBooleanPreview(operation, sourceButton = null) {
  if (state.busy || state.booleanPreview) return;
  const op = BOOLEAN_OPS[operation];
  if (!op) return;
  const entries = selectedEntries();
  if (entries.length < 2) {
    showToast('布尔运算至少需要选择两个实体', 'error');
    return;
  }
  endHistoryGroup();
  clearToasts();

  const preview = {
    pending: true,
    operation,
    op,
    inputIds: entries.map((entry) => entry.id),
    inputCount: entries.length,
    baseName: entries[0].name,
    returnFocus: sourceButton || (document.activeElement instanceof HTMLElement ? document.activeElement : null),
    data: null,
    group: null,
    materials: [],
    ownedGeometries: [],
    originalStates: [],
  };
  state.booleanPreview = preview;
  state.busy = true;
  setBooleanPreviewLock(true);
  updateBooleanUI();
  updateHistoryUI();
  showLoading(`${op.label}预览`, `正在计算 ${entries.length} 个实体的结果 · 请稍候`);
  await nextFrame();
  await wait(40);

  let data = null;
  try {
    data = await buildBooleanResult(entries, operation);
    const stillCurrent = state.booleanPreview === preview
      && preview.inputIds.every((id) => getEntry(id));
    if (!stillCurrent) {
      data.geometry?.dispose();
      throw new Error('场景或选择已变化，预览已取消');
    }
    preview.data = data;
    createBooleanPreviewVisuals(preview);
    preview.pending = false;
    state.busy = false;
    hideLoading();
    updateBooleanPreviewBar(preview);
    dom.booleanPreviewBar.hidden = false;
    updateBooleanUI();
    updateHistoryUI();
    requestAnimationFrame(() => {
      try {
        dom.booleanPreviewConfirm.focus({ preventScroll: true });
      } catch {
        // Focus is best-effort.
      }
    });
  } catch (error) {
    console.error('[BooleanPreview]', error);
    state.busy = false;
    hideLoading();
    if (data && !preview.data) preview.data = data;
    disposeBooleanPreview(preview, { keepResultGeometry: false, restoreFocus: true, refreshUI: true });
    updateBooleanUI();
    updateHistoryUI();
    showToast(error?.message || '无法生成布尔预览，请检查实体是否封闭', 'error', 5200);
  }
}

function cancelBooleanPreview() {
  const preview = state.booleanPreview;
  if (!preview || preview.pending) return;
  disposeBooleanPreview(preview, { keepResultGeometry: false, restoreFocus: true, refreshUI: true });
  showToast('已取消布尔预览', 'info', 1700);
}

function confirmBooleanPreview() {
  const preview = state.booleanPreview;
  if (!preview || preview.pending || state.busy || !preview.data) return;
  const entries = preview.inputIds.map(getEntry).filter(Boolean);
  if (entries.length !== preview.inputIds.length) {
    disposeBooleanPreview(preview, { keepResultGeometry: false, restoreFocus: true, refreshUI: true });
    showToast('部分实体已不存在，布尔预览已取消', 'info', 2200);
    return;
  }

  const data = preview.data;
  const op = preview.op;
  const historyPre = beginDiscreteHistory();
  const returnFocus = preview.returnFocus;
  let resultCreated = false;
  try {
    disposeBooleanPreview(preview, {
      keepResultGeometry: true,
      restoreFocus: false,
      refreshUI: false,
    });

    state.nameCounters.csg = (state.nameCounters.csg || 0) + 1;
    const name = `${op.label}结果 ${state.nameCounters.csg}`;
    const result = makeEntryBase('csg', name, data.geometry, data.materialProps, data.center);
    resultCreated = true;
    result.params = null;
    result.flatShading = data.flatShading;
    result.source = data.source;
    result.junctionCurves = data.junctionCurves;

    if (transformControls) transformControls.detach();
    for (const entry of entries) deleteEntry(entry, { refresh: false });
    addEntryToScene(result);
    applyEntryAppearance(result);

    state.selection = [result.id];
    setMultiSelect(false, { announce: false });
    refreshSceneUI({ drawing: true });
    syncSelectionVisuals();
    scheduleDrawing(30);
    commitDiscreteHistory(historyPre);
    updateHistoryUI();
    showToast(`${op.label}完成 · ${entries.length} 个实体已合并`, 'success', 2400);
    if (returnFocus?.isConnected && typeof returnFocus.focus === 'function') {
      requestAnimationFrame(() => {
        try {
          returnFocus.focus({ preventScroll: true });
        } catch {
          // Focus restoration is best-effort.
        }
      });
    }
  } catch (error) {
    console.error('[BooleanConfirm]', error);
    if (!resultCreated) data.geometry.dispose();
    updateBooleanUI();
    updateHistoryUI();
    refreshSceneUI({ drawing: true });
    syncSelectionVisuals();
    showToast(error?.message || '执行布尔运算失败', 'error', 5200);
  }
}

async function requestNewScene() {
  if (state.booleanPreview) return;
  if (state.objects.length) {
    const confirmed = await askConfirm({
      title: '清空当前场景？',
      message: '所有实体、参数与变换将被移除。已导出的工程图文件不受影响。',
      okLabel: '清空场景',
    });
    if (!confirmed) return;
  }
  const historyPre = beginDiscreteHistory();
  clearScene();
  commitDiscreteHistory(historyPre);
  showToast('已创建空白场景', 'info', 1900);
}

function clearScene() {
  if (transformControls) transformControls.detach();
  for (const entry of [...state.objects]) {
    deleteEntry(entry, { refresh: false });
  }
  state.objects = [];
  state.selection = [];
  state.nameCounters = {};
  state.nextId = 1;
  state.demoEntryId = null;
  state.multiSelect = false;
  updateMultiSelectUI();
  dom.projectName.value = '未命名零件';
  updateDocumentTitle();
  dom.autoSave = null;

  refreshSceneUI({ drawing: true });
  syncSelectionVisuals();
  scheduleDrawing(10);
  setActiveView(null);
  cameraTween = null;
  const box = new THREE.Box3(new THREE.Vector3(-70, 0, -70), new THREE.Vector3(70, 60, 70));
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  camera.position.copy(sphere.center).addScaledVector(VIEW_DIRECTIONS.iso, 260);
  controls.target.copy(sphere.center);
  controls.enabled = true;
  controls.update();
  closeDrawers();
}

function refreshSceneUI({ drawing = false, immediateDrawing = false } = {}) {
  renderSceneList();
  renderInspector();
  updateBooleanUI();
  updateEmptyState();
  updateStatus();
  updateTransformDock();
  if (drawing) invalidateDrawing({ immediate: immediateDrawing });
}

function syncSelectionVisuals() {
  updateSelectionHelper();
  updateTransformDock();
  syncTransformControls();
  renderSceneList();
  renderInspector();
  updateBooleanUI();
  updateStatus();
  updateStatusSelection();
  applySelectionGlow();
}

function updateStatusSelection() {
  if (!dom.clearSelectionBtn) return;
  dom.clearSelectionBtn.disabled = state.selection.length === 0;
}

function applySelectionGlow() {
  for (const entry of state.objects) applyEntryAppearance(entry);
}

function setSelection(ids, { additive = false } = {}) {
  if (state.booleanPreview) return;
  let next = Array.isArray(ids) ? ids.filter((id) => getEntry(id)) : [];
  if (additive) {
    const merged = [...state.selection];
    for (const id of next) {
      const index = merged.indexOf(id);
      if (index >= 0) merged.splice(index, 1);
      else merged.push(id);
    }
    next = merged;
  }
  state.selection = next;
  syncSelectionVisuals();
}

function updateSelectionHelper() {
  updateAllContactShadows();
  if (!selectionHelper) return;
  if (state.booleanPreview || !state.selection.length) {
    selectionHelper.visible = false;
    return;
  }
  const entries = selectedEntries();
  if (!entries.length) {
    selectionHelper.visible = false;
    return;
  }
  const box = new THREE.Box3();
  for (const entry of entries) {
    entry.mesh.updateWorldMatrix(true, true);
    box.expandByObject(entry.mesh);
  }
  if (box.isEmpty()) {
    selectionHelper.visible = false;
    return;
  }
  selectionHelper.box.copy(box);
  selectionHelper.visible = true;
  selectionHelper.updateMatrixWorld(true);
}

function syncTransformControls() {
  if (!transformControls) return;
  if (state.booleanPreview) {
    transformControls.detach();
    return;
  }
  if (state.selection.length === 1) {
    const entry = getEntry(state.selection[0]);
    if (entry) {
      transformControls.attach(entry.mesh);
      transformControls.setMode(state.transformMode);
      transformControls.setSpace(state.transformSpace);
      transformControls.enabled = true;
    }
  } else {
    transformControls.detach();
  }
}

function updateTransformDock() {
  if (!dom.transformDock) return;
  const visible = !state.booleanPreview && state.selection.length === 1 && state.objects.length > 0;
  dom.transformDock.classList.toggle('is-visible', visible);
  for (const button of dom.transformModeButtons) {
    button.classList.toggle('active', button.dataset.transformMode === state.transformMode);
  }
  if (dom.spaceToggle) {
    dom.spaceToggle.textContent = state.transformSpace === 'world' ? '世界' : '局部';
    dom.spaceToggle.classList.toggle('is-local', state.transformSpace === 'local');
  }
  if (dom.snapToggle) {
    dom.snapToggle.classList.toggle('active', state.snap);
    dom.snapToggle.setAttribute('aria-pressed', String(state.snap));
  }
}

function setTransformMode(mode) {
  if (!['translate', 'rotate', 'scale'].includes(mode)) return;
  state.transformMode = mode;
  if (transformControls) transformControls.setMode(mode);
  for (const button of dom.transformModeButtons) {
    button.classList.toggle('active', button.dataset.transformMode === mode);
  }
}

/* =========================================================
   Starter / demo scene
   ========================================================= */

function makeTempMesh(type, params, position, rotation = [0, 0, 0]) {
  const { geometry } = buildGeometry(type, params);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.position.set(position[0], position[1], position[2]);
  mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function disposeTempMesh(mesh) {
  if (!mesh) return;
  mesh.geometry?.dispose();
  if (mesh.material) {
    if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
    else mesh.material.dispose();
  }
}

async function bootStarterScene() {
  dom.emptyState.classList.add('is-hidden');
  showLoading('正在生成示例零件', '布尔实体与三视图 · 请稍候');
  await nextFrame();
  await wait(80);

  try {
    const base = makeTempMesh('box', { width: 140, height: 20, depth: 94 }, [0, 10, 0]);
    const wall = makeTempMesh('box', { width: 140, height: 82, depth: 18 }, [0, 58, -38]);
    const unionGeometry = await booleanObjects([base, wall], 'union');
    const unionMesh = new THREE.Mesh(unionGeometry, new THREE.MeshBasicMaterial());
    unionMesh.updateMatrixWorld(true);

    const holeA = makeTempMesh('cylinder', { radius: 12.5, height: 36, segments: 48 }, [47, 10, 18]);
    const holeB = makeTempMesh('cylinder', { radius: 12.5, height: 36, segments: 48 }, [-47, 10, 18]);
    const holeC = makeTempMesh('cylinder', { radius: 27, height: 44, segments: 64 }, [0, 58, -38], [Math.PI / 2, 0, 0]);

    const finalGeometry = await booleanObjects([unionMesh, holeA, holeB, holeC], 'subtract');
    finalGeometry.computeBoundingBox();
    const center = new THREE.Vector3();
    finalGeometry.boundingBox.getCenter(center);
    finalGeometry.translate(-center.x, -center.y, -center.z);
    finalGeometry.computeBoundingBox();
    finalGeometry.computeBoundingSphere();

    const entry = makeEntryBase(
      'csg',
      '示例 · 定位支架',
      finalGeometry,
      {
        color: '#8494a5',
        metalness: 0.8,
        roughness: 0.33,
        opacity: 1,
      },
      center,
    );
    entry.source = { operation: 'demo', count: 3 };
    addEntryToScene(entry);
    applyEntryAppearance(entry);
    state.demoEntryId = entry.id;
    state.selection = [entry.id];
    dom.projectName.value = '定位支架';

    disposeTempMesh(base);
    disposeTempMesh(wall);
    disposeTempMesh(unionMesh);
    disposeTempMesh(holeA);
    disposeTempMesh(holeB);
    disposeTempMesh(holeC);
    updateDocumentTitle();
  } catch (error) {
    console.warn('Starter scene failed, creating a simple solid instead.', error);
    try {
      const entry = createPrimitive('box', {
        name: '示例 · 六面体',
        params: { width: 110, height: 70, depth: 80 },
        color: '#8fa1b6',
      });
      state.demoEntryId = entry?.id || null;
      renderPrimitiveGrid();
    } catch (fallbackError) {
      console.error(fallbackError);
    }
    dom.projectName.value = '未命名零件';
    updateDocumentTitle();
  } finally {
    hideLoading();
    refreshSceneUI({ drawing: false });
    syncSelectionVisuals();
    focusContent({ animate: false, direction: VIEW_DIRECTIONS.iso });
    setActiveView('iso');
    invalidateDrawing({ immediate: true });
    resetHistory();
  }
}

/* =========================================================
   Inspector
   ========================================================= */

function objectDisplayMeta(entry) {
  const tris = compactNumber(triangleCount(entry.mesh));
  if (entry.type === 'csg') {
    return `布尔实体 · ${tris} 面`;
  }
  if (entry.type === 'import') {
    return `导入网格 · ${tris} 面`;
  }
  const p = entry.params || {};
  switch (entry.type) {
    case 'box': return `${fmt(p.width, 1)} × ${fmt(p.height, 1)} × ${fmt(p.depth, 1)} mm`;
    case 'prism':
    case 'pyramid':
    case 'frustum': return `${p.sides} 边 · h ${fmt(p.height, 1)} mm`;
    case 'cylinder':
    case 'cone': return `R ${fmt(p.radius, 1)} · h ${fmt(p.height, 1)} mm`;
    case 'roundFrustum': return `R₁ ${fmt(p.radiusTop, 1)} / R₂ ${fmt(p.radiusBottom, 1)}`;
    case 'sphere': return `R ${fmt(p.radius, 1)} mm · ${tris} 面`;
    case 'torus': return `R ${fmt(p.radius, 1)} / r ${fmt(p.tube, 1)}`;
    default: return `${tris} 面`;
  }
}

function renderPrimitiveGrid() {
  const html = Object.entries(PRIMITIVES).map(([type, definition]) => {
    const icon = definition.icon.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    const label = CARD_LABELS[type] || definition.label;
    return `
      <button class="primitive-btn" data-primitive="${type}" title="创建${escapeHtml(definition.label)} — ${escapeHtml(definition.hint)}">
        ${svgIcon(icon)}
        <span>${escapeHtml(label)}</span>
      </button>
    `;
  }).join('');
  dom.primitiveGrid.innerHTML = html;
}

function renderSceneList() {
  if (!dom.sceneList) return;
  dom.sceneCount.textContent = state.objects.length;
  if (!state.objects.length) {
    dom.sceneList.innerHTML = `
      <div class="scene-empty">
        场景为空<br />从上方选择基本体，或导入已有模型
      </div>
    `;
    return;
  }

  const items = [...state.objects].reverse().map((entry) => {
    const order = state.selection.indexOf(entry.id);
    const selected = order >= 0;
    const hidden = !entry.mesh.visible;
    const showOrder = selected && (state.selection.length > 1 || state.multiSelect);
    const selectionTip = state.multiSelect
      ? '点击切换是否选中，用于布尔运算'
      : '点击选择；Ctrl / ⌘ / Shift 多选';
    return `
      <div class="scene-item ${selected ? 'is-selected' : ''} ${hidden ? 'is-hidden' : ''}"
        data-id="${escapeHtml(entry.id)}" role="button" tabindex="0"
        aria-pressed="${selected}" title="${escapeHtml(entry.name)} — ${selectionTip}">
        <span class="scene-icon" style="--solid-color:${escapeHtml(entry.baseColor)}">
          ${svgIcon(objectIcon(entry))}
          ${showOrder ? `<span class="scene-order" title="布尔运算顺序 ${order + 1}">${order + 1}</span>` : ''}
        </span>
        <span class="scene-info">
          <span class="scene-name">${escapeHtml(entry.name)}</span>
          <span class="scene-meta">${escapeHtml(objectDisplayMeta(entry))}</span>
        </span>
        <button class="scene-eye" data-action="visibility" title="${hidden ? '显示实体' : '隐藏实体'}" aria-label="${hidden ? '显示实体' : '隐藏实体'}">
          ${svgIcon(hidden ? 'eye-off' : 'eye')}
        </button>
      </div>
    `;
  }).join('');
  dom.sceneList.innerHTML = items;
}

function updateBooleanUI() {
  const count = state.selection.length;
  if (!dom.booleanSelectionCount) return;
  dom.booleanSelectionCount.textContent = state.booleanPreview
    ? '预览中'
    : count === 0
      ? '未选择'
      : count === 1
        ? '还需 1 个'
        : `已选 ${count}`;
  dom.booleanSelectionCount.classList.toggle('has-selection', count > 1 || Boolean(state.booleanPreview));
  for (const button of dom.booleanBar.querySelectorAll('[data-op]')) {
    button.disabled = state.busy || Boolean(state.booleanPreview) || count < 2;
  }
  if (dom.clearSelectionBtn) dom.clearSelectionBtn.disabled = count === 0 || Boolean(state.booleanPreview);
  updateMultiSelectUI();
}

function updateEmptyState() {
  if (!dom.emptyState) return;
  const empty = state.objects.length === 0;
  dom.emptyState.classList.toggle('is-hidden', !empty);
}

function updateStatus() {
  if (!dom.statusMode) return;
  dom.statusMode.textContent = RENDER_LABELS[state.renderMode];
  if (dom.statusProjection) dom.statusProjection.textContent = `${projectionLabel(state.projection)}投影`;
  if (dom.statusCounts) {
    const visibleCount = state.objects.filter((entry) => entry.mesh.visible).length;
    dom.statusCounts.textContent = `${state.objects.length} 个实体${visibleCount !== state.objects.length ? ` / ${visibleCount} 可见` : ''}`;
  }
  if (dom.statusTris) dom.statusTris.textContent = `${sceneTriangleCount().toLocaleString('zh-CN')} 面`;
  if (dom.previewProjection) dom.previewProjection.textContent = projectionLabel(state.projection);
  if (dom.sceneCount) dom.sceneCount.textContent = state.objects.length;
  updateEmptyState();
  updateBooleanUI();
}

function updatePreviewShell() {
  if (dom.previewCard) dom.previewCard.classList.toggle('is-collapsed', state.previewCollapsed);
  if (dom.previewProjection) dom.previewProjection.textContent = projectionLabel(state.projection);
  if (dom.drawingMethodTag) dom.drawingMethodTag.textContent = projectionLabel(state.projection);
  if (dom.previewMeta && !state.drawingCore) dom.previewMeta.textContent = '—';
}

function inspectorEmptyMarkup() {
  return `
    <div class="inspector-empty">
      <div class="inspector-empty-icon">${svgIcon('box')}</div>
      <h3>选择一个实体</h3>
      <p>点击视窗中的实体或左侧场景列表，查看并调节参数、变换和材质。</p>
      <div class="inspector-empty-tips">
        <span>${svgIcon('move')} 移动</span>
        <span>${svgIcon('rotate')} 旋转</span>
        <span>${svgIcon('scale')} 缩放</span>
      </div>
    </div>
  `;
}

function inspectorMultiMarkup(entries) {
  return `
    <div class="multi-summary">
      <div class="multi-count"><strong>${entries.length}</strong><span>个实体已选择</span></div>
      <p>布尔运算按选择顺序执行。差集将以第一个实体为基体，减去其余实体。</p>
      <div class="selected-chip-list">
        ${entries.map((entry, index) => `
          <div class="selected-chip" style="--solid-color:${escapeHtml(entry.baseColor)}">
            ${svgIcon(objectIcon(entry))}
            <span>${escapeHtml(entry.name)}</span>
            <em>${index === 0 ? '基体 01' : `OP ${String(index).padStart(2, '0')}`}</em>
          </div>
        `).join('')}
      </div>
      <div class="multi-actions">
        <button class="btn ghost compact" data-object-action="focus">${svgIcon('focus')}聚焦</button>
        <button class="btn ghost compact" data-object-action="delete">${svgIcon('trash')}删除所选</button>
      </div>
    </div>
    <div class="insp-section" style="border-top:0;padding-top:0">
      <div class="insp-heading"><h3>布尔运算</h3><span>${entries.length} 个输入</span></div>
      <div class="multi-boolean-grid">
        ${Object.entries(BOOLEAN_OPS).map(([key, op]) => `
          <button data-multi-op="${key}" title="${escapeHtml(op.tip)}">
            ${svgIcon(key)}
            <span>${escapeHtml(op.label)}</span>
          </button>
        `).join('')}
      </div>
    </div>
    <div class="insp-note">${svgIcon('help')}<span>多选时只能整体删除或执行布尔运算。要编辑尺寸和材质，请单选一个实体。</span></div>
  `;
}

function paramRowMarkup(def, value) {
  const unit = def.unit === 'mm' ? 'mm' : '';
  const step = def.step || (def.integer ? 1 : 0.1);
  return `
    <div class="param-row" data-param-row="${def.key}">
      <div class="param-top">
        <label for="param-range-${def.key}">${escapeHtml(def.label)}</label>
        <div class="param-value">
          <input id="param-number-${def.key}" data-param-number="${def.key}" type="number"
            min="${def.min}" max="${def.max}" step="${step}" value="${fmt(value, def.integer ? 0 : 2)}" aria-label="${escapeHtml(def.label)}" />
          ${unit ? `<em>${unit}</em>` : ''}
        </div>
      </div>
      <input id="param-range-${def.key}" data-param-range="${def.key}" type="range"
        min="${def.min}" max="${def.max}" step="${step}" value="${value}" aria-label="${escapeHtml(def.label)}" />
    </div>
  `;
}

function inspectorSingleMarkup(entry) {
  const definition = PRIMITIVES[entry.type];
  const preset = findMaterialPreset(entry);
  const params = entry.params || {};
  const position = entry.mesh.position;
  const rotation = entry.mesh.rotation;
  const scale = entry.mesh.scale;
  const visible = entry.mesh.visible;

  let geometryMarkup = '';
  if (definition) {
    const basic = definition.params.filter((param) => !param.advanced);
    const advanced = definition.params.filter((param) => param.advanced);
    geometryMarkup = `
      <div class="insp-section">
        <div class="insp-heading">
          <h3>几何参数</h3>
          <span>PARAMETRIC</span>
        </div>
        <p class="geometry-hint">拖动滑块或输入精确值，实体将实时重建。</p>
        ${basic.map((param) => paramRowMarkup(param, params[param.key])).join('')}
        ${advanced.length ? `
          <details class="advanced-params">
            <summary>网格精度与分段</summary>
            ${advanced.map((param) => paramRowMarkup(param, params[param.key])).join('')}
          </details>
        ` : ''}
      </div>
    `;
  } else {
    const note = entry.type === 'import'
      ? '导入网格保留原始拓扑，可使用变换工具调整位置与大小，并可继续参与布尔运算。'
      : '布尔结果不保留参数化特征，可继续变换、设置材质，或与其他实体再次运算。';
    geometryMarkup = `
      <div class="insp-section">
        <div class="insp-heading"><h3>几何信息</h3><span>MESH</span></div>
        <div class="insp-note">${svgIcon('help')}<span>${note}</span></div>
      </div>
    `;
  }

  const vectorGroup = (label, unit, group, values, step) => `
    <div class="vector-group">
      <div class="vector-group-label"><span>${label}</span><span>${unit}</span></div>
      <div class="vector-grid">
        ${['x', 'y', 'z'].map((axis) => `
          <div class="vector-row">
            <span class="axis-badge ${axis}">${axis.toUpperCase()}</span>
            <div class="vector-input">
              <input type="number" data-vector="${group}" data-axis="${axis}" step="${step}" value="${fmt(values[axis], group === 'scale' ? 3 : 2)}" aria-label="${label} ${axis.toUpperCase()}" />
              <span class="unit">${unit === 'mm' ? 'mm' : unit === 'deg' ? '°' : '×'}</span>
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `;

  const valueMap = {
    position: { x: position.x, y: position.y, z: position.z },
    rotation: {
      x: THREE.MathUtils.radToDeg(rotation.x),
      y: THREE.MathUtils.radToDeg(rotation.y),
      z: THREE.MathUtils.radToDeg(rotation.z),
    },
    scale: { x: scale.x, y: scale.y, z: scale.z },
  };

  return `
    <div class="object-summary">
      <div class="object-summary-top">
        <div class="object-summary-icon" style="--solid-color:${escapeHtml(entry.baseColor)}">${svgIcon(objectIcon(entry))}</div>
        <div class="object-summary-main">
          <input class="object-name-input" id="objectNameInput" type="text" maxlength="32" value="${escapeHtml(entry.name)}" aria-label="实体名称" />
          <div class="object-type-line">
            <span>${escapeHtml(TYPE_NAMES[entry.type] || '实体')}</span>
            <i></i>
            <span>${compactNumber(triangleCount(entry.mesh))} 三角面</span>
            <i></i>
            <span>${visible ? '可见' : '已隐藏'}</span>
          </div>
        </div>
      </div>
      <div class="object-toolbar">
        <span class="object-toolbar-label">实体</span>
        <button class="icon-btn" data-object-action="focus" title="聚焦到此实体 (F)">${svgIcon('focus')}</button>
        <button class="icon-btn" data-object-action="visibility" title="${visible ? '隐藏实体' : '显示实体'}">${svgIcon(visible ? 'eye' : 'eye-off')}</button>
        <span class="object-toolbar-spacer"></span>
        <button class="icon-btn danger-hover" data-object-action="delete" title="删除实体 (Del)">${svgIcon('trash')}</button>
      </div>
    </div>

    ${geometryMarkup}

    <div class="insp-section">
      <div class="insp-heading">
        <h3>变换</h3>
        <button class="text-btn" data-object-action="reset-transform">重置变换</button>
      </div>
      <div class="vector-group">
        ${vectorGroup('位置', 'mm', 'position', valueMap.position, 1)}
      </div>
      <div class="vector-group" style="margin-top:10px">
        ${vectorGroup('旋转', 'deg', 'rotation', valueMap.rotation, 1)}
      </div>
      <div class="vector-group" style="margin-top:10px">
        ${vectorGroup('缩放', '×', 'scale', valueMap.scale, 0.05)}
      </div>
      <div class="transform-footer">
        <span class="transform-footer-note">W / E / R 切换视窗轴控件</span>
        <span class="transform-footer-note">${state.transformSpace === 'world' ? 'WORLD' : 'LOCAL'}</span>
      </div>
    </div>

    <div class="insp-section">
      <div class="insp-heading">
        <h3>材质</h3>
        <button class="text-btn" data-object-action="reset-material">恢复默认</button>
      </div>
      <div class="material-identity">
        <div class="material-color-chip" style="background:${escapeHtml(entry.baseColor)}">
          <input type="color" id="materialColorInput" value="${escapeHtml(entry.baseColor)}" aria-label="自定义材质颜色" />
        </div>
        <div class="material-identity-text">
          <strong>${escapeHtml(preset ? preset.name : '自定义材质')}</strong>
          <span>${escapeHtml(preset ? preset.code : `PBR · ${entry.baseColor.toUpperCase()}`)}</span>
        </div>
      </div>
      <div class="swatch-strip">
        ${MATERIAL_PRESETS.map((item) => `
          <button class="material-swatch ${item.id === preset?.id ? 'active' : ''}" data-material-preset="${item.id}"
            style="--swatch:${item.color}" title="${escapeHtml(item.name)}" aria-label="${escapeHtml(item.name)}"></button>
        `).join('')}
      </div>
      <div class="slider-field">
        <div class="slider-field-top"><label for="metalnessRange">金属度</label><span data-material-output="metalness">${Math.round(entry.metalness * 100)}%</span></div>
        <input type="range" id="metalnessRange" data-material-range="metalness" min="0" max="1" step="0.01" value="${entry.metalness}" />
      </div>
      <div class="slider-field">
        <div class="slider-field-top"><label for="roughnessRange">粗糙度</label><span data-material-output="roughness">${Math.round(entry.roughness * 100)}%</span></div>
        <input type="range" id="roughnessRange" data-material-range="roughness" min="0.02" max="1" step="0.01" value="${entry.roughness}" />
      </div>
      <div class="slider-field opacity-field">
        <div class="slider-field-top"><label for="opacityRange">不透明度</label><span data-material-output="opacity">${Math.round(entry.opacity * 100)}%</span></div>
        <input type="range" id="opacityRange" data-material-range="opacity" min="0.08" max="1" step="0.01" value="${entry.opacity}" />
      </div>
      <div class="insp-note">${svgIcon('help')}<span>材质为 PBR 参数；不透明度在“阴影”和“无阴影”模式中同样生效。</span></div>
    </div>
  `;
}

function renderInspector() {
  if (!dom.inspector) return;
  const entries = selectedEntries();
  if (!entries.length) {
    dom.inspector.innerHTML = inspectorEmptyMarkup();
    return;
  }
  if (entries.length > 1) {
    dom.inspector.innerHTML = inspectorMultiMarkup(entries);
    bindMultiInspectorEvents(entries);
    return;
  }
  const entry = entries[0];
  dom.inspector.innerHTML = inspectorSingleMarkup(entry);
  bindSingleInspectorEvents(entry);
}

function syncInspectorGeometryMeta() {
  // The scene list is cheap to refresh while a parameter is dragged.
  if (dom.sceneList && state.objects.length) renderSceneList();
}

function bindMultiInspectorEvents(entries) {
  const root = dom.inspector;
  root.querySelectorAll('[data-object-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.objectAction;
      if (action === 'focus') {
        focusEntries(entries, null, true);
      } else if (action === 'delete') {
        deleteSelected();
      }
    });
  });
  root.querySelectorAll('[data-multi-op]').forEach((button) => {
    button.addEventListener('click', () => {
      if (state.busy) return;
      startBooleanPreview(button.dataset.multiOp, button);
    });
  });
}

function bindSingleInspectorEvents(entry) {
  const root = dom.inspector;
  const nameInput = root.querySelector('#objectNameInput');
  if (nameInput) {
    const historyKey = `name:${entry.id}`;
    nameInput.addEventListener('input', () => {
      beginHistoryGroup(historyKey);
      entry.name = nameInput.value.trimStart().slice(0, 32) || TYPE_NAMES[entry.type] || '实体';
      entry.mesh.name = entry.name;
      const row = dom.sceneList.querySelector(`[data-id="${entry.id}"] .scene-name`);
      if (row) row.textContent = entry.name;
    });
    nameInput.addEventListener('blur', () => {
      if (!nameInput.value.trim()) {
        entry.name = TYPE_NAMES[entry.type] || '实体';
        nameInput.value = entry.name;
        entry.mesh.name = entry.name;
        renderSceneList();
      }
      endHistoryGroup(historyKey);
    });
    nameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') nameInput.blur();
    });
  }

  root.querySelectorAll('[data-object-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.objectAction;
      if (action === 'focus') {
        focusEntry(entry, true);
      } else if (action === 'visibility') {
        toggleObjectVisibility(entry.id);
      } else if (action === 'delete') {
        deleteSelected();
      } else if (action === 'reset-transform') {
        resetEntryTransform(entry);
      } else if (action === 'reset-material') {
        setMaterialPreset(entry, MATERIAL_PRESETS[0]);
        renderInspector();
      }
    });
  });

  if (PRIMITIVES[entry.type]) {
    bindParamControls(entry, root);
  }

  bindVectorControls(entry, root);
  bindMaterialControls(entry, root);
}

function bindParamControls(entry, root) {
  const definition = PRIMITIVES[entry.type];
  if (!definition) return;
  let pending = { ...entry.params };
  let frame = 0;
  const historyKey = `params:${entry.id}`;

  const commitGeometryNow = () => {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    if (!state.objects.includes(entry)) return;
    entry.params = { ...pending };
    applyGeometryUpdate(entry);
  };

  const scheduleCommit = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!state.objects.includes(entry)) return;
      entry.params = { ...pending };
      applyGeometryUpdate(entry);
    });
  };

  const finishEditing = () => {
    if (frame) {
      commitGeometryNow();
    }
    endHistoryGroup(historyKey);
  };

  for (const param of definition.params) {
    const range = root.querySelector(`[data-param-range="${param.key}"]`);
    const number = root.querySelector(`[data-param-number="${param.key}"]`);
    if (!range || !number) continue;

    const apply = (raw, source = 'range') => {
      let value = Number(raw);
      if (!Number.isFinite(value)) return;
      value = Math.min(param.max, Math.max(param.min, value));
      if (param.integer) value = Math.round(value);
      beginHistoryGroup(historyKey);
      pending[param.key] = value;
      if (source !== 'number') number.value = String(value);
      if (Number(range.value) !== value) range.value = String(value);
      scheduleCommit();
    };

    range.addEventListener('input', () => apply(range.value, 'range'));
    range.addEventListener('change', finishEditing);
    number.addEventListener('input', () => {
      if (number.value === '' || number.value === '-') return;
      const value = Number(number.value);
      if (!Number.isFinite(value)) return;
      apply(value, 'number');
    });
    number.addEventListener('change', () => {
      if (number.value !== '' && Number.isFinite(Number(number.value))) {
        apply(number.value, 'number');
      }
      finishEditing();
      number.value = String(pending[param.key]);
    });
    number.addEventListener('blur', () => {
      finishEditing();
      number.value = String(pending[param.key]);
    });
  }
}

function bindVectorControls(entry, root) {
  const inputs = root.querySelectorAll('[data-vector]');
  const historyKey = `transform-fields:${entry.id}`;
  const apply = (input, { normalize = false } = {}) => {
    const group = input.dataset.vector;
    const axis = input.dataset.axis;
    let value = Number(input.value);
    if (!Number.isFinite(value)) return;

    if (group === 'scale') {
      value = Math.max(0.01, Math.min(20, value));
      if (normalize) input.value = fmt(value, 3);
      entry.mesh.scale[axis] = value;
    } else if (group === 'rotation') {
      if (normalize) input.value = fmt(value, 2);
      entry.mesh.rotation[axis] = THREE.MathUtils.degToRad(value);
    } else {
      if (normalize) input.value = fmt(value, 2);
      entry.mesh.position[axis] = value;
    }
    entry.autoGround = false;
    entry.mesh.updateMatrixWorld(true);
    updateSelectionHelper();
    scheduleDrawing(100);
  };

  inputs.forEach((input) => {
    input.addEventListener('input', () => {
      beginHistoryGroup(historyKey);
      apply(input);
    });
    input.addEventListener('change', () => {
      apply(input, { normalize: true });
      endHistoryGroup(historyKey);
    });
    input.addEventListener('blur', () => {
      apply(input, { normalize: true });
      endHistoryGroup(historyKey);
    });
  });
}

function bindMaterialControls(entry, root) {
  const materialHistoryKey = `material:${entry.id}`;
  const colorInput = root.querySelector('#materialColorInput');
  if (colorInput) {
    colorInput.addEventListener('input', () => {
      beginHistoryGroup(materialHistoryKey);
      entry.baseColor = colorInput.value.toUpperCase();
      const chip = root.querySelector('.material-color-chip');
      if (chip) chip.style.background = entry.baseColor;
      const icon = dom.sceneList.querySelector(`[data-id="${entry.id}"] .scene-icon`);
      if (icon) icon.style.setProperty('--solid-color', entry.baseColor);
      const identity = root.querySelector('.material-identity-text strong');
      const code = root.querySelector('.material-identity-text span');
      if (identity) identity.textContent = '自定义材质';
      if (code) code.textContent = `PBR · ${entry.baseColor}`;
      root.querySelectorAll('.material-swatch').forEach((swatch) => swatch.classList.remove('active'));
      applyEntryAppearance(entry);
    });
    colorInput.addEventListener('change', () => endHistoryGroup(materialHistoryKey));
    colorInput.addEventListener('blur', () => endHistoryGroup(materialHistoryKey));
  }

  root.querySelectorAll('[data-material-preset]').forEach((button) => {
    button.addEventListener('click', () => {
      const preset = MATERIAL_PRESETS.find((item) => item.id === button.dataset.materialPreset);
      if (!preset) return;
      setMaterialPreset(entry, preset);
      renderInspector();
    });
  });

  root.querySelectorAll('[data-material-range]').forEach((input) => {
    const property = input.dataset.materialRange;
    input.addEventListener('input', () => {
      const value = Number(input.value);
      if (!Number.isFinite(value)) return;
      beginHistoryGroup(materialHistoryKey);
      entry[property] = value;
      const output = root.querySelector(`[data-material-output="${property}"]`);
      if (output) output.textContent = `${Math.round(value * 100)}%`;
      applyEntryAppearance(entry);
    });
    input.addEventListener('change', () => endHistoryGroup(materialHistoryKey));
    input.addEventListener('blur', () => endHistoryGroup(materialHistoryKey));
  });
}

function setMaterialPreset(entry, preset, { record = true } = {}) {
  const historyPre = record ? beginDiscreteHistory() : null;
  entry.baseColor = preset.color;
  entry.metalness = preset.metalness;
  entry.roughness = preset.roughness;
  applyEntryAppearance(entry);
  const icon = dom.sceneList.querySelector(`[data-id="${entry.id}"] .scene-icon`);
  if (icon) icon.style.setProperty('--solid-color', entry.baseColor);
  if (record) commitDiscreteHistory(historyPre);
}

function resetEntryTransform(entry) {
  if (!entry) return;
  const historyPre = beginDiscreteHistory();
  entry.mesh.rotation.set(0, 0, 0);
  entry.mesh.scale.set(1, 1, 1);
  entry.mesh.geometry.computeBoundingBox();
  const box = entry.mesh.geometry.boundingBox;
  const y = box ? -box.min.y : 0;
  entry.mesh.position.set(0, y, 0);
  entry.autoGround = true;
  entry.mesh.updateMatrixWorld(true);
  updateSelectionHelper();
  syncTransformFieldsFromSelection();
  scheduleDrawing(40);
  commitDiscreteHistory(historyPre);
  showToast('变换已重置并放置于基准面', 'info', 1800);
}

function syncTransformFieldsFromSelection() {
  if (state.selection.length !== 1) return;
  const entry = getEntry(state.selection[0]);
  if (!entry) return;
  const fields = dom.inspector.querySelectorAll('[data-vector]');
  if (!fields.length) return;
  const rotation = entry.mesh.rotation;
  const values = {
    position: { x: entry.mesh.position.x, y: entry.mesh.position.y, z: entry.mesh.position.z },
    rotation: {
      x: THREE.MathUtils.radToDeg(rotation.x),
      y: THREE.MathUtils.radToDeg(rotation.y),
      z: THREE.MathUtils.radToDeg(rotation.z),
    },
    scale: { x: entry.mesh.scale.x, y: entry.mesh.scale.y, z: entry.mesh.scale.z },
  };
  fields.forEach((input) => {
    if (document.activeElement === input) return;
    const group = input.dataset.vector;
    const axis = input.dataset.axis;
    input.value = fmt(values[group][axis], group === 'scale' ? 3 : 2);
  });
}

/* =========================================================
   Engineering drawing & preview
   ========================================================= */

function invalidateDrawing({ immediate = false } = {}) {
  state.drawingDirty = true;
  if (immediate) {
    if (drawingTimer) {
      clearTimeout(drawingTimer);
      drawingTimer = null;
    }
    buildDrawing();
    return;
  }
  scheduleDrawing(125);
}

function scheduleDrawing(delay = 125) {
  state.drawingDirty = true;
  if (drawingTimer) return;
  drawingTimer = setTimeout(() => {
    drawingTimer = null;
    buildDrawing();
  }, delay);
}

function buildDrawing() {
  if (!renderer) return;
  const token = ++drawingBuildToken;
  const drawables = state.objects
    .filter((entry) => entry.mesh.visible)
    .map((entry) => ({
      id: entry.id,
      type: entry.type,
      mesh: entry.mesh,
      name: entry.name,
      params: entry.params,
      junctionCurves: entry.junctionCurves || null,
    }));

  try {
    const core = drawingEngine.build(drawables, state.projection, { title: getProjectName() });
    if (token !== drawingBuildToken) return;
    state.drawingCore = core;
    state.drawingDirty = false;
    state.drawingError = null;
    state.lastDrawingError = null;
    renderPreview();
    if (state.drawingOpen) renderDrawingSheet();
  } catch (error) {
    console.error('[Drawing]', error);
    if (token !== drawingBuildToken) return;
    state.drawingDirty = false;
    state.drawingError = error?.message || '投影生成失败';
    state.drawingCore = null;
    renderPreviewError(state.drawingError);
    if (state.drawingOpen) renderDrawingSheet();
    if (state.drawingError !== state.lastDrawingError) {
      state.lastDrawingError = state.drawingError;
      showToast(state.drawingError, 'error', 5600);
    }
  }
}

function renderPreview() {
  if (!dom.previewSvg) return;
  const core = state.drawingCore;
  if (!core) {
    renderPreviewError(state.drawingError || '尚未生成投影');
    return;
  }
  const svg = drawingEngine.render(core, {
    mode: 'thumb',
    projection: state.projection,
    dimensions: false,
    hidden: true,
    centerlines: true,
    title: getProjectName(),
  });
  dom.previewSvg.innerHTML = svg;
  if (dom.previewMeta) {
    dom.previewMeta.textContent = core.empty
      ? '暂无实体'
      : `3 视图 · ${core.edgeCount.toLocaleString('zh-CN')} 线元`
        + (core.intersectionCount ? ` · ${core.intersectionCount} 相贯线` : '');
  }
  if (dom.previewProjection) dom.previewProjection.textContent = projectionLabel(state.projection);
}

function renderPreviewError(message) {
  if (!dom.previewSvg) return;
  dom.previewSvg.innerHTML = `
    <div class="preview-error">
      ${svgIcon('warning')}
      <strong>投影暂不可用</strong>
      <span>${escapeHtml(message)}</span>
    </div>
  `;
  if (dom.previewMeta) dom.previewMeta.textContent = '投影失败';
}

function renderDrawingSheet() {
  if (!state.drawingOpen || !dom.drawingSheet) return;
  dom.drawingTitle.textContent = getProjectName();
  dom.drawingMethodTag.textContent = projectionLabel(state.projection);
  dom.drawingProjection.value = state.projection;

  if (state.drawingError) {
    dom.drawingSheet.innerHTML = `
      <div class="drawing-error-state">
        ${svgIcon('warning')}
        <strong>工程图生成失败</strong>
        <span>${escapeHtml(state.drawingError)}</span>
      </div>
    `;
    return;
  }
  if (!state.drawingCore) {
    dom.drawingSheet.innerHTML = '<div class="drawing-error-state"><strong>暂无可投影的实体</strong><span>请在场景中添加或显示至少一个实体。</span></div>';
    return;
  }

  const svg = drawingEngine.render(state.drawingCore, {
    mode: 'sheet',
    dimensions: state.drawingDims,
    hidden: state.drawingHidden,
    centerlines: state.drawingCenters,
    projection: state.projection,
    title: getProjectName(),
  });
  dom.drawingSheet.innerHTML = svg;
}

async function openDrawingModal() {
  closeDrawers();
  clearToasts();
  lastFocusedElement = document.activeElement;
  dom.drawingModal.hidden = false;
  state.drawingOpen = true;
  dom.drawingTitle.textContent = getProjectName();
  dom.drawingMethodTag.textContent = projectionLabel(state.projection);
  dom.drawingProjection.value = state.projection;
  dom.drawingDims.checked = state.drawingDims;
  dom.drawingHidden.checked = state.drawingHidden;
  dom.drawingCenters.checked = state.drawingCenters;

  if (state.drawingDirty || !state.drawingCore) {
    dom.drawingSheet.innerHTML = `<div class="drawing-loading-state">${svgIcon('spinner', 'spinner-icon')}<span>正在生成投影线与尺寸…</span></div>`;
    await nextFrame();
    await nextFrame();
    if (!state.drawingOpen) return;
    buildDrawing();
  }
  renderDrawingSheet();
  dom.closeDrawingBtn.focus({ preventScroll: true });
}

function closeDrawingModal() {
  dom.drawingModal.hidden = true;
  state.drawingOpen = false;
  if (lastFocusedElement?.focus) lastFocusedElement.focus({ preventScroll: true });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getDrawingSvgMarkup() {
  const outer = dom.drawingSheet.querySelector('svg')?.outerHTML;
  if (!outer) return null;
  // A standalone sheet needs a physical size; the in-app SVG is fluid.
  return outer
    .replace('width="100%"', 'width="420mm"')
    .replace('height="100%"', 'height="297mm"');
}

function downloadDrawingSvg() {
  const svg = getDrawingSvgMarkup();
  if (!svg) {
    showToast('暂无工程图可以导出', 'error');
    return;
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${svg}`;
  const filename = `${safeFilename(getProjectName())}-${state.projection === 'third' ? 'third-angle' : 'first-angle'}.svg`;
  downloadBlob(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }), filename);
  showToast('SVG 工程图已导出', 'success');
}

async function exportDrawingPng() {
  const svg = getDrawingSvgMarkup();
  if (!svg) {
    showToast('暂无工程图可以导出', 'error');
    return;
  }
  showLoading('正在导出 PNG', '以 220 dpi 渲染 A3 图纸');
  showToast('正在生成 220 dpi 工程图…', 'info', 2200);
  await nextFrame();
  try {
    const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';
    const blob = new Blob([XML + svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('SVG 渲染失败'));
      image.src = url;
    });
    const scaleFactor = 8.66; // ≈220 dpi across an A3 landscape sheet
    const width = Math.round(420 * scaleFactor);
    const height = Math.round(297 * scaleFactor);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    URL.revokeObjectURL(url);
    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) throw new Error('PNG 编码失败');
    downloadBlob(
      pngBlob,
      `${safeFilename(getProjectName())}-${state.projection === 'third' ? 'third-angle' : 'first-angle'}-drawing.png`,
    );
    showToast('PNG 工程图已导出', 'success');
  } catch (error) {
    console.error(error);
    showToast(`PNG 导出失败：${error.message}`, 'error', 4500);
  } finally {
    hideLoading();
  }
}

function bindDrawingModalEvents() {
  dom.closeDrawingBtn.addEventListener('click', closeDrawingModal);
  document.querySelectorAll('[data-close="drawing"]').forEach((el) => el.addEventListener('click', closeDrawingModal));

  dom.drawingProjection.addEventListener('change', () => {
    state.projection = dom.drawingProjection.value;
    dom.drawingMethodTag.textContent = projectionLabel(state.projection);
    dom.previewProjection.textContent = projectionLabel(state.projection);
    updateStatus();
    if (drawingTimer) {
      clearTimeout(drawingTimer);
      drawingTimer = null;
    }
    buildDrawing();
    renderDrawingSheet();
  });

  dom.drawingDims.addEventListener('change', () => {
    state.drawingDims = dom.drawingDims.checked;
    renderDrawingSheet();
  });
  dom.drawingHidden.addEventListener('change', () => {
    state.drawingHidden = dom.drawingHidden.checked;
    renderDrawingSheet();
  });
  dom.drawingCenters.addEventListener('change', () => {
    state.drawingCenters = dom.drawingCenters.checked;
    renderDrawingSheet();
  });

  dom.downloadSvgBtn.addEventListener('click', downloadDrawingSvg);
  dom.exportPngBtn.addEventListener('click', exportDrawingPng);
  dom.printBtn.addEventListener('click', () => window.print());
}

/* =========================================================
   Help, confirm, toast, loading
   ========================================================= */

function openHelp() {
  lastFocusedElement = document.activeElement;
  dom.helpModal.hidden = false;
  dom.helpModal.querySelector('[data-close="help"]')?.focus({ preventScroll: true });
  closeDrawers();
}

function closeHelp() {
  dom.helpModal.hidden = true;
  if (lastFocusedElement?.focus) lastFocusedElement.focus({ preventScroll: true });
}

function bindHelpAndConfirmEvents() {
  document.querySelectorAll('[data-close="help"]').forEach((element) => {
    element.addEventListener('click', closeHelp);
  });
  dom.confirmCancelBtn.addEventListener('click', () => settleConfirm(false));
  dom.confirmOkBtn.addEventListener('click', () => settleConfirm(true));
  document.querySelectorAll('[data-confirm="cancel"]').forEach((element) => {
    element.addEventListener('click', () => settleConfirm(false));
  });
}

function askConfirm({ title, message, okLabel = '确认' }) {
  if (confirmResolver) settleConfirm(false);
  dom.confirmTitle.textContent = title;
  dom.confirmMessage.textContent = message;
  dom.confirmOkBtn.textContent = okLabel;
  dom.confirmModal.hidden = false;
  dom.confirmOkBtn.focus({ preventScroll: true });
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function settleConfirm(result) {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  dom.confirmModal.hidden = true;
  resolve(result);
}

function showLoading(title, subtitle = '') {
  dom.loadingTitle.textContent = title;
  dom.loadingSub.textContent = subtitle;
  dom.loadingOverlay.hidden = false;
}

function hideLoading() {
  dom.loadingOverlay.hidden = true;
}

function clearToasts() {
  if (dom.toastStack) dom.toastStack.replaceChildren();
}

function showToast(message, type = 'info', duration = 3000) {
  if (!dom.toastStack) return;
  toastId += 1;
  const element = document.createElement('div');
  element.className = `toast ${type}`;
  element.dataset.toastId = String(toastId);
  element.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(message)}</span>`;
  dom.toastStack.appendChild(element);
  while (dom.toastStack.children.length > 4) {
    dom.toastStack.firstElementChild?.remove();
  }
  const remove = () => {
    if (!element.isConnected) return;
    element.classList.add('is-leaving');
    setTimeout(() => element.remove(), 240);
  };
  setTimeout(remove, duration);
}

/* =========================================================
   Import
   ========================================================= */

function bindDropEvents() {
  const viewport = dom.viewport;
  const hasFiles = (event) => event.dataTransfer?.types?.includes('Files');

  viewport.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    viewport.classList.add('is-dragging');
  });
  viewport.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  viewport.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) viewport.classList.remove('is-dragging');
  });
  viewport.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    viewport.classList.remove('is-dragging');
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length) handleImportFiles(files);
  });
  window.addEventListener('dragover', (event) => {
    if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
  });
  const resetDragState = () => {
    dragDepth = 0;
    viewport.classList.remove('is-dragging');
  };
  window.addEventListener('drop', (event) => {
    if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
    resetDragState();
  });
  window.addEventListener('dragend', resetDragState);
}

function extensionOf(filename) {
  const index = filename.lastIndexOf('.');
  return index >= 0 ? filename.slice(index + 1).toLowerCase() : '';
}

async function handleImportFiles(files) {
  if (state.busy || state.booleanPreview) return;
  const file = files[0];
  if (!file) return;
  const ext = extensionOf(file.name);
  if (!['obj', 'stl', 'fbx'].includes(ext)) {
    showToast('仅支持 OBJ、STL、FBX 文件', 'error');
    return;
  }
  const historyPre = beginDiscreteHistory();
  state.busy = true;
  updateBooleanUI();
  updateHistoryUI();
  showLoading('正在导入模型', `${file.name} · 本地解析`);
  await nextFrame();
  await wait(30);

  try {
    const buffer = await file.arrayBuffer();
    let root;
    if (ext === 'obj') {
      const text = new TextDecoder('utf-8').decode(buffer);
      root = new OBJLoader().parse(text);
    } else if (ext === 'stl') {
      const geometry = new STLLoader().parse(buffer);
      root = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    } else {
      root = new FBXLoader().parse(buffer, '');
    }

    if (!root) throw new Error('文件解析结果为空');
    const flattened = flattenImported(root);
    if (!flattened.geometry) throw new Error('文件中未找到有效网格');

    const wasEmpty = state.objects.length === 0;
    const baseName = file.name.replace(/\.[^.]+$/, '').trim() || '导入模型';
    const color = flattened.sourceColor || SOLID_COLORS[state.objects.length % SOLID_COLORS.length];
    const entry = makeEntryBase(
      'import',
      baseName.slice(0, 32),
      flattened.geometry,
      {
        color,
        metalness: 0.54,
        roughness: 0.46,
        opacity: 1,
        doubleSided: true,
        source: { filename: file.name, format: ext.toUpperCase(), meshes: flattened.meshCount },
      },
      new THREE.Vector3(0, 0, 0),
    );
    entry.source = {
      filename: file.name,
      format: ext.toUpperCase(),
      meshes: flattened.meshCount,
    };
    addEntryToScene(entry);
    applyEntryAppearance(entry);
    state.selection = [entry.id];
    if (wasEmpty || /^未命名/.test(getProjectName())) {
      dom.projectName.value = baseName.slice(0, 24);
      updateDocumentTitle();
    }

    const triangleTotal = triangleCount(entry.mesh);
    hideLoading();
    state.busy = false;
    refreshSceneUI({ drawing: true });
    syncSelectionVisuals();
    focusEntry(entry, true);
    setActiveView(null);
    scheduleDrawing(20);
    commitDiscreteHistory(historyPre);
    updateHistoryUI();
    showToast(`已导入 ${baseName} · ${triangleTotal.toLocaleString('zh-CN')} 个三角面`, 'success', 3200);
    if (triangleTotal > 160000) {
      setTimeout(() => showToast('模型面数较高，工程图投影可能需要数秒。', 'info', 4200), 900);
    }
    closeDrawers();
  } catch (error) {
    console.error('[Import]', error);
    hideLoading();
    state.busy = false;
    updateBooleanUI();
    updateHistoryUI();
    showToast(`导入失败：${error?.message || '文件格式不受支持'}`, 'error', 6000);
  }
}

function flattenImported(root) {
  root.updateMatrixWorld(true);
  const positions = [];
  const normals = [];
  let allHaveNormals = true;
  let sourceColor = null;
  let meshCount = 0;

  root.traverse((child) => {
    if (!child.isMesh || !child.geometry?.attributes?.position) return;
    const geometry = child.geometry;
    const baked = geometry.clone();
    baked.applyMatrix4(child.matrixWorld);
    const finalGeometry = baked.index ? baked.toNonIndexed() : baked;
    const posAttr = finalGeometry.attributes.position;
    const normalAttr = finalGeometry.attributes.normal;
    for (let i = 0; i < posAttr.count; i += 1) {
      positions.push(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
    }
    if (normalAttr && normalAttr.count === posAttr.count) {
      for (let i = 0; i < normalAttr.count; i += 1) {
        normals.push(normalAttr.getX(i), normalAttr.getY(i), normalAttr.getZ(i));
      }
    } else {
      allHaveNormals = false;
    }
    if (!sourceColor) {
      const material = Array.isArray(child.material) ? child.material[0] : child.material;
      if (material?.color?.isColor) {
        const hex = material.color.getHexString();
        // Three's default OBJ material is pure white. We do not import texture
        // maps, so a pure-white result would render as a featureless blob.
        // Use the scene palette instead.
        if (hex.toLowerCase() !== 'ffffff') sourceColor = `#${hex}`;
      }
    }
    if (baked !== geometry) baked.dispose();
    if (finalGeometry !== baked) finalGeometry.dispose();
    meshCount += 1;
  });

  if (!positions.length) return { geometry: null, sourceColor: null, meshCount: 0 };

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (allHaveNormals && normals.length === positions.length) {
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  } else {
    geometry.computeVertexNormals();
  }
  geometry.computeBoundingBox();
  const bbox = geometry.boundingBox;
  const center = new THREE.Vector3();
  bbox.getCenter(center);
  geometry.translate(-center.x, -bbox.min.y, -center.z);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.imported = true;
  return { geometry, sourceColor, meshCount };
}

/* =========================================================
   Pointer & keyboard interactions
   ========================================================= */

function bindStagePointerEvents() {
  const canvas = renderer.domElement;

  canvas.addEventListener('pointerdown', (event) => {
    if (bodyHasDrawer()) closeDrawers();
    if (event.button !== 0) return;
    pointerDownInfo = {
      x: event.clientX,
      y: event.clientY,
      time: performance.now(),
    };
  });

  canvas.addEventListener('pointerup', (event) => {
    if (!pointerDownInfo || event.button !== 0) return;
    if (state.booleanPreview) {
      pointerDownInfo = null;
      return;
    }
    const distance = Math.hypot(event.clientX - pointerDownInfo.x, event.clientY - pointerDownInfo.y);
    const elapsed = performance.now() - pointerDownInfo.time;
    pointerDownInfo = null;
    if (distance > 5 || elapsed > 900) return;
    if (transformControls?.axis || transformControls?.dragging) return;

    const rect = canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
    const meshes = state.objects.filter((entry) => entry.mesh.visible).map((entry) => entry.mesh);
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length) {
      const entryId = hits[0].object.userData.entryId;
      if (!entryId) return;
      const additive = state.multiSelect || event.ctrlKey || event.metaKey || event.shiftKey;
      setSelection([entryId], { additive });
    } else if (!state.multiSelect && !event.ctrlKey && !event.metaKey) {
      setSelection([]);
    }
  });

  canvas.addEventListener('dblclick', (event) => {
    if (state.booleanPreview || state.multiSelect) return;
    const rect = canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
    const meshes = state.objects.filter((entry) => entry.mesh.visible).map((entry) => entry.mesh);
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length) {
      const entry = getEntry(hits[0].object.userData.entryId);
      if (entry) {
        setSelection([entry.id]);
        focusEntry(entry, true);
      }
    }
  });

  // Prevent selection info from sticking after a resize.
  canvas.addEventListener('pointerleave', () => {
    pointerDownInfo = null;
  });
}

function bindKeyboardEvents() {
  window.addEventListener('keydown', (event) => {
    if (state.booleanPreview) {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!state.booleanPreview.pending) cancelBooleanPreview();
        return;
      }
      if (event.key === 'Enter') {
        const insidePreviewBar = event.target instanceof Element
          && Boolean(event.target.closest('#booleanPreviewBar'));
        if (!insidePreviewBar && !state.booleanPreview.pending) {
          event.preventDefault();
          confirmBooleanPreview();
        }
        return;
      }
      return;
    }

    if (event.key === 'Escape') {
      if (!dom.confirmModal.hidden) {
        settleConfirm(false);
        return;
      }
      if (!dom.helpModal.hidden) {
        closeHelp();
        return;
      }
      if (!dom.drawingModal.hidden) {
        closeDrawingModal();
        return;
      }
      if (bodyHasDrawer()) {
        closeDrawers();
        return;
      }
      if (state.selection.length) {
        setSelection([]);
        return;
      }
      return;
    }

    if (!dom.confirmModal.hidden || !dom.helpModal.hidden || !dom.drawingModal.hidden) return;

    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && !event.altKey && !isFreeTextEntry(event.target)) {
      const shortcutKey = event.key.toLowerCase();
      if (shortcutKey === 'z' && !event.shiftKey) {
        event.preventDefault();
        undoScene();
        return;
      }
      if ((shortcutKey === 'y' && !event.shiftKey) || (shortcutKey === 'z' && event.shiftKey)) {
        event.preventDefault();
        redoScene();
        return;
      }
    }

    if (isTextEditing(event.target) || modifier || event.altKey) return;

    if (event.key === '?') {
      event.preventDefault();
      openHelp();
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'w') {
      event.preventDefault();
      setTransformMode('translate');
    } else if (key === 'e') {
      event.preventDefault();
      setTransformMode('rotate');
    } else if (key === 'r') {
      event.preventDefault();
      setTransformMode('scale');
    } else if (key === 'f') {
      event.preventDefault();
      focusContent();
      setActiveView(null);
    } else if (key === 'g') {
      event.preventDefault();
      dom.gridToggle.click();
    } else if (key === 'm') {
      event.preventDefault();
      setMultiSelect(!state.multiSelect);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      if (state.selection.length) {
        event.preventDefault();
        deleteSelected();
      }
    }
  });
}

/* =========================================================
   Mobile drawers
   ========================================================= */

function bodyHasDrawer() {
  return document.body.classList.contains('left-open') || document.body.classList.contains('right-open');
}

function toggleDrawer(side) {
  const leftOpen = document.body.classList.contains('left-open');
  const rightOpen = document.body.classList.contains('right-open');
  document.body.classList.remove('left-open', 'right-open');
  if (side === 'left' && !leftOpen) document.body.classList.add('left-open');
  if (side === 'right' && !rightOpen) document.body.classList.add('right-open');
}

function closeDrawers() {
  document.body.classList.remove('left-open', 'right-open');
}

/* =========================================================
   Theme
   ========================================================= */

function applyTheme(theme, { persist = true } = {}) {
  state.theme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = state.theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#0b0f14' : '#eef1f4');
  if (persist) {
    try {
      localStorage.setItem('lineform-theme', state.theme);
    } catch {
      // Local storage is optional.
    }
  }

  if (gridMaterial) {
    gridMaterial.uniforms.uMinorColor.value.set(state.theme === 'dark' ? '#293642' : '#c4ced8');
    gridMaterial.uniforms.uMajorColor.value.set(state.theme === 'dark' ? '#445567' : '#a7b5c3');
    gridMaterial.uniforms.uOpacity.value = state.theme === 'dark' ? 0.68 : 0.62;
  }
  if (referenceMaterial) {
    referenceMaterial.color.set(state.theme === 'dark' ? '#73879b' : '#61788e');
    referenceMaterial.opacity = state.theme === 'dark' ? 0.16 : 0.2;
  }
  if (shadowCatcher) {
    shadowCatcher.material.opacity = state.theme === 'dark' ? 0.27 : 0.12;
  }
  if (contactShadowMaterial) {
    contactShadowMaterial.opacity = state.theme === 'dark' ? 0.44 : 0.22;
  }
  if (selectionHelper) {
    selectionHelper.material.color.set(state.theme === 'dark' ? '#ff8a4c' : '#dd6327');
  }
  if (hemiLight) {
    hemiLight.color.set(state.theme === 'dark' ? '#c9dcf1' : '#ffffff');
    hemiLight.groundColor.set(state.theme === 'dark' ? '#15191e' : '#d5dde6');
    hemiLight.intensity = state.theme === 'dark' ? 0.56 : 0.8;
  }
  if (keyLight) {
    keyLight.intensity = state.theme === 'dark' ? 1.9 : 1.75;
  }
  if (fillLight) {
    fillLight.intensity = state.theme === 'dark' ? 0.64 : 0.55;
  }
  if (renderer) {
    renderer.toneMappingExposure = state.theme === 'dark' ? 0.98 : 1.04;
  }
  applyAllAppearance();
  updateAxisWidget(true);
}

/* =========================================================
   Global error guard
   ========================================================= */

window.addEventListener('error', (event) => {
  if (event.message?.includes('ResizeObserver loop')) return;
  console.error('[Window error]', event.error || event.message);
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('[Unhandled promise]', event.reason);
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
