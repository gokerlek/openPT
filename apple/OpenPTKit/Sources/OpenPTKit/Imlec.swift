import Foundation

// Sıradaki set: sunucudaki `workout-cursor.ts`. Tek hareket, süper set, devre ve kompleks aynı kuralla yürür.

public struct WorkoutCursor: Equatable, Sendable {
    public struct Member: Equatable, Sendable {
        public var rowId: String?
        public var entryId: String?
        public var planned: Int
        public var done: Int
        public var extra: Int
        public var skipped: Bool

        func status(skipped: Bool) -> EntryStatus {
            skipped ? .skipped : done >= planned ? .done : done > 0 ? .partial : .pending
        }
    }
    struct Slot: Equatable, Sendable { var member: Int; var round: Int; var rest: Double; var extra: Int? }
    public struct Unit: Equatable, Sendable, Identifiable {
        public var id: String
        public var kind: BlockKind
        public var members: [Member]
        var slots: [Slot]

        public var isSkipped: Bool { !members.isEmpty && members.allSatisfy(\.skipped) }
        /// Planın setleri bitti (istenen fazladan set beklese de).
        public var isFinished: Bool { !slots.contains { $0.extra == nil && !isDone($0) } }
        func isDone(_ slot: Slot) -> Bool {
            slot.extra.map { members[slot.member].extra > $0 } ?? (members[slot.member].done > slot.round)
        }
    }
    struct Position: Equatable, Sendable { var unit: Int; var member: Int; var rowId: String?; var slot: Slot; var rest: Double }
    public struct Progress: Codable, Equatable, Sendable { public var doneSets, plannedSets, currentUnit, totalUnits: Int }

    public var units: [Unit]
    var next: Position?
    public var allDone: Bool
    public var progress: Progress

    init(day: WorkoutDay, doc: SessionDoc, extraRounds: [String: Int], focus: String?) {
        let units = Self.units(day: day, doc: doc, extraRounds: extraRounds)
        var next: Position?
        let open = units.filter { !$0.isSkipped }
        var pendingAfter = false
        search: for (index, unit) in units.enumerated() where !unit.isSkipped {
            for slot in unit.slots where !unit.isDone(slot) {
                if next != nil || !(focus == nil || unit.id == focus) {
                    pendingAfter = true
                    if next != nil { break search }
                    break
                }
                next = Position(unit: index, member: slot.member, rowId: unit.members[slot.member].rowId, slot: slot, rest: slot.rest)
            }
        }
        // Antrenmanın son setinden sonra dinlenme yok.
        if !pendingAfter { next?.rest = 0 }

        let members = units.flatMap(\.members)
        let current = next.map { units[$0.unit].id } ?? units.first { $0.id == focus && !$0.isSkipped }?.id
        progress = Progress(
            doneSets: members.reduce(0) { $0 + min($1.done, $1.planned) },
            plannedSets: members.reduce(0) { $0 + ($1.skipped ? min($1.done, $1.planned) : $1.planned) },
            currentUnit: current.flatMap { id in open.firstIndex { $0.id == id } }.map { $0 + 1 } ?? open.count,
            totalUnits: open.count
        )
        allDone = open.allSatisfy(\.isFinished)
        (self.units, self.next) = (units, next)
    }

    private static func units(day: WorkoutDay, doc: SessionDoc, extraRounds: [String: Int]) -> [Unit] {
        var used = Set<String>()
        var units = day.blocks.map { block in
            let members = block.rows.map { row in
                let entry = doc.entry(forRow: row.id)
                if let entry { used.insert(entry.id) }
                let planned = day.rows[row.id]?.plan.sets.count
                return member(entry, rowId: row.id, planned: planned ?? row.sets.count, explicit: planned != nil)
            }
            return Unit(id: block.id, kind: block.kind, members: members,
                        slots: slots(block.kind, members, rest: block.restSeconds, transition: block.transitionSeconds, extraRounds: extraRounds[block.id] ?? 0))
        }
        // Programdan kalkmış satırların kayıtları.
        for entry in doc.entries where !used.contains(entry.id) {
            let member = member(entry, rowId: nil, planned: entry.plannedSets ?? max(1, entry.working.count), explicit: entry.plannedSets != nil)
            units.append(Unit(id: entry.id, kind: .single, members: [member], slots: slots(.single, [member], rest: 0, transition: nil, extraRounds: extraRounds[entry.id] ?? 0)))
        }
        let position = Dictionary((doc.order?.value ?? []).enumerated().map { ($1, $0) }, uniquingKeysWith: { $1 })
        let ranked = units.enumerated().map { index, unit in
            (unit: unit, index: index, rank: unit.members.compactMap { $0.entryId.flatMap { position[$0] } }.min() ?? .max)
        }
        return ranked.sorted { $0.rank != $1.rank ? $0.rank < $1.rank : $0.index < $1.index }.map(\.unit)
    }

    private static func member(_ entry: SessionEntry?, rowId: String?, planned: Int, explicit: Bool) -> Member {
        let recorded = (entry?.sets ?? []).filter { $0.type == .working }.compactMap(\.plannedSetCount).max() ?? 0
        return Member(rowId: rowId, entryId: entry?.id,
                      planned: explicit ? planned : recorded > 0 ? recorded : (entry?.plannedSets ?? planned),
                      done: entry?.working.count ?? 0, extra: entry?.extras.count ?? 0, skipped: entry?.status == .skipped)
    }

    private static func slots(_ kind: BlockKind, _ members: [Member], rest: Double, transition: Double?, extraRounds: Int) -> [Slot] {
        let between = kind == .circuit ? (transition ?? defaultTransition) : 0
        var slots: [Slot] = []
        func push(_ active: [Int], round: Int, extra: Int?) {
            for member in active { slots.append(Slot(member: member, round: round, rest: member == active.last ? rest : between, extra: extra)) }
        }
        let rounds = members.map(\.planned).max() ?? 0
        for round in 0..<max(0, rounds) {
            push(members.indices.filter { !members[$0].skipped && members[$0].planned > round }, round: round, extra: nil)
        }
        for extra in 0..<max(extraRounds, members.map(\.extra).max() ?? 0) {
            push(members.indices.filter { !members[$0].skipped && (extra < extraRounds || members[$0].extra > extra) }, round: rounds + extra, extra: extra)
        }
        return slots
    }
}

private let defaultTransition = 15.0
