import assert from 'node:assert/strict';
import test from 'node:test';
import { countedRecords, formatGrade } from '../src/locales/i18n.js';

test('attendance counts follow the selected language and quantity', () => {
  assert.equal(countedRecords(1, 'absence', 'en'), '1 recorded absence');
  assert.equal(countedRecords(2, 'absence', 'en'), '2 recorded absences');
  assert.equal(countedRecords(1, 'record', 'ar'), 'سجل واحد');
  assert.equal(countedRecords(2, 'record', 'ar'), 'سجلان');
  assert.equal(countedRecords(3, 'record', 'ar'), '٣ سجلات');
  assert.equal(formatGrade('Grade 10', 'en'), formatGrade('10', 'en'));
});
