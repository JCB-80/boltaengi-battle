import StoreKit
import UIKit

/// 인앱 리뷰 — Apple이 표시 여부를 결정한다(SKStoreReviewController, iOS 16+는 AppStore.requestReview).
/// 별점 게이팅 없이 승리·연승 직후에만 요청하고, 쿨다운은 JS(reviewHook.js)가 관리한다.
enum ReviewBridge {
    static func requestReview(in scene: UIWindowScene?) {
        if #available(iOS 16.0, *), let scene = scene {
            AppStore.requestReview(in: scene)
        } else {
            SKStoreReviewController.requestReview()
        }
    }
}
