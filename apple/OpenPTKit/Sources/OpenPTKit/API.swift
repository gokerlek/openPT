import Foundation

public enum APIError: Error, Equatable, Sendable {
    case badAddress
    case offline
    /// Koç erişimi kapattı ya da oturum bitti.
    case signedOut
    /// Bu hesap kayıtlı değil.
    case accountNotFound
    /// Antrenman silinmiş.
    case deleted
    /// Başka cihazda bitirilmiş.
    case finishedElsewhere(SessionDoc)
    /// Geçici: biraz sonra yeniden.
    case retry(after: TimeInterval?)
    case rejected(status: Int, message: String?)
    case unreadable
}

public enum SignInProvider: String, Codable, Sendable { case google, apple }

public struct Account: Codable, Equatable, Sendable {
    public var role: String
    public var clientId: String?
    public var name: String
    public var locale: String?
}

public struct SavedSession: Decodable, Equatable, Sendable {
    public var doc: SessionDoc
    /// Sunucu daha seyrek gönderim istiyor.
    public var slow: Bool?
    /// Antrenman daha önce bitirilmişti; gönderilen belge yazılmadı.
    var already: Bool?
}

/// Koçun kendi sunucusuyla konuşan istemci. Oturum çerezdedir; istek yalnız bu sunucuya gider.
public struct APIClient: Sendable {
    public typealias Transport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

    public let origin: URL
    private let language: String
    private let transport: Transport

    public init(address: String, language: String, transport: @escaping Transport = APIClient.network) throws {
        origin = try Self.origin(address)
        self.language = language
        self.transport = transport
    }

    /// Yönlendirme izlenmez: oturum başka bir sunucuya taşınmasın.
    public static let network: Transport = { try await URLSession.shared.data(for: $0, delegate: NoRedirect()) }

    /// Yazılan adresten sunucunun kökü; yalnız https (geliştirmede bu bilgisayar).
    static func origin(_ address: String) throws -> URL {
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: text.contains("://") ? text : "https://" + text),
              let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(), !host.isEmpty, parts.user == nil, parts.password == nil,
              scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { throw APIError.badAddress }
        var out = URLComponents()
        // Varsayılan kapı yazılmaz: sunucu kökeni onsuz bilir.
        (out.scheme, out.host, out.port) = (scheme, host, parts.port == (scheme == "https" ? 443 : 80) ? nil : parts.port)
        guard let url = out.url else { throw APIError.badAddress }
        return url
    }

    public func signIn(provider: SignInProvider, idToken: String, nonce: String) async throws -> Account {
        try await send("POST", "/api/app/giris", body: ["provider": provider.rawValue, "idToken": idToken, "nonce": nonce])
    }
    public func account() async throws -> Account { try await send("GET", "/api/app/oturum") }

    /// Günün antrenmanı; `dayId` verilmezse bugüne atanmış olan.
    public func workout(dayId: String? = nil) async throws -> WorkoutToday {
        try await send("GET", "/api/me/workout", query: dayId.map { [URLQueryItem(name: "day", value: $0)] } ?? [])
    }

    /// Bugünün yeni toplamını yudum olarak döner.
    public func save(water: [SipTap]) async throws -> Int {
        struct Total: Decodable { var sips: Int }
        let total: Total = try await send("POST", "/api/me/water", body: ["taps": water])
        return total.sips
    }

    public func session(_ id: String) async throws -> SavedSession { try await send("GET", "/api/me/sessions/\(id)") }
    public func save(_ doc: SessionDoc) async throws -> SavedSession { try await send("PUT", "/api/me/sessions/\(doc.id)", body: doc) }

    /// Başka cihazda daha önce bitirildiyse ve burada orada olmayan set varsa `finishedElsewhere`: "Bu setler de eklensin mi?"
    /// diye sorulur, evetse `addSets`.
    public func finish(_ doc: SessionDoc) async throws -> SavedSession {
        let saved: SavedSession = try await send("POST", "/api/me/sessions/\(doc.id)/finish", body: ["doc": doc])
        if saved.already == true, doc.setsMissing(from: saved.doc) > 0 { throw APIError.finishedElsewhere(saved.doc) }
        return saved
    }

    /// Bitmiş antrenmana buradaki setleri ekler; aynı set iki kez eklenmez.
    public func addSets(of doc: SessionDoc) async throws -> SavedSession {
        struct Patch: Encodable { var writer: String; var addSets: [SessionEntry] }
        return try await send("PATCH", "/api/me/sessions/\(doc.id)", body: Patch(writer: doc.writer, addSets: doc.entries))
    }

    private struct Failure: Decodable { var error: String?; var code: String?; var reason: String?; var doc: SessionDoc? }

    private func send<T: Decodable>(_ method: String, _ path: String, query: [URLQueryItem] = [], body: (any Encodable & Sendable)? = nil) async throws -> T {
        let url = origin.appending(path: path)
        var request = URLRequest(url: query.isEmpty ? url : url.appending(queryItems: query), timeoutInterval: 30)
        request.httpMethod = method
        request.setValue(language, forHTTPHeaderField: "Accept-Language")
        if method != "GET" {
            // Sunucu yazma isteğini yalnız kendi kökeninden kabul eder.
            request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let body { request.httpBody = try JSONEncoder().encode(body) }

        let data: Data, response: URLResponse
        do { (data, response) = try await transport(request) } catch let error as URLError where error.code != .cancelled { throw APIError.offline }
        guard let http = response as? HTTPURLResponse else { throw APIError.unreadable }
        if (200..<300).contains(http.statusCode) {
            guard let value = try? JSONDecoder().decode(T.self, from: data) else { throw APIError.unreadable }
            return value
        }
        let failure = try? JSONDecoder().decode(Failure.self, from: data)
        switch http.statusCode {
        case 401 where failure?.code != "token_invalid": throw APIError.signedOut
        case 404 where failure?.code == "account_not_found": throw APIError.accountNotFound
        case 409: if let doc = failure?.doc, failure?.reason == "finished" { throw APIError.finishedElsewhere(doc) }
        case 410: throw APIError.deleted
        case 429, 500...: throw APIError.retry(after: http.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init))
        default: break
        }
        throw APIError.rejected(status: http.statusCode, message: failure?.error)
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
}
