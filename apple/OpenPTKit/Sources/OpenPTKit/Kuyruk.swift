import Foundation

/// Sunucuya giden su kaydı: art arda içilen yudumlar tek kayıttır.
public struct SipTap: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var d: Int
    public var at: String
    public var u = "sip"
}

/// Bugünün suyu, yudum yudum. Gönderilmemiş yudumlar telefonda bekler; aynı kaydı iki kez göndermek zararsızdır.
public struct WaterLog: Codable, Equatable, Sendable {
    /// Sunucudaki `SIPS_PER_GLASS`.
    public static let sipsPerGlass = 10
    /// Bu kadar saniye içindeki yudumlar tek kayıtta toplanır.
    private static let joinWithin = 30_000.0
    /// Sunucunun sınırları: kayıtta 50 yudum, istekte 50 kayıt.
    private static let limit = 50

    private var confirmed: Int
    private var dayStart: Date
    /// Gönderilmiş ama yanıtı gelmemiş kayıtlar değişmez.
    private var sent: Set<String> = []
    public private(set) var pending: [SipTap] = []

    public var sips: Int { max(0, confirmed + pending.reduce(0) { $0 + (ISO.ms($1.at) >= dayStart.timeIntervalSince1970 * 1000 ? $1.d : 0) }) }
    public var glasses: Int { sips / Self.sipsPerGlass }
    /// Dolmakta olan bardaktaki yudum.
    public var sipsInGlass: Int { sips % Self.sipsPerGlass }

    public init(sips: Int, dayStart: Date) { (confirmed, self.dayStart) = (sips, dayStart) }

    /// Sunucunun yeni toplamı. Yanıtı gelmemiş yudum varsa uygulanmaz (`false`): toplam onu zaten içeriyor olabilir.
    /// Önce `batch` yeniden gönderilip `confirm` edilir.
    public mutating func startDay(_ start: Date, sips: Int) -> Bool {
        guard sent.isEmpty else { return false }
        (confirmed, dayStart) = (sips, start)
        return true
    }

    /// Artı ya da eksi bir yudum; sıfırın altına inmez.
    public mutating func sip(_ d: Int, at date: Date) {
        let step = d < 0 ? -1 : 1
        if step < 0 && sips == 0 { return }
        let at = ISO.text(date)
        if let last = pending.last, !sent.contains(last.id), ISO.ms(at) - ISO.ms(last.at) < Self.joinWithin,
           ISO.ms(last.at) >= dayStart.timeIntervalSince1970 * 1000, abs(last.d + step) <= Self.limit {
            pending[pending.count - 1].d += step
            if last.d + step == 0 { pending.removeLast() }
        } else {
            pending.append(SipTap(id: ID.make("wt", 8, taken: Set(pending.map(\.id))), d: step, at: at))
        }
    }

    /// Gönderilecek kayıtlar; yanıt gelene dek değişmezler.
    public mutating func batch() -> [SipTap] {
        let out = Array(pending.prefix(Self.limit))
        sent.formUnion(out.map(\.id))
        return out
    }

    /// `sips`: sunucunun bugün için söylediği toplam.
    public mutating func confirm(_ batch: [SipTap], sips: Int) {
        let ids = Set(batch.map(\.id))
        pending.removeAll { ids.contains($0.id) }
        sent.subtract(ids)
        confirmed = sips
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
