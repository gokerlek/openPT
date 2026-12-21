import Foundation
import Testing
@testable import OpenPTKit

private struct Reply { var status = 200; var body = "{}"; var headers: [String: String] = [:] }

private final class Server: @unchecked Sendable {
    let lock = NSLock()
    var requests: [URLRequest] = []
    let reply: @Sendable (URLRequest) throws -> Reply
    init(_ reply: @escaping @Sendable (URLRequest) throws -> Reply) { self.reply = reply }
    func client(_ address: String = "https://pt.example.com") throws -> APIClient {
        try APIClient(address: address, language: "tr") { request in
            self.lock.withLock { self.requests.append(request) }
            let reply = try self.reply(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: nil, headerFields: reply.headers)!
            return (Data(reply.body.utf8), response)
        }
    }
}

@Test func adresTemizlenirVeYalnizGuvenliAdresKabulEdilir() throws {
    #expect(try APIClient.origin("pt.example.com/giris?c=1") == URL(string: "https://pt.example.com"))
    #expect(try APIClient.origin(" https://PT.example.com:8443/ ") == URL(string: "https://pt.example.com:8443"))
    #expect(try APIClient.origin("http://localhost:3000") == URL(string: "http://localhost:3000"))
    for bad in ["", "http://pt.example.com", "ftp://pt.example.com", "https://a:b@pt.example.com", "http://localhost.evil.com"] {
        #expect(throws: APIError.badAddress) { try APIClient.origin(bad) }
    }
}

@Test func yazmaIstegiKokenVeJsonTasir() async throws {
    let server = Server { _ in Reply(body: #"{"role":"client","clientId":"c_00000001","name":"Deneme","locale":"tr"}"#) }
    let account = try await server.client().signIn(provider: .google, idToken: "belirtec", nonce: "n")
    #expect(account.name == "Deneme")
    let request = try #require(server.requests.first)
    #expect(request.url?.absoluteString == "https://pt.example.com/api/app/giris")
    #expect(request.httpMethod == "POST")
    #expect(request.value(forHTTPHeaderField: "Origin") == "https://pt.example.com")
    #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
}

@Test func kayitsizHesapAyriHatadir() async throws {
    let server = Server { _ in Reply(status: 404, body: #"{"error":"Hesap bulunamadı.","code":"account_not_found"}"#) }
    await #expect(throws: APIError.accountNotFound) { try await server.client().signIn(provider: .apple, idToken: "x", nonce: "n") }
}

@Test func hatalarAnlamliAyrilir() async throws {
    func failure(_ reply: Reply) async throws -> APIError? {
        let server = Server { _ in reply }
        do { _ = try await server.client().session("s_00000001"); return nil } catch let error as APIError { return error }
    }
    #expect(try await failure(Reply(status: 401)) == .signedOut)
    #expect(try await failure(Reply(status: 410)) == .deleted)
    #expect(try await failure(Reply(status: 429, headers: ["Retry-After": "30"])) == .retry(after: 30))
    #expect(try await failure(Reply(status: 502, body: "<html>")) == .retry(after: nil))
    #expect(try await failure(Reply(status: 400, body: #"{"error":"Olmaz"}"#)) == .rejected(status: 400, message: "Olmaz"))
}

@Test func baglantiKopuncaYenidenDenenebilir() async throws {
    let server = Server { _ in throw URLError(.notConnectedToInternet) }
    await #expect(throws: APIError.offline) { try await server.client().session("s_00000001") }
}

@Test func girisOturumuBaskaSunucuyaYonlendirilmez() async throws {
    let server = Server { _ in Reply(status: 302, headers: ["Location": "https://evil.example"]) }
    await #expect(throws: APIError.rejected(status: 302, message: nil)) { try await server.client().account() }
}

@Test func gunPlaniVeSuOkunur() async throws {
    let server = Server { request in
        request.url?.path == "/api/me/water"
            ? Reply(body: #"{"file":1,"sips":12}"#)
            : Reply(body: #"{"today":"2026-12-22","timeZone":"Europe/Istanbul","day":null,"water":{"file":1,"sips":11,"sessions":2},"active":null,"extras":{}}"#)
    }
    let client = try server.client()
    let today = try await client.workout(dayId: "d_000001")
    #expect(today.water == .init(sips: 11, sessions: 2))
    #expect(today.day == nil)
    #expect(server.requests[0].url?.query() == "day=d_000001")
    var water = WaterLog(sips: today.water.sips, dayStart: .distantPast)
    water.sip(1, at: .now)
    let batch = water.batch()
    #expect(try await client.save(water: batch) == 12)
}
