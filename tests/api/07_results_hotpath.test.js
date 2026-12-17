/**
 * POST /api/results/upsert — 기록 입력 hot-path 통합 테스트
 *
 * CLAUDE.md: 기록 입력은 동시쓰기 위험이 가장 큰 핵심 경로인데 테스트가 없었음.
 * 격리된 테스트 DB에 "종료되지 않은 대회"의 전체 체인
 * (대회→종목(in_progress)→선수→엔트리→조→조배정)을 직접 삽입한 뒤,
 * 실제 기록 저장·갱신·검증을 회귀로 고정한다.
 */
const request = require('supertest');
// (2026-09) 쓰기 가드: 모든 변경 요청은 운영키가 필요 → 테스트도 심판 세션처럼 x-admin-key 를 보낸다

let app, db;
let fx = {}; // fixture ids

beforeAll(async () => {
    const mod = require('../../server.js');
    app = mod.app;
    db = mod.db;

    const stamp = Date.now();

    // 1) 종료되지 않은 대회 (status active, 종료일 먼 미래 → 종료잠금 회피)
    let r = await db.run(
        "INSERT INTO competition (name, start_date, end_date, venue, status) VALUES (?,?,?,?, 'active')",
        'HOTPATH_TEST_' + stamp, '2026-01-01', '2099-12-31', '테스트장'
    );
    fx.compId = r.lastInsertRowid;

    // 2) 트랙 종목 — 기록 입력 가능하도록 in_progress
    r = await db.run(
        "INSERT INTO event (competition_id, name, category, gender, round_type, round_status) VALUES (?,?, 'track', 'M', 'final', 'in_progress')",
        fx.compId, '100m'
    );
    fx.eventId = r.lastInsertRowid;

    // 3) 선수
    r = await db.run(
        "INSERT INTO athlete (competition_id, name, bib_number, team, gender) VALUES (?,?,?,?, 'M')",
        fx.compId, '홍길동', '101', '테스트팀'
    );
    fx.athleteId = r.lastInsertRowid;

    // 4) 출전 엔트리
    r = await db.run(
        "INSERT INTO event_entry (event_id, athlete_id, status) VALUES (?,?, 'registered')",
        fx.eventId, fx.athleteId
    );
    fx.entryId = r.lastInsertRowid;

    // 5) 조 + 6) 조 배정(레인)
    r = await db.run('INSERT INTO heat (event_id, heat_number) VALUES (?, 1)', fx.eventId);
    fx.heatId = r.lastInsertRowid;
    await db.run('INSERT INTO heat_entry (heat_id, event_entry_id, lane_number) VALUES (?,?,4)', fx.heatId, fx.entryId);
});

describe('POST /api/results/upsert — hot-path', () => {
    it('정상 기록 입력 시 200 + DB 에 저장된다', async () => {
        const res = await request(app)
            .post('/api/results/upsert').set('x-admin-key', 'testopkey')
            .send({ heat_id: fx.heatId, event_entry_id: fx.entryId, time_seconds: 11.52 })
            .set('Content-Type', 'application/json');
        expect(res.status).toBe(200);

        const row = await db.get(
            'SELECT * FROM result WHERE heat_id=? AND event_entry_id=?',
            fx.heatId, fx.entryId
        );
        expect(row).toBeTruthy();
        expect(row.time_seconds).toBeCloseTo(11.52, 2);
    });

    it('같은 엔트리에 재입력하면 새 값으로 갱신된다 (upsert)', async () => {
        const res = await request(app)
            .post('/api/results/upsert').set('x-admin-key', 'testopkey')
            .send({ heat_id: fx.heatId, event_entry_id: fx.entryId, time_seconds: 11.30 })
            .set('Content-Type', 'application/json');
        expect(res.status).toBe(200);

        const rows = await db.all(
            'SELECT * FROM result WHERE heat_id=? AND event_entry_id=?',
            fx.heatId, fx.entryId
        );
        // 중복 누적이 아니라 갱신이어야 함
        expect(rows.length).toBe(1);
        expect(rows[0].time_seconds).toBeCloseTo(11.30, 2);
    });

    it('음수/0 등 비정상 기록은 400 으로 거부된다', async () => {
        const res = await request(app)
            .post('/api/results/upsert').set('x-admin-key', 'testopkey')
            .send({ heat_id: fx.heatId, event_entry_id: fx.entryId, time_seconds: -5 })
            .set('Content-Type', 'application/json');
        expect(res.status).toBe(400);
    });

    it('DNS 상태코드는 정상 처리된다', async () => {
        const res = await request(app)
            .post('/api/results/upsert').set('x-admin-key', 'testopkey')
            .send({ heat_id: fx.heatId, event_entry_id: fx.entryId, status_code: 'DNS' })
            .set('Content-Type', 'application/json');
        expect(res.status).toBe(200);
    });

    it('같은 선수의 트랙 기록을 동시에 20번 보내도 행은 하나 (더블탭·가져오기 경합)', async () => {
        const a = await db.run("INSERT INTO athlete (competition_id, name, bib_number, team, gender) VALUES (?,?,?,?, 'M')", fx.compId, '동시', '909', 'T');
        const ee = (await db.run("INSERT INTO event_entry (event_id, athlete_id, status) VALUES (?,?, 'registered')", fx.eventId, a.lastInsertRowid)).lastInsertRowid;
        await db.run('INSERT INTO heat_entry (heat_id, event_entry_id, lane_number) VALUES (?,?,7)', fx.heatId, ee);
        const rs = await Promise.all(Array.from({ length: 20 }, (_, i) =>
            request(app).post('/api/results/upsert').set('x-admin-key', 'testopkey').send({ heat_id: fx.heatId, event_entry_id: ee, time_seconds: 11 + i / 100 })));
        // 실패하면 무엇이 돌아왔는지 보이게(2026-12-18): 전체 테스트 6회 중 1회 이 단정이 실패했는데 true/false 만 찍혀 원인을 알 수 없었다
        //   — 우리 라우트의 오류(500 · 409)인지, 다른 프로그램이 받은 응답(401 · 404, tests/setup/test-env.js 의 포트 겹침)인지 여기서 갈린다
        expect(rs.filter(r => r.status !== 200).map(r => r.status + ' ' + JSON.stringify(r.body).slice(0, 120))).toEqual([]);
        const rows = await db.all('SELECT * FROM result WHERE heat_id=? AND event_entry_id=?', fx.heatId, ee);
        expect(rows.length).toBe(1);
    });
    it('DB 가 트랙 기록 중복을 거부한다 (부분 유니크 인덱스)', async () => {
        let threw = false;
        try { await db.run('INSERT INTO result (heat_id, event_entry_id, attempt_number, time_seconds) VALUES (?,?,NULL,12.0)', fx.heatId, fx.entryId); await db.run('INSERT INTO result (heat_id, event_entry_id, attempt_number, time_seconds) VALUES (?,?,NULL,12.1)', fx.heatId, fx.entryId); } catch (e) { threw = true; }
        expect(threw).toBe(true);
    });
});
