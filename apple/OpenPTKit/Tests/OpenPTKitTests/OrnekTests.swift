import Foundation
import Testing
@testable import OpenPTKit

/// Sunucunun gerçek kurallarıyla üretilmiş örnekler (`src/lib/swift-fixtures.test.ts`): iki dil aynı sonucu vermeli.
private func ornek<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T {
    let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Ornekler"))
    return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
}

private struct WalkCase: Decodable {
    struct Step: Decodable {
        var stamp: Stamp
        var focus: String?
        var draft: SetDraft?
        var next: NextSet?
        var op: String
        var kg: Double?
        var value: Int?
        var setId: String?
        var rowId: String?
        var setIndex: Int?
        var effort: Effort?
        var after: AfterLog?
        var progress: WorkoutCursor.Progress
        var allDone: Bool
        var key: String
        var nextUnit: String?
        var previousUnit: String?
        var doc: SessionDoc
    }
    var name: String
    var plan: WorkoutDay
    var extras: [String: ExtraRow]
    var start: SessionDoc
    var steps: [Step]
}

@Test func antrenmanAkisiSunucuylaAyni() throws {
    let cases: [WalkCase] = try ornek("antrenman")
    #expect(cases.count == 36)
    for item in cases {
        var workout = Workout(day: item.plan, doc: item.start, writer: "w_aaaaaa")
        workout.extras = item.extras
        #expect(Workout(day: item.plan, today: "2026-12-22", now: .now, writer: "w_aaaaaa").doc.program == item.start.program)
        for (index, step) in item.steps.enumerated() {
            let place: Comment = "\(item.name) adım \(index) \(step.op)"
            workout.focus = step.focus
            workout.draft = step.draft
            #expect(workout.next == step.next, place)
            switch step.op {
            case "log":
                let next = try #require(step.next)
                let logged = workout.log(next, kg: step.kg, value: step.value ?? 0, stamp: step.stamp, id: step.setId)
                let result = try #require(logged)
                #expect(result.after == step.after, place)
            case "delete": workout.delete(setId: step.setId!, stamp: step.stamp)
            case "edit": workout.edit(setId: step.setId!, kg: step.kg, value: step.value!, stamp: step.stamp)
            case "effort": workout.setEffort(step.effort, setId: step.setId!, stamp: step.stamp)
            case "skip": workout.skip(step.key, stamp: step.stamp)
            case "restore": workout.restore(step.key, stamp: step.stamp)
            case "drop": workout.drop(rowId: step.rowId!, setIndex: step.setIndex!, stamp: step.stamp)
            case "round": workout.addRound(step.key)
            default: Issue.record("bilinmeyen adım \(step.op)")
            }
            #expect(workout.doc == step.doc, place)
            // Örneklerdeki ilerleme açık hareket yokken hesaplanır.
            workout.focus = nil
            #expect(workout.cursor.progress == step.progress, place)
            #expect(workout.cursor.allDone == step.allDone, place)
            #expect(workout.unit(after: step.key) == step.nextUnit, place)
            #expect(workout.unit(before: step.key) == step.previousUnit, place)
            if workout.doc != step.doc { return }
        }
    }
}

private struct MergeCase: Decodable { var input: [SessionDoc]; var merged: SessionDoc }

@Test func birlestirmeSunucuylaAyni() throws {
    for item in try ornek("birlestirme", as: [MergeCase].self) {
        #expect(SessionDoc.merged(item.input) == item.merged)
    }
}

private struct RestCase: Decodable {
    struct Heart: Decodable { var bpm: Int?; var recovery: Int }
    struct Step: Decodable { var now: Double; var delta: Double; var ack: Bool; var heart: Heart?; var tick: RestTick; var endsAt: Double }
    var steps: [Step]
}

@Test func dinlenmeSunucuylaAyni() throws {
    for (number, item) in try ornek("dinlenme", as: [RestCase].self).enumerated() {
        var timer = RestTimer(setId: "st_00000001", seconds: 60, now: 0)
        for (index, step) in item.steps.enumerated() {
            if step.delta != 0 { timer.adjust(by: step.delta, now: step.now) }
            if step.ack { timer.acknowledged = true }
            let tick = timer.tick(now: step.now, heart: step.heart.map { .init(bpm: $0.bpm, recovery: $0.recovery) })
            #expect(tick == step.tick, "örnek \(number) adım \(index)")
            #expect(timer.endsAt == step.endsAt, "örnek \(number) adım \(index)")
        }
    }
}

private struct NumberCases: Decodable {
    struct GridCase: Decodable { var name: String; var spec: LoadSpec; var kg: Double; var floor, up, up3, below: Double?; var decreased, pct: Double }
    struct Overload: Decodable { var kg, entered: Double; var over: Bool }
    struct Kcal: Decodable { var seconds, distanceM: Int; var inclinePct, mass: Double; var kcal: Int? }
    struct Heart: Decodable { struct Pair: Decodable { var recovery, alert: Int }; var age: Int?; var pt: Pair?; var limits: HeartLimits }
    var grid: [GridCase]; var overload: [Overload]; var kcal: [Kcal]; var heart: [Heart]
}

@Test func sayilarSunucuylaAyni() throws {
    let cases: NumberCases = try ornek("sayilar")
    for item in cases.grid {
        let grid = Grid(item.spec)
        let place: Comment = "\(item.name) \(item.kg)"
        #expect(grid?.floor(item.kg) == item.floor, place)
        #expect(grid?.up(item.kg, 1) == item.up, place)
        #expect(grid?.up(item.kg, 3) == item.up3, place)
        #expect(grid?.below(item.kg, target: item.kg - 1) == item.below, place)
        #expect(item.spec.decreased(item.kg) == item.decreased, place)
        #expect(item.spec.percent(72.5, ofTop: item.kg) == item.pct, place)
    }
    for item in cases.overload { #expect(isOverload(target: item.kg, entered: item.entered) == item.over, "\(item.kg) \(item.entered)") }
    for item in cases.kcal { #expect(walkKcal(seconds: item.seconds, distanceM: item.distanceM, inclinePct: item.inclinePct, bodyMassKg: item.mass) == item.kcal) }
    for item in cases.heart { #expect(HeartLimits.resolve(coach: item.pt.map { ($0.recovery, $0.alert) }, age: item.age) == item.limits) }
}

private struct RecordCase: Decodable {
    struct Row: Decodable { var type: SetType; var kg: Double?; var reps, seconds: Int? }
    var older: [[Row]]; var now: [Row]; var hits: [RecordHit]
}

@Test func rekorlarSunucuylaAyni() throws {
    func best(_ rows: [RecordCase.Row]) -> ExerciseBest {
        ExerciseBest(rows.filter { $0.type == .working }.map { .init(kg: $0.kg, reps: $0.reps, seconds: $0.seconds) })
    }
    for (index, item) in try ornek("rekorlar", as: [RecordCase].self).enumerated() {
        let before = item.older.map(best).reduce(ExerciseBest(), +)
        #expect(best(item.now).records(over: before) == item.hits, "örnek \(index)")
    }
}
