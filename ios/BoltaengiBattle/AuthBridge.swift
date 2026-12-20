import AuthenticationServices
import UIKit

/// 3종 소셜 로그인 중 iOS에서 지금 실제로 동작하는 것은 Apple(Sign in with Apple)뿐이다.
/// Google·카카오는 SDK/클라이언트 ID가 아직 연결되지 않았으므로 '미설정'을 그대로 돌려주고,
/// 화면도 그 사실을 숨기지 않는다(가짜 로그인 금지).
final class AuthBridge: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    static let shared = AuthBridge()

    private weak var presenter: UIViewController?
    private var completion: ((String) -> Void)?

    /// 로그인 화면이 provider별 가능 여부를 표시할 수 있게 설정 상태를 노출한다.
    static func configuredProviders() -> [String: Bool] {
        ["google": false, "apple": true, "kakao": false]
    }

    func signIn(provider: String, presenter: UIViewController, completion: @escaping (String) -> Void) {
        let normalized = provider.lowercased()
        guard normalized == "apple" else {
            completion(Self.failureJson(provider: normalized, code: "not_configured",
                                        message: "이 버전에서는 \(normalized) 로그인이 아직 연결되지 않았습니다. Apple로 로그인해 주세요."))
            return
        }
        self.presenter = presenter
        self.completion = completion
        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.requestedScopes = [.fullName, .email]
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        controller.performRequests()
    }

    func authorizationController(controller: ASAuthorizationController,
                                 didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential else {
            finish(Self.failureJson(provider: "apple", code: "failed", message: "Apple 계정 정보를 확인하지 못했습니다."))
            return
        }
        var payload: [String: Any] = [
            "ok": true,
            "provider": "apple",
            "uid": credential.user,
        ]
        if let email = credential.email { payload["email"] = email }
        if let name = credential.fullName {
            let formatted = PersonNameComponentsFormatter().string(from: name)
            if !formatted.isEmpty { payload["displayName"] = formatted }
        }
        finish(Self.json(payload))
    }

    func authorizationController(controller: ASAuthorizationController,
                                 didCompleteWithError error: Error) {
        let nsError = error as NSError
        let cancelled = nsError.code == ASAuthorizationError.canceled.rawValue
        finish(Self.failureJson(provider: "apple",
                                code: cancelled ? "cancelled" : "failed",
                                message: cancelled ? "로그인을 취소했습니다." : "Apple 로그인에 실패했습니다."))
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        presenter?.view.window ?? ASPresentationAnchor()
    }

    private func finish(_ json: String) {
        let callback = completion
        completion = nil
        callback?(json)
    }

    static func json(_ payload: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let text = String(data: data, encoding: .utf8) else {
            return failureJson(provider: "apple", code: "failed", message: "로그인 응답을 만들지 못했습니다.")
        }
        return text
    }

    static func failureJson(provider: String, code: String, message: String) -> String {
        json(["ok": false, "provider": provider, "code": code, "message": message])
    }
}
