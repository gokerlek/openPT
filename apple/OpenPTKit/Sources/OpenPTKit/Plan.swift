import Foundation

// Sunucunun gönderdiği gün planı (`GET /api/me/workout`). Uygulamanın kullanmadığı alanlar okunmaz.

public enum BlockKind: String, Codable, Sendable { case single, superset, circuit, complex }
public enum CardioKind: String, Codable, Sendable { case walk, machine }

public struct TemplateRow: Codable, Equatable, Sendable {
    public var id: String
    public var exerciseId: String
    public var sets: [SetTarget]
    public var note: String?
}

public struct TemplateBlock: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var kind: BlockKind
    public var restSeconds: Double
    public var transitionSeconds: Double?
    public var rows: [TemplateRow]
}

public struct PlannedSet: Codable, Equatable, Sendable {
    public var weightKg: Double
    public var target: Int
    public var amrap: Bool
    public var loadPct: Double?
    public var setIndex: Int
}

public struct SessionPlan: Codable, Equatable, Sendable {
    public var sets: [PlannedSet]
    public var topWeightKg: Double
    public var reason: String
}

public struct PreviousSet: Codable, Equatable, Sendable {
    public var setIndex: Int
    public var kg: Double?
    public var value: Int
    public var distanceM: Int?
    public var inclinePct: Double?
}

public struct WorkoutRow: Codable, Equatable, Sendable {
    public struct Rule: Codable, Equatable, Sendable { public var scheme: String; public var targetRir: Int }
    public struct Warmup: Codable, Equatable, Sendable { public var kg: Double; public var reps: Int }

    public var rowId: String
    public var blockId: String
    public var exerciseId: String
    public var title: String
    public var trackingType: TrackingType
    public var cardio: CardioKind?
    public var deviceId: String?
    public var spec: LoadSpec
    public var rule: Rule
    public var plan: SessionPlan
    public var lastTime: [PreviousSet]
    public var note: String?
    public var warmups: [Warmup]?
    public var setupNote: String?
    public var stage: String?
    /// Bugünün yoklaması planı hafifletti (`pain`, `readiness`).
    public var adjusted: String?

    var carriesLastTime: Bool { adjusted == nil && plan.reason != "lighten" }
    func last(_ setIndex: Int) -> PreviousSet? { carriesLastTime ? lastTime.first { $0.setIndex == setIndex } : nil }
}

/// Muadil ya da eklenen hareketin planı.
public struct ExtraRow: Codable, Equatable, Sendable {
    public var exerciseId: String
    public var row: WorkoutRow
    public var template: TemplateRow
    public var restSeconds: Double?
}

public struct WorkoutDay: Codable, Equatable, Sendable {
    public var dayId: String
    public var dayName: String
    public var phaseId: String
    public var revision: Int
    public var source: String?
    public var programId: String?
    public var programName: String?
    public var plannedDayId: String?
    public var plannedDayName: String?
    public var blocks: [TemplateBlock]
    public var rows: [String: WorkoutRow]
    public var bodyMassKg: Double?

    func template(_ rowId: String) -> TemplateRow? { blocks.lazy.flatMap(\.rows).first { $0.id == rowId } }
    func unitKey(ofRow rowId: String) -> String? { blocks.first { $0.rows.contains { $0.id == rowId } }?.id }

    /// Günün etkin hâli: muadil satırın yerinde, eklenen hareket sonda, bugün silinen setler planda yok.
    func effective(_ doc: SessionDoc, extras: [String: ExtraRow], dropped: [String: [Int]]) -> WorkoutDay {
        var day = self
        for (b, block) in blocks.enumerated() {
            for (r, row) in block.rows.enumerated() {
                guard let entry = doc.entry(forRow: row.id), let original = rows[row.id],
                      entry.swappedFrom == row.id, entry.exerciseId != row.exerciseId else { continue }
                if let extra = extras["\(row.id):\(entry.exerciseId)"] {
                    day.place(extra, rowId: row.id, blockId: block.id)
                    day.blocks[b].rows[r] = extra.template
                    day.blocks[b].rows[r].id = row.id
                } else {
                    // Muadilin planı gelmedi: asıl satırın düzeni, muadilin adıyla; geçen seferki yok.
                    var fallback = original
                    (fallback.warmups, fallback.setupNote, fallback.note, fallback.cardio) = (nil, nil, nil, nil)
                    (fallback.exerciseId, fallback.title, fallback.deviceId, fallback.lastTime) = (entry.exerciseId, entry.title, entry.deviceId, [])
                    day.rows[row.id] = fallback
                    day.blocks[b].rows[r].exerciseId = entry.exerciseId
                }
            }
        }
        for entry in doc.entries where entry.added == true && entry.rowId == nil && entry.swappedFrom == nil {
            guard let extra = extras["\(entry.id):\(entry.exerciseId)"] else { continue }
            day.place(extra, rowId: entry.id, blockId: entry.id)
            var template = extra.template
            template.id = entry.id
            day.blocks.append(TemplateBlock(id: entry.id, kind: .single, restSeconds: extra.restSeconds ?? 90, rows: [template]))
        }
        for (rowId, indexes) in dropped {
            guard let sets = day.rows[rowId]?.plan.sets.filter({ !indexes.contains($0.setIndex) }), !sets.isEmpty else { continue }
            day.rows[rowId]?.plan.sets = sets
        }
        return day
    }

    private mutating func place(_ extra: ExtraRow, rowId: String, blockId: String) {
        var row = extra.row
        (row.rowId, row.blockId) = (rowId, blockId)
        rows[rowId] = row
    }
}

extension SessionDoc {
    func entry(forRow rowId: String) -> SessionEntry? {
        entries.first { $0.swappedFrom == rowId }
            ?? entries.first { $0.rowId == rowId && $0.added != true }
            ?? entries.first { $0.added == true && $0.id == rowId }
    }
}

/// `GET /api/me/workout`: günün planı ve yarım kalan antrenman.
public struct WorkoutToday: Codable, Equatable, Sendable {
    public struct Water: Codable, Equatable, Sendable {
        /// Antrenman dışında içilen (`WaterLog`'un başlangıcı).
        public var sips: Int
        /// Web'deki antrenman ekranından yazılan bardak.
        public var sessions: Int
    }
    public var today: String
    public var timeZone: String
    public var day: WorkoutDay?
    public var water: Water
    public var active: SessionDoc?
    public var extras: [String: ExtraRow]
}
