package com.boltaengi.battle;

import android.Manifest;
import android.accounts.AccountManager;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.annotation.NonNull;
import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.google.ads.mediation.admob.AdMobAdapter;
import com.google.android.gms.ads.AdError;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.FullScreenContentCallback;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.gms.ads.RequestConfiguration;
import com.google.android.gms.ads.interstitial.InterstitialAd;
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback;
import com.google.android.gms.ads.rewarded.RewardedAd;
import com.google.android.gms.ads.rewarded.RewardedAdLoadCallback;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.HashSet;
import com.google.android.play.core.review.ReviewInfo;
import com.google.android.play.core.review.ReviewManager;
import com.google.android.play.core.review.ReviewManagerFactory;

public class MainActivity extends Activity implements PurchasesUpdatedListener {
    private static final String GAME_URL = "https://43.203.70.197.sslip.io/battle/";
    private static final String BANNER_AD_UNIT_ID = "ca-app-pub-2602397306322261/7141850072";
    private static final String INTERSTITIAL_AD_UNIT_ID = "ca-app-pub-2602397306322261/4415614385";
    private static final String REWARDED_AD_UNIT_ID = "ca-app-pub-2602397306322261/4787149476";

    // 확정형 상품 3종 (확률형 없음). 광고 제거는 기존 ₩2,500 상품을 구매한 사용자를 위해
    // 레거시 SKU도 '보유'로 인정하되, 새 판매는 ₩4,900 상품으로만 한다.
    private static final String SKU_STARTER = "boltaengi_starter_1900";
    private static final String SKU_ADFREE = "boltaengi_adfree_4900";
    private static final String SKU_ADFREE_LEGACY = "boltaengi_remove_ads_2500";
    private static final String SKU_ADFREE_FALLBACK = "remove_ads";
    private static final String SKU_PASS = "boltaengi_pass_6900";
    private static final List<String> INAPP_SKUS = Arrays.asList(
        SKU_STARTER, SKU_ADFREE, SKU_ADFREE_LEGACY, SKU_ADFREE_FALLBACK, SKU_PASS
    );
    private static final List<String> AD_FREE_SKUS = Arrays.asList(
        SKU_ADFREE, SKU_ADFREE_LEGACY, SKU_ADFREE_FALLBACK
    );
    private static final String FALLBACK_PRICE_ADFREE = "₩4,900";
    private static final Set<String> KNOWN_SKUS = new HashSet<>(INAPP_SKUS);

    private static final int VOICE_PERMISSION_REQUEST = 1204;
    private static final int DEVICE_ACCOUNT_REQUEST = 1205;
    private static final String ACCOUNT_PREFS = "boltaengi_device_accounts_v1";
    private static final String BILLING_PREFS = "boltaengi_billing_prefs_v1";
    private static final String OWNED_SKUS_KEY = "owned_skus_v1";

    private WebView webView;
    private View networkErrorView;
    private FrameLayout bannerBar;
    private FrameLayout bannerSlot;
    private AdView bannerAdView;
    private InterstitialAd interstitialAd;
    private RewardedAd rewardedAd;
    private BillingClient billingClient;
    private final Map<String, ProductDetails> livePlayProducts = new HashMap<>();

    private boolean mainFrameFailed;
    private boolean keyboardVisible;
    private PermissionRequest pendingVoiceRequest;
    private volatile boolean voicePermissionRequested;
    private String pendingAccountProvider;

    private static class NoExtractWebView extends WebView {
        public NoExtractWebView(Context context) {
            super(context);
        }

        @Override
        public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
            InputConnection ic = super.onCreateInputConnection(outAttrs);
            if (outAttrs != null) {
                outAttrs.imeOptions |= EditorInfo.IME_FLAG_NO_EXTRACT_UI | EditorInfo.IME_FLAG_NO_FULLSCREEN;
            }
            return ic;
        }
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private boolean isAdsRemovedPref() {
        return getSharedPreferences(BILLING_PREFS, Context.MODE_PRIVATE)
            .getBoolean("ads_removed", false);
    }

    private void setAdsRemovedPref(boolean removed) {
        getSharedPreferences(BILLING_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean("ads_removed", removed)
            .apply();
        runOnUiThread(() -> {
            updateBannerVisibility();
            if (removed && bannerAdView != null) {
                try {
                    if (bannerSlot != null) bannerSlot.removeAllViews();
                    bannerAdView.destroy();
                } catch (Exception ignored) {}
                bannerAdView = null;
                interstitialAd = null;
            }
            notifyJs("window.__onBoltaengAdsRemoved && window.__onBoltaengAdsRemoved(" + removed + ");");
        });
    }

    private void updateBannerVisibility() {
        if (bannerBar == null) return;
        boolean shouldShow = !isAdsRemovedPref() && !keyboardVisible;
        int nextVis = shouldShow ? View.VISIBLE : View.GONE;
        if (bannerBar.getVisibility() != nextVis) {
            bannerBar.setVisibility(nextVis);
        }
    }

    private AdRequest buildFamilySafeAdRequest() {
        Bundle extras = new Bundle();
        extras.putString("npa", "1");
        return new AdRequest.Builder()
            .addNetworkExtrasBundle(AdMobAdapter.class, extras)
            .build();
    }

    private void initAdMob() {
        if (isAdsRemovedPref()) {
            updateBannerVisibility();
            return;
        }
        try {
            RequestConfiguration cfg = MobileAds.getRequestConfiguration().toBuilder()
                .setMaxAdContentRating(RequestConfiguration.MAX_AD_CONTENT_RATING_G)
                .build();
            MobileAds.setRequestConfiguration(cfg);
            MobileAds.initialize(this, status -> runOnUiThread(() -> {
                if (!isAdsRemovedPref()) {
                    loadBannerAd();
                    loadInterstitialAd();
                }
                loadRewardedAd();
            }));
        } catch (Exception ignored) {
        }
    }

    private void loadBannerAd() {
        if (bannerSlot == null || isAdsRemovedPref()) return;
        try {
            if (bannerAdView != null) {
                bannerSlot.removeAllViews();
                bannerAdView.destroy();
            }
            bannerAdView = new AdView(this);
            bannerAdView.setAdUnitId(BANNER_AD_UNIT_ID);
            bannerAdView.setAdSize(AdSize.BANNER);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            );
            bannerSlot.addView(bannerAdView, lp);
            bannerAdView.loadAd(buildFamilySafeAdRequest());
            updateBannerVisibility();
        } catch (Exception ignored) {
        }
    }

    private void loadInterstitialAd() {
        if (isAdsRemovedPref()) return;
        try {
            InterstitialAd.load(this, INTERSTITIAL_AD_UNIT_ID, buildFamilySafeAdRequest(),
                new InterstitialAdLoadCallback() {
                    @Override
                    public void onAdLoaded(@NonNull InterstitialAd ad) {
                        interstitialAd = isAdsRemovedPref() ? null : ad;
                    }

                    @Override
                    public void onAdFailedToLoad(@NonNull LoadAdError error) {
                        interstitialAd = null;
                    }
                });
        } catch (Exception ignored) {}
    }

    private void loadRewardedAd() {
        try {
            RewardedAd.load(this, REWARDED_AD_UNIT_ID, buildFamilySafeAdRequest(),
                new RewardedAdLoadCallback() {
                    @Override
                    public void onAdLoaded(@NonNull RewardedAd ad) {
                        rewardedAd = ad;
                    }

                    @Override
                    public void onAdFailedToLoad(@NonNull LoadAdError error) {
                        rewardedAd = null;
                    }
                });
        } catch (Exception ignored) {}
    }

    private Set<String> loadOwnedSkus() {
        Set<String> saved = getSharedPreferences(BILLING_PREFS, Context.MODE_PRIVATE)
            .getStringSet(OWNED_SKUS_KEY, Collections.emptySet());
        return new HashSet<>(saved == null ? Collections.emptySet() : saved);
    }

    private void recordOwnedSku(String sku) {
        if (sku == null || sku.isEmpty()) return;
        Set<String> owned = loadOwnedSkus();
        owned.add(sku);
        boolean adFree = false;
        for (String legacy : AD_FREE_SKUS) if (legacy.equals(sku)) adFree = true;
        getSharedPreferences(BILLING_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putStringSet(OWNED_SKUS_KEY, owned)
            .putBoolean("ads_removed", adFree || isAdsRemovedPref())
            .apply();
        if (adFree) setAdsRemovedPref(true);
    }

    private String ownedSkusJson() {
        org.json.JSONArray arr = new org.json.JSONArray();
        for (String sku : loadOwnedSkus()) if (KNOWN_SKUS.contains(sku)) arr.put(sku);
        return arr.toString();
    }

    private void initBillingClient() {
        try {
            billingClient = BillingClient.newBuilder(this)
                .setListener(this)
                .enablePendingPurchases(
                    PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
                )
                .build();

            billingClient.startConnection(new BillingClientStateListener() {
                @Override
                public void onBillingSetupFinished(@NonNull BillingResult billingResult) {
                    if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                        queryAllProducts();
                        restoreOwnedPurchases();
                    }
                }

                @Override
                public void onBillingServiceDisconnected() {
                }
            });
        } catch (Exception ignored) {}
    }

    private void queryAllProducts() {
        if (billingClient == null || !billingClient.isReady()) return;
        List<QueryProductDetailsParams.Product> productList = new ArrayList<>();
        for (String sku : INAPP_SKUS) {
            productList.add(
                QueryProductDetailsParams.Product.newBuilder()
                    .setProductId(sku)
                    .setProductType(BillingClient.ProductType.INAPP)
                    .build()
            );
        }
        billingClient.queryProductDetailsAsync(
            QueryProductDetailsParams.newBuilder().setProductList(productList).build(),
            (result, detailsList) -> {
                if (result.getResponseCode() == BillingClient.BillingResponseCode.OK && detailsList != null) {
                    synchronized (livePlayProducts) {
                        for (ProductDetails d : detailsList) {
                            livePlayProducts.put(d.getProductId(), d);
                        }
                    }
                }
            }
        );
    }

    private ProductDetails findProductDetails(String sku) {
        synchronized (livePlayProducts) {
            return livePlayProducts.get(sku);
        }
    }

    private ProductDetails findRemoveAdsProductDetails() {
        synchronized (livePlayProducts) {
            ProductDetails current = livePlayProducts.get(SKU_ADFREE);
            if (current != null) return current;
            ProductDetails legacy = livePlayProducts.get(SKU_ADFREE_LEGACY);
            if (legacy != null) return legacy;
            return livePlayProducts.get(SKU_ADFREE_FALLBACK);
        }
    }

    private void restoreOwnedPurchases() {
        if (billingClient == null || !billingClient.isReady()) return;
        billingClient.queryPurchasesAsync(
            QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build(),
            (result, purchases) -> {
                if (result.getResponseCode() == BillingClient.BillingResponseCode.OK && purchases != null) {
                    List<String> owned = new ArrayList<>();
                    for (Purchase p : purchases) {
                        if (p.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
                        acknowledgeIfNeeded(p);
                        for (String sku : p.getProducts()) {
                            if (!KNOWN_SKUS.contains(sku)) continue;
                            recordOwnedSku(sku);
                            owned.add(sku);
                        }
                    }
                    try {
                        org.json.JSONObject restorePayload = new org.json.JSONObject();
                        restorePayload.put("skus", new org.json.JSONArray(owned));
                        notifyJs("window.__onBoltaengRestoreResult && window.__onBoltaengRestoreResult("
                            + restorePayload + ");");
                    } catch (Exception ignored) {}
                }
            }
        );
    }

    private void acknowledgeIfNeeded(Purchase purchase) {
        if (purchase.isAcknowledged() || billingClient == null || !billingClient.isReady()) return;
        AcknowledgePurchaseParams ap = AcknowledgePurchaseParams.newBuilder()
            .setPurchaseToken(purchase.getPurchaseToken())
            .build();
        billingClient.acknowledgePurchase(ap, res -> {});
    }

    @Override
    public void onPurchasesUpdated(@NonNull BillingResult billingResult, List<Purchase> purchases) {
        if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.USER_CANCELED) {
            notifyJs("window.__onBoltaengPurchaseResult && window.__onBoltaengPurchaseResult({ok:false,code:'cancelled'});");
            return;
        }
        if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK || purchases == null) {
            notifyJs("window.__onBoltaengPurchaseResult && window.__onBoltaengPurchaseResult({ok:false,code:'store_error'});");
            return;
        }
        for (Purchase p : purchases) {
            if (p.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
            acknowledgeIfNeeded(p);
            for (String sku : p.getProducts()) {
                if (!KNOWN_SKUS.contains(sku)) continue;
                recordOwnedSku(sku);
                try {
                    org.json.JSONObject purchasePayload = new org.json.JSONObject();
                    purchasePayload.put("ok", true);
                    purchasePayload.put("sku", sku);
                    notifyJs("window.__onBoltaengPurchaseResult && window.__onBoltaengPurchaseResult("
                        + purchasePayload + ");");
                } catch (Exception ignored) {}
            }
        }
    }

    private void launchPurchaseUi(final String sku) {
        runOnUiThread(() -> {
            String target = sku == null || sku.isEmpty() ? SKU_ADFREE : sku;
            for (String legacy : AD_FREE_SKUS) {
                if (legacy.equals(target) && loadOwnedSkus().contains(legacy)) {
                    new AlertDialog.Builder(this)
                        .setTitle("광고 제거 완료")
                        .setMessage("이미 광고 영구 제거가 적용되어 있습니다.")
                        .setPositiveButton("확인", null)
                        .show();
                    return;
                }
            }
            ProductDetails details = findProductDetails(target);
            if (details == null && AD_FREE_SKUS.contains(target)) details = findRemoveAdsProductDetails();
            if (billingClient != null && billingClient.isReady() && details != null) {
                BillingFlowParams.ProductDetailsParams pdp =
                    BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(details)
                        .build();
                BillingFlowParams flowParams =
                    BillingFlowParams.newBuilder()
                        .setProductDetailsParamsList(Collections.singletonList(pdp))
                        .build();
                billingClient.launchBillingFlow(MainActivity.this, flowParams);
                return;
            }
            if (billingClient != null && billingClient.isReady()) {
                queryAllProducts();
            } else {
                initBillingClient();
            }
            notifyJs("window.__onBoltaengPurchaseResult && window.__onBoltaengPurchaseResult({ok:false,code:'not_ready'});");
            new AlertDialog.Builder(this)
                .setTitle("스토어 상품 연결 중")
                .setMessage("Google Play에서 상품 정보를 불러오는 중입니다.\n잠시 뒤 다시 시도하거나, 이미 구매하셨다면 [구매 복원]을 눌러 주세요.")
                .setNeutralButton("구매 복원", (d, w) -> restoreOwnedPurchases())
                .setPositiveButton("확인", null)
                .show();
        });
    }

    private String priceFor(String sku) {
        ProductDetails details = findProductDetails(sku);
        if (details == null && AD_FREE_SKUS.contains(sku)) details = findRemoveAdsProductDetails();
        if (details != null && details.getOneTimePurchaseOfferDetails() != null) {
            String formatted = details.getOneTimePurchaseOfferDetails().getFormattedPrice();
            if (formatted != null && !formatted.trim().isEmpty()) return formatted.trim();
        }
        if (SKU_STARTER.equals(sku)) return "₩1,900";
        if (SKU_PASS.equals(sku)) return "₩6,900";
        return FALLBACK_PRICE_ADFREE;
    }

    // 확정형 상품 결제 — JS는 결과를 window.__onBoltaengPurchaseResult 로 받는다.
    public class BoltaengBilling {
        @JavascriptInterface
        public void purchase(String sku) {
            launchPurchaseUi(sku);
        }

        @JavascriptInterface
        public void restore() {
            runOnUiThread(() -> restoreOwnedPurchases());
        }

        @JavascriptInterface
        public String getPrice(String sku) {
            return priceFor(sku);
        }

        @JavascriptInterface
        public boolean isOwned(String sku) {
            return sku != null && loadOwnedSkus().contains(sku);
        }

        @JavascriptInterface
        public String ownedSkus() {
            return ownedSkusJson();
        }
    }

    // 보상형·전면 광고 브리지 — JS는 window.BoltaengAds 로 호출하고
    // 보상 지급은 window.__onBoltaengRewardEarned 로 돌려받는다.
    public class BoltaengAdsBridge {
        @JavascriptInterface
        public void showRewarded() {
            new AndroidBridge().showRewardedAd();
        }

        @JavascriptInterface
        public void showInterstitial() {
            new AndroidBridge().showInterstitialAd();
        }
    }

    // Play In-App Review — 표시 여부는 Play가 결정한다(별점 게이팅 없음).
    public class BoltaengReview {
        @JavascriptInterface
        public void requestReview() {
            runOnUiThread(() -> {
                try {
                    ReviewManager manager = ReviewManagerFactory.create(MainActivity.this);
                    manager.requestReviewFlow().addOnCompleteListener(task -> {
                        if (!task.isSuccessful()) return;
                        ReviewInfo info = task.getResult();
                        manager.launchReviewFlow(MainActivity.this, info);
                    });
                } catch (Exception ignored) {}
            });
        }
    }

    private void notifyJs(final String script) {
        if (webView != null) {
            runOnUiThread(() -> {
                if (webView != null) webView.evaluateJavascript(script, null);
            });
        }
    }

    private String getDeviceAccountSeed() {
        try {
            String aid = Settings.Secure.getString(getContentResolver(), Settings.Secure.ANDROID_ID);
            if (aid != null && !aid.trim().isEmpty()) return aid.trim();
        } catch (Exception ignored) {}
        return Build.BOARD + "_" + Build.MODEL;
    }

    private String shortSha256(String input) {
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            byte[] d = md.digest(input.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 6 && i < d.length; i++) {
                sb.append(String.format("%02x", d[i]));
            }
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(input.hashCode());
        }
    }

    private boolean isPackageInstalled(String pkgName) {
        try {
            getPackageManager().getPackageInfo(pkgName, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void emitDeviceAccountResult(final String provider, final String userId, final String accountLabel, final String savedNickname) {
        if (webView == null) return;
        try {
            final org.json.JSONObject payload = new org.json.JSONObject();
            payload.put("provider", provider);
            payload.put("userId", userId);
            payload.put("accountLabel", accountLabel != null ? accountLabel : "");
            payload.put("savedNickname", savedNickname != null ? savedNickname : "");
            final String js = "window.__onBoltaengDeviceAccountResult && window.__onBoltaengDeviceAccountResult(" + payload.toString() + ");";
            notifyJs(js);
        } catch (Exception ignored) {}
    }

    private boolean isGameUrl(Uri uri) {
        if (uri == null) return false;
        String path = uri.getPath();
        return "https".equalsIgnoreCase(uri.getScheme())
            && "43.203.70.197.sslip.io".equalsIgnoreCase(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && path != null && (path.equals("/battle") || path.startsWith("/battle/"));
    }

    private boolean isTrustedVoiceOrigin(Uri uri) {
        return uri != null && "https".equalsIgnoreCase(uri.getScheme())
            && "43.203.70.197.sslip.io".equalsIgnoreCase(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && webView != null && webView.getUrl() != null && isGameUrl(Uri.parse(webView.getUrl()));
    }

    private void denyPendingVoiceRequest() {
        voicePermissionRequested = false;
        PermissionRequest request = pendingVoiceRequest;
        pendingVoiceRequest = null;
        if (request != null) {
            try { request.deny(); } catch (IllegalStateException ignored) {}
        }
    }

    private WebResourceResponse missingBundledResource() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers,
            new java.io.ByteArrayInputStream(new byte[0]));
    }

    private WebResourceResponse bundledGameResource(WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (!"GET".equals(request.getMethod()) || !isGameUrl(uri)) return null;
        String path = uri.getPath();
        String relative = path.equals("/battle") || path.equals("/battle/")
            ? "index.html" : path.substring("/battle/".length());
        if (relative.indexOf('\\') >= 0 || relative.indexOf('\0') >= 0) return missingBundledResource();
        for (String part : relative.split("/")) {
            if (part.equals(".") || part.equals("..") || part.isEmpty()) return missingBundledResource();
        }
        boolean allowed = relative.equals("index.html") || relative.equals("privacy.html")
            || relative.startsWith("src/") || relative.startsWith("styles/")
            || relative.startsWith("assets/") || relative.startsWith("vendor/");
        if (!allowed) return missingBundledResource();
        String lower = relative.toLowerCase(java.util.Locale.ROOT);
        String mime = lower.endsWith(".html") ? "text/html"
            : lower.endsWith(".js") ? "text/javascript"
            : lower.endsWith(".css") ? "text/css"
            : lower.endsWith(".json") ? "application/json"
            : lower.endsWith(".png") ? "image/png"
            : lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg"
            : lower.endsWith(".mp3") ? "audio/mpeg"
            : lower.endsWith(".ogg") ? "audio/ogg"
            : "application/octet-stream";
        String encoding = mime.startsWith("text/") || mime.equals("application/json") ? "UTF-8" : null;
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        try {
            InputStream content = getAssets().open("web/" + relative);
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, content);
        } catch (IOException missing) {
            return missingBundledResource();
        }
    }

    private View createNetworkErrorView() {
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setPadding(32, 32, 32, 32);
        panel.setBackgroundColor(Color.rgb(17, 24, 39));
        TextView message = new TextView(this);
        message.setText("게임에 연결할 수 없습니다.\n네트워크를 확인하고 다시 시도해 주세요.");
        message.setTextColor(Color.WHITE);
        message.setTextSize(18);
        message.setGravity(Gravity.CENTER);
        panel.addView(message);
        Button retry = new Button(this);
        retry.setText("다시 시도");
        retry.setOnClickListener(v -> webView.loadUrl(GAME_URL));
        panel.addView(retry);
        panel.setVisibility(View.GONE);
        return panel;
    }

    private FrameLayout createBottomBannerBar() {
        FrameLayout bar = new FrameLayout(this);
        bar.setBackgroundColor(Color.parseColor("#050914"));

        View topDivider = new View(this);
        topDivider.setBackgroundColor(Color.parseColor("#2A3A58"));
        bar.addView(topDivider, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, dp(1), Gravity.TOP));

        bannerSlot = new FrameLayout(this);
        FrameLayout.LayoutParams slotLp = new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        );
        slotLp.topMargin = dp(1);
        bar.addView(bannerSlot, slotLp);

        TextView removeBtn = new TextView(this);
        removeBtn.setText("🚫 광고제거 ₩4,900");
        removeBtn.setTextColor(Color.parseColor("#FEF08A"));
        removeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.0f);
        removeBtn.setTypeface(Typeface.DEFAULT_BOLD);
        removeBtn.setPadding(dp(10), dp(5), dp(10), dp(5));
        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setColor(Color.parseColor("#1E293B"));
        pillBg.setCornerRadius(dp(999));
        pillBg.setStroke(dp(1), Color.parseColor("#FACC15"));
        removeBtn.setBackground(pillBg);
        removeBtn.setOnClickListener(v -> launchPurchaseUi(SKU_ADFREE));

        FrameLayout.LayoutParams btnLp = new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.END | Gravity.CENTER_VERTICAL
        );
        btnLp.rightMargin = dp(10);
        bar.addView(removeBtn, btnLp);
        return bar;
    }

    public class AndroidBridge {
        @JavascriptInterface
        public void beginVoicePermission() {
            voicePermissionRequested = true;
        }

        @JavascriptInterface
        public void cancelVoicePermission() {
            voicePermissionRequested = false;
            runOnUiThread(() -> denyPendingVoiceRequest());
        }

        @JavascriptInterface
        public void setOrientation(final String mode) {
            runOnUiThread(() -> {
                int target = "landscape".equalsIgnoreCase(mode)
                    ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
                if (getRequestedOrientation() != target) {
                    setRequestedOrientation(target);
                }
                updateBannerVisibility();
                hideSystemBars();
            });
        }

        @JavascriptInterface
        public boolean isAdsRemoved() {
            return isAdsRemovedPref();
        }

        @JavascriptInterface
        public String getRemoveAdsPrice() {
            return priceFor(SKU_ADFREE);
        }

        @JavascriptInterface
        public void purchaseRemoveAds() {
            launchPurchaseUi(SKU_ADFREE);
        }

        @JavascriptInterface
        public void restorePurchases() {
            runOnUiThread(() -> restoreOwnedPurchases());
        }

        @JavascriptInterface
        public void showInterstitialAd() {
            if (isAdsRemovedPref()) return;
            runOnUiThread(() -> {
                if (interstitialAd != null) {
                    interstitialAd.setFullScreenContentCallback(new FullScreenContentCallback() {
                        @Override
                        public void onAdDismissedFullScreenContent() {
                            interstitialAd = null;
                            loadInterstitialAd();
                            hideSystemBars();
                        }

                        @Override
                        public void onAdFailedToShowFullScreenContent(@NonNull AdError adError) {
                            interstitialAd = null;
                            loadInterstitialAd();
                        }
                    });
                    interstitialAd.show(MainActivity.this);
                } else {
                    loadInterstitialAd();
                }
            });
        }

        @JavascriptInterface
        public void showRewardedAd() {
            runOnUiThread(() -> {
                if (rewardedAd != null) {
                    rewardedAd.setFullScreenContentCallback(new FullScreenContentCallback() {
                        @Override
                        public void onAdDismissedFullScreenContent() {
                            rewardedAd = null;
                            loadRewardedAd();
                            hideSystemBars();
                        }

                        @Override
                        public void onAdFailedToShowFullScreenContent(@NonNull AdError adError) {
                            rewardedAd = null;
                            loadRewardedAd();
                            notifyJs("window.__onBoltaengRewardClosed && window.__onBoltaengRewardClosed(false)");
                        }
                    });
                    rewardedAd.show(MainActivity.this, rewardItem ->
                        notifyJs("window.__onBoltaengRewardEarned && window.__onBoltaengRewardEarned()"));
                } else {
                    loadRewardedAd();
                    notifyJs("window.__onBoltaengRewardClosed && window.__onBoltaengRewardClosed(false)");
                }
            });
        }

        @JavascriptInterface
        public String getAppAttestation() {
            org.json.JSONObject obj = new org.json.JSONObject();
            try {
                String pkg = getPackageName();
                int userId = Process.myUid() / 100000;
                String filesDir = getFilesDir().getAbsolutePath();
                String certSha256 = getSigningCertSha256();
                boolean cloned = false;
                String cloneReason = "";
                if (!"com.boltaengi.battle".equals(pkg)) {
                    cloned = true;
                    cloneReason = "패키지 이름이 변조되었습니다: " + pkg;
                } else if (userId != 0) {
                    cloned = true;
                    cloneReason = "복제 앱/듀얼 메신저 프로필(userId=" + userId + ")이 감지되었습니다.";
                } else {
                    String lowerDir = filesDir.toLowerCase(java.util.Locale.ROOT);
                    String[] markers = {"parallel", "dual", "virtual", "clone", "multi", "lbe", "dkplugin", "va_", "xposed", "shelter", "island"};
                    for (String m : markers) {
                        if (lowerDir.contains(m)) {
                            cloned = true;
                            cloneReason = "가상/복제 앱 컨테이너(" + m + ")가 감지되었습니다.";
                            break;
                        }
                    }
                    if (!cloned && !filesDir.startsWith("/data/user/0/" + pkg) && !filesDir.startsWith("/data/data/" + pkg)) {
                        cloned = true;
                        cloneReason = "비정상 앱 데이터 경로가 감지되었습니다.";
                    }
                }
                obj.put("packageName", pkg);
                obj.put("certSha256", certSha256);
                obj.put("userId", userId);
                obj.put("cloned", cloned);
                obj.put("cloneReason", cloneReason);
            } catch (Exception e) {
                try {
                    obj.put("cloned", true);
                    obj.put("cloneReason", "무결성 검사 오류");
                } catch (Exception ignored) {}
            }
            return obj.toString();
        }

        private String getSigningCertSha256() {
            try {
                PackageManager pm = getPackageManager();
                String pkg = getPackageName();
                Signature[] sigs = null;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    PackageInfo pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                    if (pi.signingInfo != null) {
                        sigs = pi.signingInfo.hasMultipleSigners()
                            ? pi.signingInfo.getApkContentsSigners()
                            : pi.signingInfo.getSigningCertificateHistory();
                    }
                } else {
                    @SuppressWarnings("deprecation")
                    PackageInfo pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
                    sigs = pi.signatures;
                }
                if (sigs == null || sigs.length == 0) return "";
                java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
                byte[] digest = md.digest(sigs[0].toByteArray());
                StringBuilder sb = new StringBuilder();
                for (byte b : digest) sb.append(String.format("%02X", b));
                return sb.toString();
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void requestDeviceAccountLogin(final String rawProvider) {
            beginSignIn(rawProvider);
        }

        @JavascriptInterface
        public void saveDeviceAccountNickname(final String userId, final String nickname) {
            if (userId == null || userId.trim().isEmpty() || nickname == null) return;
            SharedPreferences prefs = getSharedPreferences(ACCOUNT_PREFS, Context.MODE_PRIVATE);
            prefs.edit().putString("nick_" + userId.trim(), nickname.trim()).apply();
        }

        @JavascriptInterface
        public void performHapticFeedback(final String styleName) {
            // Android 권장 Transient 햅틱: HapticFeedbackConstants(KEYBOARD_TAP/VIRTUAL_KEY/CONTEXT_CLICK)
            int constant = HapticFeedbackConstants.KEYBOARD_TAP;
            if ("HapticFeedbackConstants.CONTEXT_CLICK".equals(styleName)) {
                constant = HapticFeedbackConstants.CONTEXT_CLICK;
            } else if ("HapticFeedbackConstants.VIRTUAL_KEY".equals(styleName)) {
                constant = HapticFeedbackConstants.VIRTUAL_KEY;
            } else if ("HapticFeedbackConstants.CLOCK_TICK".equals(styleName)) {
                constant = HapticFeedbackConstants.CLOCK_TICK;
            }
            try {
                final WebView view = webView;
                if (view != null) {
                    view.performHapticFeedback(constant);
                }
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void vibrate(final int ms) {
            final long duration = Math.max(20L, Math.min(400L, (long) ms));
            try {
                Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (v == null || !v.hasVibrator()) return;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    v.vibrate(VibrationEffect.createOneShot(duration, VibrationEffect.DEFAULT_AMPLITUDE));
                } else {
                    v.vibrate(duration);
                }
            } catch (Exception ignored) {
            }
        }
    }

    private static String normalizeProvider(String raw) {
        String provider = raw == null ? "google" : raw.trim().toLowerCase(java.util.Locale.ROOT);
        if (!"google".equals(provider) && !"apple".equals(provider) && !"kakao".equals(provider)) {
            provider = "google";
        }
        return provider;
    }

    private void emitAuthResult(final String json) {
        notifyJs("window.__onBoltaengAuthResult && window.__onBoltaengAuthResult(" + json + ");");
    }

    // Google은 기기에 로그인된 실제 계정을 고르게 하고(계정 이름 → uid),
    // Apple·카카오는 SDK/키가 아직 연결되지 않았으므로 '미설정'을 그대로 알린다.
    private void beginSignIn(final String rawProvider) {
        final String provider = normalizeProvider(rawProvider);
        runOnUiThread(() -> {
            if ("google".equals(provider)) {
                pendingAccountProvider = "google";
                try {
                    Intent pickIntent = AccountManager.newChooseAccountIntent(
                        null, null, new String[]{"com.google"}, null, null, null, null
                    );
                    startActivityForResult(pickIntent, DEVICE_ACCOUNT_REQUEST);
                    return;
                } catch (Exception ignored) {
                    // 아래 공통 미설정 응답으로 떨어진다.
                }
            }
            pendingAccountProvider = null;
            try {
                org.json.JSONObject obj = new org.json.JSONObject();
                obj.put("ok", false);
                obj.put("provider", provider);
                obj.put("code", "not_configured");
                obj.put("message", "이 버전에서는 " + provider + " 로그인이 아직 연결되지 않았습니다.");
                emitAuthResult(obj.toString());
            } catch (Exception ignored) {}
        });
    }

    public class BoltaengAuth {
        @JavascriptInterface
        public boolean isConfigured(String provider) {
            return "google".equals(normalizeProvider(provider));
        }

        @JavascriptInterface
        public void beginSignIn(String provider) {
            MainActivity.this.beginSignIn(provider);
        }

        @JavascriptInterface
        public void signOut() {
            getSharedPreferences(ACCOUNT_PREFS, Context.MODE_PRIVATE).edit().clear().apply();
        }
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController ctrl = getWindow().getInsetsController();
            if (ctrl != null) {
                ctrl.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                ctrl.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN
            );
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
            getWindow().setAttributes(lp);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setSoftInputMode(
            WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
            | WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN
        );

        webView = new NoExtractWebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);

        webView.setFitsSystemWindows(false);
        webView.setPadding(0, 0, 0, 0);
        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        webView.addJavascriptInterface(new BoltaengAuth(), "BoltaengAuth");
        webView.addJavascriptInterface(new BoltaengBilling(), "BoltaengBilling");
        webView.addJavascriptInterface(new BoltaengReview(), "BoltaengReview");
        webView.addJavascriptInterface(new BoltaengAdsBridge(), "BoltaengAds");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return bundledGameResource(request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                Uri uri = request.getUrl();
                if (isGameUrl(uri)) return false;
                if ("https".equalsIgnoreCase(uri.getScheme()) || "mailto".equalsIgnoreCase(uri.getScheme())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (ActivityNotFoundException ignored) {
                    }
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                denyPendingVoiceRequest();
                if (!isGameUrl(Uri.parse(url))) {
                    view.stopLoading();
                    mainFrameFailed = true;
                    networkErrorView.setVisibility(View.VISIBLE);
                    return;
                }
                mainFrameFailed = false;
                networkErrorView.setVisibility(View.GONE);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    mainFrameFailed = true;
                    networkErrorView.setVisibility(View.VISIBLE);
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 400) {
                    mainFrameFailed = true;
                    networkErrorView.setVisibility(View.VISIBLE);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!mainFrameFailed) networkErrorView.setVisibility(View.GONE);
                boolean removed = isAdsRemovedPref();
                notifyJs("window.__onBoltaengAdsRemoved && window.__onBoltaengAdsRemoved(" + removed + ");");
                restoreOwnedPurchases();
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    String[] resources = request.getResources();
                    if (!voicePermissionRequested || !isTrustedVoiceOrigin(request.getOrigin()) || pendingVoiceRequest != null
                        || resources.length != 1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])) {
                        request.deny();
                        return;
                    }
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        voicePermissionRequested = false;
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        pendingVoiceRequest = request;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, VOICE_PERMISSION_REQUEST);
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingVoiceRequest == request) {
                    pendingVoiceRequest = null;
                    voicePermissionRequested = false;
                }
            }
        });

        LinearLayout rootLayout = new LinearLayout(this);
        rootLayout.setOrientation(LinearLayout.VERTICAL);
        rootLayout.setBackgroundColor(Color.rgb(7, 11, 22));
        rootLayout.setFitsSystemWindows(false);

        FrameLayout contentWrap = new FrameLayout(this);
        contentWrap.addView(webView, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        networkErrorView = createNetworkErrorView();
        contentWrap.addView(networkErrorView, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        LinearLayout.LayoutParams webLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1.0f);
        rootLayout.addView(contentWrap, webLp);

        bannerBar = createBottomBannerBar();
        LinearLayout.LayoutParams bannerLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52));
        rootLayout.addView(bannerBar, bannerLp);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            bannerBar.setOnApplyWindowInsetsListener((v, insets) -> {
                int navBottom = insets.getInsets(WindowInsets.Type.navigationBars()).bottom;
                v.setPadding(0, 0, 0, Math.max(0, navBottom));
                LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) v.getLayoutParams();
                int wanted = dp(52) + Math.max(0, navBottom);
                if (lp.height != wanted) {
                    lp.height = wanted;
                    v.setLayoutParams(lp);
                }
                return insets;
            });
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            rootLayout.setOnApplyWindowInsetsListener((v, insets) -> {
                int imeBottom = insets.getInsets(WindowInsets.Type.ime()).bottom;
                boolean nextKbd = imeBottom > dp(48);
                v.setPadding(0, 0, 0, Math.max(0, imeBottom));
                if (keyboardVisible != nextKbd) {
                    keyboardVisible = nextKbd;
                    updateBannerVisibility();
                    notifyJs("window.__onBoltaengKeyboardState && window.__onBoltaengKeyboardState(" + nextKbd + ");");
                }
                return WindowInsets.CONSUMED;
            });
        }

        setContentView(rootLayout);
        updateBannerVisibility();
        hideSystemBars();
        initBillingClient();
        initAdMob();
        webView.loadUrl(GAME_URL);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != DEVICE_ACCOUNT_REQUEST) return;
        String provider = pendingAccountProvider != null ? pendingAccountProvider : "google";
        pendingAccountProvider = null;
        String accountEmail = null;
        if (resultCode == Activity.RESULT_OK && data != null) {
            accountEmail = data.getStringExtra(AccountManager.KEY_ACCOUNT_NAME);
        }
        try {
            org.json.JSONObject obj = new org.json.JSONObject();
            obj.put("provider", provider);
            if (accountEmail == null || accountEmail.trim().isEmpty()) {
                obj.put("ok", false);
                obj.put("code", "cancelled");
                obj.put("message", "계정 선택을 취소했습니다.");
            } else {
                String email = accountEmail.trim();
                String uid = shortSha256(provider + ":" + email.toLowerCase(java.util.Locale.ROOT));
                SharedPreferences prefs = getSharedPreferences(ACCOUNT_PREFS, Context.MODE_PRIVATE);
                prefs.edit()
                    .putString("uid_" + provider, uid)
                    .putString("label_" + provider, email)
                    .apply();
                obj.put("ok", true);
                obj.put("provider", provider);
                obj.put("uid", uid);
                obj.put("email", email);
                obj.put("displayName", email.split("@")[0]);
            }
            emitAuthResult(obj.toString());
        } catch (Exception ignored) {}
        hideSystemBars();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != VOICE_PERMISSION_REQUEST) return;
        PermissionRequest request = pendingVoiceRequest;
        pendingVoiceRequest = null;
        if (request == null) return;
        if (voicePermissionRequested && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED
            && !isFinishing() && isTrustedVoiceOrigin(request.getOrigin())) {
            voicePermissionRequested = false;
            request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else {
            voicePermissionRequested = false;
            request.deny();
        }
    }

    @Override
    protected void onPause() {
        if (bannerAdView != null) bannerAdView.pause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (bannerAdView != null && !isAdsRemovedPref()) bannerAdView.resume();
        restoreOwnedPurchases();
        updateBannerVisibility();
        hideSystemBars();
    }

    @Override
    protected void onDestroy() {
        denyPendingVoiceRequest();
        if (billingClient != null) {
            try { billingClient.endConnection(); } catch (Exception ignored) {}
            billingClient = null;
        }
        if (bannerAdView != null) {
            try { bannerAdView.destroy(); } catch (Exception ignored) {}
            bannerAdView = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    public void onBackPressed() {
        if (networkErrorView != null && networkErrorView.getVisibility() == View.VISIBLE) {
            confirmExit();
        } else if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            confirmExit();
        }
    }

    private void confirmExit() {
        new AlertDialog.Builder(this)
            .setMessage("게임을 종료할까요? 진행 중인 대전은 중단될 수 있습니다.")
            .setNegativeButton("취소", null)
            .setPositiveButton("종료", (dialog, which) -> finish())
            .show();
    }
}
