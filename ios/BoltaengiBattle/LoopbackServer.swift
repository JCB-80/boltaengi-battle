import Foundation
import Network

/// 번들된 게임 정적 자산만 127.0.0.1 고정 포트로 서빙한다.
/// 고정 오리진이라 WKWebView의 localStorage(닉네임·진행도)가 재실행 사이에 유지된다.
/// ES module + importmap은 file:// 에서 CORS로 막히므로 반드시 http 오리진이 필요하다.
final class LoopbackServer {
    static let port: UInt16 = 43191
    private let queue = DispatchQueue(label: "kr.hamankorea.boltaengi.web-assets")
    private var listener: NWListener?
    private var didCompleteStart = false

    func start(completion: @escaping (Result<URL, Error>) -> Void) {
        guard let port = NWEndpoint.Port(rawValue: Self.port),
              let root = Bundle.main.resourceURL?.appendingPathComponent("Web", isDirectory: true),
              FileManager.default.fileExists(atPath: root.appendingPathComponent("index.html").path)
        else {
            completion(.failure(NSError(domain: "BoltaengiAssets", code: 1)))
            return
        }

        do {
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port)
            let listener = try NWListener(using: parameters)
            self.listener = listener
            listener.stateUpdateHandler = { [weak self, weak listener] state in
                guard let self = self, !self.didCompleteStart else { return }
                switch state {
                case .ready:
                    self.didCompleteStart = true
                    let url = URL(string: "http://127.0.0.1:\(Self.port)/index.html")!
                    DispatchQueue.main.async { completion(.success(url)) }
                case .waiting(let error), .failed(let error):
                    self.didCompleteStart = true
                    listener?.cancel()
                    DispatchQueue.main.async { completion(.failure(error)) }
                default:
                    break
                }
            }
            listener.newConnectionHandler = { [weak self] connection in
                guard let self = self else { connection.cancel(); return }
                connection.start(queue: self.queue)
                self.queue.asyncAfter(deadline: .now() + 15) { connection.cancel() }
                self.readRequest(connection, buffer: Data(), root: root)
            }
            listener.start(queue: queue)
        } catch {
            completion(.failure(error))
        }
    }

    deinit { listener?.cancel() }

    private func readRequest(_ connection: NWConnection, buffer: Data, root: URL) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [weak self] data, _, complete, error in
            guard let self = self, error == nil else { connection.cancel(); return }
            var received = buffer
            if let data = data { received.append(data) }
            guard received.count <= 16_384 else {
                self.respond(connection, status: "431 Request Header Fields Too Large")
                return
            }
            if received.range(of: Data("\r\n\r\n".utf8)) != nil {
                self.serve(connection, request: received, root: root)
            } else if complete {
                connection.cancel()
            } else {
                self.readRequest(connection, buffer: received, root: root)
            }
        }
    }

    private func serve(_ connection: NWConnection, request: Data, root: URL) {
        guard let text = String(data: request, encoding: .utf8) else {
            respond(connection, status: "400 Bad Request"); return
        }
        let lines = text.components(separatedBy: "\r\n")
        let parts = (lines.first ?? "").split(separator: " ", omittingEmptySubsequences: true)
        guard parts.count == 3, parts[0] == "GET" || parts[0] == "HEAD",
              parts[2].hasPrefix("HTTP/1.") else {
            respond(connection, status: "400 Bad Request"); return
        }
        let headers = lines.dropFirst().reduce(into: [String: String]()) { result, line in
            guard let colon = line.firstIndex(of: ":") else { return }
            let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            result[name] = value
        }
        guard headers["host"]?.lowercased() == "127.0.0.1:\(Self.port)" else {
            respond(connection, status: "403 Forbidden"); return
        }
        let target = String(parts[1].split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0])
        guard let decoded = target.removingPercentEncoding, decoded.hasPrefix("/"),
              !decoded.contains("\\"), !decoded.contains("\0"),
              !decoded.split(separator: "/").contains(where: { $0 == "." || $0 == ".." })
        else {
            respond(connection, status: "400 Bad Request"); return
        }
        let relative = decoded == "/" ? "index.html" : String(decoded.dropFirst())
        let file = root.appendingPathComponent(relative).standardizedFileURL
        let rootPath = root.standardizedFileURL.path + "/"
        guard file.path.hasPrefix(rootPath),
              let contents = try? Data(contentsOf: file, options: [.mappedIfSafe]) else {
            respond(connection, status: "404 Not Found"); return
        }

        var body = contents
        var status = "200 OK"
        var extra = ["Accept-Ranges": "bytes"]
        if let requested = headers["range"] {
            guard let range = byteRange(requested, size: contents.count) else {
                respond(connection, status: "416 Range Not Satisfiable",
                        headers: ["Content-Range": "bytes */\(contents.count)"])
                return
            }
            body = contents.subdata(in: range)
            status = "206 Partial Content"
            extra["Content-Range"] = "bytes \(range.lowerBound)-\(range.upperBound - 1)/\(contents.count)"
        }
        extra["Content-Type"] = mimeType(file.pathExtension)
        extra["Content-Length"] = String(body.count)
        respond(connection, status: status, headers: extra, body: parts[0] == "HEAD" ? Data() : body)
    }

    private func byteRange(_ value: String, size: Int) -> Range<Int>? {
        guard size > 0, value.hasPrefix("bytes="), !value.contains(",") else { return nil }
        let parts = value.dropFirst(6).split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2 else { return nil }
        if parts[0].isEmpty {
            guard let suffix = Int(parts[1]), suffix > 0 else { return nil }
            return max(0, size - suffix)..<size
        }
        guard let start = Int(parts[0]), start >= 0, start < size else { return nil }
        let end: Int
        if parts[1].isEmpty {
            end = size - 1
        } else {
            guard let requestedEnd = Int(parts[1]), requestedEnd >= start else { return nil }
            end = min(size - 1, requestedEnd)
        }
        return start..<(end + 1)
    }

    private func mimeType(_ pathExtension: String) -> String {
        switch pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "svg": return "image/svg+xml"
        case "mp3": return "audio/mpeg"
        case "wav": return "audio/wav"
        case "glb": return "model/gltf-binary"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }

    private func respond(_ connection: NWConnection, status: String,
                         headers: [String: String] = [:], body: Data = Data()) {
        var allHeaders = headers
        if allHeaders["Content-Length"] == nil { allHeaders["Content-Length"] = String(body.count) }
        allHeaders["Connection"] = "close"
        allHeaders["Cache-Control"] = "no-store"
        let headerText = allHeaders.map { "\($0.key): \($0.value)" }.joined(separator: "\r\n")
        var response = Data("HTTP/1.1 \(status)\r\n\(headerText)\r\n\r\n".utf8)
        response.append(body)
        connection.send(content: response, completion: .contentProcessed { _ in connection.cancel() })
    }
}
