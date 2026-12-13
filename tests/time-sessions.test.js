'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const TimeSessions = require('../extension/src/shared/time-sessions');

test('toNYParts handles EDT (summer) and EST (winter) accurately', () => {
  // 2026-06-10 14:15:00 UTC => 10:15 ET (EDT, UTC-4) — NY AM Silver Bullet
  const summerTs = Math.floor(Date.UTC(2026, 5, 10, 14, 15, 0) / 1000);
  const summer = TimeSessions.toNYParts(summerTs);
  assert.equal(summer.isDST, true);
  assert.equal(summer.hour, 10);
  assert.equal(summer.minute, 15);
  assert.equal(summer.dateKey, '2026-06-10');

  // 2026-01-14 14:30:00 UTC => 09:30 ET (EST, UTC-5) — NY Cash Open
  const winterTs = Math.floor(Date.UTC(2026, 0, 14, 14, 30, 0) / 1000);
  const winter = TimeSessions.toNYParts(winterTs);
  assert.equal(winter.isDST, false);
  assert.equal(winter.hour, 9);
  assert.equal(winter.minute, 30);
  assert.equal(winter.dateKey, '2026-01-14');
});

test('getSessionInfo classifies NY Silver Bullet, Lunch Chop, and Vest Friday Cutoff', () => {
  // 10:20 ET (Wed Jun 10 2026) -> NY AM Silver Bullet
  const sb = TimeSessions.getSessionInfo(Math.floor(Date.UTC(2026, 5, 10, 14, 20, 0) / 1000));
  assert.equal(sb.isAMSilverBullet, true);
  assert.equal(sb.quality, 'prime');
  assert.ok(sb.scoreBonus >= 12);

  // 12:30 ET (Wed Jun 10 2026) -> NY Lunch Chop
  const lunch = TimeSessions.getSessionInfo(Math.floor(Date.UTC(2026, 5, 10, 16, 30, 0) / 1000));
  assert.equal(lunch.isLunchChop, true);
  assert.equal(lunch.quality, 'caution');
  assert.ok(lunch.scoreBonus < 0);

  // Friday 15:55 ET (Fri Jun 12 2026, 19:55 UTC) -> Vest Friday Cutoff Warning
  const fri = TimeSessions.getSessionInfo(Math.floor(Date.UTC(2026, 5, 12, 19, 55, 0) / 1000));
  assert.equal(fri.isFridayCutoff, true);
  assert.equal(fri.quality, 'danger');
});

test('getVwapAnchorKey rolls Globex at 18:00 ET and RTH at 09:30 ET', () => {
  const beforeGlobex = Math.floor(Date.UTC(2026, 5, 10, 21, 55, 0) / 1000); // 17:55 ET
  const afterGlobex = Math.floor(Date.UTC(2026, 5, 10, 22, 5, 0) / 1000); // 18:05 ET
  assert.notEqual(
    TimeSessions.getVwapAnchorKey(beforeGlobex, 'globex'),
    TimeSessions.getVwapAnchorKey(afterGlobex, 'globex')
  );

  const beforeRth = Math.floor(Date.UTC(2026, 5, 10, 13, 25, 0) / 1000); // 09:25 ET
  const afterRth = Math.floor(Date.UTC(2026, 5, 10, 13, 35, 0) / 1000); // 09:35 ET
  assert.notEqual(
    TimeSessions.getVwapAnchorKey(beforeRth, 'rth'),
    TimeSessions.getVwapAnchorKey(afterRth, 'rth')
  );
});
