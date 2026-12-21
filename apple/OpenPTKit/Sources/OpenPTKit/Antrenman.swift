import Foundation

/// Yazılmamış değişiklik: düğme ya da tekerlekle değiştirilen ağırlık ve tekrar. Aynı zamanda seçili settir.
public struct SetDraft: Codable, Equatable, Sendable {
    public var rowId: String
    public var setIndex: Int
    public var kg: Double?
    public var value: Int?
    public var distanceM: Int?
    public var inclinePct: Double?
}

/// Sıradaki set, önceden dolu değerleriyle.
public struct NextSet: Codable, Equatable, Sendable {
    public var unitKey: String
    public var rowId: String
    public var position: Int
    public var total: Int
    public var setIndex: Int
    public var target: SetTarget
    public var plannedKg: Double
    public var restAfterSeconds: Double
    public var kg: Double?
    /// Tekrar; süreli harekette saniye.
    public var value: Int
    public var distanceM: Int?
    public var inclinePct: Double?
    public var round: Int
    public var extra: Bool?
    public var chosen: Bool?
}

/// Set yazıldıktan sonra ne olur.
public enum AfterLog: Equatable, Sendable {
    case same(restSeconds: Double)
    /// Süper sette ya da devrede sıradaki hareket: dinlenme yok, devrede kısa geçiş.
    case member(transitionSeconds: Double)
    case next(restSeconds: Double)
    case done
}

extension AfterLog: Decodable {
    private enum Key: CodingKey { case kind, restSeconds, transitionSeconds }
    public init(from decoder: any Decoder) throws {
        let box = try decoder.container(keyedBy: Key.self)
        switch try box.decode(String.self, forKey: .kind) {
        case "same": self = .same(restSeconds: try box.decode(Double.self, forKey: .restSeconds))
        case "member": self = .member(transitionSeconds: try box.decode(Double.self, forKey: .transitionSeconds))
        case "next": self = .next(restSeconds: try box.decode(Double.self, forKey: .restSeconds))
        default: self = .done
        }
    }
}

/// Bir set satırı: planın seti ya da fazladan set, yapıldıysa kaydıyla.
public struct SetView: Equatable, Sendable {
    public var position: Int
    public var setIndex: Int
    public var target: SetTarget
    public var plannedKg: Double
    public var previous: PreviousSet?
    public var logged: SessionSet?
    public var extra: Bool
}

/// Süren antrenman: telefonun ve saatin ortak durumu. Ekran bunu çizer, düğmeler ve tekerlek bunu değiştirir.
/// Kurallar sunucudaki `workout-session.ts` ve `workout-flow.ts` ile aynı.
public struct Workout: Codable, Equatable, Sendable {
    /// Antrenman başındaki plan.
    public private(set) var plan: WorkoutDay
    public private(set) var doc: SessionDoc
    public let writer: String
    public var extras: [String: ExtraRow] = [:]
    public private(set) var extraRounds: [String: Int] = [:]
    /// Bugün silinen, yapılmamış setler (satır → set sıraları).
    public private(set) var dropped: [String: [Int]] = [:]
    /// Açık hareket; yoksa sıradaki.
    public var focus: String?
    public var draft: SetDraft?
    public var rest: RestTimer?

    /// Yarım kalan ya da başka cihazda başlayan antrenman.
    public init(day: WorkoutDay, doc: SessionDoc, writer: String) {
        plan = day
        self.doc = doc
        self.doc.writer = writer
        self.writer = writer
    }

    /// Yeni antrenman. `today`: sunucunun söylediği gün.
    public init(day: WorkoutDay, today: String, now: Date, writer: String) {
        let other = day.plannedDayId != nil && day.plannedDayId != day.dayId
        let own = day.source == "own"
        self.init(day: day, doc: SessionDoc(
            id: ID.make("s", 8), status: .active, date: today, startedAt: ISO.text(now),
            program: .init(revision: day.revision, phaseId: day.phaseId, dayId: day.dayId, dayName: day.dayName, plannedDayId: day.plannedDayId,
                           plannedDayName: other ? day.plannedDayName : nil, programId: own ? day.programId : nil, programName: own ? day.programName : nil),
            writer: writer, entries: [], deletedSetIds: [], deletedEntryIds: [], waterTaps: [], notices: []
        ), writer: writer)
    }

    // MARK: Okuma

    public var day: WorkoutDay { plan.effective(doc, extras: extras, dropped: dropped) }
    public var cursor: WorkoutCursor { cursor(day, doc, focus: focus) }

    private func cursor(_ day: WorkoutDay, _ doc: SessionDoc, focus: String?) -> WorkoutCursor {
        WorkoutCursor(day: day, doc: doc, extraRounds: extraRounds, focus: focus)
    }

    public var next: NextSet? {
        let day = day
        let cursor = cursor(day, doc, focus: focus)
        if let chosen = chosen(day, cursor) { return chosen }
        guard let position = cursor.next, let rowId = position.rowId else { return nil }
        let all = sets(rowId, day)
        guard let view = all.first(where: { $0.extra == (position.slot.extra != nil) && $0.logged == nil }) else { return nil }
        return filled(view, of: all, day, unitKey: cursor.units[position.unit].id, rowId: rowId, round: position.slot.round, rest: position.rest)
    }

    /// Bir hareketin bütün setleri: yapılanlar, sıradaki ve sonrakiler.
    public func sets(_ rowId: String) -> [SetView] { sets(rowId, day) }

    private func sets(_ rowId: String, _ day: WorkoutDay) -> [SetView] {
        guard let row = day.rows[rowId], let template = day.template(rowId) else { return [] }
        let entry = doc.entry(forRow: rowId)
        let logged = Dictionary((entry?.working ?? []).enumerated().map { ($1.setIndex ?? $0, $1) }, uniquingKeysWith: { $1 })
        var out = row.plan.sets.enumerated().map { position, set in
            SetView(position: position, setIndex: set.setIndex,
                    target: template.sets.indices.contains(set.setIndex) ? template.sets[set.setIndex] : SetTarget(min: set.target, max: set.target),
                    plannedKg: set.weightKg, previous: row.lastTime.first { $0.setIndex == set.setIndex }, logged: logged[set.setIndex], extra: false)
        }
        let done = entry?.extras ?? []
        let requested = day.unitKey(ofRow: rowId).flatMap { extraRounds[$0] } ?? 0
        let pending = entry?.status == .skipped ? 0 : max(0, requested - done.count)
        let plan = extraPlan(row, template)
        let after = max(template.sets.count, (done.map { ($0.setIndex ?? 0) + 1 }).max() ?? 0)
        let planned = out.count
        for (index, set) in done.enumerated() {
            out.append(SetView(position: planned + index, setIndex: set.setIndex ?? template.sets.count + index,
                               target: set.target ?? plan.target, plannedKg: set.plannedKg ?? plan.kg, logged: set, extra: true))
        }
        for index in 0..<pending {
            out.append(SetView(position: planned + done.count + index, setIndex: after + index, target: plan.target, plannedKg: plan.kg, extra: true))
        }
        return out
    }

    /// Fazladan set planın son setini tekrarlar.
    private func extraPlan(_ row: WorkoutRow, _ template: TemplateRow) -> (target: SetTarget, kg: Double, cap: Int?) {
        let last = row.plan.sets.last
        var target = last.map { template.sets.indices.contains($0.setIndex) ? template.sets[$0.setIndex] : SetTarget(min: $0.target, max: $0.target) }
            ?? template.sets.last ?? SetTarget(min: 1, max: 1)
        target.amrap = nil
        return (target, last?.weightKg ?? row.plan.topWeightKg, last?.target)
    }

    /// Listeden seçilen set, sıradakinden farklıysa.
    private func chosen(_ day: WorkoutDay, _ cursor: WorkoutCursor) -> NextSet? {
        guard let draft, let focus, let unitIndex = cursor.units.firstIndex(where: { $0.id == focus }) else { return nil }
        let unit = cursor.units[unitIndex]
        guard let member = unit.members.firstIndex(where: { $0.rowId == draft.rowId }) else { return nil }
        let all = sets(draft.rowId, day)
        guard var view = all.first(where: { $0.setIndex == draft.setIndex && $0.logged == nil }) else { return nil }
        let first = all.first { $0.extra == view.extra && $0.logged == nil }
        if view.extra, let first { view = first }
        guard let slot = unit.slots.first(where: { $0.member == member && ($0.extra != nil) == view.extra && !unit.isDone($0) }) else { return nil }
        if let next = cursor.next, next.unit == unitIndex, next.member == member, (next.slot.extra != nil) == view.extra, first == view { return nil }
        let left = cursor.units.reduce(0) { sum, unit in sum + unit.slots.count { !unit.isDone($0) } }
        var set = filled(view, of: all, day, unitKey: unit.id, rowId: draft.rowId, round: slot.round, rest: left > 1 ? slot.rest : 0)
        set?.chosen = true
        return set
    }

    /// Önceden dolu değerler: yazılmamış değişiklik → geçen seferki aynı set → bugünkü önceki setten öneri → plan.
    private func filled(_ view: SetView, of all: [SetView], _ day: WorkoutDay, unitKey: String, rowId: String, round: Int, rest: Double) -> NextSet? {
        guard let row = day.rows[rowId], let template = day.template(rowId) else { return nil }
        let entry = doc.entry(forRow: rowId)
        let own = draft.flatMap { $0.rowId == rowId && $0.setIndex == view.setIndex ? $0 : nil }
        let weighted = row.trackingType == .weightReps
        let earlier = row.lastTime.first { $0.setIndex == view.setIndex }
        var last = row.last(view.setIndex)
        var set = NextSet(unitKey: unitKey, rowId: rowId, position: view.position, total: all.count, setIndex: view.setIndex, target: view.target,
                          plannedKg: view.plannedKg, restAfterSeconds: rest, value: 0, round: round, extra: view.extra ? true : nil)
        if let cardio = row.cardio {
            set.distanceM = own?.distanceM ?? last?.distanceM ?? view.target.distanceM ?? earlier?.distanceM
            if cardio == .walk { set.inclinePct = own?.inclinePct ?? last?.inclinePct ?? view.target.inclinePct ?? earlier?.inclinePct }
        }
        let cap: Int?
        if view.extra {
            let lastKg = entry?.sets.last { $0.type == .working && $0.kg != nil }?.kg
            if weighted { set.kg = own?.kg ?? last?.kg ?? lastKg ?? view.plannedKg }
            cap = row.adjusted == nil ? nil : extraPlan(row, template).cap
        } else {
            let views = all.filter { !$0.extra }
            let before = views.prefix(view.position)
            if before.contains(where: { $0.logged?.effort == .easy }) { last = nil }
            if weighted {
                let done = entry?.oneOff == true ? [] : before.compactMap(\.logged)
                let suggested = before.allSatisfy { $0.logged != nil } ? suggestion(row, template, done: done) : view.plannedKg
                let previous = before.last
                let changed = previous?.logged?.kg.map { abs($0 - previous!.plannedKg) > 0.001 } == true
                    && (previous?.target.loadPct ?? 100) != (view.target.loadPct ?? 100)
                set.kg = own?.kg ?? last?.kg ?? (changed ? previous?.logged?.kg : nil) ?? suggested
            }
            cap = row.adjusted == nil ? nil : row.plan.sets.first { $0.setIndex == view.setIndex }?.target
        }
        set.value = own?.value ?? whole(last.flatMap { $0.value > 0 ? $0.value : nil } ?? prefill(view, kg: set.kg, row: row, cap: cap), row)
        return set
    }

    /// Geçen sefer aynı ağırlıkla yapılan; yoksa aralığın altı. Tepe kendiliğinden dolmaz.
    private func prefill(_ view: SetView, kg: Double?, row: WorkoutRow, cap: Int?) -> Int {
        let target = view.target
        let ceiling = target.max > target.min ? target.max - 1 : target.min
        let same = row.lastTime.first { $0.setIndex == view.setIndex && abs(($0.kg ?? 0) - (kg ?? 0)) < 0.001 }
        let value = same.map { max(0, min($0.value, ceiling)) } ?? target.min
        return cap.map { max(0, min(value, $0)) } ?? value
    }

    /// Yürüyüşte önceden dolu süre tam dakikadır.
    private func whole(_ seconds: Int, _ row: WorkoutRow) -> Int {
        row.cardio == .walk && seconds > 0 ? max(60, Int(jsRound(Double(seconds) / 60)) * 60) : seconds
    }

    /// Bugünkü setlerden sıradakinin ağırlığı (sunucudaki `nextSetInPlan`).
    private func suggestion(_ row: WorkoutRow, _ template: TemplateRow, done: [SessionSet]) -> Double {
        let plan = row.plan, sets = template.sets
        guard done.count < plan.sets.count else { return plan.sets.last?.weightKg ?? plan.topWeightKg }
        let next = plan.sets[done.count]
        func target(_ set: SessionSet, _ index: Int) -> SetTarget? {
            set.target ?? (plan.sets.indices.contains(index) && sets.indices.contains(plan.sets[index].setIndex) ? sets[plan.sets[index].setIndex] : nil)
        }
        guard let last = done.last, let lastTarget = target(last, done.count - 1), sets.indices.contains(next.setIndex) else { return next.weightKg }
        let lastKg = last.kg ?? 0
        let samePct = (lastTarget.loadPct ?? 100) == (sets[next.setIndex].loadPct ?? 100)
        guard let grid = Grid(row.spec), row.rule.scheme != "none" else { return samePct ? lastKg : next.weightKg }
        let failed = (lastTarget.amrap != true && last.effort == .fail) || last.value <= lastTarget.min - 3
        if samePct {
            if failed { return row.spec.decreased(lastKg) }
            let deferred = row.adjusted != nil || plan.reason == "reps_first" || plan.reason == "confirm_increase"
            let easyTop = !deferred && lastTarget.amrap != true && last.effort == .easy && last.value >= lastTarget.max
            return easyTop ? max(lastKg, grid.up(lastKg, 1)) : lastKg
        }
        var reference = plan.topWeightKg
        for (index, set) in done.enumerated() where target(set, index)?.isFullLoad == true { reference = set.kg ?? 0 }
        if failed { reference = row.spec.decreased(reference) }
        return row.spec.percent(sets[next.setIndex].loadPct, ofTop: reference)
    }

    private func openable(_ unit: WorkoutCursor.Unit, _ day: WorkoutDay) -> Bool {
        !unit.isSkipped && unit.members.contains { $0.rowId.map { day.rows[$0] != nil } ?? false }
    }

    /// Sonraki bitmemiş hareket; sonda başa döner.
    public func unit(after key: String) -> String? {
        let day = day, units = cursor(day, doc, focus: nil).units
        let split = (units.firstIndex { $0.id == key }).map { $0 + 1 } ?? 0
        return (units[split...] + units[..<split]).first { $0.id != key && openable($0, day) && !$0.isFinished }?.id
    }

    /// Listede bir önceki hareket; bitmiş olabilir.
    public func unit(before key: String) -> String? {
        let day = day, units = cursor(day, doc, focus: nil).units
        guard let index = units.firstIndex(where: { $0.id == key }) else { return nil }
        return units[..<index].last { openable($0, day) }?.id
    }

    // MARK: Düğmeler ve saat tekerleği

    public enum Field: Sendable { case weight, value }

    /// `steps` adım artırır ya da azaltır. Ağırlık aletin adımıyla, tekrar birer, süre beşer saniye.
    public mutating func turn(_ field: Field, by steps: Int) {
        guard let next, let row = day.rows[next.rowId] else { return }
        var draft = SetDraft(rowId: next.rowId, setIndex: next.setIndex, kg: next.kg, value: next.value, distanceM: next.distanceM, inclinePct: next.inclinePct)
        switch field {
        case .weight:
            guard let kg = next.kg, let grid = Grid(row.spec) else { return }
            draft.kg = min(1000, grid.moved(kg, by: max(-1000, min(1000, steps))))
        case .value:
            let step = row.trackingType == .duration ? (row.cardio == .walk ? 60 : 5) : 1
            draft.value = max(1, min(row.trackingType == .duration ? 36_000 : 1000, next.value + step * max(-10_000, min(10_000, steps))))
        }
        // Seçili hareket değişmesin diye açık hareket de sabitlenir.
        focus = next.unitKey
        self.draft = draft
    }

    /// Listeden bir set seçilir; sırası beklenmez.
    public mutating func select(rowId: String, setIndex: Int) {
        guard let key = day.unitKey(ofRow: rowId) else { return }
        focus = key
        draft = SetDraft(rowId: rowId, setIndex: setIndex)
    }

    /// Ağırlık hedefin çok üstündeyse kayıttan önce bir kez sorulur.
    public var asksOverload: Bool {
        guard let next, let kg = next.kg, let row = day.rows[next.rowId] else { return false }
        return isOver(next, kg, row)
            && doc.entry(forRow: next.rowId)?.sets.contains { $0.type == .working && $0.overload == true } != true
    }

    /// Ölçü planın ağırlığı ya da geçen seferki aynı setinki, hangisi ağırsa.
    private func isOver(_ next: NextSet, _ kg: Double, _ row: WorkoutRow) -> Bool {
        isOverload(target: max(next.plannedKg, row.last(next.setIndex)?.kg ?? 0), entered: kg)
    }

    /// "Tamam": sıradaki seti ekrandaki değerlerle yazar, dinlenmeyi başlatır.
    @discardableResult
    public mutating func log(overload: Bool = false, stamp: Stamp) -> (setId: String, after: AfterLog)? {
        guard let next else { return nil }
        return log(next, kg: next.kg, value: next.value, overload: overload, stamp: stamp)
    }

    @discardableResult
    mutating func log(_ next: NextSet, kg: Double?, value: Int, overload: Bool = false, stamp: Stamp, id: String? = nil) -> (setId: String, after: AfterLog)? {
        let day = day
        guard let row = day.rows[next.rowId], let template = day.template(next.rowId), var entry = entry(next.rowId, day, stamp) else { return nil }
        let before = doc
        let weighted = row.trackingType == .weightReps, timed = row.trackingType == .duration
        let extra = next.extra == true ? extraPlan(row, template) : nil
        let setId = id ?? ID.make("st", 8, taken: taken)
        let already = entry.sets.contains { $0.type == .working && $0.overload == true }
        let over = weighted && (overload || already && kg.map { isOver(next, $0, row) } == true)
        entry.sets.append(SessionSet(
            id: setId, type: .working, setIndex: next.setIndex, kg: weighted ? kg : nil, reps: timed ? nil : value, seconds: timed ? value : nil,
            distanceM: row.cardio == nil ? nil : next.distanceM, inclinePct: row.cardio == .walk ? next.inclinePct ?? 0 : nil,
            target: extra?.target ?? (template.sets.indices.contains(next.setIndex) ? template.sets[next.setIndex] : nil),
            topWeightKg: weighted ? row.plan.topWeightKg : nil, plannedSetCount: row.plan.sets.count,
            plannedKg: weighted ? extra?.kg ?? row.plan.sets.first { $0.setIndex == next.setIndex }?.weightKg : nil,
            overload: over ? true : nil, extra: extra == nil ? nil : true, at: stamp.at, by: stamp.by
        ))
        entry.settle(planned: row.plan.sets.count, stamp)
        if over && !already { doc.notices.append(.init(kind: "overload", at: stamp.at)) }
        put(entry)
        let after = after(day, before, next)
        draft = nil
        rest = nil
        switch after {
        case .same(let seconds), .next(let seconds), .member(let seconds):
            if seconds > 0 { rest = RestTimer(setId: setId, seconds: seconds, now: stamp.date.timeIntervalSince1970 * 1000) }
        case .done: break
        }
        return (setId, after)
    }

    private func after(_ day: WorkoutDay, _ before: SessionDoc, _ logged: NextSet) -> AfterLog {
        let was = cursor(day, before, focus: focus), now = cursor(day, doc, focus: focus)
        guard (focus == nil ? now : cursor(day, doc, focus: nil)).next != nil else { return .done }
        let chosen = logged.chosen == true
        let seconds = chosen ? logged.restAfterSeconds : was.next?.rest ?? 0
        guard let next = now.next, was.next.map({ was.units[$0.unit].id }) == now.units[next.unit].id else { return .next(restSeconds: seconds) }
        if chosen {
            guard let unit = was.units.first(where: { $0.members.contains { $0.rowId == logged.rowId } }), unit.kind != .single,
                  let member = unit.members.firstIndex(where: { $0.rowId == logged.rowId }),
                  let at = unit.slots.firstIndex(where: { $0.member == member && $0.round == logged.round }),
                  let following = unit.slots[(at + 1)...].first(where: { !unit.isDone($0) }),
                  following.round == logged.round, following.member != member else { return .same(restSeconds: seconds) }
            return .member(transitionSeconds: seconds)
        }
        if let old = was.next, next.slot.round == old.slot.round, next.member != old.member { return .member(transitionSeconds: seconds) }
        return .same(restSeconds: seconds)
    }

    // MARK: Düzeltme

    public mutating func edit(setId: String, kg: Double?, value: Int, stamp: Stamp) {
        change(setId, stamp) { set in
            set.kg = kg ?? set.kg
            if set.seconds != nil { set.seconds = value } else { set.reps = value }
        }
    }

    public mutating func setEffort(_ effort: Effort?, setId: String, stamp: Stamp) {
        guard let set = doc.entries.lazy.flatMap(\.sets).first(where: { $0.id == setId }), set.type == .working, set.effort != effort else { return }
        change(setId, stamp) { $0.effort = effort }
    }

    public mutating func delete(setId: String, stamp: Stamp) {
        guard var entry = doc.entries.first(where: { $0.sets.contains { $0.id == setId } }) else { return }
        let day = day
        entry.sets.removeAll { $0.id == setId }
        entry.settle(planned: entry.rowId.map { day.rows[$0]?.plan.sets.count ?? 0 } ?? entry.plannedSets ?? 0, stamp)
        doc.deletedSetIds.append(setId)
        put(entry)
        if rest?.setId == setId { rest = nil }
    }

    /// "Geri al": bu antrenmanda en son yapılan çalışma seti silinir; saatte yapılmış olsa da (ikisi tek antrenman).
    public mutating func undoLast(stamp: Stamp) {
        let last = doc.entries.flatMap(\.sets).filter { $0.type == .working }.max { ISO.ms($0.at) < ISO.ms($1.at) }
        if let last { delete(setId: last.id, stamp: stamp) }
        draft = nil
    }

    /// Bir set (grupta bir tur) daha.
    public mutating func addRound(_ key: String) {
        guard let unit = cursor(day, doc, focus: nil).units.first(where: { $0.id == key }), !unit.isSkipped else { return }
        // Öteki cihazda yapılmış fazladan setler de sayılır.
        let current = max(extraRounds[key] ?? 0, unit.members.map(\.extra).max() ?? 0)
        if current < Self.maxExtraRounds { extraRounds[key] = current + 1 }
    }
    private static let maxExtraRounds = 10

    /// Bugün yapılmayacak set plandan düşer. Yapılmış set ve hareketin son seti düşmez (`delete`, `skip`).
    public mutating func drop(rowId: String, setIndex: Int, stamp: Stamp) {
        let planned = sets(rowId).filter { !$0.extra }
        guard planned.count > 1, planned.contains(where: { $0.setIndex == setIndex && $0.logged == nil }) else { return }
        dropped[rowId, default: []].append(setIndex)
        syncPlanned(rowId, stamp)
    }

    /// Kaydı bugünkü set sayısına getirir. Sunucu ve koç planlanan sayıyı setlerden okur: eski sayı kalsa hareket yarım
    /// görünürdü.
    private mutating func syncPlanned(_ rowId: String, _ stamp: Stamp) {
        guard var entry = doc.entry(forRow: rowId), let count = day.rows[rowId]?.plan.sets.count else { return }
        for index in entry.sets.indices where entry.sets[index].type == .working && !entry.sets[index].isExtra && entry.sets[index].plannedSetCount != count {
            entry.sets[index].plannedSetCount = count
            (entry.sets[index].editedAt, entry.sets[index].by) = (stamp.at, stamp.by)
            (entry.updatedAt, entry.by) = (stamp.at, stamp.by)
        }
        entry.settle(planned: count, stamp)
        put(entry)
    }

    /// Hareketi (grupta hepsini) geçer; sona iner. Bitmiş ya da geçilmiş hareket olduğu gibi kalır.
    public mutating func skip(_ key: String, stamp: Stamp) {
        guard let open = cursor(day, doc, focus: nil).units.first(where: { $0.id == key }), !open.isSkipped, !open.isFinished else { return }
        prepare(stamp)
        let units = cursor(day, doc, focus: nil).units
        guard let unit = units.first(where: { $0.id == key }) else { return }
        update(unit, stamp) { entry, _ in
            entry.status = .skipped
            entry.skip = .init(reason: entry.skip?.reason, moved: true)
        }
        doc.order = .init(value: (units.filter { $0.id != key } + [unit]).flatMap { $0.members.compactMap(\.entryId) }, updatedAt: stamp.at, by: stamp.by)
        doc = doc.normalized()
    }

    /// Geçilen hareketi geri alır.
    public mutating func restore(_ key: String, stamp: Stamp) {
        prepare(stamp)
        guard let unit = cursor(day, doc, focus: nil).units.first(where: { $0.id == key }) else { return }
        update(unit, stamp) { entry, member in
            entry.status = member.status(skipped: false)
            entry.skip = .init(moved: true)
        }
        doc = doc.normalized()
    }

    // MARK: İki cihazda yazılan aynı set

    /// Saat ve telefon bağlantısızken aynı seti ayrı ayrı yazdıysa sonradan yazılanı: "Aynı set mi?" diye sorulur.
    /// Aynıysa `delete`, ayrı setse `keep`. Kendiliğinden silinmez: gerçekten yapılmış bir set kaybolmasın.
    public var repeatedSet: SessionSet? {
        for entry in doc.entries {
            var first = Set<Int>()
            for set in entry.working {
                guard let index = set.setIndex else { continue }
                if !first.insert(index).inserted { return set }
            }
        }
        return nil
    }

    /// Ayrı bir setmiş: plandaki ilk boş yere geçer, yer yoksa fazladan set olur.
    public mutating func keep(setId: String, stamp: Stamp) {
        guard let entry = doc.entries.first(where: { $0.sets.contains { $0.id == setId } }) else { return }
        let used = Set(entry.sets.filter { $0.type == .working }.compactMap(\.setIndex))
        let day = day, rowId = entry.swappedFrom ?? entry.rowId ?? entry.id
        let row = day.rows[rowId], template = day.template(rowId)
        let planned = row?.plan.sets ?? []
        let free = planned.first { !used.contains($0.setIndex) }
        let extra = free == nil ? row.flatMap { row in template.map { extraPlan(row, $0) } } : nil
        change(setId, stamp) { set in
            set.setIndex = free?.setIndex ?? max(used.max() ?? 0, planned.map(\.setIndex).max() ?? 0) + 1
            if free == nil { set.extra = true }
            // Hedef ve planlanan ağırlık yeni yerinindir; öneri bunlarla karşılaştırır.
            if let free, let template, template.sets.indices.contains(free.setIndex) { set.target = template.sets[free.setIndex] } else if let extra { set.target = extra.target }
            if set.kg != nil, let kg = free?.weightKg ?? extra?.kg { set.plannedKg = kg }
        }
    }

    // MARK: Eşitleme

    /// Saatten, telefondan ya da sunucudan gelen kopya: iki tarafın setleri de kalır.
    public mutating func merge(_ other: SessionDoc, stamp: Stamp) {
        guard other.id == doc.id else { return }
        doc = .merged([other, doc])
        doc.writer = writer
        // Burada silinen set öteki cihazda yapıldıysa plana geri gelir; öteki cihaz silmeyi bilmez, sayı burada düzelir.
        for (rowId, indexes) in dropped {
            let done = Set(doc.entry(forRow: rowId)?.working.compactMap(\.setIndex) ?? [])
            let left = indexes.filter { !done.contains($0) }
            dropped[rowId] = left.isEmpty ? nil : left
            syncPlanned(rowId, stamp)
        }
    }

    /// Sunucunun yanıtı: antrenman burada hâlâ sürüyor, tarih sunucunun.
    public mutating func acknowledge(_ server: SessionDoc, stamp: Stamp) {
        guard server.id == doc.id else { return }
        merge(server, stamp: stamp)
        (doc.status, doc.finishedAt, doc.date) = (.active, nil, server.date)
    }

    /// Bitirmek için gönderilecek belge.
    public func finished(at stamp: Stamp) -> SessionDoc {
        var out = doc
        (out.status, out.finishedAt) = (.finished, stamp.at)
        return out
    }

    // MARK: Kayıt

    private var taken: Set<String> {
        Set(doc.deletedSetIds + doc.deletedEntryIds + doc.waterTaps.map(\.id) + doc.entries.flatMap { [$0.id] + $0.sets.map(\.id) })
    }

    /// Satırın kaydı; yoksa yenisi. Kimlik satırdan gelir: iki cihaz aynı harekete aynı kaydı açar.
    private func entry(_ rowId: String, _ day: WorkoutDay, _ stamp: Stamp) -> SessionEntry? {
        if let entry = doc.entry(forRow: rowId) { return entry }
        guard let row = day.rows[rowId], rowId.hasPrefix("r_") else { return nil }
        let natural = "e_" + rowId.dropFirst(2)
        let planned = row.plan.sets.count
        let fewer = planned > 0 && planned != (day.template(rowId)?.sets.count ?? planned)
        return SessionEntry(
            id: taken.contains(natural) ? ID.make("e", 6, taken: taken) : natural, rowId: row.rowId, blockId: row.blockId, exerciseId: row.exerciseId,
            title: row.title, deviceId: row.deviceId, status: .pending, plannedSets: fewer ? planned : nil,
            plan: .init(topWeightKg: row.plan.topWeightKg, reason: row.plan.reason, stage: row.stage), setupNote: row.setupNote,
            updatedAt: stamp.at, by: stamp.by, sets: []
        )
    }

    private mutating func prepare(_ stamp: Stamp) {
        let day = day
        for row in day.blocks.flatMap(\.rows) where doc.entry(forRow: row.id) == nil {
            if let entry = entry(row.id, day, stamp) { doc.entries.append(entry) }
        }
    }

    private mutating func put(_ entry: SessionEntry) {
        if let index = doc.entries.firstIndex(where: { $0.id == entry.id }) { doc.entries[index] = entry } else { doc.entries.append(entry) }
        doc = doc.normalized()
    }

    private mutating func change(_ setId: String, _ stamp: Stamp, _ edit: (inout SessionSet) -> Void) {
        for e in doc.entries.indices {
            guard let s = doc.entries[e].sets.firstIndex(where: { $0.id == setId }) else { continue }
            edit(&doc.entries[e].sets[s])
            (doc.entries[e].sets[s].editedAt, doc.entries[e].sets[s].by) = (stamp.at, stamp.by)
        }
        doc = doc.normalized()
    }

    private mutating func update(_ unit: WorkoutCursor.Unit, _ stamp: Stamp, _ edit: (inout SessionEntry, WorkoutCursor.Member) -> Void) {
        for member in unit.members {
            guard let index = doc.entries.firstIndex(where: { $0.id == member.entryId }) else { continue }
            edit(&doc.entries[index], member)
            (doc.entries[index].updatedAt, doc.entries[index].by) = (stamp.at, stamp.by)
        }
    }
}

private extension SessionEntry {
    /// Durum yapılan setlerden; geçilen hareket geçilmiş kalır.
    mutating func settle(planned: Int, _ stamp: Stamp) {
        let count = working.count
        let new: EntryStatus = status == .skipped ? .skipped : count >= planned ? .done : count > 0 ? .partial : .pending
        guard new != status else { return }
        (status, updatedAt, by) = (new, stamp.at, stamp.by)
    }
}
