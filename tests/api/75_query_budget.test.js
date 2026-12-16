/**
 * 질의 수 한도 — 자주 불리는 조회가 종목·조·행 수만큼 DB 를 다시 묻지 않는다 (N+1 방지, 2026-12-16)
 *   운영은 PostgreSQL 이라 질의 하나가 왕복 한 번이다. 시간표(대시보드를 열 때마다)·소집 현황(모니터가 30초마다)·라운드 현황이
 *   종목 230개 대회에서 질의 230 · 650 · 1,070번을 하고 있었다. 집계 질의 몇 번으로 바꿨고, 여기서는
 *     ① 값이 '하나씩 센 값'과 같은지  ② 종목이 늘어도 질의 수가 그대로인지  를 본다.
 *   + 소집 완료 목록(/api/public/callroom-status)이 대회별로, 50건 제한 없이 나오는지.
 */
const request = require('supertest');

let app, db, comp, other;
const N_EVENTS = 60;          // 50건 제한을 넘기려고 60종목
const events = [];            // { id, heats: [{ id, entries: [eeId…], withResult }] }

async function countQueries(fn) {
    let n = 0; const orig = {};
    for (const m of ['get', 'all', 'run']) { orig[m] = db[m]; db[m] = function (...a) { n++; return orig[m].apply(db, a); }; }
    try { const r = await fn(); return { n, r }; } finally { for (const m of ['get', 'all', 'run']) db[m] = orig[m]; }
}

beforeAll(async () => {
    const mod = require('../../server.js'); app = mod.app; db = mod.db; await mod.ready;
    const mk = async name => (await db.run("INSERT INTO competition (name, start_date, end_date, venue, status, mode) VALUES (?, '2026-12-01', '2026-12-03', '시험경기장', 'active', 'operation')", name)).lastInsertRowid;
    comp = await mk('질의 한도 시험 대회'); other = await mk('옆 대회');
    let bib = 0;
    for (let i = 0; i < N_EVENTS; i++) {
        const st = i % 3 === 0 ? 'completed' : i % 3 === 1 ? 'in_progress' : 'heats_generated';
        const eid = (await db.run("INSERT INTO event (competition_id, name, category, gender, round_type, round_status, division, result_url) VALUES (?,?,?,?,?,?,?,?)", comp, `종목${i}`, 'track', 'M', 'final', st, '', i % 7 === 0 ? `https://example.org/r/${i}` : null)).lastInsertRowid;
        const ev = { id: eid, st, heats: [] };
        for (let h = 1; h <= 1 + (i % 3); h++) {
            const hid = (await db.run('INSERT INTO heat (event_id, heat_number) VALUES (?,?)', eid, h)).lastInsertRowid;
            const heat = { id: hid, entries: [], withResult: 0 };
            for (let l = 1; l <= 3; l++) {
                bib++;
                const a = (await db.run("INSERT INTO athlete (competition_id, name, team, gender, bib_number) VALUES (?,?,?,?,?)", comp, `선수${bib}`, `팀${bib % 9}`, 'M', String(bib))).lastInsertRowid;
                const status = l === 1 ? 'checked_in' : l === 2 ? 'no_show' : 'registered';
                const ee = (await db.run('INSERT INTO event_entry (event_id, athlete_id, status) VALUES (?,?,?)', eid, a, status)).lastInsertRowid;
                await db.run('INSERT INTO heat_entry (heat_id, event_entry_id, lane_number) VALUES (?,?,?)', hid, ee, l);
                heat.entries.push(ee);
                if (st === 'completed' || (st === 'in_progress' && l === 1)) {
                    await db.run('INSERT INTO result (heat_id, event_entry_id, attempt_number, time_seconds) VALUES (?,?,?,?)', hid, ee, null, 10 + l);
                    heat.withResult++;
                }
            }
            ev.heats.push(heat);
        }
        await db.run('INSERT INTO timetable (competition_id, day, section, time, event_name, category, round, note, sort_order, event_id, scheduled_date) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
            comp, 1 + (i % 2), i % 5 === 0 ? 'field' : 'track', `${String(9 + Math.floor(i / 6)).padStart(2, '0')}:${String((i % 6) * 10).padStart(2, '0')}`, `종목${i}`, '남자', '결승', '', i, eid, '2026-12-01');
        events.push(ev);
        // 소집 완료 기록 — 실제 라우트가 남기는 감사 로그와 같은 꼴
        await db.run('INSERT INTO audit_log (competition_id,table_name,record_id,action,old_values,new_values,performed_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
            comp, 'event', eid, 'UPDATE', '{}', JSON.stringify({ action: 'callroom_complete', round_status: 'in_progress', heat_id: null }), '소집', `2026-12-01 09:${String(i).padStart(2, '0')}:00`);
    }
    await db.run('INSERT INTO timetable (competition_id, day, section, time, event_name, category, round, note, sort_order, event_id) VALUES (?,?,?,?,?,?,?,?,?,?)', comp, 1, 'track', '18:00', '연결 안 된 행', '남자', '결승', '', 999, null);
    // 옆 대회: 종목 1개 + 소집 완료 1건 (가장 최근)
    const oe = (await db.run("INSERT INTO event (competition_id, name, category, gender, round_type, round_status) VALUES (?,?,?,?,?,?)", other, '옆 종목', 'track', 'F', 'final', 'in_progress')).lastInsertRowid;
    await db.run('INSERT INTO audit_log (competition_id,table_name,record_id,action,old_values,new_values,performed_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
        other, 'event', oe, 'UPDATE', '{}', JSON.stringify({ action: 'callroom_complete' }), '소집', '2026-12-02 10:00:00');
    events.other = oe;
});

describe('시간표 /api/timetable/:compId', () => {
    it('연결된 종목의 round_status · result_url 이 행마다 맞게 붙는다', async () => {
        const r = await request(app).get(`/api/timetable/${comp}`);
        expect(r.status).toBe(200);
        const rows = Object.values(r.body.days).flatMap(d => [...d.track, ...d.field]);
        expect(rows.length).toBe(N_EVENTS + 1);
        for (const row of rows) {
            if (!row.event_id) { expect(row.round_status).toBe(null); expect(row.result_url).toBe(null); continue; }
            const i = events.findIndex(e => e.id === row.event_id);
            expect([row.event_name, row.round_status]).toEqual([`종목${i}`, events[i].st]);
            expect(row.result_url).toBe(i % 7 === 0 ? `https://example.org/r/${i}` : null);
            expect(row.entry_count).toBe(events[i].heats.length * 3);
        }
    });
    it('종목이 60개여도 질의는 몇 번뿐', async () => {
        const { n, r } = await countQueries(() => request(app).get(`/api/timetable/${comp}`));
        expect(r.status).toBe(200);
        expect(n).toBeLessThanOrEqual(10);
    });
});

describe('라운드 현황 /api/round-status', () => {
    it('조 수 · 배정 인원 · 기록 있는 선수 수가 하나씩 센 값과 같다', async () => {
        const r = await request(app).get(`/api/round-status?competition_id=${comp}`);
        expect(r.status).toBe(200); expect(r.body.length).toBe(N_EVENTS);
        for (const row of r.body) {
            const ev = events.find(e => e.id === row.id);
            expect([row.name, row.heat_count, row.total_entries, row.total_results])
                .toEqual([row.name, ev.heats.length, ev.heats.length * 3, ev.heats.reduce((s, h) => s + h.withResult, 0)]);
        }
    });
    it('한 선수의 시기별 기록 여러 줄은 한 명으로 센다 (필드)', async () => {
        const ev = events[2];   // heats_generated — 기록 없음
        const h = ev.heats[0];
        for (let at = 1; at <= 3; at++) await db.run('INSERT INTO result (heat_id, event_entry_id, attempt_number, distance_meters) VALUES (?,?,?,?)', h.id, h.entries[0], at, 5 + at / 10);
        const row = (await request(app).get(`/api/round-status?competition_id=${comp}`)).body.find(x => x.id === ev.id);
        expect(row.total_results).toBe(1);
        await db.run('DELETE FROM result WHERE heat_id=? AND event_entry_id=?', h.id, h.entries[0]);
    });
    it('질의 수가 종목 수에 비례하지 않는다 · 대회를 안 주면 전체', async () => {
        const { n } = await countQueries(() => request(app).get(`/api/round-status?competition_id=${comp}`));
        expect(n).toBeLessThanOrEqual(10);
        const all = await request(app).get('/api/round-status');
        expect(all.body.length).toBeGreaterThan(N_EVENTS);
        expect(all.body.find(x => x.id === events[0].id).heat_count).toBe(events[0].heats.length);
    });
});

describe('소집 현황 요약 /api/public/callroom-summary', () => {
    it('종목 · 조 · 명단 · 출석 집계가 맞다', async () => {
        const r = await request(app).get(`/api/public/callroom-summary?competition_id=${comp}`);
        expect(r.status).toBe(200); expect(r.body.length).toBe(N_EVENTS);
        for (const row of r.body) {
            const ev = events.find(e => e.id === row.event_id);
            const k = ev.heats.length;
            expect([row.total, row.checked_in, row.no_show, row.pending, row.heats.length]).toEqual([3 * k, k, k, k, k]);
            row.heats.forEach((h, idx) => {
                expect(h.heat_id).toBe(ev.heats[idx].id); expect(h.heat_number).toBe(idx + 1);
                expect(h.entries.map(e => e.lane)).toEqual([1, 2, 3]);
                expect(h.entries.map(e => e.status)).toEqual(['checked_in', 'no_show', 'registered']);
                expect(h.entries[0].name).toMatch(/^선수\d+$/);
            });
        }
    });
    it('질의 수가 종목 · 조 수에 비례하지 않는다', async () => {
        const { n } = await countQueries(() => request(app).get(`/api/public/callroom-summary?competition_id=${comp}`));
        expect(n).toBeLessThanOrEqual(10);
    });
});

describe('소집 완료 목록 /api/public/callroom-status', () => {
    it('대회를 주면 그 대회 것만, 50건을 넘어도 전부', async () => {
        const r = await request(app).get(`/api/public/callroom-status?competition_id=${comp}`);
        expect(r.status).toBe(200);
        expect(r.body.completed_event_ids.length).toBe(N_EVENTS);
        expect(new Set(r.body.completed_event_ids)).toEqual(new Set(events.map(e => e.id)));
        expect(r.body.completed_event_ids).not.toContain(events.other);
        const o = await request(app).get(`/api/public/callroom-status?competition_id=${other}`);
        expect(o.body.completed_event_ids).toEqual([events.other]);
    });
    it('소집 완료를 되돌린 종목은 빠진다 — 다시 완료하면 다시 들어온다', async () => {
        const eid = events[3].id;
        const log = (action, at) => db.run('INSERT INTO audit_log (competition_id, table_name, record_id, action, old_values, new_values, performed_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
            comp, 'event', eid, 'UPDATE', '{}', JSON.stringify({ action, round_status: action === 'callroom_revert' ? 'heats_generated' : 'in_progress', batch: true }), '소집', at);
        await log('callroom_revert', '2026-12-01 12:00:00');
        let r = await request(app).get(`/api/public/callroom-status?competition_id=${comp}`);
        expect(r.body.completed_event_ids).not.toContain(eid);
        expect(r.body.completed_event_ids.length).toBe(N_EVENTS - 1);
        await log('callroom_complete', '2026-12-01 12:05:00');
        r = await request(app).get(`/api/public/callroom-status?competition_id=${comp}`);
        expect(r.body.completed_event_ids).toContain(eid);
        expect(r.body.completed_event_ids.length).toBe(N_EVENTS);
    });
    it('대회 없이 부르면 예전 그대로(최근 50건) · 이상한 값도 오류 없이', async () => {
        const r = await request(app).get('/api/public/callroom-status');
        expect(r.status).toBe(200);
        expect(r.body.completed_event_ids.length).toBeLessThanOrEqual(50);
        expect(r.body.completed_event_ids).toContain(events.other);
        expect((await request(app).get('/api/public/callroom-status?competition_id=abc')).status).toBe(200);
    });
});
