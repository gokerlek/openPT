import Foundation

// Antrenman kaydı: sunucudaki `src/lib/schemas/session.ts` ile aynı biçim. Zamanlar telde metindir ve metin olarak
// saklanır; birleştirme metni aynen karşılaştırır.

public enum SetType: String, Codable, Sendable { case warmup, working }
public enum Effort: String, Codable, Sendable { case easy, good, hard, fail, unknown }
public enum EntryStatus: String, Codable, Sendable { case pending, done, partial, skipped }

public struct SetTarget: Codable, Equatable, Sendable {
    public var min: Int
    public var max: Int
    /// Tam yükün yüzdesi; yoksa tam yük. Ağırlığı artan setler bununla kurulur.
    public var loadPct: Double?
    public var amrap: Bool?
    public var distanceM: Int?
    public var inclinePct: Double?

    var isFullLoad: Bool { (loadPct ?? 100) >= 100 }
}

public struct SessionSet: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var type: SetType
    public var setIndex: Int?
    public var kg: Double?
    public var reps: Int?
    public var seconds: Int?
    public var distanceM: Int?
    public var inclinePct: Double?
    public var effort: Effort?
    public var target: SetTarget?
    public var topWeightKg: Double?
    public var plannedSetCount: Int?
    public var plannedKg: Double?
    public var overload: Bool?
    public var extra: Bool?
    public var at: String
    public var editedAt: String?
    public var by: String?

    var isExtra: Bool { extra == true }
    var value: Int { reps ?? seconds ?? 0 }
}

public struct SessionEntry: Codable, Equatable, Sendable, Identifiable {
    public struct Skip: Codable, Equatable, Sendable { public var reason: String?; public var moved: Bool }
    public struct Plan: Codable, Equatable, Sendable { public var topWeightKg: Double?; public var reason: String?; public var stage: String? }

    public var id: String
    public var rowId: String?
    public var blockId: String?
    public var exerciseId: String
    public var title: String
    public var deviceId: String?
    public var status: EntryStatus
    public var skip: Skip?
    public var swappedFrom: String?
    public var added: Bool?
    public var plannedSets: Int?
    public var plan: Plan?
    public var setupNote: String?
    public var oneOff: Bool?
    public var lighter: Bool?
    public var updatedAt: String
    public var by: String?
    public var sets: [SessionSet]

    var working: [SessionSet] { sets.filter { $0.type == .working && !$0.isExtra } }
    var extras: [SessionSet] { sets.filter { $0.type == .working && $0.isExtra } }
}

public struct WaterTap: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var d: Int
    public var at: String
}

public struct SessionDoc: Codable, Equatable, Sendable, Identifiable {
    public enum Status: String, Codable, Sendable { case active, finished }
    public struct Program: Codable, Equatable, Sendable {
        public var revision: Int
        public var phaseId: String?
        public var dayId: String
        public var dayName: String
        public var plannedDayId: String?
        public var plannedDayName: String?
        public var programId: String?
        public var programName: String?
    }
    public struct Register<Value: Codable & Equatable & Sendable>: Codable, Equatable, Sendable {
        public var value: Value
        public var updatedAt: String
        public var by: String?
    }
    public struct Notice: Codable, Equatable, Sendable {
        public var kind: String
        public var at: String
        public var done: Int?
        public var planned: Int?
    }
    public struct SessionEffort: Codable, Equatable, Sendable {
        public var sessionRpe: Double?
        public var durationMin: Int?
        public var updatedAt: String
        public var by: String?
    }

    public var version = 1
    public var id: String
    public var status: Status
    public var date: String
    public var startedAt: String
    public var finishedAt: String?
    public var program: Program?
    public var rotation: Register<String>?
    public var adjust: String?
    public var writer: String
    public var order: Register<[String]>?
    public var entries: [SessionEntry]
    public var deletedSetIds: [String]
    public var deletedEntryIds: [String]
    public var waterTaps: [WaterTap]
    public var notices: [Notice]
    public var effort: SessionEffort?
}

/// Değişikliğin anı ve yazan cihaz.
public struct Stamp: Codable, Equatable, Sendable {
    public var at: String
    public var by: String
    public init(at date: Date, by: String) { self.at = ISO.text(date); self.by = by }
    public var date: Date { ISO.date(at) ?? .distantPast }
}

enum ISO {
    private static let millis = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let whole = Date.ISO8601FormatStyle()

    static func text(_ date: Date) -> String { date.formatted(millis) }
    static func date(_ text: String) -> Date? { (try? millis.parse(text)) ?? (try? whole.parse(text)) }
    /// Sunucudaki `Date.parse`: okunamayan an 0.
    static func ms(_ text: String) -> Double { date(text).map { ($0.timeIntervalSince1970 * 1000).rounded() } ?? 0 }
}

public enum ID {
    private static let alphabet = Array("abcdefghijklmnopqrstuvwxyz0123456789")
    /// `s_` + 8, `e_` + 6, `st_` + 8, `wt_` + 8, `w_` + 6.
    public static func make(_ prefix: String, _ length: Int, taken: Set<String> = []) -> String {
        while true {
            let id = prefix + "_" + String((0..<length).map { _ in alphabet.randomElement()! })
            if !taken.contains(id) { return id }
        }
    }
    /// Bu cihazın yazan kimliği; ilk açılışta bir kez üretilip saklanır.
    public static func writer() -> String { make("w", 6) }
}
