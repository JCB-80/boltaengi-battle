// Three.js WebGL 2.5D PBR Bakery Siege Renderer
// ACESFilmicToneMapping + SRGBColorSpace + PMREM Bakery HDRI + PCFSoftShadowMap (2048x2048)
// UnrealBloomPass + SMAAPass + Velvet/Mochi Fresnel Rim-Light Shader + 3-Layer Parallax + 6-Stage Hit-Feel
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { SHELLS, WORLD } from './config.js';
import { BIOMES } from './terrain.js';
import { MODEL3D_META, hasModel3D } from './model3dRegistry.js';
import {
  disposeModel3dInstance,
  initModel3d,
  instantiateModel3d,
  models3dEnabled,
  setModels3dEnabled as persistModels3dPreference,
} from './model3dLoader.js';

const W = WORLD.WIDTH;
const H = WORLD.HEIGHT;

// 저사양 모드: 소프트웨어 WebGL(SwiftShader·llvmpipe)이나 ?lowgfx=1 이면 블룸·SMAA·그림자를 줄여
// 저사양 모바일에서도 프레임을 유지한다.
function detectLowGfx() {
  try {
    if (/[?&]lowgfx=1/.test(window.location.search)) return true;
    const probe = document.createElement('canvas').getContext('webgl');
    if (!probe) return true;
    const ext = probe.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? String(probe.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : '';
    return /swiftshader|llvmpipe|software|basic render/i.test(name);
  } catch (_) {
    return false;
  }
}
const LOW_GFX = detectLowGfx();

// Convert 2D world coords (0..1600, 0..900 top-down) -> 3D Three.js coords (centered at 0,0)
function wx(x) { return (x - W * 0.5) * 0.02; }
function wy(y) { return (H * 0.5 - y) * 0.02; }

// Velvet-Mochi Custom Shader (Soft Fuzzy Fresnel Rim Light + Slingshot Elastic Stretch + Blush Tension + Hit Flash)
const MOCHI_VERT = `
  varying vec2 vUv;
  uniform vec2 uStretch;
  uniform float uJiggle;
  uniform float uTime;
  void main() {
    vUv = uv;
    vec3 pos = position;
    // Elastic jelly jiggle & slingshot cheek pull
    float topMask = smoothstep(0.0, 1.0, uv.y);
    float centerMask = 1.0 - smoothstep(0.0, 0.75, length(uv - vec2(0.5, 0.48)));
    pos.x += uStretch.x * (0.45 + 0.55 * centerMask);
    pos.y += uStretch.y * (0.45 + 0.55 * centerMask);
    pos.x += sin(uTime * 5.2 + uv.y * 4.0) * uJiggle * 0.035 * topMask;
    pos.y += cos(uTime * 4.4) * uJiggle * 0.028 * topMask;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const MOCHI_FRAG = `
  uniform sampler2D uMap;
  uniform float uBlush;
  uniform float uHitFlash;
  uniform vec3 uRimColor;
  uniform float uGhost;
  varying vec2 vUv;
  void main() {
    vec4 tex = texture2D(uMap, vUv);
    if (tex.a < 0.05) discard;

    // Soft velvet Fresnel rim-light approximation along alpha silhouette & top-edge lighting
    float edgeDist = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
    float rim = pow(clamp(1.0 - edgeDist * 3.8, 0.0, 1.0), 2.2) * 0.52;
    vec3 col = tex.rgb;
    // Warm top-right bakery key-light gloss
    float topGlow = smoothstep(0.45, 0.95, vUv.y) * 0.10;
    col += uRimColor * rim + vec3(1.0, 0.96, 0.88) * topGlow;

    // Max-power slingshot rosy cheek blush
    float cheekMask = exp(-dot(vUv - vec2(0.5, 0.46), vUv - vec2(0.5, 0.46)) * 18.0);
    col = mix(col, vec3(1.0, 0.45, 0.58), uBlush * cheekMask * 0.55);

    // 80ms Hit-Stop white flash
    col = mix(col, vec3(1.0, 1.0, 1.0), clamp(uHitFlash, 0.0, 1.0));

    // Ghost support translucent cyan tint for eliminated 2v2 teammate
    if (uGhost > 0.5) {
      col = mix(col, vec3(0.55, 0.92, 1.0), 0.42);
      gl_FragColor = vec4(col, tex.a * 0.62);
      return;
    }
    gl_FragColor = vec4(col, tex.a);
  }
`;

export class GameRenderer3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.shake = 0;
    this.flashColor = '#FEF08A';
    this.flashAlpha = 0;
    this.terrainJiggle = 0;
    this.bungeeZoomTimer = 0;
    this.bungeeTarget = new THREE.Vector3(0, 0, 0);
    this.slowMoTimer = 0;
    this.time = 0;
    this.lastTerrainVersion = -1;
    this.lastBiomeKey = '';

    // Create sibling WebGL canvas behind the existing 2D HUD overlay canvas
    this.parent = canvas.parentElement || document.body;
    if (getComputedStyle(this.parent).position === 'static') {
      this.parent.style.position = 'relative';
    }
    this.glCanvas = document.createElement('canvas');
    this.glCanvas.id = 'bakeryWebGLCanvas';
    this.glCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;z-index:1;pointer-events:none;';
    this.parent.insertBefore(this.glCanvas, canvas);

    // Existing canvas becomes crisp transparent HUD & floating text overlay
    canvas.style.position = 'relative';
    canvas.style.zIndex = '2';
    canvas.style.background = 'transparent';
    this.ctx = canvas.getContext('2d');

    this._initThree();
    this._buildParallaxBakery();
    this._buildTerrainLayer();
    this._buildWindSugarParticles();
    this._buildTrajectoryDots();

    // Dynamic entity pools
    // 3D(.glb) 캐릭터 모델: 저사양/저장된 설정에 따라 지연 로드한다(기본은 ON, LOW_GFX면 OFF)
    initModel3d({ lowGfx: LOW_GFX });
    this.models3dEnabled = models3dEnabled();
    this.model3dMounts = 0;
    this.charTextures = new Map();
    this.charAimTextures = new Map();
    this.cartMeshes = new Map();
    this.blockMeshes = new Map();
    this.projMeshes = new Map();
    this.particleMeshes = [];
    this.shockwaveMeshes = [];
    this.ribbonLines = new Map();
    this.sharedCrumbleGeo = new THREE.DodecahedronGeometry(0.18, 0);
    this.sharedCreamGeo = new THREE.SphereGeometry(0.16, 10, 10);
    this.sharedProjGeo = new THREE.SphereGeometry(0.34, 20, 20);
    this.sharedShadowGeo = new THREE.CircleGeometry(0.92, 24);
    this.sharedShadowMat = new THREE.MeshBasicMaterial({
      color: 0x3b1d0a,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    });

    this.resize();
    window.addEventListener('resize', () => this.resize());
    if (typeof ResizeObserver !== 'undefined' && this.parent) {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.parent);
    }
  }

  _initThree() {
    // 일반 모드 antialias: true · 저사양(LOW_GFX) 모드는 해상도·후처리 축소로 대체
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.glCanvas,
      antialias: !LOW_GFX,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(LOW_GFX ? 1 : Math.min(window.devicePixelRatio || 1, 3));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.enabled = !LOW_GFX;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x93d5ff);
    this.scene.fog = new THREE.FogExp2(0xffe9c7, 0.0085);

    // Warm Bakery Studio HDRI Environment (PMREMGenerator)
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      this.scene.environment = envTex;
      pmrem.dispose();
    } catch (_) {}

    // 2.5D Perspective Camera framed edge-to-edge & vertically balanced on active bakery island
    this.baseCamY = -1.85;
    this.baseCamPos = new THREE.Vector3(0, this.baseCamY, 17.2);
    this.camera = new THREE.PerspectiveCamera(40, W / H, 0.5, 160);
    this.camera.position.copy(this.baseCamPos);
    this.camera.lookAt(0, this.baseCamY, 0);

    // Warm Bakery Key Light + Soft Fill + Rim Light + 2048x2048 Soft Shadows
    const hemi = new THREE.HemisphereLight(0xfff5e4, 0xf5b971, 1.05);
    this.scene.add(hemi);

    this.sunLight = new THREE.DirectionalLight(0xfff1d0, 1.85);
    this.sunLight.position.set(12, 20, 18);
    this.sunLight.castShadow = !LOW_GFX;
    this.sunLight.shadow.mapSize.set(LOW_GFX ? 512 : 2048, LOW_GFX ? 512 : 2048);
    this.sunLight.shadow.camera.near = 4;
    this.sunLight.shadow.camera.far = 65;
    this.sunLight.shadow.camera.left = -22;
    this.sunLight.shadow.camera.right = 22;
    this.sunLight.shadow.camera.top = 14;
    this.sunLight.shadow.camera.bottom = -14;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    const rimLight = new THREE.DirectionalLight(0xffb8e0, 0.65);
    rimLight.position.set(-14, 10, -10);
    this.scene.add(rimLight);

    // Post-processing: RenderPass -> UnrealBloomPass -> SMAAPass (저사양 모드는 직접 렌더)
    this.composer = null;
    if (!LOW_GFX) try {
      const w = this.glCanvas.clientWidth || 1280;
      const h = this.glCanvas.clientHeight || 720;
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.22, 0.38, 0.90);
      this.composer.addPass(this.bloomPass);
      this.smaaPass = new SMAAPass(w * this.renderer.getPixelRatio(), h * this.renderer.getPixelRatio());
      this.composer.addPass(this.smaaPass);
      // Cinematic Realism Grade: filmic contrast/saturation + lens chromatic fringe + vignette + fine grain
      this.gradePass = new ShaderPass({
        uniforms: {
          tDiffuse: { value: null },
          uTime: { value: 0 },
          uVignette: { value: 0.9 },
          uChroma: { value: 0.0018 },
          uGrain: { value: 0.028 },
          uContrast: { value: 1.06 },
          uSaturation: { value: 1.1 },
        },
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `
          uniform sampler2D tDiffuse;
          uniform float uTime, uVignette, uChroma, uGrain, uContrast, uSaturation;
          varying vec2 vUv;
          float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          void main(){
            vec2 c = vUv - 0.5;
            float r2 = dot(c, c);
            // Radial chromatic aberration (strongest at the frame edges like a real lens)
            vec2 off = c * r2 * uChroma * 8.0;
            vec3 col;
            col.r = texture2D(tDiffuse, vUv + off).r;
            col.g = texture2D(tDiffuse, vUv).g;
            col.b = texture2D(tDiffuse, vUv - off).b;
            // Filmic contrast + saturation
            col = (col - 0.5) * uContrast + 0.5;
            float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
            col = mix(vec3(l), col, uSaturation);
            // Soft optical vignette
            col *= 1.0 - 0.38 * uVignette * smoothstep(0.16, 0.5, r2);
            // Fine film grain (animated)
            col += (hash(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 37.0) - 0.5) * uGrain;
            gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
          }
        `,
      });
      this.composer.addPass(this.gradePass);
    } catch (_) {
      this.composer = null;
    }
  }

  _applyAiBakeryTextures() {
    // AI-generated photoreal textures (Gemini image API → assets/ai/*.jpg).
    // Cloud sky luminance is blended into the biome-tinted gradient; bread/cream materials get real macro maps.
    const loader = new THREE.TextureLoader();
    const load = (file, repeat, onLoad) => {
      loader.load(
        `./assets/ai/${file}`,
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
          tex.anisotropy = 8;
          if (repeat) tex.repeat.set(repeat[0], repeat[1]);
          tex.needsUpdate = true;
          onLoad(tex);
        },
        undefined,
        () => {}
      );
    };
    load('bakery_sky_clouds.jpg', [1, 1], (tex) => {
      this.skyMat.uniforms.uSkyTex.value = tex;
      this.skyMat.uniforms.uSkyMix.value = 1.0;
    });
    const m = this.bakeryMats;
    if (m) {
      load('bread_crust.jpg', [2, 2], (tex) => {
        m.biscuitMat.map = tex;
        m.biscuitMat.roughness = 0.58;
        m.biscuitMat.needsUpdate = true;
      });
      load('wafer_cookie.jpg', [2, 2], (tex) => {
        m.waferMat.map = tex;
        m.waferMat.needsUpdate = true;
      });
      load('choco_glaze.jpg', [2, 2], (tex) => {
        m.chocoMat.map = tex;
        m.chocoMat.roughness = 0.14;
        m.chocoMat.needsUpdate = true;
      });
      load('whipped_cream.jpg', [2, 2], (tex) => {
        m.icingMat.map = tex;
        m.icingMat.needsUpdate = true;
      });
    }
  }

  _buildParallaxBakery() {
    // Layer 1 (Far): Pastel Bakery Sky Backdrop Plane (biome gradient × photoreal AI cloud sky luminance)
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uTop: { value: new THREE.Color(0x60a5fa) },
        uMid: { value: new THREE.Color(0xbae6fd) },
        uBot: { value: new THREE.Color(0xfef3c7) },
        uSkyTex: { value: null },
        uSkyMix: { value: 0.0 },
      },
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 uTop, uMid, uBot; uniform sampler2D uSkyTex; uniform float uSkyMix; varying vec2 vUv;
        void main() {
          vec3 c = vUv.y > 0.5 ? mix(uMid, uTop, (vUv.y - 0.5) * 2.0) : mix(uBot, uMid, vUv.y * 2.0);
          if (uSkyMix > 0.5) {
            vec3 t = texture2D(uSkyTex, vec2(vUv.x, clamp(vUv.y, 0.0, 1.0))).rgb;
            float lum = dot(t, vec3(0.299, 0.587, 0.114));
            vec3 cloud = c * (0.62 + 0.62 * lum) + vec3(0.05, 0.05, 0.06) * smoothstep(0.62, 0.95, lum);
            c = mix(c, cloud, 0.9);
          }
          gl_FragColor = vec4(c, 1.0);
        }
      `,
      depthWrite: false,
    });
    const skyPlane = new THREE.Mesh(new THREE.PlaneGeometry(360, 140), this.skyMat);
    skyPlane.position.set(0, 0, -26);
    this.scene.add(skyPlane);

    // Layer 1.5: Fluffy Cotton-Candy Clouds drifting in far sky
    this.clouds = [];
    const cloudMat = new THREE.MeshStandardMaterial({ color: 0xfff8f2, roughness: 0.92, metalness: 0.0 });
    for (let i = 0; i < 9; i++) {
      const grp = new THREE.Group();
      const puffs = 3 + (i % 3);
      for (let p = 0; p < puffs; p++) {
        const m = new THREE.Mesh(new THREE.SphereGeometry(1.1 + (p % 2) * 0.45, 14, 14), cloudMat);
        m.position.set((p - puffs * 0.5) * 1.15, Math.sin(p) * 0.35, 0);
        m.scale.set(1.25, 0.78, 0.75);
        grp.add(m);
      }
      grp.position.set(-28 + i * 7.2, 5.5 + (i % 3) * 2.4, -17 - (i % 3) * 2.5);
      grp.userData = { baseSpeed: 0.25 + (i % 4) * 0.09 };
      this.scene.add(grp);
      this.clouds.push(grp);
    }

    // Layer 2 (Midground): Rotating Biscuit Windmills + Chocolate Fountain + Oven Castle
    this.windmills = [];
    const biscuitMat = new THREE.MeshPhysicalMaterial({ color: 0xd9822b, roughness: 0.48, clearcoat: 0.35 });
    const waferMat = new THREE.MeshPhysicalMaterial({ color: 0xfde68a, roughness: 0.35, clearcoat: 0.5 });
    const chocoMat = new THREE.MeshPhysicalMaterial({ color: 0x4a2414, roughness: 0.16, clearcoat: 0.92, metalness: 0.05 });
    const icingMat = new THREE.MeshPhysicalMaterial({ color: 0xfff1f5, roughness: 0.22, clearcoat: 0.85 });
    this.bakeryMats = { biscuitMat, waferMat, chocoMat, icingMat };

    for (const side of [-1, 1]) {
      const tower = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.55, 5.2, 16), biscuitMat);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(1.45, 1.8, 16), icingMat);
      roof.position.y = 3.4;
      tower.add(body, roof);

      const blades = new THREE.Group();
      blades.position.set(0, 1.7, 1.15);
      for (let b = 0; b < 4; b++) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.45, 3.2, 0.12), waferMat);
        blade.rotation.z = (b * Math.PI) / 2;
        blade.position.set(Math.sin((b * Math.PI) / 2) * 1.4, Math.cos((b * Math.PI) / 2) * 1.4, 0);
        blades.add(blade);
      }
      tower.add(blades);
      tower.position.set(side * 12.2, 0.8, -11);
      tower.userData = { blades, dir: side };
      this.scene.add(tower);
      this.windmills.push(tower);
    }

    // Center-distance Chocolate Fountain & Oven Castle silhouette
    const fountain = new THREE.Group();
    const fBase = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.2, 1.1, 20), icingMat);
    const fMid = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 2.0, 2.6, 18), chocoMat);
    fMid.position.y = 1.6;
    const fTop = new THREE.Mesh(new THREE.SphereGeometry(1.15, 18, 16), chocoMat);
    fTop.position.y = 3.1;
    fountain.add(fBase, fMid, fTop);
    fountain.position.set(0, -1.4, -13.5);
    this.scene.add(fountain);
    this.chocoFountain = fountain;

    // Cloud Sea Backdrop & Surface at SEA_LEVEL (y = 825) — lush pastel sky-ocean band so bottom never looks empty
    const seaBackdropMat = new THREE.ShaderMaterial({
      uniforms: {
        uFoam: { value: new THREE.Color(0xe0f2fe) },
        uShallow: { value: new THREE.Color(0x7dd3fc) },
        uDeep: { value: new THREE.Color(0x38bdf8) },
      },
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 uFoam, uShallow, uDeep; varying vec2 vUv;
        void main() {
          vec3 col = vUv.y > 0.86 ? mix(uShallow, uFoam, (vUv.y - 0.86) / 0.14) : mix(uDeep, uShallow, vUv.y / 0.86);
          gl_FragColor = vec4(col, 0.92);
        }
      `,
      transparent: true,
      depthWrite: false,
    });
    this.seaBackdrop = new THREE.Mesh(new THREE.PlaneGeometry(320, 18), seaBackdropMat);
    this.seaBackdrop.position.set(0, wy(WORLD.SEA_LEVEL) - 8.6, -1.5);
    this.scene.add(this.seaBackdrop);

    const seaGeo = new THREE.PlaneGeometry(320, 48);
    const seaMat = new THREE.MeshStandardMaterial({
      color: 0xbfe6ff,
      emissive: 0x7cc4fa,
      emissiveIntensity: 0.16,
      roughness: 0.85,
      transparent: true,
      opacity: 0.72,
    });
    this.cloudSea = new THREE.Mesh(seaGeo, seaMat);
    this.cloudSea.rotation.x = -Math.PI * 0.42;
    this.cloudSea.position.set(0, wy(WORLD.SEA_LEVEL) - 0.35, -1.2);
    this.scene.add(this.cloudSea);

    this._applyAiBakeryTextures();
  }

  _buildTerrainLayer() {
    // Real-time Destructible 2.5D PBR Bakery Terrain:
    // Front high-res textured bread slice + extruded depth shadow backing + glossy glaze sheen
    this.terrainGroup = new THREE.Group();
    this.terrainCanvasTex = null;

    const planeGeo = new THREE.PlaneGeometry(W * 0.02, H * 0.02);
    this.terrainFrontMat = new THREE.MeshPhysicalMaterial({
      transparent: true,
      alphaTest: 0.12,
      roughness: 0.36,
      metalness: 0.02,
      clearcoat: 0.72,
      clearcoatRoughness: 0.22,
    });
    this.terrainFrontMesh = new THREE.Mesh(planeGeo, this.terrainFrontMat);
    this.terrainFrontMesh.receiveShadow = true;
    this.terrainFrontMesh.position.z = 0.25;

    // 3D Extruded Crust Depth Layers behind the front slice for rich 2.5D thickness!
    this.terrainDepthMat = new THREE.MeshStandardMaterial({
      color: 0x8b4513,
      transparent: true,
      alphaTest: 0.15,
      roughness: 0.65,
    });
    this.terrainDepthLayers = [];
    for (let i = 1; i <= 4; i++) {
      const layer = new THREE.Mesh(planeGeo, this.terrainDepthMat);
      layer.position.set(0, -i * 0.09, 0.25 - i * 0.38);
      this.terrainGroup.add(layer);
      this.terrainDepthLayers.push(layer);
    }
    this.terrainGroup.add(this.terrainFrontMesh);
    this.scene.add(this.terrainGroup);
  }

  _buildWindSugarParticles() {
    const count = 90;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 38;
      pos[i * 3 + 1] = (Math.random() - 0.5) * 20;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 6 + 1.5;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xfffdf5,
      size: 0.19,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.sugarWindPoints = new THREE.Points(geo, mat);
    this.scene.add(this.sugarWindPoints);
  }

  _buildTrajectoryDots() {
    this.trajGroup = new THREE.Group();
    this.trajDots = [];
    const geo = new THREE.SphereGeometry(0.135, 10, 10);
    for (let i = 0; i < 16; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i < 6 ? 0xfff5c0 : 0xff9ec4,
        transparent: true,
        opacity: 0.9 - i * 0.048,
      });
      const dot = new THREE.Mesh(geo, mat);
      dot.visible = false;
      this.trajGroup.add(dot);
      this.trajDots.push(dot);
    }
    this.scene.add(this.trajGroup);
  }

  resize() {
    const rect = this.parent.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width || window.innerWidth));
    const cssH = Math.max(160, Math.round(rect.height || window.innerHeight));
    const dpr = LOW_GFX ? 1 : Math.min(window.devicePixelRatio || 1, 3);

    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.viewW = cssW;
    this.viewH = cssH;

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(cssW, cssH, false);
    this.camera.aspect = cssW / cssH;
    this.camera.updateProjectionMatrix();
    this._recomputeViewportCameraDefaults();

    if (this.composer) {
      this.composer.setSize(cssW, cssH);
      if (this.bloomPass) this.bloomPass.setSize(cssW, cssH);
      if (this.smaaPass) this.smaaPass.setSize(cssW * dpr, cssH * dpr);
    }
  }

  _recomputeViewportCameraDefaults() {
    const cssW = this.viewW || 1280;
    const cssH = this.viewH || 720;
    const aspect = Math.max(0.7, cssW / Math.max(160, cssH));
    const vFovRad = (this.camera.fov * Math.PI) / 180;
    const tanHalf = Math.tan(vFovRad * 0.5);
    const activeHalfW = this._stageBounds?.halfSpanW ?? 14.35;
    const activeHalfH = this._stageBounds?.halfSpanH ?? 5.85;
    const topHudPx = cssH <= 300 ? 36 : cssH <= 440 ? 42 : 50;
    const usableVertFrac = Math.max(0.74, 1 - (topHudPx / cssH) * 0.85);

    // Distance to fit 100% horizontal playable island on ANY screen aspect (4:3, 16:9, 20:9, 21:9)
    const distFitW = activeHalfW / (tanHalf * aspect);
    // Distance to fit active play band vertically
    const distFitH = activeHalfH / (tanHalf * usableVertFrac);
    // Cap horizontal field on ultrawide phones so zero empty side air appears beyond the bread island
    const maxNoSideGapHalfW = Math.min(15.55, activeHalfW + 0.9);
    const distMaxNoSideGap = maxNoSideGapHalfW / (tanHalf * aspect);

    let distFromPlane;
    if (aspect <= 1.92) {
      distFromPlane = Math.max(distFitW, distFitH);
    } else {
      distFromPlane = Math.min(distMaxNoSideGap, Math.max(distFitW, distFitH * 0.92));
    }
    const finalDist = Math.max(14.6, Math.min(31.5, distFromPlane));
    this.baseCamPos.z = finalDist + 0.85;

    // Vertically center the battlefield in the golden middle band:
    // - Characters' nameplates & turn arrows sit cleanly BELOW the top HUD (>= 21% from top)
    // - Bread islands & characters sit centered (~46~86%) with open space above the bottom dock (zero bottom crowding!)
    const vHalf = finalDist * tanHalf;
    if (this._stageBounds) {
      const avgActor3D = this._stageBounds.avgActor3D;
      const highestHead3D = this._stageBounds.highestHead3D;
      let camY = avgActor3D - vHalf * 0.05;
      // Do not scroll lower than the sea floor (-8.45)
      const minCamY = -8.45 + vHalf;
      if (camY < minCamY) camY = minCamY;
      // Guarantee >= 21% top screen clearance so nameplates & turn arrows NEVER touch top-left / top-right HUD pills
      const hudClearanceFrac = Math.min(0.25, (topHudPx + 16) / cssH);
      const topSafeNdc = Math.max(0.46, 1 - 2 * hudClearanceFrac);
      const minCamYForTopHud = highestHead3D - vHalf * topSafeNdc;
      if (camY < minCamYForTopHud) camY = minCamYForTopHud;
      this.baseCamY = camY;
    } else {
      this.baseCamY = -1.25;
    }
    this.baseCamPos.y = this.baseCamY;
  }

  _updateStageBoundsFromState(state) {
    if (!state?.terrain) return;
    const nowFrame = Math.round(this.time * 60);
    const aliveSig = Array.isArray(state.carts)
      ? state.carts.filter((c) => c?.alive).map((c) => Math.round(c.y / 16)).join(',')
      : '';
    if (
      this._stageBounds &&
      this._stageBoundsPreset === state.terrain.preset &&
      this._stageBoundsAliveSig === aliveSig &&
      nowFrame - this._stageBoundsFrame < 20
    ) {
      return;
    }
    this._stageBoundsFrame = nowFrame;
    this._stageBoundsPreset = state.terrain.preset;
    this._stageBoundsAliveSig = aliveSig;

    let minX = 180;
    let maxX = 1420;
    let minTopY = 380;
    let surfaceSum = 0;
    let surfaceCnt = 0;
    let foundSolid = false;
    for (let x = 64; x <= W - 64; x += 24) {
      const sy = state.terrain.findTopSurface?.(x);
      if (sy !== null && sy !== undefined && sy < WORLD.SEA_LEVEL - 14) {
        surfaceSum += sy;
        surfaceCnt++;
        if (!foundSolid) {
          minX = x;
          maxX = x;
          minTopY = sy;
          foundSolid = true;
        } else {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (sy < minTopY) minTopY = sy;
        }
      }
    }
    const meanSurfaceY = surfaceCnt > 0 ? surfaceSum / surfaceCnt : 500;
    const aliveCarts = Array.isArray(state.carts) ? state.carts.filter((c) => c?.alive) : [];
    let minActorY = meanSurfaceY;
    let avgActorY = meanSurfaceY;
    if (aliveCarts.length > 0) {
      minActorY = Math.min(...aliveCarts.map((c) => c.y));
      avgActorY = aliveCarts.reduce((acc, c) => acc + c.y, 0) / aliveCarts.length;
      for (const c of aliveCarts) {
        minX = Math.min(minX, Math.max(40, c.x - 95));
        maxX = Math.max(maxX, Math.min(W - 40, c.x + 95));
      }
    }

    const left3D = wx(minX);
    const right3D = wx(maxX);
    const highestHead3D = wy(Math.max(40, minActorY - 136));
    const seaBot3D = wy(WORLD.SEA_LEVEL + 10);
    const halfSpanW = Math.max(12.2, Math.min(14.85, (right3D - left3D) * 0.5 + 0.28));
    const halfSpanH = Math.max(5.0, Math.min(6.45, (highestHead3D - seaBot3D) * 0.5));

    this._stageBounds = {
      centerX: Math.max(-0.85, Math.min(0.85, (left3D + right3D) * 0.5)),
      avgActor3D: wy(avgActorY),
      highestHead3D,
      seaBot3D,
      halfSpanW,
      halfSpanH,
    };
    this._recomputeViewportCameraDefaults();
  }

  worldToScreen(worldX, worldY, zPlane = 0.85) {
    const v = new THREE.Vector3(wx(worldX), wy(worldY), zPlane).project(this.camera);
    return {
      x: (v.x + 1) * 0.5 * (this.viewW || 1280),
      y: (1 - v.y) * 0.5 * (this.viewH || 720),
    };
  }

  screenToWorld(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    if (this.camera) {
      const ndcX = nx * 2 - 1;
      const ndcY = 1 - ny * 2;
      const nearPt = new THREE.Vector3(ndcX, ndcY, -1).unproject(this.camera);
      const farPt = new THREE.Vector3(ndcX, ndcY, 1).unproject(this.camera);
      const dirZ = farPt.z - nearPt.z;
      if (Math.abs(dirZ) > 1e-6) {
        const targetZ = 0.85;
        const t = (targetZ - nearPt.z) / dirZ;
        const hitX = nearPt.x + (farPt.x - nearPt.x) * t;
        const hitY = nearPt.y + (farPt.y - nearPt.y) * t;
        return {
          x: hitX / 0.02 + W * 0.5,
          y: H * 0.5 - hitY / 0.02,
        };
      }
    }
    return { x: nx * W, y: ny * H };
  }

  addShake(mag = 6) {
    this.shake = Math.max(this.shake, Math.min(28, mag));
    if (mag >= 9) {
      this.terrainJiggle = Math.min(1.0, this.terrainJiggle + mag * 0.045);
    }
  }

  addFlash(color = '#FEF08A', alpha = 0.2) {
    this.flashColor = color;
    this.flashAlpha = Math.max(this.flashAlpha, alpha);
  }

  triggerBungeeZoom(worldX, worldY) {
    this.bungeeZoomTimer = 1.15;
    this.bungeeTarget.set(wx(worldX), wy(worldY), 0);
  }

  _getCharTexture(charId, isAim = false) {
    const map = isAim ? this.charAimTextures : this.charTextures;
    if (map.has(charId)) return map.get(charId);
    const loader = new THREE.TextureLoader();
    const url = isAim ? `./assets/chars_aim/${charId}.png?v=1` : `./assets/chars/${charId}.png?v=20`;
    const tex = loader.load(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    map.set(charId, tex);
    return tex;
  }

  _syncTerrain(terrain) {
    const srcCanvas = terrain && (terrain.canvas || terrain.offCanvas);
    if (!srcCanvas) return;
    if (!this.terrainCanvasTex) {
      this.terrainCanvasTex = new THREE.CanvasTexture(srcCanvas);
      this.terrainCanvasTex.colorSpace = THREE.SRGBColorSpace;
      this.terrainFrontMat.map = this.terrainCanvasTex;
      this.terrainDepthMat.map = this.terrainCanvasTex;
      this.terrainFrontMat.needsUpdate = true;
      this.terrainDepthMat.needsUpdate = true;
    }
    const ver = typeof terrain.version === 'number' ? terrain.version : -1;
    if (ver !== this.lastTerrainVersion || this._terrainSyncTick % 12 === 0) {
      this.lastTerrainVersion = ver;
      this.terrainCanvasTex.needsUpdate = true;
    }
    this._terrainSyncTick = (this._terrainSyncTick || 0) + 1;

    const biome = (terrain.currentBiome && BIOMES[terrain.currentBiome]) || terrain.biome || BIOMES.meadow;
    if (biome.name !== this.lastBiomeKey) {
      this.lastBiomeKey = biome.name;
      this.skyMat.uniforms.uTop.value.set(biome.skyTop || '#60A5FA');
      this.skyMat.uniforms.uMid.value.set(biome.skyMid || '#BAE6FD');
      this.skyMat.uniforms.uBot.value.set(biome.skyBot || '#FEF3C7');
      this.scene.background.set(biome.skyMid || '#BAE6FD');
      this.terrainDepthMat.color.set(biome.core || '#8b4513');
    }
  }

  _syncStructures(structures) {
    const blocks = (structures && structures.blocks) || [];
    const seen = new Set();
    for (const b of blocks) {
      if (!b || !b.body || b.destroyed) continue;
      seen.add(b.id);
      let mesh = this.blockMeshes.get(b.id);
      if (!mesh) {
        const bw = (b.width || 40) * 0.02;
        const bh = (b.height || 40) * 0.02;
        const matSpec = b.material || {};
        const mat = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color(matSpec.fill || '#8B4513'),
          roughness: matSpec.id === 'ICE' ? 0.12 : 0.28,
          metalness: matSpec.id === 'STONE' ? 0.15 : 0.04,
          clearcoat: matSpec.id === 'ICE' || matSpec.id === 'WOOD' ? 0.88 : 0.45,
          clearcoatRoughness: 0.18,
          emissive: matSpec.explosive ? new THREE.Color(0xf43f5e) : new THREE.Color(0x000000),
          emissiveIntensity: matSpec.explosive ? 0.45 : 0,
        });
        mesh = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 0.95), mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.scene.add(mesh);
        this.blockMeshes.set(b.id, mesh);
      }
      mesh.position.set(wx(b.body.position.x), wy(b.body.position.y), 0.35);
      mesh.rotation.z = -b.body.angle;
      if (b.material && b.material.explosive) {
        mesh.material.emissiveIntensity = 0.35 + Math.sin(this.time * 8) * 0.25;
      }
    }
    for (const [id, mesh] of this.blockMeshes.entries()) {
      if (!seen.has(id)) {
        this.scene.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
        this.blockMeshes.delete(id);
      }
    }
  }

  _syncCarts(carts, activeActor, dragState) {
    this._lastCarts = carts || [];
    const seen = new Set();
    for (const c of carts || []) {
      seen.add(c.id);
      let entry = this.cartMeshes.get(c.id);
      if (!entry) {
        const grp = new THREE.Group();
        const shadow = new THREE.Mesh(this.sharedShadowGeo, this.sharedShadowMat);
        shadow.rotation.x = -Math.PI * 0.44;
        shadow.position.set(0, -0.94, -0.05);
        grp.add(shadow);

        const tex = this._getCharTexture(c.spec.id, false);
        const mat = new THREE.ShaderMaterial({
          uniforms: {
            uMap: { value: tex },
            uStretch: { value: new THREE.Vector2(0, 0) },
            uJiggle: { value: 1.0 },
            uTime: { value: 0 },
            uBlush: { value: 0 },
            uHitFlash: { value: 0 },
            uRimColor: { value: new THREE.Color(c.teamId === 1 ? 0x60d5ff : 0xff7eb6) },
            uGhost: { value: 0 },
          },
          vertexShader: MOCHI_VERT,
          fragmentShader: MOCHI_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const card = new THREE.Mesh(new THREE.PlaneGeometry(2.42, 2.42, 12, 12), mat);
        card.position.set(0, 0.22, 0.05);
        grp.add(card);
        this.scene.add(grp);
        entry = { grp, card, mat, shadow, model: null, modelState: 'none' };
        this.cartMeshes.set(c.id, entry);
        this._attachModel3d(c, entry);
      }

      const isGhost = !c.alive && c.ghostSupportReady;
      entry.grp.visible = c.alive || isGhost;
      if (!entry.grp.visible) continue;

      const isActive = activeActor && activeActor.id === c.id;
      const isPulling = isActive && dragState && dragState.active;
      const recoilOff = (c.recoil || 0) * -c.facing * 0.35;

      // Tension tremble at high slingshot power (>80%)
      const highPower = isPulling && c.aimPower >= 82 ? (c.aimPower - 82) / 18 : 0;
      const trembleX = highPower > 0 ? Math.sin(this.time * 55) * 0.06 * highPower : 0;
      const trembleY = highPower > 0 ? Math.cos(this.time * 48) * 0.05 * highPower : 0;

      entry.grp.position.set(wx(c.x) + recoilOff + trembleX, wy(c.y) + 0.82 + trembleY, 0.85);
      entry.card.scale.x = c.facing >= 0 ? 1 : -1;
      entry.card.rotation.z = -(c.tiltAngle || 0) * 0.55;
      this._updateModel3d(entry, c, { isPulling, isGhost, highPower });

      // Switch to aim sprite when pulling slingshot
      const targetTex = this._getCharTexture(c.spec.id, isPulling);
      if (entry.mat.uniforms.uMap.value !== targetTex) {
        entry.mat.uniforms.uMap.value = targetTex;
      }

      // Compute elastic cheek-stretch vector opposite launch direction
      if (isPulling) {
        const rad = (c.aimElevation * Math.PI) / 180;
        const pRatio = Math.max(0, Math.min(1, (c.aimPower - 15) / 85));
        entry.mat.uniforms.uStretch.value.set(-Math.cos(rad) * pRatio * 0.34, -Math.sin(rad) * pRatio * 0.28);
        entry.mat.uniforms.uBlush.value = highPower;
      } else {
        entry.mat.uniforms.uStretch.value.multiplyScalar(0.82);
        entry.mat.uniforms.uBlush.value *= 0.86;
      }

      entry.mat.uniforms.uTime.value = this.time + c.slotIndex * 1.7;
      entry.mat.uniforms.uJiggle.value = isPulling ? 1.5 : 1.0;
      entry.mat.uniforms.uHitFlash.value = c.mood === 'hurt' && c.moodTimer > 62 ? 0.85 : 0;
      entry.mat.uniforms.uGhost.value = isGhost ? 1.0 : 0.0;
      entry.shadow.visible = c.grounded && c.alive;
    }

    for (const [id, entry] of this.cartMeshes.entries()) {
      if (!seen.has(id)) {
        this.scene.remove(entry.grp);
        this._detachModel3d(entry);
        entry.mat.dispose();
        this.cartMeshes.delete(id);
      }
    }
  }

  // --- 3D(.glb) 캐릭터 모델 -------------------------------------------------
  // 스프라이트 빌보드(entry.card)를 지우지 않고 그 위에 3D 모델을 얹는다.
  // 모델이 도착하기 전/실패 시에는 기존 스프라이트가 그대로 보이므로 게임이 깨지지 않는다.
  _attachModel3d(c, entry) {
    const charId = c && c.spec && c.spec.id;
    if (!this.models3dEnabled || !hasModel3D(charId)) return;
    if (entry.modelState === 'loading' || entry.modelState === 'ready') return;
    entry.modelState = 'loading';
    entry.modelCharId = charId;
    instantiateModel3d(charId).then((model) => {
      // 로드가 끝나기 전에 카트가 사라졌을 수 있다.
      if (this.cartMeshes.get(c.id) !== entry || !this.models3dEnabled) {
        disposeModel3dInstance(model);
        entry.modelState = 'none';
        return;
      }
      if (!model) {
        entry.modelState = 'failed';
        return;
      }
      model.position.set(0, MODEL3D_META.footOffsetY, 0.05);
      entry.model = model;
      entry.modelMaterials = [];
      model.traverse((node) => {
        if (node.isMesh) {
          const mats = Array.isArray(node.material) ? node.material : [node.material];
          for (const mat of mats) if (mat) entry.modelMaterials.push(mat);
          node.castShadow = !LOW_GFX;
        }
      });
      entry.grp.add(model);
      entry.card.visible = false;
      entry.modelState = 'ready';
      entry.modelBaseColors = entry.modelMaterials.map((mat) => (mat.color ? mat.color.clone() : null));
      this.model3dMounts += 1;
    });
  }

  _detachModel3d(entry) {
    if (!entry || !entry.model) return;
    entry.grp.remove(entry.model);
    disposeModel3dInstance(entry.model);
    entry.model = null;
    entry.modelMaterials = null;
    entry.modelBaseColors = null;
    entry.modelState = 'none';
    if (entry.card) entry.card.visible = true;
    this.model3dMounts = Math.max(0, this.model3dMounts - 1);
  }

  _updateModel3d(entry, c, flags) {
    const model = entry.model;
    if (!model) return;
    const { isPulling, isGhost, highPower } = flags;
    const height = MODEL3D_META.targetHeightWorld;
    const facing = c.facing >= 0 ? 1 : -1;
    // 당길 때 살짝 늘어나고, 진행 중에는 좌우로 미세하게 흔들려 살아 있는 느낌을 준다.
    const stretch = isPulling ? 1 + highPower * 0.05 : 1;
    model.scale.set(facing * height, height * stretch, height);
    model.rotation.z = -(c.tiltAngle || 0) * 0.32;
    model.rotation.y = Math.sin(this.time * 0.9 + (c.slotIndex || 0) * 1.3) * 0.09
      + (isPulling ? -0.16 * facing : 0);

    const flash = c.mood === 'hurt' && c.moodTimer > 62 ? 0.85 : 0;
    const ghost = isGhost ? 1 : 0;
    for (let i = 0; i < (entry.modelMaterials || []).length; i++) {
      const mat = entry.modelMaterials[i];
      if (mat.emissive) {
        mat.emissive.setRGB(flash, flash, flash);
        if (mat.emissiveIntensity !== undefined) mat.emissiveIntensity = flash > 0 ? 1 : 0;
      }
      mat.transparent = ghost > 0;
      mat.opacity = ghost ? 0.62 : 1;
      const base = entry.modelBaseColors && entry.modelBaseColors[i];
      if (base && mat.color) {
        if (ghost) mat.color.setRGB(base.r * 0.6 + 0.25, base.g * 0.9 + 0.3, base.b * 0.9 + 0.35);
        else mat.color.copy(base);
      }
    }
  }

  // 설정 토글: 켜면 현재 카트에 즉시 붙이고, 끄면 스프라이트로 되돌린다.
  setModels3dEnabled(on) {
    this.models3dEnabled = persistModels3dPreference(on);
    for (const [id, entry] of this.cartMeshes.entries()) {
      if (this.models3dEnabled) {
        const cart = this._lastCarts ? this._lastCarts.find((cc) => cc.id === id) : null;
        if (cart) this._attachModel3d(cart, entry);
      } else {
        this._detachModel3d(entry);
      }
    }
    return this.models3dEnabled;
  }

  getModel3dStatus() {
    let ready = 0;
    let loading = 0;
    for (const entry of this.cartMeshes.values()) {
      if (entry.modelState === 'ready') ready += 1;
      else if (entry.modelState === 'loading') loading += 1;
    }
    return {
      enabled: this.models3dEnabled,
      readyCarts: ready,
      loadingCarts: loading,
      totalCarts: this.cartMeshes.size,
    };
  }

  _syncProjectiles(projectiles) {
    const seen = new Set();
    for (const p of projectiles || []) {
      const pid = p.id || `${p.ownerId}_${p.shellKey}_${Math.round(p.x)}`;
      p._rid = p._rid || pid;
      seen.add(p._rid);
      let mesh = this.projMeshes.get(p._rid);
      const shell = SHELLS[p.shellKey] || SHELLS.ACORN_SPLIT;
      if (!mesh) {
        const col = new THREE.Color(p.isUltimate ? '#ff4da6' : (shell.color || '#f59e0b'));
        const mat = new THREE.MeshPhysicalMaterial({
          color: col,
          emissive: col,
          emissiveIntensity: p.isUltimate ? 1.35 : 0.78,
          roughness: 0.12,
          clearcoat: 1.0,
        });
        mesh = new THREE.Mesh(this.sharedProjGeo, mat);
        mesh.scale.setScalar(p.isUltimate ? 1.45 : 1.0);
        this.scene.add(mesh);
        this.projMeshes.set(p._rid, mesh);
      }
      mesh.position.set(wx(p.x), wy(p.y), 1.05);
      mesh.rotation.z += 0.25;

      // Glowing Syrup Ribbon Trail
      let ribbon = this.ribbonLines.get(p._rid);
      if (p.trail && p.trail.length >= 2) {
        const pts = p.trail.map((t) => new THREE.Vector3(wx(t.x), wy(t.y), 0.95));
        if (!ribbon) {
          const rGeo = new THREE.BufferGeometry().setFromPoints(pts);
          const rMat = new THREE.LineBasicMaterial({
            color: new THREE.Color(p.isUltimate ? '#ffd84d' : (shell.coreColor || '#ff9ec4')),
            transparent: true,
            opacity: 0.88,
          });
          ribbon = new THREE.Line(rGeo, rMat);
          this.scene.add(ribbon);
          this.ribbonLines.set(p._rid, ribbon);
        } else {
          ribbon.geometry.dispose();
          ribbon.geometry = new THREE.BufferGeometry().setFromPoints(pts);
        }
      }
    }

    for (const [id, mesh] of this.projMeshes.entries()) {
      if (!seen.has(id)) {
        this.scene.remove(mesh);
        mesh.material.dispose();
        this.projMeshes.delete(id);
      }
    }
    for (const [id, line] of this.ribbonLines.entries()) {
      if (!seen.has(id)) {
        this.scene.remove(line);
        line.geometry.dispose();
        line.material.dispose();
        this.ribbonLines.delete(id);
      }
    }
  }

  _syncTrajectory(activeActor, dragState, wind, weather) {
    const show = activeActor && activeActor.alive && activeActor.controller === 'human' && dragState && dragState.active;
    if (!show) {
      for (const d of this.trajDots) d.visible = false;
      return;
    }
    const muzzle = activeActor.getMuzzlePosition();
    const vel = activeActor.getLaunchVelocity();
    let px = muzzle.x;
    let py = muzzle.y;
    let vx = vel.vx;
    let vy = vel.vy;
    const grav = WORLD.GRAVITY * (weather === 'RAIN' ? WORLD.RAIN_GRAVITY_MULT : 1.0);
    // Show ONLY the first 35% of the arc (16 dots, 2 ticks apart) so wind & skill still matter!
    for (let i = 0; i < this.trajDots.length; i++) {
      for (let step = 0; step < 2; step++) {
        vx += wind * WORLD.WIND_SCALE;
        vy += grav;
        px += vx;
        py += vy;
      }
      const dot = this.trajDots[i];
      dot.position.set(wx(px), wy(py), 1.15);
      dot.scale.setScalar(1.05 - i * 0.04);
      dot.visible = true;
    }
  }

  _drawOverlayHud(state) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.viewW, this.viewH);
    const sx = this.viewW / W;
    const sy = this.viewH / H;
    const nameplateAnchors = [];

    // 1. Character HP Bars, Nameplates & Turn Crown
    for (const c of state.carts || []) {
      if (!c.alive) continue;
      const entry = this.cartMeshes.get(c.id);
      if (!entry?.grp.visible) continue;
      // Use the same camera and animated group as the rendered character.
      const top = entry.grp.localToWorld(new THREE.Vector3(0, 1.42, 0.05)).project(this.camera);
      const cx = (top.x + 1) * 0.5 * this.viewW;
      const by = (1 - top.y) * 0.5 * this.viewH - 10;
      nameplateAnchors.push({ x: cx, y: by });
      const isAct = state.activeActor && state.activeActor.id === c.id;

      // Active turn indicator bounce arrow
      if (isAct && state.phase === 'AIM') {
        const bob = Math.sin(this.time * 7) * 4;
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.moveTo(cx, by - 20 + bob);
        ctx.lineTo(cx - 9, by - 33 + bob);
        ctx.lineTo(cx + 9, by - 33 + bob);
        ctx.closePath();
        ctx.fill();
      }

      // Crisp Enlarged HP Bar
      const bw = 66;
      const bx = cx - bw * 0.5;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
      ctx.beginPath();
      ctx.roundRect(bx - 2, by - 2, bw + 4, 12, 6);
      ctx.fill();
      const hpRatio = Math.max(0, Math.min(1, c.hp / Math.max(1, c.maxHp)));
      ctx.fillStyle = c.teamId === 1 ? '#38bdf8' : '#fb7185';
      ctx.beginPath();
      ctx.roundRect(bx, by, bw * hpRatio, 8, 4);
      ctx.fill();

      // Nameplate (Ranking ID)
      ctx.font = '800 12.5px "Jua", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.strokeText(c.displayName, cx, by - 6);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(c.displayName, cx, by - 6);
    }

    // 2. Crisp 2D Particles (Crumble / Cream / Jam) & Shockwave Rings (3D Camera Projected!)
    const worldScalePx = (this.viewW || 1280) / 1450;
    for (const sw of state.shockwaves || []) {
      const sc = this.worldToScreen(sw.x, sw.y, 0.9);
      ctx.save();
      ctx.strokeStyle = sw.color || '#fde047';
      ctx.globalAlpha = Math.max(0, sw.alpha || 0.7);
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, (sw.radius || 20) * worldScalePx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    for (const pt of state.particles || []) {
      const pc = this.worldToScreen(pt.x, pt.y, 0.9);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, pt.life / Math.max(1, pt.maxLife || 30)));
      ctx.fillStyle = pt.color || '#fde68a';
      ctx.beginPath();
      ctx.arc(pc.x, pc.y, Math.max(2.5, (pt.size || 4) * worldScalePx), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 3. 2v2 Tactical Pings ("여기 쏴! 🎯")
    for (const ping of state.tacticalPings || []) {
      const pg = this.worldToScreen(ping.x, ping.y, 0.9);
      const px = pg.x;
      const py = pg.y;
      const pulse = 1 + Math.sin(this.time * 10) * 0.15;
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(px, py, 20 * pulse, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = '800 13px "Jua", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 3;
      ctx.strokeText('여기 쏴! 🎯', px, py - 24);
      ctx.fillText('여기 쏴! 🎯', px, py - 24);
      ctx.restore();
    }

    // 4. Floating Damage & BUNGEE OUT! Callouts
    for (const ft of state.floatingTexts || []) {
      const projected = new THREE.Vector3(wx(ft.x), wy(ft.y), 0.85).project(this.camera);
      let fx = (projected.x + 1) * 0.5 * this.viewW;
      let fy = (1 - projected.y) * 0.5 * this.viewH;
      // Brief turn/damage callouts should not cover the character name and HP.
      for (const anchor of nameplateAnchors) {
        if (Math.abs(fx - anchor.x) < 38 && fy > anchor.y - 32 && fy < anchor.y + 36) {
          if (anchor.y - 34 < 52) {
            // On high ground, use the side of the character to clear the top HUD.
            fx = Math.max(70, Math.min(this.viewW - 70,
              anchor.x + (anchor.x < this.viewW / 2 ? 72 : -72)));
            fy = anchor.y + 32;
          } else {
            fy = anchor.y - 34;
          }
        }
      }
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, ft.life / 24));
      ctx.font = `900 ${Math.round((ft.size || 20) * Math.max(0.8, sx * 1.15))}px "Jua", sans-serif`;
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(20, 12, 8, 0.9)';
      ctx.strokeText(ft.text, fx, fy);
      ctx.fillStyle = ft.color || '#fde047';
      ctx.fillText(ft.text, fx, fy);
      ctx.restore();
    }

    // 5. Screen Impact Flash Overlay
    if (this.flashAlpha > 0.01) {
      ctx.save();
      ctx.fillStyle = this.flashColor;
      ctx.globalAlpha = this.flashAlpha;
      ctx.fillRect(0, 0, this.viewW, this.viewH);
      ctx.restore();
      this.flashAlpha *= 0.84;
    }
  }

  render(state) {
    this.time += 1 / 60;

    // 1. Animate 3-Layer Parallax Bakery Background
    const windSpeed = state.wind || 0;
    for (const cl of this.clouds) {
      cl.position.x += (cl.userData.baseSpeed + windSpeed * 0.06) * 0.016;
      if (cl.position.x > 34) cl.position.x = -34;
      if (cl.position.x < -34) cl.position.x = 34;
    }
    for (const wm of this.windmills) {
      wm.userData.blades.rotation.z -= (0.45 + Math.abs(windSpeed) * 0.08) * 0.016 * wm.userData.dir;
    }

    // Animate Sugar-Powder Wind Stream
    const posAttr = this.sugarWindPoints.geometry.attributes.position;
    const arr = posAttr.array;
    for (let i = 0; i < arr.length; i += 3) {
      arr[i] += (windSpeed * 0.055 + 0.02);
      arr[i + 1] -= 0.018;
      if (arr[i] > 19) arr[i] = -19;
      if (arr[i] < -19) arr[i] = 19;
      if (arr[i + 1] < -10) arr[i + 1] = 10;
    }
    posAttr.needsUpdate = true;

    // 2. Terrain Jelly Jiggle after crater explosion
    if (this.terrainJiggle > 0.005) {
      this.terrainGroup.position.y = Math.sin(this.time * 42) * this.terrainJiggle * 0.16;
      this.terrainGroup.scale.y = 1 + Math.cos(this.time * 36) * this.terrainJiggle * 0.018;
      this.terrainJiggle *= 0.9;
    } else {
      this.terrainGroup.position.y = 0;
      this.terrainGroup.scale.y = 1;
    }

    // 3. Sync 3D Bakery Terrain, Blocks, 20 Mochi Characters, Projectiles & 35% Slingshot Guide
    this._updateStageBoundsFromState(state);
    this._syncTerrain(state.terrain);
    this._syncStructures(state.structures);
    this._syncCarts(state.carts, state.activeActor, state.dragState);
    this._syncProjectiles(state.projectiles);
    this._syncTrajectory(state.activeActor, state.dragState, state.wind || 0, state.weather || 'CLEAR');

    // 4. Screen-Size Adaptive & Vertically Centered Camera Framing + Aim-Arc Sightline + Projectile Follow
    let targetCamX = this._stageBounds?.centerX ?? 0;
    let targetCamY = this.baseCamY ?? -1.25;
    let targetCamZ = this.baseCamPos.z;
    if (state.activeActor?.alive && (!state.projectiles || state.projectiles.length === 0)) {
      const actorHeadTop3D = wy(state.activeActor.y - 136);
      const actorFootBot3D = wy(state.activeActor.y + 78);
      const vHalfVis = Math.max(3.5, (targetCamZ - 0.85) * Math.tan((this.camera.fov * Math.PI) / 360));
      const cssH = this.viewH || 360;
      const topHudPx = cssH <= 300 ? 36 : cssH <= 440 ? 42 : 50;
      const topSafeNdc = Math.max(0.46, 1 - 2 * Math.min(0.25, (topHudPx + 16) / cssH));
      const safeTop = targetCamY + vHalfVis * topSafeNdc;
      const safeBot = targetCamY - vHalfVis * 0.66;
      if (actorHeadTop3D > safeTop) targetCamY += (actorHeadTop3D - safeTop);
      else if (actorFootBot3D < safeBot) targetCamY += (actorFootBot3D - safeBot);

      // When dragging slingshot to aim upward, gently open upper sky sightline so aim arc is crystal clear
      if (state.dragState?.active) {
        targetCamY += 0.75;
        targetCamZ += 0.55;
      }
    }
    if (Array.isArray(state.projectiles) && state.projectiles.length > 0) {
      const lead = state.projectiles[0];
      if (lead && Number.isFinite(lead.y) && lead.y < 330) {
        const highLift = Math.min(3.8, (330 - lead.y) * 0.015);
        targetCamY += highLift;
        targetCamZ += Math.min(2.4, highLift * 0.62);
      }
      if (lead && Number.isFinite(lead.x)) {
        targetCamX = Math.max(-1.6, Math.min(1.6, wx(lead.x) * 0.12));
      }
    }
    if (this.bungeeZoomTimer > 0) {
      this.bungeeZoomTimer = Math.max(0, this.bungeeZoomTimer - 1 / 60);
      targetCamX = this.bungeeTarget.x * 0.45;
      targetCamY = this.bungeeTarget.y * 0.35;
      targetCamZ = this.baseCamPos.z * 0.76;
    }
    this.camera.position.x += (targetCamX - this.camera.position.x) * 0.12;
    this.camera.position.y += (targetCamY - this.camera.position.y) * 0.12;
    this.camera.position.z += (targetCamZ - this.camera.position.z) * 0.12;

    if (this.shake > 0.1) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake * 0.032;
      this.camera.position.y += (Math.random() - 0.5) * this.shake * 0.032;
      this.shake *= 0.85;
    }
    this.camera.lookAt(this.camera.position.x * 0.65, this.camera.position.y, 0);

    // 5. Render High-End PBR WebGL Scene (with UnrealBloom + SMAA + Cinematic Realism Grade) + Crisp 2D HUD Overlay
    if (this.composer) {
      if (this.gradePass) this.gradePass.uniforms.uTime.value = this.time;
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this._drawOverlayHud(state);
  }
}
