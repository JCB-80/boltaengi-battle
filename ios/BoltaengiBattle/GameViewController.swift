import UIKit
import WebKit

/// iPhone 전용 가로 WKWebView 껍데기.
/// 로그인/결제/리뷰는 네이티브 브리지로 넘기고, 브리지가 없는 기능은 '미설정'으로 정직하게 응답한다.
final class GameViewController: UIViewController, WKNavigationDelegate, WKUIDelegate,
    WKScriptMessageHandler {
    private var server = LoopbackServer()
    private var gameURL: URL?
    private var startupFailure: UIView?
    private var webView: WKWebView!
    private var korean: Bool { Locale.preferredLanguages.first?.hasPrefix("ko") == true }

    override var prefersStatusBarHidden: Bool { true }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .landscape }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.add(self, name: "boltaengAuth")
        configuration.userContentController.add(self, name: "boltaengBilling")
        configuration.userContentController.add(self, name: "boltaengReview")

        // 로그인 화면이 실제 가능한 provider만 안내하도록 설정 상태를 미리 심는다.
        let configured = AuthBridge.configuredProviders()
        let json = (try? JSONSerialization.data(withJSONObject: configured)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        let script = WKUserScript(
            source: "window.BoltaengAuthConfigured = \(json);",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        configuration.userContentController.addUserScript(script)

        webView = WKWebView(frame: view.bounds, configuration: configuration)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.allowsBackForwardNavigationGestures = false
        view.addSubview(webView)

        NotificationCenter.default.addObserver(self, selector: #selector(didEnterBackground),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(didBecomeActive),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
        startGame()
    }

    deinit {
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "boltaengAuth")
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "boltaengBilling")
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "boltaengReview")
    }

    private func startGame() {
        startupFailure?.removeFromSuperview()
        startupFailure = nil
        if let gameURL = gameURL {
            webView.load(URLRequest(url: gameURL))
            return
        }
        server.start { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let url):
                self.gameURL = url
                self.webView.load(URLRequest(url: url))
            case .failure:
                self.showStartupError()
            }
        }
    }

    @objc private func didEnterBackground() {
        webView.evaluateJavaScript("window.dispatchEvent(new Event('boltaeng-app-stopped'))", completionHandler: nil)
        webView.setMicrophoneCaptureState(.none, completionHandler: nil)
    }

    @objc private func didBecomeActive() {
        webView.evaluateJavaScript("window.dispatchEvent(new Event('boltaeng-app-foreground'))", completionHandler: nil)
    }

    // MARK: - JS → native

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        switch message.name {
        case "boltaengAuth":
            handleAuth(message.body)
        case "boltaengBilling":
            handleBilling(message.body)
        case "boltaengReview":
            ReviewBridge.requestReview(in: view.window?.windowScene)
        default:
            break
        }
    }

    private func handleAuth(_ body: Any) {
        guard let dict = body as? [String: Any],
              let provider = (dict["provider"] as? String)?.lowercased() else {
            emit("window.__onBoltaengAuthResult && window.__onBoltaengAuthResult(\(AuthBridge.failureJson(provider: "google", code: "failed", message: "로그인 요청을 확인하지 못했습니다.")));")
            return
        }
        AuthBridge.shared.signIn(provider: provider, presenter: self) { [weak self] json in
            self?.emit("window.__onBoltaengAuthResult && window.__onBoltaengAuthResult(\(json));")
        }
    }

    private func handleBilling(_ body: Any) {
        guard let dict = body as? [String: Any], let action = dict["action"] as? String else { return }
        if action == "purchase", let sku = dict["sku"] as? String {
            BillingBridge.shared.purchase(sku: sku, presenter: self) { [weak self] json in
                self?.emit("window.__onBoltaengPurchaseResult && window.__onBoltaengPurchaseResult(\(json));")
            }
        } else if action == "restore" {
            BillingBridge.shared.restore { [weak self] json in
                self?.emit("window.__onBoltaengRestoreResult && window.__onBoltaengRestoreResult(\(json));")
            }
        }
    }

    private func emit(_ javascript: String) {
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(javascript, completionHandler: nil)
        }
    }

    // MARK: - WebView

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        showStartupError()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { showStartupError() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { showStartupError() }
    }

    private func showStartupError() {
        guard startupFailure == nil else { return }
        let overlay = UIView(frame: view.bounds)
        overlay.backgroundColor = .black
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        let label = UILabel()
        label.numberOfLines = 0
        label.textAlignment = .center
        label.textColor = .white
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        label.text = korean
            ? "게임 화면을 열지 못했어요. 다시 열면 로비에서 시작합니다."
            : "The game could not load. Try again to return to the lobby."
        let retry = UIButton(type: .system)
        retry.configuration = .filled()
        retry.setTitle(korean ? "다시 열기" : "Try again", for: .normal)
        retry.accessibilityIdentifier = "retryGame"
        retry.addTarget(self, action: #selector(retryGame(_:)), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [label, retry])
        stack.axis = .vertical
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        overlay.addSubview(stack)
        startupFailure = overlay
        view.addSubview(overlay)
        let safe = overlay.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: safe.widthAnchor, constant: -32),
            retry.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
        ])
        UIAccessibility.post(notification: .screenChanged, argument: label)
    }

    @objc private func retryGame(_ sender: UIButton) {
        guard startupFailure != nil else { return }
        sender.isEnabled = false
        if gameURL == nil { server = LoopbackServer() }
        startGame()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "http", url.host == "127.0.0.1", url.port == Int(LoopbackServer.port) {
            decisionHandler(.allow)
        } else {
            if action.navigationType == .linkActivated, url.scheme == "https" {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: korean ? "확인" : "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        guard UIApplication.shared.applicationState == .active, startupFailure == nil,
              origin.`protocol` == "http", origin.host == "127.0.0.1",
              origin.port == Int(LoopbackServer.port), frame.isMainFrame, type == .microphone else {
            decisionHandler(.deny)
            return
        }
        decisionHandler(.prompt)
    }
}
