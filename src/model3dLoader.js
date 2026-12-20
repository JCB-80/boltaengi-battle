// 3D(.glb) 캐릭터 모델 로더 — 지연 로드 · 정규화 · 인스턴스 복제 · 켜기/끄기 상태.
// three/GLTFLoader는 처음 필요할 때 동적 import 하므로, 3D 모델을 한 번도 쓰지 않는
// 경로(로비 진입 직후 등)에서는 추가 네트워크/파싱 비용이 발생하지 않는다.
import * as THREE from 'three';
import { MODEL3D_META, MODEL3D_MODELS, hasModel3D, model3dPath } from './model3dRegistry.js';

const STORAGE_KEY = 'boltaengi.models3d';
const masters = new Map(); // charId -> Promise<THREE.Group>
const stats = { requested: new Set(), loaded: new Set(), failed: new Set() };

let enabled = true;
let initialized = false;

function readStoredPreference() {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch (_) {
    return null;
  }
}

function writeStoredPreference(on) {
  try {
    window.localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
  } catch (_) {}
}

// ?models3d=1|0 로 강제, 없으면 저장된 설정, 그것도 없으면 lowGfx가 아닐 때 켬.
export function initModel3d(options = {}) {
  if (initialized) return enabled;
  initialized = true;
  let forced = null;
  try {
    const param = new URLSearchParams(window.location.search).get('models3d');
    if (param === '1') forced = true;
    else if (param === '0') forced = false;
  } catch (_) {}
  if (forced !== null) {
    enabled = forced;
  } else {
    const stored = readStoredPreference();
    if (stored === '1') enabled = true;
    else if (stored === '0') enabled = false;
    else enabled = options.lowGfx ? false : true;
  }
  return enabled;
}

export function models3dEnabled() {
  return enabled;
}

export function setModels3dEnabled(on) {
  enabled = !!on;
  initialized = true;
  writeStoredPreference(enabled);
  return enabled;
}

export function getModel3dStats() {
  return {
    enabled,
    available: Object.keys(MODEL3D_MODELS).length,
    requested: [...stats.requested],
    loaded: [...stats.loaded],
    failed: [...stats.failed],
  };
}

let loaderPromise = null;
function getLoader() {
  if (!loaderPromise) {
    loaderPromise = import('three/addons/loaders/GLTFLoader.js').then((mod) => new mod.GLTFLoader());
  }
  return loaderPromise;
}

function tuneMaterials(root) {
  root.traverse((node) => {
    if (!node.isMesh) return;
    node.castShadow = true;
    node.receiveShadow = false;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      if (!material) continue;
      // TRELLIS 기본값(metallicFactor 생략 -> 1.0)으로 어둡게 죽는 것을 막는다.
      if ('metalness' in material) material.metalness = 0;
      if ('roughness' in material) material.roughness = 0.85;
      if ('flatShading' in material) material.flatShading = false;
      material.side = THREE.DoubleSide;
      material.needsUpdate = true;
    }
    if (!node.geometry.attributes.normal) {
      node.geometry.computeVertexNormals();
    }
  });
}

// 원본 스케일이 제각각(01은 높이 2.34, TRELLIS는 1.0)이므로 높이 1·발바닥 y=0으로 정규화한다.
function normalizeToUnit(root) {
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const wrapper = new THREE.Group();
  const inner = new THREE.Group();
  root.position.x -= center.x;
  root.position.z -= center.z;
  root.position.y -= box.min.y;
  inner.add(root);
  wrapper.add(inner);
  const height = Math.max(0.0001, size.y);
  wrapper.scale.setScalar(1 / height);
  wrapper.userData.normalizedHeight = 1;
  return wrapper;
}

export function loadModel3dMaster(charId) {
  if (!hasModel3D(charId)) return Promise.resolve(null);
  if (masters.has(charId)) return masters.get(charId);
  stats.requested.add(charId);
  const job = getLoader()
    .then((loader) => new Promise((resolve, reject) => {
      loader.load(
        model3dPath(charId),
        (gltf) => resolve(gltf.scene),
        undefined,
        (error) => reject(error),
      );
    }))
    .then((scene) => {
      tuneMaterials(scene);
      const normalized = normalizeToUnit(scene);
      stats.loaded.add(charId);
      stats.failed.delete(charId);
      return normalized;
    })
    .catch((error) => {
      stats.failed.add(charId);
      console.warn('[model3d] load failed', charId, error && error.message ? error.message : error);
      return null;
    });
  masters.set(charId, job);
  return job;
}

// 인스턴스마다 재질을 복제해 피격 플래시·고스트 반투명이 다른 캐릭터에 번지지 않게 한다.
function cloneForInstance(master) {
  const clone = master.clone(true);
  clone.traverse((node) => {
    if (!node.isMesh) return;
    if (Array.isArray(node.material)) node.material = node.material.map((m) => m.clone());
    else if (node.material) node.material = node.material.clone();
  });
  return clone;
}

export async function instantiateModel3d(charId) {
  const master = await loadModel3dMaster(charId);
  if (!master) return null;
  const instance = cloneForInstance(master);
  instance.userData.charId = charId;
  return instance;
}

export function disposeModel3dInstance(instance) {
  if (!instance) return;
  instance.traverse((node) => {
    if (!node.isMesh) return;
    // geometry는 마스터와 공유하므로 건드리지 않고, 인스턴스 재질만 해제한다.
    if (Array.isArray(node.material)) node.material.forEach((m) => m.dispose());
    else if (node.material) node.material.dispose();
  });
}

export { MODEL3D_META };
