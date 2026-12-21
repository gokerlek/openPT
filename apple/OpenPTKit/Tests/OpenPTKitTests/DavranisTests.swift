import Foundation
import Testing
@testable import OpenPTKit

private func stamp(_ second: Double) -> Stamp { Stamp(at: Date(timeIntervalSince1970: 1_800_000_000 + second), by: "w_aaaaaa") }

/// İki blok: ağırlığı artan halter, süper set.
private func gun() throws -> WorkoutDay {
    let json = """
    {"dayId":"d_000001","dayName":"Gün A","phaseId":"p_000001","revision":1,"plannedDayId":null,"blocks":[
      {"id":"b_000001","kind":"single","restSeconds":90,"rows":[{"id":"r_000001","exerciseId":"squat","sets":[{"min":10,"max":12,"loadPct":80},{"min":6,"max":8}]}]},
      {"id":"b_000002","kind":"superset","restSeconds":60,"rows":[{"id":"r_000002","exerciseId":"row","sets":[{"min":8,"max":12}]},{"id":"r_000003","exerciseId":"plank","sets":[{"min":30,"max":45}]}]}],
     "rows":{
      "r_000001":{"rowId":"r_000001","blockId":"b_000001","exerciseId":"squat","title":"Squat","trackingType":"weight_reps","spec":{"trackingType":"weight_reps","loadStepKg":2.5,"minLoadKg":20},"rule":{"scheme":"double","targetRir":2},"plan":{"sets":[{"weightKg":47.5,"target":10,"amrap":false,"loadPct":80,"setIndex":0},{"weightKg":60,"target":6,"amrap":false,"setIndex":1}],"topWeightKg":60,"reason":"first_time"},"lastTime":[]},
      "r_000002":{"rowId":"r_000002","blockId":"b_000002","exerciseId":"row","title":"Row","trackingType":"weight_reps","spec":{"trackingType":"weight_reps","loadStepKg":5,"minLoadKg":0},"rule":{"scheme":"double","targetRir":2},"plan":{"sets":[{"weightKg":30,"target":8,"amrap":false,"setIndex":0}],"topWeightKg":30,"reason":"first_time"},"lastTime":[]},
      "r_000003":{"rowId":"r_000003","blockId":"b_000002","exerciseId":"plank","title":"Plank","trackingType":"duration","spec":{"trackingType":"duration","loadStepKg":0,"minLoadKg":0},"rule":{"scheme":"double","targetRir":2},"plan":{"sets":[{"weightKg":0,"target":30,"amrap":false,"setIndex":0}],"topWeightKg":0,"reason":"first_time"},"lastTime":[]}}}
    """
    return try JSONDecoder().decode(WorkoutDay.self, from: Data(json.utf8))
}

private func antrenman(writer: String = "w_aaaaaa") throws -> Workout {
    Workout(day: try gun(), today: "2026-12-22", now: stamp(0).date, writer: writer)
}

// MARK: Saat tekerleği ve düğmeler

@Test func tekerlekAgirligiAletinAdimiylaDegistirir() throws {
    var workout = try antrenman()
    workout.turn(.weight, by: 2)
    #expect(workout.next?.kg == 52.5)
    workout.turn(.weight, by: -1)
    #expect(workout.next?.kg == 50)
    workout.turn(.value, by: 3)
    #expect(workout.next?.value == 13)
    #expect(workout.next?.kg == 50)
}

@Test func tekerlekSinirlardaDurur() throws {
    var workout = try antrenman()
    workout.turn(.weight, by: -100)
    #expect(workout.next?.kg == 20)
    workout.turn(.value, by: -100)
    #expect(workout.next?.value == 1)
    workout.turn(.weight, by: 100_000)
    #expect(workout.next?.kg == 1000)
}

@Test func sureliHareketBesSaniyeAdimlar() throws {
    var workout = try antrenman()
    workout.focus = "b_000002"
    workout.log(stamp: stamp(1))
    #expect(workout.next?.rowId == "r_000003")
    workout.turn(.value, by: 2)
    #expect(workout.next?.value == 40)
    workout.turn(.weight, by: 2)
    #expect(workout.next?.kg == nil)
}

@Test func tamamSetiYazarVeDinlenmeyiBaslatir() throws {
    var workout = try antrenman()
    let logged = workout.log(stamp: stamp(1))
    let result = try #require(logged)
    #expect(result.after == .same(restSeconds: 90))
    #expect(workout.rest?.endsAt == stamp(91).date.timeIntervalSince1970 * 1000)
    #expect(workout.next?.position == 1)
    #expect(workout.next?.kg == 60)
    #expect(workout.draft == nil)
}

@Test func superSetteAradaDinlenmeYok() throws {
    var workout = try antrenman()
    workout.focus = "b_000002"
    let logged = workout.log(stamp: stamp(1))
    let result = try #require(logged)
    #expect(result.after == .member(transitionSeconds: 0))
    #expect(workout.rest == nil)
}

@Test func geriAlSonSetiSiler() throws {
    var workout = try antrenman()
    workout.log(stamp: stamp(1))
    workout.log(stamp: stamp(2))
    workout.undoLast(stamp: stamp(3))
    #expect(workout.cursor.progress.doneSets == 1)
    #expect(workout.next?.position == 1)
    #expect(workout.rest == nil)
}

@Test func listedenSecilenSetOneGelir() throws {
    var workout = try antrenman()
    workout.select(rowId: "r_000001", setIndex: 1)
    #expect(workout.focus == "b_000001")
    #expect(workout.next?.setIndex == 1)
}

@Test func saatVeTelefonAyniAntrenmaniBirlestirir() throws {
    var phone = try antrenman()
    var watch = Workout(day: phone.plan, doc: phone.doc, writer: "w_bbbbbb")
    phone.log(stamp: stamp(1))
    watch.focus = "b_000002"
    watch.log(stamp: Stamp(at: stamp(2).date, by: "w_bbbbbb"))
    phone.merge(watch.doc, stamp: stamp(9))
    watch.merge(phone.doc, stamp: stamp(9))
    #expect(phone.cursor.progress.doneSets == 2)
    #expect(phone.doc.entries == watch.doc.entries)
    #expect(phone.doc.writer == "w_aaaaaa")
}

@Test func saatteSilinenSetTelefondanGeriGelmez() throws {
    var phone = try antrenman()
    phone.log(stamp: stamp(1))
    var watch = Workout(day: phone.plan, doc: phone.doc, writer: "w_bbbbbb")
    watch.undoLast(stamp: Stamp(at: stamp(2).date, by: "w_bbbbbb"))
    phone.merge(watch.doc, stamp: stamp(9))
    #expect(phone.cursor.progress.doneSets == 0)
}

@Test func kayitliAntrenmanAynenGeriOkunur() throws {
    var workout = try antrenman()
    workout.log(stamp: stamp(1))
    workout.addRound("b_000001")
    workout.turn(.weight, by: 1)
    let back = try JSONDecoder().decode(Workout.self, from: JSONEncoder().encode(workout))
    #expect(back == workout)
}

// MARK: Tempo önerisi

private func oneri(_ bpm: Int?, seconds: Double, tracker: inout PaceCoach, spm: Double = 1.4) -> PaceCue? {
    tracker.update(bpm: bpm, speed: spm, at: seconds)
}

@Test func hizOnerisiIsinmadanSonraVeSabitNabizla() {
    var coach = PaceCoach(target: 120...135, alert: 170)
    #expect(oneri(100, seconds: 0, tracker: &coach) == nil)
    #expect(oneri(100, seconds: 170, tracker: &coach) == nil)
    #expect(oneri(100, seconds: 181, tracker: &coach) == .speedUp)
    #expect(oneri(100, seconds: 200, tracker: &coach) == nil, "aynı öneri hemen yinelenmez")
    #expect(oneri(100, seconds: 245, tracker: &coach) == .speedUp)
}

@Test func hedefUstundeYavaslatir() {
    var coach = PaceCoach(target: 120...135, alert: 170)
    _ = oneri(140, seconds: 185, tracker: &coach)
    #expect(oneri(140, seconds: 200, tracker: &coach) == .slowDown)
}

@Test func uyariSinirindaIsinmayiBeklemez() {
    var coach = PaceCoach(target: 120...135, alert: 170)
    #expect(oneri(175, seconds: 10, tracker: &coach) == nil)
    #expect(oneri(175, seconds: 16, tracker: &coach) == .easeOff)
}

@Test func nabizYoksaYaDaDuruyorsaHizlanDemez() {
    var coach = PaceCoach(target: 120...135, alert: 170)
    #expect(oneri(nil, seconds: 200, tracker: &coach) == nil)
    #expect(oneri(nil, seconds: 260, tracker: &coach) == nil)
    var still = PaceCoach(target: 120...135, alert: 170)
    _ = oneri(100, seconds: 185, tracker: &still, spm: 0)
    #expect(oneri(100, seconds: 240, tracker: &still, spm: 0) == nil)
}

@Test func kapaliyseYalnizUyarir() {
    var coach = PaceCoach(target: 120...135, alert: 170, suggestions: false)
    _ = oneri(100, seconds: 185, tracker: &coach)
    #expect(oneri(100, seconds: 240, tracker: &coach) == nil)
    _ = oneri(180, seconds: 250, tracker: &coach)
    #expect(oneri(180, seconds: 256, tracker: &coach) == .easeOff)
}

// MARK: Süre sayacı

@Test func sureDuraklatilincaDurur() {
    var clock = ActivityClock()
    clock.start(at: 100)
    clock.pause(at: 160)
    #expect(clock.elapsed(at: 500) == 60)
    clock.start(at: 500)
    clock.start(at: 505)
    #expect(clock.elapsed(at: 510) == 70)
}

// MARK: Su

@Test func suYudumlariSifirinAltinaInmez() {
    var water = WaterLog(sips: 0, dayStart: stamp(0).date)
    water.sip(-1, at: stamp(1).date)
    #expect(water.pending.isEmpty)
    water.sip(1, at: stamp(2).date)
    water.sip(1, at: stamp(3).date)
    water.sip(-1, at: stamp(4).date)
    #expect(water.sips == 1)
}

@Test func artArdaYudumlarTekKayittaToplanir() {
    var water = WaterLog(sips: 0, dayStart: stamp(0).date)
    for second in 1...4 { water.sip(1, at: stamp(Double(second)).date) }
    #expect(water.pending.map(\.d) == [4])
    water.sip(1, at: stamp(100).date)
    #expect(water.pending.map(\.d) == [4, 1])
    water.sip(-1, at: stamp(101).date)
    #expect(water.pending.map(\.d) == [4], "geri alınan yudumdan boş kayıt kalmaz")
}

@Test func gidenSuKaydiDegismez() {
    var water = WaterLog(sips: 0, dayStart: stamp(0).date)
    water.sip(1, at: stamp(1).date)
    let sent = water.batch()
    water.sip(1, at: stamp(2).date)
    #expect(water.pending.map(\.d) == [1, 1])
    water.confirm(sent, sips: 21)
    #expect(water.pending.count == 1)
    #expect(water.sips == 22)
    #expect(water.glasses == 2)
    #expect(water.sipsInGlass == 2)
}

@Test func gonderilmemisDununSuyuBugunSayilmazAmaKaybolmaz() {
    var water = WaterLog(sips: 0, dayStart: stamp(0).date)
    water.sip(1, at: stamp(1).date)
    let kabul1 = water.startDay(stamp(86_400).date, sips: 0)
    #expect(kabul1)
    #expect(water.sips == 0)
    #expect(water.pending.count == 1)
}

@Test func yudumSunucununBekledigiBicimdeGider() throws {
    var water = WaterLog(sips: 0, dayStart: stamp(0).date)
    water.sip(1, at: stamp(1).date)
    let json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(water.batch())) as? [[String: Any]])
    #expect(json[0]["u"] as? String == "sip")
    #expect((json[0]["id"] as? String)?.wholeMatch(of: /wt_[a-z0-9]{8}/) != nil)
}

// MARK: İki cihazda aynı set

@Test func ikiCihazdaYazilanAyniSetSorulur() throws {
    var phone = try antrenman()
    var watch = Workout(day: phone.plan, doc: phone.doc, writer: "w_bbbbbb")
    phone.log(stamp: stamp(1))
    watch.log(stamp: Stamp(at: stamp(5).date, by: "w_bbbbbb"))
    #expect(phone.repeatedSet == nil)
    phone.merge(watch.doc, stamp: stamp(9))
    let second = try #require(phone.repeatedSet)
    #expect(second.by == "w_bbbbbb")

    var same = phone
    same.delete(setId: second.id, stamp: stamp(6))
    #expect(same.repeatedSet == nil)
    #expect(same.cursor.progress.doneSets == 1)

    var different = phone
    different.keep(setId: second.id, stamp: stamp(6))
    #expect(different.repeatedSet == nil)
    #expect(different.cursor.progress.doneSets == 2)
    #expect(different.sets("r_000001").allSatisfy { $0.logged != nil })
}

@Test func planiAsanTekrarFazladanSetOlur() throws {
    var phone = try antrenman()
    phone.log(stamp: stamp(1))
    phone.log(stamp: stamp(2))
    var watch = Workout(day: phone.plan, today: "2026-12-22", now: stamp(0).date, writer: "w_bbbbbb")
    watch = Workout(day: watch.plan, doc: { var doc = watch.doc; doc.id = phone.doc.id; return doc }(), writer: "w_bbbbbb")
    watch.log(stamp: Stamp(at: stamp(3).date, by: "w_bbbbbb"))
    phone.merge(watch.doc, stamp: stamp(9))
    let second = try #require(phone.repeatedSet)
    phone.keep(setId: second.id, stamp: stamp(4))
    #expect(phone.repeatedSet == nil)
    #expect(phone.sets("r_000001").filter(\.extra).count == 1)
}

@Test func puanlananTekrarSetiYineSorulur() throws {
    var phone = try antrenman()
    var watch = Workout(day: phone.plan, doc: phone.doc, writer: "w_bbbbbb")
    phone.log(stamp: stamp(1))
    watch.log(stamp: Stamp(at: stamp(5).date, by: "w_bbbbbb"))
    phone.merge(watch.doc, stamp: stamp(9))
    let second = try #require(phone.repeatedSet)
    phone.setEffort(.good, setId: second.id, stamp: stamp(6))
    #expect(phone.repeatedSet?.id == second.id)
}

@Test func ayriSetYeniYerininHedefiniAlir() throws {
    var phone = try antrenman()
    var watch = Workout(day: phone.plan, doc: phone.doc, writer: "w_bbbbbb")
    phone.log(stamp: stamp(1))
    watch.log(stamp: Stamp(at: stamp(5).date, by: "w_bbbbbb"))
    phone.merge(watch.doc, stamp: stamp(9))
    let second = try #require(phone.repeatedSet)
    phone.keep(setId: second.id, stamp: stamp(6))
    let moved = try #require(phone.doc.entries[0].sets.first { $0.id == second.id })
    #expect(moved.setIndex == 1)
    #expect(moved.plannedKg == 60)
    #expect(moved.target == SetTarget(min: 6, max: 8))
}

// MARK: Set silme, ekleme, geçme

@Test func silinenSettenSonraHareketTamamdir() throws {
    var workout = try antrenman()
    workout.log(stamp: stamp(1))
    workout.drop(rowId: "r_000001", setIndex: 1, stamp: stamp(2))
    #expect(workout.doc.entries[0].status == .done)
    #expect(workout.doc.entries[0].sets[0].plannedSetCount == 1)
}

@Test func yapilmisSetPlandanDusmez() throws {
    var workout = try antrenman()
    workout.log(stamp: stamp(1))
    workout.drop(rowId: "r_000001", setIndex: 0, stamp: stamp(2))
    #expect(workout.sets("r_000001").count == 2)
}

@Test func otekiCihazinFazladanSetindenSonraBirSetDahaEklenir() throws {
    var phone = try antrenman()
    var watch = Workout(day: phone.plan, doc: phone.doc, writer: "w_bbbbbb")
    for second in 1...2 { watch.log(stamp: Stamp(at: stamp(Double(second)).date, by: "w_bbbbbb")) }
    watch.addRound("b_000001")
    watch.focus = "b_000001"
    watch.log(stamp: Stamp(at: stamp(3).date, by: "w_bbbbbb"))
    phone.merge(watch.doc, stamp: stamp(9))
    phone.addRound("b_000001")
    #expect(phone.sets("r_000001").filter { $0.extra && $0.logged == nil }.count == 1)
}

/// Üç setlik hareket: telefon üçüncüyü siler, saat bunu bilmez.
private func silinenSet() throws -> (phone: Workout, watch: Workout) {
    var day = try gun()
    day.rows["r_000001"]?.plan.sets.append(.init(weightKg: 60, target: 6, amrap: false, loadPct: nil, setIndex: 2))
    day.blocks[0].rows[0].sets.append(SetTarget(min: 6, max: 8))
    var phone = Workout(day: day, today: "2026-12-22", now: stamp(0).date, writer: "w_aaaaaa")
    phone.log(stamp: stamp(1))
    let watch = Workout(day: day, doc: phone.doc, writer: "w_bbbbbb")
    phone.drop(rowId: "r_000001", setIndex: 2, stamp: stamp(2))
    return (phone, watch)
}

@Test func telefondaSilinenSetSaattenGelenKayitlaYarimGorunmez() throws {
    var (phone, watch) = try silinenSet()
    watch.log(stamp: Stamp(at: stamp(3).date, by: "w_bbbbbb"))
    phone.merge(watch.doc, stamp: stamp(9))
    #expect(phone.doc.entries[0].status == .done)
    #expect(phone.doc.entries[0].sets.map(\.plannedSetCount) == [2, 2])
}

@Test func silinenSetSaatteYapildiysaGeriGelir() throws {
    var (phone, watch) = try silinenSet()
    for second in 3...4 { watch.log(stamp: Stamp(at: stamp(Double(second)).date, by: "w_bbbbbb")) }
    phone.merge(watch.doc, stamp: stamp(9))
    #expect(phone.sets("r_000001").filter { $0.logged != nil }.count == 3)
    #expect(phone.doc.entries[0].status == .done)
    #expect(phone.doc.entries[0].sets.map(\.plannedSetCount) == [3, 3, 3])
}

@Test func bitmisHareketGecilemez() throws {
    var workout = try antrenman()
    workout.log(stamp: stamp(1))
    workout.log(stamp: stamp(2))
    workout.skip("b_000001", stamp: stamp(3))
    #expect(workout.doc.entries.first { $0.rowId == "r_000001" }?.status == .done)
}

@Test func gecenSeferkiAgirlikAsiriSayilmaz() throws {
    var day = try gun()
    day.rows["r_000001"]?.lastTime = [.init(setIndex: 0, kg: 100, value: 10), .init(setIndex: 1, kg: 100, value: 6)]
    var workout = Workout(day: day, today: "2026-12-22", now: stamp(0).date, writer: "w_aaaaaa")
    workout.turn(.weight, by: 20)
    #expect(workout.asksOverload)
    workout.log(overload: true, stamp: stamp(1))
    #expect(workout.next?.kg == 100)
    workout.log(stamp: stamp(2))
    #expect(workout.doc.entries[0].sets.map(\.overload) == [true, nil])
}

@Test func baskaCihazdaBitenAntrenmandaEksikSetlerBilinir() throws {
    var phone = try antrenman()
    phone.log(stamp: stamp(1))
    let server = phone.finished(at: stamp(2))
    #expect(phone.doc.setsMissing(from: server) == 0)
    phone.log(stamp: stamp(3))
    #expect(phone.doc.setsMissing(from: server) == 1)
    var deleted = server
    deleted.deletedSetIds = phone.doc.entries.flatMap(\.sets).map(\.id)
    #expect(phone.doc.setsMissing(from: deleted) == 0, "sunucuda silinen set eksik sayılmaz")
}

@Test func yanitiGelmeyenYudumIkiKezSayilmaz() {
    var water = WaterLog(sips: 0, dayStart: stamp(0).date)
    water.sip(1, at: stamp(1).date)
    let sent = water.batch()
    // Sunucu yazdı, yanıt kayboldu: toplam bu yudumu içeriyor olabilir.
    let kabul2 = water.startDay(stamp(0).date, sips: 1)
    #expect(!kabul2)
    #expect(water.sips == 1)
    water.confirm(sent, sips: 1)
    let kabul3 = water.startDay(stamp(0).date, sips: 1)
    #expect(kabul3)
    #expect(water.sips == 1)
}

// MARK: Gönderim kuyruğu

@Test func kuyrukPencereyiBeklerVeCevrimdisiBirikir() throws {
    var workout = try antrenman()
    var queue = Outbox()
    #expect(queue.delay(at: 0) == nil)
    workout.log(stamp: stamp(1)); queue.changed()
    #expect(queue.delay(at: 10) == 0)
    let first = queue.begin(at: 10)
    #expect(queue.delay(at: 10) == nil, "uçta tek istek")
    queue.changed()
    queue.succeeded(first, slow: false)
    #expect(queue.delay(at: 12) == 13)
    let second = queue.begin(at: 25)
    queue.failed(second, at: 25, retryAfter: nil, random: 0.5)
    #expect(queue.delay(at: 25) == 5)
    let third = queue.begin(at: 30)
    queue.failed(third, at: 30, retryAfter: 60, random: 0.5)
    #expect(queue.delay(at: 30) == 60)
}

@Test func kuyrukYenidenAcilincaYarimIstegiYenidenYollar() throws {
    var queue = Outbox()
    queue.changed()
    _ = queue.begin(at: 1)
    let back = try JSONDecoder().decode(Outbox.self, from: JSONEncoder().encode(queue))
    #expect(back.delay(at: 100) == 0)
}
