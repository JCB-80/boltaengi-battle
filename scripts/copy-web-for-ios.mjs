// iOS WKWebView 번들용 웹 자산 복사 — `npm run ios:web`
// 저장소 루트의 실행 파일(index.html, privacy.html, src/, styles/, assets/, vendor/)만
// ios/BoltaengiBattle/Web/ 으로 복사한다. 이 폴더는 .gitignore 대상이다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dest = path.join(root, 'ios', 'BoltaengiBattle', 'Web');

fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });

for (const dir of ['src', 'styles', 'assets', 'vendor']) {
  const from = path.join(root, dir);
  if (!fs.existsSync(from)) continue;
  fs.cpSync(from, path.join(dest, dir), { recursive: true });
}
for (const file of ['index.html', 'privacy.html']) {
  const from = path.join(root, file);
  if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dest, file));
}

const count = (p) => (fs.existsSync(p) ? fs.readdirSync(p, { recursive: true }).length : 0);
console.log(`[ios:web] ${dest} — assets ${count(path.join(dest, 'assets'))} files`);
