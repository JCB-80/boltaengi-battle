import StoreKit
import UIKit

/// 확정형 상품 3종만 판매한다(확률형 없음).
/// App Store Connect에 같은 product id로 상품이 등록되어 있어야 실제 결제창이 뜬다.
final class BillingBridge {
    static let shared = BillingBridge()

    static let productIds: [String] = [
        "boltaengi_starter_1900",
        "boltaengi_adfree_4900",
        "boltaengi_pass_6900",
    ]

    private var cached: [String: Product] = [:]

    func loadProducts(completion: (([String: Product]) -> Void)? = nil) {
        Task {
            let products = (try? await Product.products(for: Self.productIds)) ?? []
            var map: [String: Product] = [:]
            for product in products { map[product.id] = product }
            self.cached = map
            await MainActor.run { completion?(map) }
        }
    }

    func price(for sku: String) -> String? {
        cached[sku]?.displayPrice
    }

    func purchase(sku: String, presenter: UIViewController, completion: @escaping (String) -> Void) {
        Task {
            if cached[sku] == nil {
                await load()
            }
            guard let product = cached[sku] else {
                await MainActor.run {
                    completion(BillingBridge.failure(code: "not_configured",
                                                     message: "스토어 상품이 아직 등록되지 않았습니다. 잠시 후 다시 시도해 주세요."))
                }
                return
            }
            do {
                let result = try await product.purchase()
                switch result {
                case .success(let verification):
                    if case .verified(let transaction) = verification {
                        await transaction.finish()
                        await MainActor.run {
                            completion(BillingBridge.success(sku: product.id))
                        }
                    } else {
                        await MainActor.run { completion(BillingBridge.failure(code: "unverified", message: "결제 확인에 실패했습니다.")) }
                    }
                case .userCancelled:
                    await MainActor.run { completion(BillingBridge.failure(code: "cancelled", message: "결제를 취소했습니다.")) }
                case .pending:
                    await MainActor.run { completion(BillingBridge.failure(code: "pending", message: "결제 승인을 기다리는 중입니다.")) }
                default:
                    await MainActor.run { completion(BillingBridge.failure(code: "failed", message: "결제를 마치지 못했습니다.")) }
                }
            } catch {
                await MainActor.run { completion(BillingBridge.failure(code: "failed", message: "결제 중 오류가 발생했습니다.")) }
            }
        }
    }

    /// 구매 복원 — 현재 기기에 남아 있는 확정 상품 목록을 돌려준다.
    func restore(completion: @escaping (String) -> Void) {
        Task {
            var owned: [String] = []
            for await entitlement in Transaction.currentEntitlements {
                if case .verified(let transaction) = entitlement, Self.productIds.contains(transaction.productID) {
                    owned.append(transaction.productID)
                }
            }
            let payload: [String: Any] = ["ok": true, "skus": owned]
            await MainActor.run { completion(BillingBridge.json(payload)) }
        }
    }

    private func load() async {
        let products = (try? await Product.products(for: Self.productIds)) ?? []
        var map: [String: Product] = [:]
        for product in products { map[product.id] = product }
        cached = map
    }

    static func success(sku: String) -> String {
        json(["ok": true, "sku": sku])
    }

    static func failure(code: String, message: String) -> String {
        json(["ok": false, "code": code, "message": message])
    }

    static func json(_ payload: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return "{\"ok\":false,\"code\":\"failed\"}" }
        return text
    }
}
