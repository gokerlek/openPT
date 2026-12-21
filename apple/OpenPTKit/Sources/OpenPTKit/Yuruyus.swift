import Foundation

// Yürüyüş ve koşu: canlı süre, tempo önerisi, kalori.

/// Duraklatılabilen canlı süre. Başlangıç anından sayar, ekran kapansa da sürer.
public struct ActivityClock: Codable, Equatable, Sendable {
    private var saved: TimeInterval = 0
    private var since: TimeInterval?
    public init() {}
    public var isRunning: Bool { since != nil }
    public mutating func start(at now: TimeInterval) { if since == nil { since = now } }
    public mutating func pause(at now: TimeInterval) { saved = elapsed(at: now); since = nil }
    public func elapsed(at now: TimeInterval) -> TimeInterval { saved + max(0, now - (since ?? now)) }
}

public enum PaceCue: Equatable, Sendable { case speedUp, slowDown, easeOff }

/// Nabza göre tempo önerisi. Kapatılabilir; uyarı sınırı aşılınca `easeOff` her durumda gelir.
public struct PaceCoach: Sendable {
    public var suggestions: Bool
    private let target: ClosedRange<Int>
    private let alert: Int
    private var zone: PaceCue?
    private var zoneSince: TimeInterval = 0
    private var lastCueAt: TimeInterval?
    private var lastCue: PaceCue?

    private static let warmup = 180.0, steady = 10.0, repeatAfter = 60.0, alertSteady = 5.0
    /// Bunun altında danışan duruyor (ışıkta bekliyor) sayılır, m/sn.
    private static let moving = 0.5

    public init(target: ClosedRange<Int>, alert: Int, suggestions: Bool = true) {
        (self.target, self.alert, self.suggestions) = (target, alert, suggestions)
    }

    /// `at`: başlangıçtan beri geçen saniye, `speed`: m/sn. Söylenecek bir şey varsa döner.
    public mutating func update(bpm: Int?, speed: Double, at now: TimeInterval) -> PaceCue? {
        let new = bpm.flatMap { zone($0, speed) }
        if new != zone { (zone, zoneSince) = (new, now) }
        guard let new else { return nil }
        let urgent = new == .easeOff
        guard urgent || (suggestions && now >= Self.warmup) else { return nil }
        guard now - zoneSince >= (urgent ? Self.alertSteady : Self.steady) else { return nil }
        if new == lastCue, let lastCueAt, now - lastCueAt < Self.repeatAfter { return nil }
        (lastCue, lastCueAt) = (new, now)
        return new
    }

    private func zone(_ bpm: Int, _ speed: Double) -> PaceCue? {
        if bpm > alert { return .easeOff }
        guard speed >= Self.moving else { return nil }
        return bpm < target.lowerBound ? .speedUp : bpm > target.upperBound ? .slowDown : nil
    }
}

/// ACSM denklemi; süre, mesafe ya da kilo yoksa yok.
public func walkKcal(seconds: Int?, distanceM: Int?, inclinePct: Double?, bodyMassKg: Double?) -> Int? {
    guard let seconds, let distanceM, let inclinePct, let bodyMassKg, seconds > 0, distanceM > 0, bodyMassKg > 0 else { return nil }
    let minutes = Double(seconds) / 60, speed = Double(distanceM) / minutes, grade = inclinePct / 100
    let vo2 = speed <= 100 ? 0.1 * speed + 1.8 * speed * grade + 3.5 : 0.2 * speed + 0.9 * speed * grade + 3.5
    return Int(jsRound(vo2 * bodyMassKg / 1000 * 5 * minutes))
}
