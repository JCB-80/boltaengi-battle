// 볼탱이 3D(.glb) 캐릭터 모델 매칭표 — 2026-12-19 AWS 서울(g5.xlarge) TRELLIS-image-large(MIT) 생성본.
// 순수 데이터 모듈(three·DOM 의존 없음): node --test에서 파일 존재·용량·매칭 유효성을 검증한다.
//
// 규칙
//  - 20종 중 실제로 3D 모델이 만들어진 13종만 매칭한다. 나머지 7종은 스프라이트(2D 빌보드) 그대로.
//  - 파일은 scripts/optimize_glb_web.py가 원본(18.6MB)을 30%로 줄여 assets/models3d/에 넣은 웹 배포본.
//  - srcId는 생성 당시 입력 번호(manifest.json)이며, 원본은 downloads/boltaeng-3d-2026-12-19/에 있다.

export const MODEL3D_META = {
  generatedAt: '2026-12-19',
  generator: 'microsoft/TRELLIS-image-large (MIT)',
  environment: 'AWS ap-northeast-2a g5.xlarge (NVIDIA A10G 24GB)',
  targetHeightWorld: 2.34, // 게임 씬 기준 캐릭터 높이(빌보드 카드 2.42와 동일 체급)
  footOffsetY: -0.99, // 카트 그룹 기준 발 위치
  sourceDir: 'downloads/boltaeng-3d-2026-12-19',
  license: 'TRELLIS-image-large (MIT) · 원화/기존 GLB는 자체 제작',
};

// charId -> 모델 정보. bytes/faces는 assets/models3d/*.glb 실측값이다.
export const MODEL3D_MODELS = {
  F20_MILKTEA: { srcId: '01', sourceName: '코코곰 (원본)', file: 'F20_MILKTEA.glb', bytes: 147200, faces: 2240, kind: 'original' },
  M10_GAMJA: { srcId: '02', sourceName: '물방울', file: 'M10_GAMJA.glb', bytes: 452316, faces: 16158, kind: 'trellis' },
  M05_SODAPIN: { srcId: '03', sourceName: '민트콩', file: 'M05_SODAPIN.glb', bytes: 519776, faces: 21092, kind: 'trellis' },
  F18_STAR: { srcId: '05', sourceName: '모래콩', file: 'F18_STAR.glb', bytes: 631312, faces: 23465, kind: 'trellis' },
  F15_CHERRY: { srcId: '06', sourceName: '체리볼', file: 'F15_CHERRY.glb', bytes: 378740, faces: 12672, kind: 'trellis' },
  F16_CHOUX: { srcId: '07', sourceName: '크림푸', file: 'F16_CHOUX.glb', bytes: 627596, faces: 24488, kind: 'trellis' },
  F12_LEMON: { srcId: '08', sourceName: '삐약이', file: 'F12_LEMON.glb', bytes: 428564, faces: 16584, kind: 'trellis' },
  F14_LAVENDU: { srcId: '09', sourceName: '라일락', file: 'F14_LAVENDU.glb', bytes: 417488, faces: 12207, kind: 'trellis' },
  F13_PEACH: { srcId: '10', sourceName: '치즈냥', file: 'F13_PEACH.glb', bytes: 438732, faces: 15014, kind: 'trellis' },
  F17_MACARON: { srcId: '11', sourceName: '민트퐁', file: 'F17_MACARON.glb', bytes: 557044, faces: 18332, kind: 'trellis' },
  M01_MOCHI: { srcId: '12', sourceName: '꿀비', file: 'M01_MOCHI.glb', bytes: 467456, faces: 16778, kind: 'trellis' },
  M02_PUDDING: { srcId: '13', sourceName: '푸딩곰', file: 'M02_PUDDING.glb', bytes: 566592, faces: 20126, kind: 'trellis' },
  M09_TOTORING: { srcId: '14', sourceName: '토끼', file: 'M09_TOTORING.glb', bytes: 264984, faces: 6782, kind: 'trellis' },
};

export const MODEL3D_DIR = './assets/models3d/';
export const MODEL3D_CHAR_IDS = Object.keys(MODEL3D_MODELS);
export const MODEL3D_TOTAL_BYTES = Object.values(MODEL3D_MODELS).reduce((sum, m) => sum + m.bytes, 0);
export const MODEL3D_MAX_BYTES = Math.max(...Object.values(MODEL3D_MODELS).map((m) => m.bytes));

export function hasModel3D(charId) {
  return Object.prototype.hasOwnProperty.call(MODEL3D_MODELS, charId);
}

export function model3dPath(charId) {
  const model = MODEL3D_MODELS[charId];
  return model ? `${MODEL3D_DIR}${model.file}` : null;
}

// 3D 모델이 없는 7종 — 스프라이트 빌보드로 계속 표시된다.
export const MODEL3D_FALLBACK_NOTE = '3D 모델 미생성 · 스프라이트 표시';
