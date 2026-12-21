import Foundation

// Ağırlık adımları: sunucudaki `progression.ts` ile aynı ızgara. Düğme, saat tekerleği ve öneri aynı adımı kullanır.

public enum TrackingType: String, Codable, Sendable {
    case weightReps = "weight_reps", bodyweightReps = "bodyweight_reps", duration
}

public struct LoadSpec: Codable, Equatable, Sendable {
    public var trackingType: TrackingType
    public var loadStepKg: Double
    public var minLoadKg: Double
    public var maxLoadKg: Double?
    public var loadsKg: [Double]?

    /// Yaklaşık %5 aşağı, en az bir adım.
    func decreased(_ kg: Double) -> Double { Grid(self)?.below(kg, target: kg * (1 - 0.05)) ?? kg }

    func percent(_ pct: Double?, ofTop top: Double) -> Double {
        guard let pct, pct < 100, trackingType == .weightReps, let grid = Grid(self) else { return top }
        return min(top, grid.floor(clean(top * pct / 100)))
    }
}

/// JavaScript'in `Math.round`'u: yarım yukarı.
func jsRound(_ x: Double) -> Double { (x + 0.5).rounded(.down) }
/// Kayan nokta artıklarını temizler.
func clean(_ kg: Double) -> Double { jsRound(kg * 1000) / 1000 }

/// Aletin gerçekten ayarlanabilen ağırlıkları: sabit adım ya da ağırlık listesi. Ağırlıksız alette yok.
struct Grid {
    private enum Kind { case list([Double]); case step(base: Double, step: Double, last: Double) }
    private let kind: Kind

    init?(_ spec: LoadSpec) {
        if let loads = spec.loadsKg, !loads.isEmpty {
            kind = .list(Set(loads.map(clean)).sorted())
        } else if spec.loadStepKg > 0 {
            let last = spec.maxLoadKg.map { max(0, clean(($0 - spec.minLoadKg) / spec.loadStepKg).rounded(.down)) } ?? .infinity
            kind = .step(base: spec.minLoadKg, step: spec.loadStepKg, last: last)
        } else { return nil }
    }

    private func at(_ index: Double, _ base: Double, _ step: Double, _ last: Double) -> Double { clean(base + min(max(index, 0), last) * step) }

    func floor(_ kg: Double) -> Double {
        switch kind {
        case .list(let loads): loads.last { $0 <= kg + 1e-9 } ?? loads[0]
        case .step(let base, let step, let last): at(clean((kg - base) / step).rounded(.down), base, step, last)
        }
    }

    func up(_ kg: Double, _ n: Int) -> Double {
        switch kind {
        case .list(let loads):
            let above = loads.filter { $0 > kg + 1e-9 }
            return above.isEmpty ? loads.last! : above[min(n, above.count) - 1]
        case .step(let base, let step, let last):
            return at(max(clean((kg - base) / step).rounded(.down) + 1, 0) + Double(n) - 1, base, step, last)
        }
    }

    func below(_ kg: Double, target: Double) -> Double {
        switch kind {
        case .list(let loads):
            let lower = loads.filter { $0 < kg - 1e-9 }
            guard let first = lower.first else { return kg }
            return lower.reduce(first) { abs($1 - target) <= abs($0 - target) ? $1 : $0 }
        case .step(let base, let step, let last):
            let highest = min(clean((kg - base) / step).rounded(.up) - 1, last)
            return highest < 0 ? kg : at(min(jsRound(clean((target - base) / step)), highest), base, step, last)
        }
    }

    /// Düğme ya da tekerlek: `steps` adım yukarı (eksi: aşağı); sınırda durur.
    func moved(_ kg: Double, by steps: Int) -> Double {
        if steps > 0 { return max(kg, up(kg, steps)) }
        var out = kg
        for _ in 0..<(-steps) {
            let lower = below(out, target: out)
            if lower == out { break }
            out = lower
        }
        return out
    }
}

/// Hedefin çok üstünde mi: hedef + (%20 ya da 5 kg, hangisi büyükse).
func isOverload(target: Double, entered: Double) -> Bool { entered > clean(target + max(target * 0.2, 5)) }
