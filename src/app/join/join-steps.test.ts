import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { joinSteps, joinStepTotal } from './join-steps.ts';

describe('kare kodla katılımın adımları: kod → (uygulamayı ana ekrana ekle) → program', () => {
  test('şifre adımı yok: kod, sonra yükleme', () => {
    assert.deepEqual(joinSteps(null), ['code', 'install']);
    assert.equal(joinStepTotal(null), 2);
  });

  test('uygulama olarak açıksa yükleme adımı da yok: tek adım', () => {
    assert.deepEqual(joinSteps('installed'), ['code']);
    assert.equal(joinStepTotal('installed'), 1);
  });

  test('diğer her durumda (ve cihaz henüz bilinmezken) iki adım', () => {
    for (const guide of ['prompt', 'ios-safari', 'ios-other', 'android-in-app', 'mac-safari', 'menu', null] as const) {
      assert.equal(joinStepTotal(guide), 2, String(guide));
    }
  });

  test('katılım sayfaları şifre sormaz, şifre ucuna gitmez', () => {
    const dir = import.meta.dirname;
    const sources = readdirSync(dir).filter((name) => /\.tsx?$/.test(name) && !name.endsWith('.test.ts'));
    assert.ok(sources.includes('page.tsx'));
    for (const name of sources) {
      const text = readFileSync(join(dir, name), 'utf8');
      assert.doesNotMatch(text, /password|şifre/i, name);
    }
  });
});
