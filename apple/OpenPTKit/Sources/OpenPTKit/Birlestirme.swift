import Foundation

// Sunucudaki `session-merge.ts`: sıra ve tekrar önemsiz, silinen geri gelmez. Telefon, saat ve sunucu aynı antrenmanı
// birbirini ezmeden bununla paylaşır.

private func less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }

/// Önce an, sonra (aynı anda) metin.
private func earlier(_ a: String, _ b: String) -> Bool {
    let (x, y) = (ISO.ms(a), ISO.ms(b))
    return x != y ? x < y : less(a, b)
}

private func latest<T: Encodable & Equatable>(_ items: [T], at: (T) -> String, by: (T) -> String?) -> T {
    items.dropFirst().reduce(items[0]) { best, item in
        if item == best { return best }
        let (a, b) = (at(item), at(best))
        if a != b { return earlier(b, a) ? item : best }
        let (x, y) = (by(item) ?? "", by(best) ?? "")
        if x != y { return less(y, x) ? item : best }
        return less(Canonical.text(best), Canonical.text(item)) ? item : best
    }
}

/// İlk görülme sırasını koruyan gruplama.
private func grouped<T>(_ items: [T], by key: (T) -> String) -> [[T]] {
    var groups: [[T]] = []
    var place: [String: Int] = [:]
    for item in items {
        if let index = place[key(item)] { groups[index].append(item) } else {
            place[key(item)] = groups.count
            groups.append([item])
        }
    }
    return groups
}

extension SessionDoc {
    /// Aynı antrenmanın kopyalarının birleşimi. En az bir belge ister; kimlikler aynı olmalı.
    static func merged(_ docs: [SessionDoc]) -> SessionDoc {
        precondition(!docs.isEmpty && docs.allSatisfy { $0.id == docs[0].id }, "Farklı antrenmanlar birleştirilemez.")
        var out = docs[0]
        let finished = docs.filter { $0.status == .finished }
        out.status = finished.isEmpty ? .active : .finished
        out.date = docs.map(\.date).min(by: less)!
        out.startedAt = docs.map(\.startedAt).min(by: earlier)!
        out.finishedAt = finished.compactMap(\.finishedAt).min(by: earlier)
        out.program = docs.compactMap(\.program).min { $0 != $1 && less(Canonical.text($0), Canonical.text($1)) }
        out.rotation = register(docs.compactMap(\.rotation))
        out.adjust = docs.contains { $0.adjust == "lighter" } ? "lighter" : nil
        out.writer = docs.map(\.writer).max(by: less)!
        out.order = register(docs.compactMap(\.order))
        out.deletedSetIds = Set(docs.flatMap(\.deletedSetIds)).sorted(by: less)
        out.deletedEntryIds = Set(docs.flatMap(\.deletedEntryIds)).sorted(by: less)
        out.entries = entries(docs, deletedSets: Set(out.deletedSetIds), deletedEntries: Set(out.deletedEntryIds), order: out.order?.value ?? [])
        out.waterTaps = grouped(docs.flatMap(\.waterTaps), by: \.id)
            .map { latest($0, at: \.at, by: { _ in nil }) }
            .sorted { $0.at != $1.at ? earlier($0.at, $1.at) : less($0.id, $1.id) }
        out.notices = grouped(docs.flatMap(\.notices)) { "\($0.kind)@\($0.at)" }
            .map { $0.dropFirst().reduce($0[0]) { best, item in best.precedes(item) ? item : best } }
            .sorted { $0.at != $1.at ? earlier($0.at, $1.at) : less($0.kind, $1.kind) }
        let efforts = docs.compactMap(\.effort)
        out.effort = efforts.isEmpty ? nil : latest(efforts, at: \.updatedAt, by: \.by)
        return out
    }

    private static func register<V>(_ items: [Register<V>]) -> Register<V>? {
        items.isEmpty ? nil : latest(items, at: \.updatedAt, by: \.by)
    }

    private static func entries(_ docs: [SessionDoc], deletedSets: Set<String>, deletedEntries: Set<String>, order: [String]) -> [SessionEntry] {
        let position = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { $1 })
        return grouped(docs.flatMap(\.entries).filter { !deletedEntries.contains($0.id) }, by: \.id)
            .map { copies in
                let headers = copies.map { copy in var header = copy; header.sets = []; return header }
                var entry = latest(headers, at: \.updatedAt, by: \.by)
                entry.sets = grouped(copies.flatMap(\.sets).filter { !deletedSets.contains($0.id) }, by: \.id)
                    .map { latest($0, at: { $0.editedAt ?? $0.at }, by: \.by) }
                    .sorted { $0.at != $1.at ? earlier($0.at, $1.at) : less($0.id, $1.id) }
                return entry
            }
            .sorted {
                let (a, b) = (position[$0.id] ?? .max, position[$1.id] ?? .max)
                return a != b ? a < b : less($0.id, $1.id)
            }
    }

    /// Buradaki kaç set öteki kopyada yok (orada silinenler sayılmaz).
    public func setsMissing(from other: SessionDoc) -> Int {
        let known = Set(other.entries.flatMap(\.sets).map(\.id) + other.deletedSetIds)
        return entries.filter { !other.deletedEntryIds.contains($0.id) }.flatMap(\.sets).count { !known.contains($0.id) }
    }

    func normalized() -> SessionDoc { .merged([self]) }
}

private extension SessionDoc.Notice {
    /// Ayrıntısı çok olan kalır, eşitse metni büyük olan.
    func precedes(_ other: Self) -> Bool {
        let size = { (n: Self) in (n.done == nil ? 0 : 1) + (n.planned == nil ? 0 : 1) }
        return size(self) != size(other) ? size(self) < size(other) : less(Canonical.text(self), Canonical.text(other))
    }
}

/// Anahtarları sıralı JSON metni, JavaScript'in yazdığı gibi: yalnız eşitlik bozmak için.
enum Canonical {
    static func text(_ value: some Encodable) -> String {
        guard let data = try? JSONEncoder().encode(value), let json = try? JSONDecoder().decode(Node.self, from: data) else { return "" }
        return json.text
    }

    private enum Node: Decodable {
        case null, bool(Bool), number(Double), string(String), array([Node]), object([String: Node])

        init(from decoder: any Decoder) throws {
            let box = try decoder.singleValueContainer()
            if box.decodeNil() { self = .null }
            else if let v = try? box.decode(Bool.self) { self = .bool(v) }
            else if let v = try? box.decode(Double.self) { self = .number(v) }
            else if let v = try? box.decode(String.self) { self = .string(v) }
            else if let v = try? box.decode([Node].self) { self = .array(v) }
            else { self = .object(try box.decode([String: Node].self)) }
        }

        var text: String {
            switch self {
            case .null: "null"
            case .bool(let v): v ? "true" : "false"
            case .number(let v): v == v.rounded() && abs(v) < 1e15 ? String(Int64(v)) : String(v)
            case .string(let v): Self.quoted(v)
            case .array(let v): "[" + v.map(\.text).joined(separator: ",") + "]"
            case .object(let v):
                "{" + v.sorted { less($0.key, $1.key) }.map { Self.quoted($0.key) + ":" + $0.value.text }.joined(separator: ",") + "}"
            }
        }

        private static func quoted(_ text: String) -> String {
            var out = "\""
            for scalar in text.unicodeScalars {
                switch scalar {
                case "\"": out += "\\\""
                case "\\": out += "\\\\"
                case "\n": out += "\\n"
                case "\r": out += "\\r"
                case "\t": out += "\\t"
                case "\u{8}": out += "\\b"
                case "\u{c}": out += "\\f"
                case _ where scalar.value < 0x20: out += String(format: "\\u%04x", scalar.value)
                default: out.unicodeScalars.append(scalar)
                }
            }
            return out + "\""
        }
    }
}
