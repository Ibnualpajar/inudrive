import SwiftUI
import Network
import UIKit
import WebKit
import Photos
import UniformTypeIdentifiers

// Alamat web app diisi otomatis oleh GitHub Actions
let home = URL(string: Bundle.main.object(forInfoDictionaryKey: "TDWebURL") as! String)!

struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

@main
struct TeleDriveApp: App {
    var body: some Scene {
        WindowGroup {
            Web().ignoresSafeArea().preferredColorScheme(.dark)
        }
    }
}

struct Web: UIViewRepresentable {
    func makeCoordinator() -> Bridge { Bridge() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "photos")
        let web = WKWebView(frame: .zero, configuration: config)
        web.uiDelegate = context.coordinator
        web.navigationDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = UIColor(red: 0.067, green: 0.078, blue: 0.094, alpha: 1)
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.load(URLRequest(url: home))
        return web
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

@MainActor
final class Bridge: NSObject, WKScriptMessageHandlerWithReply, WKUIDelegate, WKNavigationDelegate {
    private var files: [String: URL] = [:]
    private let monitor = NWPathMonitor()

    override init() {
        super.init()
        monitor.start(queue: .global())
    }

    // MARK: jembatan galeri (hanya untuk halaman milik kita)
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == "https",
              message.frameInfo.securityOrigin.host.lowercased() == home.host?.lowercased(),
              let body = message.body as? [String: Any],
              let action = body["action"] as? String
        else { return (nil, "Ditolak") }
        let id = body["id"] as? String ?? ""
        do {
            switch action {
            case "list": return (try await list(), nil)
            case "open": return (try await open(id), nil)
            case "read":
                return (try read(id, offset: body["offset"] as? Int ?? 0, length: body["length"] as? Int ?? 0), nil)
            case "wifi":
                let path = monitor.currentPath
                return (path.status == .satisfied && path.usesInterfaceType(.wifi) && !path.isExpensive, nil)
            case "close":
                if let url = files.removeValue(forKey: id) { try? FileManager.default.removeItem(at: url) }
                return (true, nil)
            case "awake":
                UIApplication.shared.isIdleTimerDisabled = body["on"] as? Bool ?? false
                return (true, nil)
            default: return (nil, "Perintah tidak dikenal")
            }
        } catch {
            return (nil, error.localizedDescription)
        }
    }

    private func list() async throws -> [[String: Any]] {
        let status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        guard status == .authorized || status == .limited else {
            throw Failure("Izinkan akses Foto di Settings → TeleDrive")
        }
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        var out: [[String: Any]] = []
        PHAsset.fetchAssets(with: options).enumerateObjects { asset, _, _ in
            if asset.mediaType == .image || asset.mediaType == .video {
                out.append(["id": asset.localIdentifier])
            }
        }
        return out
    }

    private func open(_ id: String) async throws -> [String: Any] {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
            throw Failure("Foto tidak ditemukan")
        }
        let resources = PHAssetResource.assetResources(for: asset)
        // Utamakan versi hasil edit, kalau ada
        let wanted: [PHAssetResourceType] = asset.mediaType == .video ? [.fullSizeVideo, .video] : [.fullSizePhoto, .photo]
        guard let resource = wanted.compactMap({ type in resources.first { $0.type == type } }).first else {
            throw Failure("Data foto tidak tersedia")
        }
        var name = resources.first { $0.type == .photo || $0.type == .video }?.originalFilename ?? resource.originalFilename
        let type = UTType(resource.uniformTypeIdentifier)
        if let ext = type?.preferredFilenameExtension {
            name = (name as NSString).deletingPathExtension + "." + ext
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = true // unduh dari iCloud bila perlu
        try await PHAssetResourceManager.default().writeData(for: resource, toFile: url, options: options)
        files[id] = url
        let size = (try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.intValue ?? 0
        return [
            "name": name,
            "size": size,
            "type": type?.preferredMIMEType ?? "application/octet-stream",
            "date": (asset.creationDate ?? Date()).timeIntervalSince1970 * 1000
        ]
    }

    private func read(_ id: String, offset: Int, length: Int) throws -> String {
        guard let url = files[id] else { throw Failure("File belum dibuka") }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        try handle.seek(toOffset: UInt64(offset))
        return (try handle.read(upToCount: length) ?? Data()).base64EncodedString()
    }

    // MARK: hanya boleh membuka halaman milik kita
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        let url = action.request.url
        if url?.scheme == "blob" || url?.host?.lowercased() == home.host?.lowercased() { return .allow }
        return .cancel
    }

    // MARK: alert, confirm, prompt (WKWebView tidak menampilkannya sendiri)
    private func present(_ message: String, input: String? = nil, cancel: Bool) async -> (Bool, String?) {
        await withCheckedContinuation { done in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            if let input { alert.addTextField { $0.text = input } }
            if cancel {
                alert.addAction(UIAlertAction(title: "Batal", style: .cancel) { _ in done.resume(returning: (false, nil)) })
            }
            alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak alert] _ in
                done.resume(returning: (true, alert?.textFields?.first?.text))
            })
            let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
            var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController
            while let next = top?.presentedViewController { top = next }
            if let top { top.present(alert, animated: true) } else { done.resume(returning: (false, nil)) }
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
        _ = await present(message, cancel: false)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await present(message, cancel: true).0
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo) async -> String? {
        let (ok, text) = await present(prompt, input: defaultText ?? "", cancel: true)
        return ok ? text ?? "" : nil
    }
}
