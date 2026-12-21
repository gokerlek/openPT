import Foundation

// Rekorlar: sunucudaki `session-records.ts`. Hareketin ilk kaydı başlangıçtır, rekor sayılmaz; eşitlik rekor değildir.

public struct RepPoint: Codable, Equatable, Sendable { public var kg: Double; public var reps: Int }

/// Tahmini en yüksek tek tekrar (Epley); yalnız 1–12 tekrar.
public func oneRepMax(kg: Double, reps: Int) -> Double? {
    guard kg > 0, (1...12).contains(reps) else { return nil }
    return reps == 1 ? kg : jsRound(kg * (1 + Double(reps) / 30) * 100) / 100
}

private func centi(_ kg: Double) -> Int { Int(jsRound(kg * 100)) }

public struct ExerciseBest: Equatable, Sendable {
    public struct Row: Sendable {
        public var kg: Double?; public var reps: Int?; public var seconds: Int?
        public init(kg: Double?, reps: Int?, seconds: Int?) { (self.kg, self.reps, self.seconds) = (kg, reps, seconds) }
    }
    /// Ağırlık (santigram) başına en çok tekrar.
    private var byWeight: [Int: Int] = [:]
    private var seconds = 0
    /// 12 tekrarın üstündeki set, aynı ağırlıkta geçerli tahmini gizlemesin.
    private var strongest: RepPoint?

    public init(_ sets: [Row] = []) {
        for set in sets {
            if let time = set.seconds { seconds = max(seconds, time) } else if let reps = set.reps, reps >= 1 {
                let kg = set.kg ?? 0
                byWeight[centi(kg)] = max(byWeight[centi(kg)] ?? 0, reps)
                strongest = Self.stronger(strongest, RepPoint(kg: kg, reps: reps))
            }
        }
    }

    public static func + (a: Self, b: Self) -> Self {
        var out = a
        out.byWeight.merge(b.byWeight, uniquingKeysWith: max)
        out.seconds = max(a.seconds, b.seconds)
        out.strongest = b.strongest.map { stronger(a.strongest, $0) } ?? a.strongest
        return out
    }

    private static func stronger(_ a: RepPoint?, _ b: RepPoint) -> RepPoint? {
        guard let new = oneRepMax(kg: b.kg, reps: b.reps) else { return a }
        guard let a, let old = oneRepMax(kg: a.kg, reps: a.reps) else { return b }
        return centi(new) != centi(old) ? (new > old ? b : a) : (b.kg > a.kg ? b : a)
    }

    private var heaviest: RepPoint? { byWeight.filter { $0.key > 0 }.max { $0.key < $1.key }.map { RepPoint(kg: Double($0.key) / 100, reps: $0.value) } }

    /// Öncekilere göre kırılan rekorlar, önem sırasıyla.
    public func records(over before: ExerciseBest) -> [RecordHit] {
        var hits: [RecordHit] = []
        if let now = heaviest, let old = before.heaviest, now.kg > old.kg { hits.append(.heaviest(now: now, before: old)) }
        if let now = strongest, let old = before.strongest,
           let a = oneRepMax(kg: now.kg, reps: now.reps), let b = oneRepMax(kg: old.kg, reps: old.reps), centi(a) > centi(b) {
            hits.append(.oneRepMax(now: now, before: old, gainPct: Int(jsRound((a - b) / b * 100))))
        }
        if let (key, reps) = byWeight.sorted(by: { $0.key > $1.key }).first(where: { key, reps in before.byWeight[key].map { reps > $0 } ?? false }) {
            let kg = Double(key) / 100
            hits.append(.reps(now: .init(kg: kg, reps: reps), before: .init(kg: kg, reps: before.byWeight[key]!)))
        }
        if before.seconds > 0, seconds > before.seconds { hits.append(.seconds(now: seconds, before: before.seconds)) }
        return hits
    }
}

public enum RecordHit: Equatable, Sendable {
    case heaviest(now: RepPoint, before: RepPoint)
    case oneRepMax(now: RepPoint, before: RepPoint, gainPct: Int)
    /// Aynı ağırlıkta daha çok tekrar; 0 kg ağırlıksız.
    case reps(now: RepPoint, before: RepPoint)
    case seconds(now: Int, before: Int)
}

extension RecordHit: Decodable {
    private enum Key: CodingKey { case kind, now, before, gainPct }
    public init(from decoder: any Decoder) throws {
        let box = try decoder.container(keyedBy: Key.self)
        let kind = try box.decode(String.self, forKey: .kind)
        if kind == "seconds" { self = .seconds(now: try box.decode(Int.self, forKey: .now), before: try box.decode(Int.self, forKey: .before)); return }
        let now = try box.decode(RepPoint.self, forKey: .now), before = try box.decode(RepPoint.self, forKey: .before)
        switch kind {
        case "heaviest": self = .heaviest(now: now, before: before)
        case "e1rm": self = .oneRepMax(now: now, before: before, gainPct: try box.decode(Int.self, forKey: .gainPct))
        case "reps": self = .reps(now: now, before: before)
        default: throw DecodingError.dataCorruptedError(forKey: .kind, in: box, debugDescription: kind)
        }
    }
}
