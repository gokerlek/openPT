import Foundation

/// Günün suyu, yudum yudum. Gönderilmemiş yudumlar telefonda bekler; aynı yudumu iki kez göndermek zararsızdır.
public struct WaterLog: Codable, Equatable, Sendable {
    private var confirmed: Int
    public private(set) var pending: [WaterTap] = []
    public var count: Int { max(0, confirmed + pending.reduce(0) { $0 + $1.d }) }

    public init(serverCount: Int = 0) { confirmed = serverCount }

    /// Artı ya da eksi bir yudum; sıfırın altına inmez.
    @discardableResult
    public mutating func sip(_ d: Int, at date: Date) -> WaterTap? {
        if d < 0 && count == 0 { return nil }
        let tap = WaterTap(id: ID.make("wt", 8, taken: Set(pending.map(\.id))), d: d < 0 ? -1 : 1, at: ISO.text(date))
        pending.append(tap)
        return tap
    }

    public mutating func confirm(_ sent: [WaterTap], serverCount: Int) {
        let ids = Set(sent.map(\.id))
        pending.removeAll { ids.contains($0.id) }
        confirmed = serverCount
    }
}

/// Antrenmanın gönderim sırası: uçta tek istek, iki yazma arası en az 15 sn, hatada artan bekleme. Saniye cinsinden.
/// Belgenin kendisi `Workout`'tadır; burada yalnız neyin gittiği tutulur, uygulama kapanırsa yarım istek yeniden gider.
public struct Outbox: Codable, Equatable, Sendable {
    public struct Ticket: Sendable { fileprivate let rev: Int }

    private var rev = 0
    private var ackedRev = 0
    private var lastSentAt: TimeInterval?
    private var slow = false
    private var retryAt: TimeInterval?
    private var attempt = 0
    private var sending = false

    private enum CodingKeys: CodingKey { case rev, ackedRev, lastSentAt, slow, retryAt, attempt }
    public init() {}

    public var hasUnsent: Bool { rev > ackedRev }
    public mutating func changed() { rev += 1 }

    /// Kaç saniye sonra gönderilmeli; gönderilecek bir şey yoksa ya da istek sürüyorsa yok.
    public func delay(at now: TimeInterval) -> TimeInterval? {
        guard hasUnsent, !sending else { return nil }
        return max(0, retryAt.map { $0 - now } ?? lastSentAt.map { $0 + (slow ? 60 : 15) - now } ?? 0)
    }

    public mutating func begin(at now: TimeInterval) -> Ticket {
        (sending, lastSentAt) = (true, now)
        return Ticket(rev: rev)
    }

    public mutating func succeeded(_ ticket: Ticket, slow: Bool) {
        (sending, retryAt, attempt, self.slow) = (false, nil, 0, slow)
        ackedRev = max(ackedRev, ticket.rev)
    }

    /// 5 sn'den başlayıp ikiye katlanır, en çok 5 dakika; sunucu süre söylediyse o.
    public mutating func failed(_ ticket: Ticket, at now: TimeInterval, retryAfter: TimeInterval?, random: Double = .random(in: 0...1)) {
        sending = false
        let wait = min(300, 5 * pow(2, Double(min(attempt, 10)))) * (0.8 + 0.4 * random)
        retryAt = now + max(retryAfter ?? 0, wait)
        attempt += 1
    }
}
