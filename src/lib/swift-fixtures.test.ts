import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { walkKcal } from './cardio.ts';
import { resolveHeartLimits } from './heart-rate.ts';
import { gridOf, isOverload, percentOfTop, decreaseWeight, planSession, type LoadSpec, type SetTarget } from './progression.ts';
import type { SessionDoc } from './schemas/session.ts';
import { mergeAll } from './session-merge.ts';
import { bestOf, mergeBest, recordHits } from './session-records.ts';
import type { TemplateBlock } from './template-plan.ts';
import { addExercise, dropAt, listView, localWorkoutDay, nextUnitAfter, previousUnitBefore, restoreAt, swapRow } from './workout-flow.ts';
import type { ExtraRow, ExtraRows, WorkoutDay, WorkoutRow } from './workout-plan.ts';
import { acknowledgeRest, adjustRest, startRest, tickRest, type RestTimer } from './workout-rest.ts';
import {
  addExtraRound,
  afterLog,
  canDropSet,
  cursorOf,
  deleteSet,
  droppedWith,
  editSet,
  logSet,
  newSessionDoc,
  nextSet,
  setSetEffort,
  syncPlannedCount,
  type SetDraft,
} from './workout-session.ts';

/**
 * Swift çekirdeğinin (`apple/OpenPTKit`) örnekleri: aynı girdiyle iki dil aynı sonucu vermeli. Değerleri buradaki gerçek
 * fonksiyonlar üretir, Swift testleri aynı dosyaları okur. Bu test dosyaların güncel olduğunu denetler: bir kural
 * değişirse burası kırılır, `SWIFT_ORNEK_YAZ=1 npm test` dosyaları yeniler ve Swift testleri farkı gösterir.
 */

const DIR = new URL('../../apple/OpenPTKit/Tests/OpenPTKitTests/Ornekler/', import.meta.url);

/** Tohumlu rastgele: dosyalar her üretimde aynı. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(random: () => number, items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
const bytes = (random: () => number) => (n: number) => Uint8Array.from({ length: n }, () => Math.floor(random() * 256));

const START = Date.parse('2026-12-22T08:00:00.000Z');
const iso = (ms: number) => new Date(START + ms).toISOString();

const SPECS: Record<string, LoadSpec> = {
  halter: { trackingType: 'weight_reps', loadStepKg: 2.5, minLoadKg: 20 },
  blok: { trackingType: 'weight_reps', loadStepKg: 5, minLoadKg: 0, loadsKg: [5, 12, 19, 26, 33, 40, 47] },
  kizak: { trackingType: 'weight_reps', loadStepKg: 5, minLoadKg: 37, maxLoadKg: 120 },
  vucut: { trackingType: 'bodyweight_reps', loadStepKg: 0, minLoadKg: 0 },
  sure: { trackingType: 'duration', loadStepKg: 0, minLoadKg: 0 },
};

type RowInput = { spec: keyof typeof SPECS; sets: SetTarget[]; top?: number; last?: boolean; cardio?: 'walk' | 'machine'; adjusted?: 'readiness'; fewer?: boolean };
type BlockInput = { kind: TemplateBlock['kind']; rest: number; transition?: number; rows: RowInput[] };

function rowOf(input: RowInput, rowId: string, blockId: string, name: string): WorkoutRow {
  const spec = SPECS[input.spec] as LoadSpec;
  const rule = { scheme: 'double', targetMin: input.sets[0]!.min, targetMax: input.sets[0]!.max, targetRir: 2 } as const;
  const plan = planSession({ spec, rule, sets: input.sets, history: [], startWeightKg: input.top ?? 0 });
  return {
    rowId,
    blockId,
    exerciseId: name,
    title: name.toUpperCase(),
    trackingType: spec.trackingType,
    ...(input.cardio ? { cardio: input.cardio } : {}),
    spec,
    rule: { scheme: 'double', targetRir: 2 },
    plan: input.fewer ? { ...plan, sets: plan.sets.slice(0, -1) } : plan,
    lastTime: input.last
      ? input.sets.map((set, setIndex) => ({ setIndex, ...(spec.trackingType === 'weight_reps' ? { kg: (input.top ?? 0) - 2.5 } : {}), value: set.min + 1, ...(input.cardio ? { distanceM: 900 } : {}) }))
      : [],
    ...(input.adjusted ? { adjusted: input.adjusted } : {}),
    stage: 'intro',
  } as WorkoutRow;
}

const id6 = (prefix: string, n: number) => `${prefix}_${String(n).padStart(6, '0')}`;

function dayOf(blocks: BlockInput[]): WorkoutDay {
  const rows: Record<string, WorkoutRow> = {};
  let n = 0;
  const body = blocks.map((block, b): TemplateBlock => ({
    id: id6('b', b + 1),
    kind: block.kind,
    restSeconds: block.rest,
    ...(block.transition !== undefined ? { transitionSeconds: block.transition } : {}),
    rows: block.rows.map((row) => {
      n += 1;
      const id = id6('r', n);
      rows[id] = rowOf(row, id, id6('b', b + 1), `hareket-${n}`);
      return { id, exerciseId: `hareket-${n}`, sets: row.sets };
    }),
  }));
  return { dayId: 'd_000001', dayName: 'Alt vücut', phaseId: 'p_000001', revision: 3, plannedDayId: 'd_000001', blocks: body, rows };
}

const straight = (n: number, min = 8, max = 12): SetTarget[] => Array.from({ length: n }, () => ({ min, max }));
const ramp: SetTarget[] = [{ min: 10, max: 12, loadPct: 60 }, { min: 8, max: 10, loadPct: 80 }, { min: 6, max: 8 }, { min: 6, max: 8, amrap: true }];

const DAYS: Record<string, BlockInput[]> = {
  duz: [{ kind: 'single', rest: 90, rows: [{ spec: 'halter', sets: straight(3), top: 60, last: true }] }, { kind: 'single', rest: 60, rows: [{ spec: 'vucut', sets: straight(2) }] }],
  artan: [{ kind: 'single', rest: 120, rows: [{ spec: 'halter', sets: ramp, top: 80 }] }, { kind: 'single', rest: 60, rows: [{ spec: 'blok', sets: ramp, top: 40 }] }],
  superset: [
    { kind: 'superset', rest: 75, rows: [{ spec: 'halter', sets: straight(3), top: 50 }, { spec: 'blok', sets: straight(2, 10, 15), top: 26, last: true }] },
    { kind: 'single', rest: 45, rows: [{ spec: 'sure', sets: [{ min: 30, max: 45 }, { min: 30, max: 45 }] }] },
  ],
  devre: [{ kind: 'circuit', rest: 90, transition: 15, rows: [{ spec: 'vucut', sets: straight(3) }, { spec: 'kizak', sets: straight(3), top: 57 }, { spec: 'sure', sets: [{ min: 20, max: 40 }] }] }],
  kardiyo: [{ kind: 'single', rest: 0, rows: [{ spec: 'sure', cardio: 'walk', last: true, sets: [{ min: 599, max: 1200, distanceM: 1000, inclinePct: 1 }] }] }, { kind: 'single', rest: 30, rows: [{ spec: 'halter', sets: straight(3), top: 40, adjusted: 'readiness', last: true, fewer: true }] }],
};

/** Muadil ya da eklenen hareket. */
function extraOf(input: RowInput, name: string): ExtraRow {
  return { exerciseId: name, row: rowOf(input, 'r_000099', 'b_000099', name), template: { id: 'r_000099', exerciseId: name, sets: input.sets }, restSeconds: 75 } as ExtraRow;
}

/** Danışanın kendi programından bir gün: ilk hareket muadiliyle değişmiş, sona bir hareket eklenmiş. */
function changedDay(random: () => number) {
  const plan: WorkoutDay = { ...dayOf(DAYS.superset!), source: 'own', programId: 'op_00000001', programName: 'Evde' } as WorkoutDay;
  const swap = extraOf({ spec: 'kizak', sets: straight(3, 6, 10), top: 57 }, 'muadil');
  const added = extraOf({ spec: 'halter', sets: ramp, top: 60 }, 'eklenen');
  const start = newSessionDoc(plan, { today: '2026-12-22', now: new Date(START), writer: 'w_aaaaaa', random: bytes(random) });
  const stamp = { at: iso(1000), by: 'w_aaaaaa' };
  const swapped = swapRow(plan, start, { rowId: 'r_000001', extra: swap, stamp, random: bytes(random) });
  const doc = addExercise(plan, swapped, { entryId: 'e_eklene', extra: added, stamp, random: bytes(random) });
  return { plan, start: doc, extras: { 'r_000001:muadil': swap, 'e_eklene:eklenen': added } as ExtraRows };
}

function draftOf(random: () => number, day: WorkoutDay): SetDraft {
  const rowId = pick(random, Object.keys(day.rows));
  const row = day.rows[rowId]!;
  return { rowId, setIndex: Math.floor(random() * row.plan.sets.length), ...(random() < 0.5 && row.trackingType === 'weight_reps' ? { kg: 42.5 } : {}), ...(random() < 0.5 ? { value: 9 } : {}) };
}

/** Antrenmanı rastgele ama tekrarlanabilir adımlarla yürütür; her adımda beklenen sonuç. */
function walk(name: string, seed: number) {
  const random = seeded(seed);
  const changed = name === 'degisen' ? changedDay(random) : null;
  const plan = changed?.plan ?? dayOf(DAYS[name]!);
  const extras: ExtraRows = changed?.extras ?? {};
  let extraRounds: Record<string, number> = {};
  let droppedSets: Record<string, number[]> = {};
  const start = changed?.start ?? newSessionDoc(plan, { today: '2026-12-22', now: new Date(START), writer: 'w_aaaaaa', random: bytes(random) });
  let doc: SessionDoc = start;
  let at = 0;
  const steps: unknown[] = [];
  for (let i = 0; i < 26; i++) {
    at += 40_000;
    const stamp = { at: iso(at), by: random() < 0.8 ? 'w_aaaaaa' : 'w_bbbbbb' };
    const day = localWorkoutDay({ plan, extras, extraRounds, droppedSets }, doc);
    const key = pick(random, day.blocks).id;
    const focus = random() < 0.5 ? key : null;
    const draft = focus && random() < 0.6 ? draftOf(random, day) : null;
    const next = nextSet(day, doc, draft, focus);
    const roll = random();
    const logged = doc.entries.flatMap((entry) => entry.sets);
    let op: Record<string, unknown>;
    let after: unknown = null;
    if (roll < 0.62 && next) {
      const before = doc;
      const kg = random() < 0.3 && next.kg !== undefined ? next.kg + 5 : next.kg;
      const value = Math.max(1, next.value + pick(random, [-4, 0, 0, 2, 4]));
      const result = logSet(day, doc, { ...next, kg, value, extra: next.extra === true, stamp, random: bytes(random) });
      doc = result.doc;
      after = afterLog(day, before, doc, focus, next);
      op = { op: 'log', kg, value, setId: result.setId };
    } else if (roll >= 0.62 && roll < 0.68 && logged.length > 0) {
      const set = pick(random, logged);
      doc = deleteSet(day, doc, set.id, stamp);
      op = { op: 'delete', setId: set.id };
    } else if (roll >= 0.68 && roll < 0.74 && logged.length > 0) {
      const set = pick(random, logged);
      doc = editSet(doc, set.id, { ...(set.kg !== undefined ? { kg: set.kg + 2.5 } : {}), value: 7 }, stamp);
      op = { op: 'edit', setId: set.id, kg: set.kg === undefined ? undefined : set.kg + 2.5, value: 7 };
    } else if (roll >= 0.74 && roll < 0.8 && logged.length > 0) {
      const set = pick(random, logged);
      const effort = pick(random, ['easy', 'hard'] as const);
      doc = setSetEffort(doc, set.id, effort, stamp);
      op = { op: 'effort', setId: set.id, effort };
    } else if (roll >= 0.8 && roll < 0.84) {
      // Ekran bitmiş ya da geçilmiş harekette "Atla" göstermez.
      const state = listView(day, doc).items.find((item) => item.key === key)?.state;
      if (state === 'current' || state === 'pending') doc = dropAt(day, doc, key, stamp, bytes(random));
      op = { op: 'skip', key };
    } else if (roll >= 0.84 && roll < 0.88) {
      doc = restoreAt(day, doc, key, stamp, bytes(random));
      op = { op: 'restore', key };
    } else if (roll >= 0.88) {
      const rowId = pick(random, Object.keys(day.rows));
      const setIndex = Math.floor(random() * 4);
      if (canDropSet(day, doc, rowId, setIndex)) {
        droppedSets = droppedWith(droppedSets, rowId, setIndex, true);
        doc = syncPlannedCount(localWorkoutDay({ plan, extras, extraRounds, droppedSets }, doc), doc, rowId, stamp);
      }
      op = { op: 'drop', rowId, setIndex };
    } else {
      // Yapılacak set kalmadıysa bir tur daha istenir; örnek ilerlemeyi sürdürür.
      extraRounds = addExtraRound(day, doc, key);
      op = { op: 'round', key };
    }
    const now = localWorkoutDay({ plan, extras, extraRounds, droppedSets }, doc);
    const cursor = cursorOf(now, doc);
    steps.push({
      stamp,
      focus,
      draft,
      next,
      ...op,
      after,
      progress: cursor.progress,
      allDone: cursor.allDone,
      nextUnit: nextUnitAfter(now, doc, key),
      previousUnit: previousUnitBefore(now, doc, key),
      key,
      doc,
    });
  }
  return { name: `${name}-${seed}`, plan, extras, start, steps };
}

function mergeCases() {
  return ['duz', 'superset', 'devre'].flatMap((name) => {
    const a = walk(name, 11);
    const docs = a.steps.map((step) => (step as { doc: SessionDoc }).doc);
    const early = docs[8]!;
    const late = docs[20]!;
    const other: SessionDoc = { ...docs[14]!, writer: 'w_cccccc', entries: docs[14]!.entries.map((entry) => ({ ...entry, title: `${entry.title} Ğ"/`, sets: entry.sets.map((set) => ({ ...set, effort: 'hard' as const })) })) };
    const finished: SessionDoc = { ...early, status: 'finished', finishedAt: iso(9_000_000), notices: [{ kind: 'unfinished', at: iso(9_000_000), done: 1, planned: 5 }] };
    return [[early, late], [late, early], [late, other], [other, late], [finished, late], [early, late, other, finished]].map((input) => ({ input, merged: mergeAll(input) }));
  });
}

function restCases() {
  return [1, 2, 3, 4, 5, 6].map((seed) => {
    const random = seeded(seed);
    let timer: RestTimer = startRest('st_00000001', 60, 0);
    let now = 0;
    const steps: unknown[] = [];
    for (let i = 0; i < 60; i++) {
      now += pick(random, [250, 1000, 1000, 5000, 15_000]);
      const roll = random();
      const delta = roll < 0.06 ? 15 : roll < 0.12 ? -15 : 0;
      const ack = roll > 0.98;
      if (delta) timer = adjustRest(timer, delta, now);
      if (ack) timer = acknowledgeRest(timer);
      const heart = seed % 2 === 0 ? { bpm: random() < 0.1 ? null : 108 + Math.floor(random() * 30), recovery: 120 } : undefined;
      const { timer: next, ...tick } = tickRest(timer, now, heart);
      timer = next;
      steps.push({ now, delta, ack, heart: heart ?? null, tick, endsAt: timer.endsAt });
    }
    return { steps };
  });
}

function numberCases() {
  const kgs = [0, 5, 18, 20, 21, 22.5, 37, 40, 41.3, 47, 60, 100, 118, 130];
  return {
    grid: Object.entries(SPECS).flatMap(([name, spec]) => {
      const grid = gridOf(spec);
      return kgs.map((kg) => ({
        name, spec, kg,
        floor: grid?.floor(kg) ?? null, up: grid?.up(kg, 1) ?? null, up3: grid?.up(kg, 3) ?? null, below: grid?.below(kg, kg - 1) ?? null,
        decreased: decreaseWeight(kg, spec), pct: percentOfTop(kg, 72.5, spec),
      }));
    }),
    overload: kgs.flatMap((kg) => [kg + 5, kg + 5.1, kg * 1.2, kg * 1.21].map((entered) => ({ kg, entered, over: isOverload(kg, entered) }))),
    kcal: [[1800, 3000, 0, 70], [1800, 3000, 5, 70], [1800, 3001, 0, 70], [600, 2000, 1.5, 62.4], [0, 100, 0, 70], [600, 0, 0, 70]].map(([seconds, distanceM, inclinePct, mass]) => ({ seconds, distanceM, inclinePct, mass, kcal: walkKcal({ seconds, distanceM, inclinePct }, mass) })),
    heart: [{}, { age: 30 }, { age: 5 }, { age: 47, pt: { recovery: 110, alert: 160 } }, { age: 47, pt: { recovery: 160, alert: 110 } }].map((input) => ({ ...input, limits: resolveHeartLimits(input) })),
  };
}

function recordCases() {
  const random = seeded(7);
  const sets = () => Array.from({ length: 4 }, () => (random() < 0.15 ? { type: 'working' as const, seconds: 30 + Math.floor(random() * 60) } : { type: pick(random, ['working', 'working', 'warmup'] as const), kg: pick(random, [0, 40, 50, 52.5, 60]), reps: Math.floor(random() * 16) }));
  return Array.from({ length: 60 }, () => {
    const older = [sets(), sets()];
    const now = sets();
    const before = mergeBest(bestOf(older[0]!), bestOf(older[1]!));
    return { older, now, hits: recordHits(before, bestOf(now)) };
  });
}

const FILES: Record<string, () => unknown> = {
  antrenman: () => [...Object.keys(DAYS), 'degisen'].flatMap((name) => [1, 2, 3, 4, 5, 6].map((seed) => walk(name, seed))),
  birlestirme: mergeCases,
  dinlenme: restCases,
  sayilar: numberCases,
  rekorlar: recordCases,
};

for (const [name, make] of Object.entries(FILES)) {
  test(`Swift örnekleri güncel: ${name}`, () => {
    const text = `${JSON.stringify(make())}\n`;
    const url = new URL(`${name}.json`, DIR);
    if (process.env.SWIFT_ORNEK_YAZ) {
      mkdirSync(DIR, { recursive: true });
      writeFileSync(url, text);
    }
    assert.equal(readFileSync(url, 'utf8') === text, true, 'Kural değişti: SWIFT_ORNEK_YAZ=1 npm test, sonra swift test');
  });
}
