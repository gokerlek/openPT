import Foundation

// Nabız ve dinlenme: sunucudaki `heart-rate.ts` ve `workout-rest.ts`. Tıbbi cihaz değildir. Zamanlar epoch ms.

public struct HeartLimits: Codable, Equatable, Sendable {
    public enum Source: String, Codable, Sendable { case pt, age, `default` }
    public var recovery: Int
    public var alert: Int
    public var source: Source

    /// Koçun girdiği → yaştan (208 − 0,7 × yaş) → genel değerler.
    public static func resolve(coach: (recovery: Int, alert: Int)?, age: Int?) -> HeartLimits {
        let range = 60...220
        if let coach, range.contains(coach.recovery), range.contains(coach.alert), coach.recovery < coach.alert {
            return .init(recovery: coach.recovery, alert: coach.alert, source: .pt)
        }
        if let age, (10...100).contains(age) {
            let top = 208 - 0.7 * Double(age)
            return .init(recovery: Int(jsRound(top * 0.65)), alert: Int(jsRound(top * 0.9)), source: .age)
        }
        return .init(recovery: 120, alert: 170, source: .default)
    }
}

public struct RestTick: Codable, Equatable, Sendable {
    public enum State: String, Codable, Sendable { case running, warn, hold, ended }
    public enum Event: String, Codable, Sendable { case warn, hold, end, alarm }
    public var remainingMs: Double
    public var overrunMs: Double
    public var state: State
    /// Halkanın dolu kısmı, 0–1.
    public var fraction: Double
    /// Şimdi çalınacak ses ve titreşimler.
    public var events: [Event]
}

/// Dinlenme sayacı. Zaman damgasıyla sayar: ekran kapansa da doğru kalır. Nabız yüksekse en çok 2 dakika uzar.
public struct RestTimer: Codable, Equatable, Sendable {
    public struct Heart: Sendable {
        public var bpm: Int?
        public var recovery: Int
        public init(bpm: Int?, recovery: Int) { (self.bpm, self.recovery) = (bpm, recovery) }
    }
    private struct Hold: Codable, Equatable, Sendable { var since: Double; var calmSince: Double?; var seenAt: Double }
    private enum HoldStep { case hold(Hold); case end(at: Double, high: Bool) }

    private static let late = 2000.0, warnAt = 10_000.0, extendMax = 120_000.0, calm = 3000.0, alarmEvery = 15_000.0, alarmMax = 3

    public let setId: String
    public private(set) var endsAt: Double
    public private(set) var total: Double
    private var warned = false
    private var endedAt: Double?
    private var alarms = 0
    private var lastAlarmAt: Double?
    /// Danışan gördü: alarm susar.
    public var acknowledged = false
    private var hold: Hold?
    private var holdFrom: Double?
    private var heartOff = false
    /// Süre doldu ama nabız inmedi.
    public private(set) var heartHigh = false

    public init(setId: String, seconds: Double, now: Double) {
        self.setId = setId
        endsAt = now + seconds * 1000
        total = seconds
    }

    /// ±15 saniye. Nabız beklenirken azaltmak beklemeyi bitirir.
    public mutating func adjust(by seconds: Double, now: Double) {
        let holding = hold != nil
        hold = nil
        heartHigh = false
        if holding && seconds < 0 { (endsAt, heartOff) = (now, true); return }
        endsAt = max(now + 1000, (holding ? now : endsAt) + seconds * 1000)
        let remaining = endsAt - now
        total = max(total, (remaining / 1000).rounded(.up))
        if remaining > Self.warnAt { warned = false }
        if endedAt != nil { (endedAt, alarms, lastAlarmAt, acknowledged) = (nil, 0, nil, false) }
    }

    public mutating func tick(now: Double, heart: Heart? = nil) -> RestTick {
        var remaining = endsAt - now
        if remaining > 0 {
            var events: [RestTick.Event] = []
            if remaining <= Self.warnAt && !warned {
                warned = true
                if remaining > Self.warnAt - Self.late { events = [.warn] }
            }
            return RestTick(remainingMs: remaining, overrunMs: 0, state: remaining <= Self.warnAt ? .warn : .running,
                            fraction: min(1, remaining / max(1, total * 1000)), events: events)
        }
        if endedAt == nil && !heartOff && (hold != nil || heart?.bpm != nil) {
            switch step(bpm: heart?.bpm, recovery: heart?.recovery ?? 0, now: now) {
            case .hold(let next):
                let events: [RestTick.Event] = hold == nil ? [.hold] : []
                (hold, holdFrom) = (next, next.since)
                return RestTick(remainingMs: remaining, overrunMs: 0, state: .hold, fraction: 0, events: events)
            case .end(let at, let high):
                (hold, endsAt) = (nil, at)
                if high { heartHigh = true }
                remaining = at - now
            }
        }
        var events: [RestTick.Event] = []
        if endedAt == nil {
            let isLate = -remaining > Self.late
            (warned, endedAt, lastAlarmAt) = (true, now, now)
            if isLate { alarms = Self.alarmMax } else { events = [.end] }
        } else if !acknowledged && alarms < Self.alarmMax, let last = lastAlarmAt, now - last >= Self.alarmEvery {
            // Ekran arkadayken biriken alarmlar dönüşte art arda çalmaz.
            let isLate = now - last - Self.alarmEvery > Self.late
            alarms = isLate ? Self.alarmMax : alarms + 1
            lastAlarmAt = now
            if !isLate { events = [.alarm] }
        }
        return RestTick(remainingMs: remaining, overrunMs: -remaining, state: .ended, fraction: 0, events: events)
    }

    private func step(bpm: Int?, recovery: Int, now: Double) -> HoldStep {
        let origin = holdFrom ?? endsAt
        guard let bpm else {
            guard let hold else { return .end(at: endsAt, high: false) }
            return .end(at: min(now, hold.seenAt, hold.since + Self.extendMax), high: false)
        }
        if hold == nil {
            if bpm <= recovery { return .end(at: endsAt, high: false) }
            if endsAt >= origin + Self.extendMax { return .end(at: endsAt, high: true) }
        }
        let current = hold ?? Hold(since: origin, calmSince: nil, seenAt: now)
        let calmSince = bpm <= recovery ? current.calmSince ?? now : nil
        let cap = current.since + Self.extendMax
        if let calmSince, calmSince + Self.calm <= min(now, cap) { return .end(at: calmSince + Self.calm, high: false) }
        if now >= cap { return .end(at: cap, high: calmSince == nil) }
        return .hold(Hold(since: current.since, calmSince: calmSince, seenAt: now - current.seenAt >= 1000 ? now : current.seenAt))
    }
}
