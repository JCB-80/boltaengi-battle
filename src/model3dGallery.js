// 3D 모델 도감 · 토글 UI — 로비에서 13종 .glb를 직접 돌려 볼 수 있게 한다.
// 뷰어는 모달을 처음 열 때 WebGLRenderer를 만들고, 닫으면 렌더 루프만 멈춘다(컨텍스트 재사용).
import * as THREE from 'three';
import { CHARACTERS, CHARACTER_LIST } from './config.js';
import { MODEL3D_MODELS, MODEL3D_META, MODEL3D_TOTAL_BYTES, hasModel3D } from './model3dRegistry.js';
import {
  getModel3dStats,
  instantiateModel3d,
  loadModel3dMaster,
  models3dEnabled,
  setModels3dEnabled,
} from './model3dLoader.js';

function formatBytes(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.round(bytes / 1024)}KB`;
}

function createViewer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  camera.position.set(0, 0.42, 3.1);
  camera.lookAt(0, 0.36, 0);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xe6cfae, 2.1));
  const key = new THREE.DirectionalLight(0xfff4e0, 2.0);
  key.position.set(1.6, 2.6, 3.2);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xffc2e2, 0.7);
  rim.position.set(-2.6, 1.2, -2.2);
  scene.add(rim);

  const pivot = new THREE.Group();
  scene.add(pivot);

  const pedestal = new THREE.Mesh(
    new THREE.CylinderGeometry(0.62, 0.72, 0.08, 40),
    new THREE.MeshStandardMaterial({ color: 0xd9b892, roughness: 0.55, metalness: 0.05 }),
  );
  pedestal.position.y = -0.02;
  scene.add(pedestal);

  return { renderer, scene, camera, pivot, current: null, spin: 0, dragging: false, lastX: 0, velocity: 0 };
}

export function initModel3dUi(renderer3d) {
  const toggleBtn = document.getElementById('model3dToggleBtn');
  const gallery = document.getElementById('model3dGallery');
  const canvas = document.getElementById('model3dGalleryCanvas');
  const listEl = document.getElementById('model3dGalleryList');
  const titleEl = document.getElementById('model3dGalleryTitle');
  const metaEl = document.getElementById('model3dGalleryMeta');
  const closeBtn = document.getElementById('model3dGalleryClose');
  const openBtn = document.getElementById('model3dGalleryOpenBtn');
  if (!gallery || !canvas) return null;

  const viewer = createViewer(canvas);
  let rafId = 0;
  let selectedId = null;
  let isOpen = false;

  function syncToggleLabel() {
    if (!toggleBtn) return;
    const on = models3dEnabled();
    toggleBtn.textContent = on ? '🧊 3D 모델 ON' : '🧊 3D 모델 OFF';
    toggleBtn.classList.toggle('active', on);
    toggleBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function resizeViewer() {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (canvas.width !== w * viewer.renderer.getPixelRatio() || canvas.height !== h * viewer.renderer.getPixelRatio()) {
      viewer.renderer.setSize(w, h, false);
      viewer.camera.aspect = w / h;
      viewer.camera.updateProjectionMatrix();
    }
  }

  function spinLoop() {
    rafId = requestAnimationFrame(spinLoop);
    resizeViewer();
    if (!viewer.dragging) {
      viewer.spin += 0.004 + viewer.velocity;
      viewer.velocity *= 0.94;
    }
    viewer.pivot.rotation.y = viewer.spin;
    viewer.renderer.render(viewer.scene, viewer.camera);
  }

  async function showCharacter(charId) {
    selectedId = charId;
    const spec = CHARACTERS[charId];
    for (const btn of listEl.querySelectorAll('button[data-char-id]')) {
      btn.classList.toggle('active', btn.dataset.charId === charId);
    }
    if (viewer.current) {
      viewer.pivot.remove(viewer.current);
      viewer.current.traverse((node) => {
        if (node.isMesh) {
          if (Array.isArray(node.material)) node.material.forEach((m) => m.dispose());
          else if (node.material) node.material.dispose();
        }
      });
      viewer.current = null;
    }
    const model = MODEL3D_MODELS[charId];
    if (!model) {
      titleEl.textContent = `${spec.num} ${spec.name}`;
      metaEl.textContent = '아직 3D 모델이 없어 스프라이트로 표시됩니다.';
      return;
    }
    titleEl.textContent = `${spec.num} ${spec.name} · 3D`;
    metaEl.textContent = `원본 ${model.sourceName} (${model.srcId}) · 면 ${model.faces.toLocaleString()} · ${formatBytes(model.bytes)}`;
    const instance = await instantiateModel3d(charId);
    if (!instance) {
      metaEl.textContent = '모델을 불러오지 못했습니다.';
      return;
    }
    instance.scale.multiplyScalar(MODEL3D_META.targetHeightWorld * 0.62);
    instance.position.y = 0.02;
    viewer.pivot.add(instance);
    viewer.current = instance;
    viewer.spin = 0;
    viewer.pivot.rotation.y = 0;
    if (!isOpen) return;
    if (!rafId) spinLoop();
  }

  function buildList() {
    listEl.innerHTML = '';
    for (const spec of CHARACTER_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.charId = spec.id;
      btn.className = `model3d-pick${hasModel3D(spec.id) ? ' has-model' : ''}`;
      const thumb = document.createElement('img');
      thumb.src = `./assets/chars/${encodeURIComponent(spec.id)}.png`;
      thumb.alt = '';
      thumb.loading = 'lazy';
      const name = document.createElement('span');
      name.textContent = `${spec.num} ${spec.name}`;
      btn.append(thumb, name);
      btn.addEventListener('click', () => showCharacter(spec.id));
      listEl.appendChild(btn);
    }
  }

  function openGallery() {
    if (isOpen) return;
    isOpen = true;
    gallery.classList.remove('hidden');
    gallery.setAttribute('aria-hidden', 'false');
    document.body.classList.add('model3d-gallery-open');
    if (!listEl.childElementCount) buildList();
    const startId = selectedId || document.getElementById('charSelect')?.value || 'M01_MOCHI';
    showCharacter(hasModel3D(startId) ? startId : 'M01_MOCHI');
    resizeViewer();
    if (!rafId) spinLoop();
  }

  function closeGallery() {
    if (!isOpen) return;
    isOpen = false;
    gallery.classList.add('hidden');
    gallery.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('model3d-gallery-open');
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (viewer.current) {
      viewer.pivot.remove(viewer.current);
      viewer.current = null;
    }
  }

  toggleBtn?.addEventListener('click', () => {
    const next = renderer3d ? renderer3d.setModels3dEnabled(!models3dEnabled()) : setModels3dEnabled(!models3dEnabled());
    syncToggleLabel();
    if (!next) closeGallery();
  });
  openBtn?.addEventListener('click', openGallery);
  closeBtn?.addEventListener('click', closeGallery);
  gallery.addEventListener('click', (event) => {
    if (event.target === gallery) closeGallery();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen) closeGallery();
  });

  // 드래그로 모델 회전 (터치 포함)
  canvas.addEventListener('pointerdown', (event) => {
    viewer.dragging = true;
    viewer.lastX = event.clientX;
    canvas.setPointerCapture?.(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!viewer.dragging) return;
    const dx = event.clientX - viewer.lastX;
    viewer.lastX = event.clientX;
    viewer.spin += dx * 0.012;
    viewer.velocity = dx * 0.002;
  });
  const endDrag = () => { viewer.dragging = false; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', endDrag);

  syncToggleLabel();

  // 선택한 캐릭터의 모델을 로비에서 미리 받아 두면 대전 시작 시 바로 선다.
  const prefetchSelected = () => {
    const id = document.getElementById('charSelect')?.value;
    if (!id || !models3dEnabled() || !hasModel3D(id)) return;
    loadModel3dMaster(id);
  };
  document.getElementById('charSelect')?.addEventListener('change', prefetchSelected);
  if (models3dEnabled()) setTimeout(prefetchSelected, 1200);

  const status = document.getElementById('model3dStatusLine');
  if (status) {
    status.textContent = `3D ${Object.keys(MODEL3D_MODELS).length}종 · ${formatBytes(MODEL3D_TOTAL_BYTES)} · 캐릭터별 지연 로드`;
  }

  // QA/자동화용 상태 노출 (게임 로직에는 영향 없음)
  window.boltaengi3d = {
    stats: getModel3dStats,
    rendererStatus: () => (renderer3d ? renderer3d.getModel3dStatus() : null),
    enabled: models3dEnabled,
    setEnabled: (on) => {
      const next = renderer3d ? renderer3d.setModels3dEnabled(on) : setModels3dEnabled(on);
      syncToggleLabel();
      return next;
    },
    open: openGallery,
    close: closeGallery,
    show: showCharacter,
    meta: MODEL3D_META,
  };

  return { open: openGallery, close: closeGallery, show: showCharacter };
}
