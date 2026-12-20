# iOS 껍데기 (iPhone 전용)

`TARGETED_DEVICE_FAMILY = 1` — 아이패드는 지원하지 않는다. 세로 고정이 아니라 **가로 전용**이다.

## 구성
- `BoltaengiBattle/GameViewController.swift` — WKWebView + 네이티브 브리지
  - `boltaengAuth` (Apple 로그인 실제 동작 / Google·카카오는 `not_configured` 정직 응답)
  - `boltaengBilling` (StoreKit 2 · 확정형 상품 3종)
  - `boltaengReview` (SKStoreReviewController / AppStore.requestReview)
- `BoltaengiBattle/LoopbackServer.swift` — 번들 `Web/` 자산만 `127.0.0.1:43191`로 서빙
  (ES module + importmap은 `file://`에서 막히기 때문에 http 오리진이 필요하다)
- `BoltaengiBattle/AuthBridge.swift` — Sign in with Apple
- `BoltaengiBattle/BillingBridge.swift` — 스타터팩 ₩1,900 / 광고 제거 ₩4,900 / 시즌 패스 ₩6,900
- `BoltaengiBattle/PrivacyInfo.xcprivacy` — UserDefaults·파일 타임스탬프 사유 포함

## 웹 자산 넣기 (macOS에서 빌드 전 1회)
```sh
# 저장소 루트에서
npm run ios:web
```
`index.html`, `privacy.html`, `src/`, `styles/`, `assets/`, `vendor/`를 `ios/BoltaengiBattle/Web/`로 복사한다.
이 폴더는 `.gitignore`에 있다(빌드 산출물).

## 빌드
```sh
xcodebuild -project ios/BoltaengiBattle.xcodeproj -scheme BoltaengiBattle \
  -sdk iphonesimulator -destination 'platform=iOS Simulator,name=iPhone 16' \
  CODE_SIGNING_ALLOWED=NO build
```

## 아직 필요한 외부 작업
1. Apple Developer 계정에서 `com.boltaengi.battle` Bundle ID 등록 + Sign in with Apple capability 활성화
2. App Store Connect에 앱 생성, 확정형 상품 3종(product id 동일) 등록
3. Google·카카오 iOS SDK/클라이언트 ID 연결 (없으면 로그인 화면이 '미설정'으로 표시된다)
4. 실기기/시뮬레이터에서 WKWebView 3D(.glb) 렌더·음성 권한·결제 복원 확인
