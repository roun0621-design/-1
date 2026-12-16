'use strict';
/**
 * 성능 측정용 큰 가상 대회(선수 2,400 · 종목 230 · 기록 7,320)를 만든다 — 운영 DB 와 무관한 새 SQLite 파일에.
 *   node scripts/perf/seed_big.js <새 sqlite 경로>      → {"comp": <대회 id>, …} 를 찍는다
 *   서버 모듈을 테스트 모드로 띄워(listen 안 함) 스키마를 만들고 직접 INSERT 한다. 이름·소속은 전부 지어낸 값.
 */
if (!process.argv[2]) { console.error('usage: node scripts/perf/seed_big.js <sqlite 경로>'); process.exit(1); }
const ROOT = require('path').join(__dirname, '..', '..');
process.env.SQLITE_PATH = require('path').resolve(process.argv[2]); process.env.DB_BACKEND = 'sqlite'; process.env.NODE_ENV = 'test'; process.env.VITEST = '1';
process.env.ADMIN_PW = 'testadmin1234'; process.env.OPERATION_KEY = 'testopkey'; process.env.INTL_SYNC = 'off';
let seed = 11; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
const r2 = v => Math.round(v * 100) / 100;
(async () => {
  const mod = require(ROOT + '/server.js'); const db = mod.db; await mod.ready;
  const today = new Date(); const ymd = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const d0 = ymd(today), d1 = ymd(new Date(today.getTime() + 2 * 86400000));
  const comp = (await db.run("INSERT INTO competition (name, start_date, end_date, venue, status, federation, timezone, organization_id) VALUES (?,?,?,?,?,?,?,1)", '벤치 전국육상경기대회', d0, d1, '벤치 종합운동장', 'active', '', 'Asia/Seoul')).lastInsertRowid;
  const DIVS = ['초등부', '중학부', '고등부', '대학부', '일반부'];
  const TRACK = ['100m', '200m', '400m', '800m', '1500m', '5000m', '110mH', '400mH'];
  const FIELD_D = ['멀리뛰기', '세단뛰기', '포환던지기', '원반던지기', '창던지기'];
  const FIELD_H = ['높이뛰기', '장대높이뛰기'];
  const SUR = '김이박최정강조윤장임한오서신권황안송류전'.split(''), GIV = ['민준', '서준', '도윤', '예준', '시우', '하준', '지호', '주원', '지후', '준우', '서연', '서윤', '지우', '하은', '하윤', '민서', '지유', '윤서', '채원', '수아'];
  let bib = 1000; const pool = {};
  await db.transaction(async () => {
    for (const div of DIVS) for (const g of ['M', 'F']) { pool[div + g] = [];
      for (let i = 0; i < 240; i++) { bib++; const name = SUR[Math.floor(rnd() * SUR.length)] + GIV[Math.floor(rnd() * GIV.length)] + i;
        const id = (await db.run('INSERT INTO athlete (competition_id, name, bib_number, team, barcode, gender, federation) VALUES (?,?,?,?,?,?,?)', comp, name, String(bib), `${div.slice(0, 2)}팀${Math.floor(rnd() * 40)}`, 'B' + bib, g, '')).lastInsertRowid;
        pool[div + g].push(id); } }
    let sort = 0, nEv = 0, nRes = 0, day = 1, minute = 9 * 60;
    const codeOf = require(ROOT + '/lib/eventCatalog').codeOf;
    const mkEvent = async (name, category, gender, round_type, status, division) => { sort += 10; nEv++; return (await db.run("INSERT INTO event (competition_id, name, category, sort_order, gender, round_type, round_status, parent_event_id, division, code) VALUES (?,?,?,?,?,?,?,?,?,?)", comp, name, category, sort, gender, round_type, status, null, division, codeOf(name))).lastInsertRowid; };
    const tt = async (name, gender, round, eid, cat) => { minute += 6; if (minute > 18 * 60) { minute = 9 * 60; day++; } const t = String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
      await db.run('INSERT OR IGNORE INTO timetable (competition_id, day, section, time, event_name, category, round, note, sort_order, event_id, scheduled_date) VALUES (?,?,?,?,?,?,?,?,?,?,?)', comp, day, cat, t, name, gender === 'M' ? '남자' : '여자', round, '', 0, eid, ymd(new Date(today.getTime() + (day - 1) * 86400000))); };
    for (const div of DIVS) for (const g of ['M', 'F']) { const P = pool[div + g]; let k = 0;
      for (const nm of TRACK) {
        const nHeats = nm === '100m' ? 5 : nm === '200m' ? 4 : 3;
        const pre = await mkEvent(nm, 'track', g, 'preliminary', 'completed', div); await tt(nm, g, '예선', pre, 'track');
        const all = [];
        for (let h = 1; h <= nHeats; h++) { const hid = (await db.run('INSERT INTO heat (event_id, heat_number, wind) VALUES (?,?,?)', pre, h, r2(rnd() * 3 - 1))).lastInsertRowid;
          for (let l = 1; l <= 8; l++) { const a = P[k++ % P.length]; const ee = (await db.run("INSERT INTO event_entry (event_id, athlete_id, status) VALUES (?,?,'checked_in')", pre, a)).lastInsertRowid;
            await db.run('INSERT INTO heat_entry (heat_id, event_entry_id, lane_number) VALUES (?,?,?)', hid, ee, l); const t = r2(11 + rnd() * 3);
            await db.run('INSERT INTO result (heat_id, event_entry_id, attempt_number, time_seconds, distance_meters, status_code, remark, wind) VALUES (?,?,?,?,?,?,?,?)', hid, ee, null, t, null, '', '', null); nRes++; all.push({ a, t }); } }
        const fin = await mkEvent(nm, 'track', g, 'final', rnd() < 0.7 ? 'completed' : 'heats_generated', div); await tt(nm, g, '결승', fin, 'track');
        const hid = (await db.run('INSERT INTO heat (event_id, heat_number, wind) VALUES (?,?,?)', fin, 1, 0.5)).lastInsertRowid; all.sort((x, y) => x.t - y.t);
        for (let l = 1; l <= 8; l++) { const ee = (await db.run("INSERT INTO event_entry (event_id, athlete_id, status) VALUES (?,?,'checked_in')", fin, all[l - 1].a)).lastInsertRowid; await db.run('INSERT INTO heat_entry (heat_id, event_entry_id, lane_number) VALUES (?,?,?)', hid, ee, l);
          await db.run('INSERT INTO result (heat_id, event_entry_id, attempt_number, time_seconds, distance_meters, status_code, remark, wind) VALUES (?,?,?,?,?,?,?,?)', hid, ee, null, r2(all[l - 1].t - 0.1), null, '', '', null); nRes++; }
      }
      for (const nm of FIELD_D) { const e = await mkEvent(nm, 'field_distance', g, 'final', 'completed', div); await tt(nm, g, '결승', e, 'field');
        const hid = (await db.run('INSERT INTO heat (event_id, heat_number) VALUES (?,1)', e)).lastInsertRowid;
        for (let i = 0; i < 20; i++) { const a = P[k++ % P.length]; const ee = (await db.run("INSERT INTO event_entry (event_id, athlete_id, status) VALUES (?,?,'checked_in')", e, a)).lastInsertRowid; await db.run('INSERT INTO heat_entry (heat_id, event_entry_id, lane_number) VALUES (?,?,?)', hid, ee, i + 1);
          for (let at = 1; at <= (i < 8 ? 6 : 3); at++) { await db.run('INSERT INTO result (heat_id, event_entry_id, attempt_number, time_seconds, distance_meters, status_code, remark, wind) VALUES (?,?,?,?,?,?,?,?)', hid, ee, at, null, rnd() < 0.15 ? 0 : r2(5 + rnd() * 2), '', '', r2(rnd() * 2 - 0.5)); nRes++; } } }
      for (const nm of FIELD_H) { const e = await mkEvent(nm, 'field_height', g, 'final', 'completed', div); await tt(nm, g, '결승', e, 'field');
        const hid = (await db.run('INSERT INTO heat (event_id, heat_number) VALUES (?,1)', e)).lastInsertRowid; const hs = [1.5, 1.55, 1.6, 1.65, 1.7, 1.75, 1.8];
        for (let i = 0; i < 16; i++) { const a = P[k++ % P.length]; const ee = (await db.run("INSERT INTO event_entry (event_id, athlete_id, status) VALUES (?,?,'checked_in')", e, a)).lastInsertRowid; await db.run('INSERT INTO heat_entry (heat_id, event_entry_id, lane_number) VALUES (?,?,?)', hid, ee, i + 1);
          const stop = 1 + Math.floor(rnd() * 6); let best = null;
          for (let x = 0; x <= stop; x++) { if (x < stop) { await db.run('INSERT INTO height_attempt (heat_id, event_entry_id, bar_height, attempt_number, result_mark) VALUES (?,?,?,?,?)', hid, ee, hs[x], 1, 'O'); best = hs[x]; } else for (let t = 1; t <= 3; t++) await db.run('INSERT INTO height_attempt (heat_id, event_entry_id, bar_height, attempt_number, result_mark) VALUES (?,?,?,?,?)', hid, ee, hs[x], t, 'X'); }
          await db.run('INSERT INTO result (heat_id, event_entry_id, attempt_number, time_seconds, distance_meters, status_code, remark, wind) VALUES (?,?,?,?,?,?,?,?)', hid, ee, null, null, best, best ? '' : 'NM', '', null); nRes++; } }
    }
    console.log(JSON.stringify({ comp, athletes: bib - 1000, events: nEv, results: nRes }));
  })();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
