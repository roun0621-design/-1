/**
 * 실시간 신호(SSE, /api/sse) — 실제 소켓으로 확인한다 (2026-12-16)
 *   ① 브라우저처럼 gzip 을 요청해도 신호가 바로 도착한다.
 *      예전엔 압축 미들웨어가 신호를 버퍼에 모아 두어, 브라우저에는 한 건도 도착하지 않았다(화면이 실시간으로 바뀌지 않음).
 *   ② 신호에 competition_id 가 붙고, 대회를 구독한 연결은 그 대회 것만 받는다. 구독하지 않은 연결은 전부 받는다.
 *      (예전엔 모든 신호가 모든 화면에 가서, 기록 한 건에 모든 대회의 모든 대시보드가 API 를 다시 불렀다)
 */
const http = require('http');
const request = require('supertest');

let mod, app, db, server, port, compA, compB, heatA, eeA, heatB, eeB;
const OP = 'testopkey';

/** SSE 연결 — 받은 신호를 모은다 */
function listen(query, headers) {
    const got = []; let buf = ''; let resHeaders = null;
    const req = http.get({ host: '127.0.0.1', port, path: '/api/sse' + (query || ''), headers: headers || {} }, res => {
        resHeaders = res.headers;
        res.setEncoding('utf8');
        res.on('data', c => {
            buf += c;
            let i;
            while ((i = buf.indexOf('\n\n')) >= 0) {
                const block = buf.slice(0, i); buf = buf.slice(i + 2);
                const ev = (block.match(/^event: (.+)$/m) || [])[1], data = (block.match(/^data: (.+)$/m) || [])[1];
                if (ev && ev !== 'connected') got.push({ event: ev, data: data ? JSON.parse(data) : null });
            }
        });
    });
    req.on('error', () => {});
    return { got, headers: () => resHeaders, close: () => req.destroy() };
}
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 2000) { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await wait(20); } return false; }

async function mkHeat(compId, name) {
    const e = (await db.run("INSERT INTO event (competition_id, name, category, gender, round_type, round_status) VALUES (?,?,?,?,?,?)", compId, name, 'track', 'M', 'final', 'in_progress')).lastInsertRowid;
    const h = (await db.run('INSERT INTO heat (event_id, heat_number) VALUES (?,1)', e)).lastInsertRowid;
    const a = (await db.run("INSERT INTO athlete (competition_id, name, team, gender, bib_number) VALUES (?,?,?,?,?)", compId, name + ' 선수', '팀', 'M', '7')).lastInsertRowid;
    const ee = (await db.run("INSERT INTO event_entry (event_id, athlete_id, status) VALUES (?,?,'checked_in')", e, a)).lastInsertRowid;
    await db.run('INSERT INTO heat_entry (heat_id, event_entry_id, lane_number) VALUES (?,?,?)', h, ee, 4);
    return { heat: h, ee };
}
const save = (heat, ee, t) => request(app).post('/api/results/upsert').send({ heat_id: heat, event_entry_id: ee, time_seconds: t, admin_key: OP });

beforeAll(async () => {
    mod = require('../../server.js'); app = mod.app; db = mod.db; server = mod.server; await mod.ready;
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
    const mk = async name => (await db.run("INSERT INTO competition (name, start_date, end_date, venue, status, mode) VALUES (?, '2026-12-01', '2099-12-31', '시험경기장', 'active', 'operation')", name)).lastInsertRowid;
    compA = await mk('신호 시험 A'); compB = await mk('신호 시험 B');
    ({ heat: heatA, ee: eeA } = await mkHeat(compA, 'A 100m'));
    ({ heat: heatB, ee: eeB } = await mkHeat(compB, 'B 100m'));
});
afterAll(async () => { await new Promise(r => server.close(r)); });

describe('SSE 전달', () => {
    it('gzip 을 요청해도 압축하지 않고 바로 보낸다 (브라우저와 같은 조건)', async () => {
        const c = listen('', { 'Accept-Encoding': 'gzip, deflate, br' });
        await until(() => c.headers());
        expect(c.headers()['content-type']).toContain('text/event-stream');
        expect(c.headers()['content-encoding']).toBeUndefined();
        expect(c.headers()['cache-control']).toContain('no-transform');
        expect(c.headers()['x-accel-buffering']).toBe('no');          // 앞단 nginx 도 모으지 않게
        await wait(50);
        expect((await save(heatA, eeA, 10.51)).status).toBe(200);
        expect(await until(() => c.got.some(m => m.event === 'result_update'))).toBe(true);
        c.close();
    });

    it('신호에 competition_id 가 붙고, 구독한 대회 것만 받는다 · 구독 없으면 전부', async () => {
        const a = listen(`?competition_id=${compA}`), b = listen(`?competition_id=${compB}`), all = listen('');
        await until(() => a.headers() && b.headers() && all.headers()); await wait(50);

        expect((await save(heatA, eeA, 10.52)).status).toBe(200);
        expect(await until(() => a.got.some(m => m.event === 'result_update') && all.got.some(m => m.event === 'result_update'))).toBe(true);
        const mine = a.got.find(m => m.event === 'result_update');
        expect(mine.data.heat_id).toBe(heatA);
        expect(mine.data.competition_id).toBe(compA);
        await wait(150);
        expect(b.got.filter(m => m.event === 'result_update')).toEqual([]);     // 다른 대회를 보는 화면에는 가지 않는다

        expect((await save(heatB, eeB, 11.01)).status).toBe(200);
        expect(await until(() => b.got.some(m => m.event === 'result_update' && m.data.competition_id === compB))).toBe(true);
        await wait(150);
        expect(a.got.filter(m => m.event === 'result_update' && m.data.heat_id === heatB)).toEqual([]);
        expect(all.got.filter(m => m.event === 'result_update').map(m => m.data.competition_id).sort()).toEqual([compA, compB].sort());
        a.close(); b.close(); all.close();
    });

    it('구독 값이 이상해도 연결은 되고 전부 받는다', async () => {
        const c = listen('?competition_id=abc');
        await until(() => c.headers()); await wait(50);
        expect(c.headers()['content-type']).toContain('text/event-stream');
        await save(heatA, eeA, 10.53);
        expect(await until(() => c.got.some(m => m.event === 'result_update'))).toBe(true);
        c.close();
    });
});
