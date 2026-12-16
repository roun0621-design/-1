/**
 * 요청 한도 — 확인된 운영키·관리자 키의 요청은 IP 가 아니라 키별로 센다 (2026-12-16)
 *   경기장 와이파이에서는 관중과 심판이 IP 하나를 같이 쓴다. 관중의 조회가 IP 한도를 채워도 심판의 기록 저장은 막히지 않아야 한다.
 *   반대로, 아무 값이나 x-admin-key 에 넣는다고 한도를 피할 수 있어서는 안 된다.
 */
const request = require('supertest');

let app;
const OP = 'testopkey';
const LIMIT = 30;

beforeAll(async () => {
    process.env.RATE_LIMIT_MAX = String(LIMIT);          // 이 파일의 서버만 낮은 한도로 (테스트 파일마다 서버를 새로 띄운다)
    const mod = require('../../server.js'); app = mod.app; await mod.ready;
});
afterAll(() => { delete process.env.RATE_LIMIT_MAX; });

describe('요청 한도 묶음', () => {
    it('키가 확인되기 전에는 심판도 IP 묶음 — 한 번 확인되면 키 묶음으로 옮겨 간다', async () => {
        // 실제 권한 검사를 한 번 통과시킨다(쓰기 가드) — 본문이 비어 400 이지만 키는 확인된다
        const first = await request(app).post('/api/results/upsert').set('x-admin-key', OP).send({});
        expect(first.status).toBe(400);

        // 관중(키 없음)이 IP 한도를 다 쓴다
        let last = null;
        for (let i = 0; i < LIMIT + 5; i++) last = await request(app).get('/api/health');
        expect(last.status).toBe(429);
        expect(last.body.error).toMatch(/요청이 너무 많습니다/);

        // 같은 IP 의 심판 — 막히지 않는다
        const judge = await request(app).post('/api/results/upsert').set('x-admin-key', OP).send({});
        expect(judge.status).toBe(400);                  // 한도(429)가 아니라 라우트의 본문 검사까지 간다
        expect((await request(app).get('/api/health').set('x-admin-key', OP)).status).toBe(200);

        // 아무 값이나 넣은 헤더는 따로 세지 않는다 — 여전히 IP 묶음(429)
        expect((await request(app).get('/api/health').set('x-admin-key', 'not-a-real-key-' + Date.now())).status).toBe(429);
        expect((await request(app).get('/api/health')).status).toBe(429);
    });

    it('키 묶음의 한도는 IP 한도의 4배 — 키 하나를 여러 기기가 같이 쓰기 때문 · 무제한은 아니다', async () => {
        let last = null, ok = 0;
        for (let i = 0; i < LIMIT * 4 + 5; i++) { last = await request(app).get('/api/health').set('x-admin-key', OP); if (last.status === 200) ok++; }
        expect(ok).toBeGreaterThan(LIMIT * 2);           // IP 한도(30)를 훌쩍 넘겨도 통한다 (앞 테스트에서 쓴 몇 건 제외)
        expect(last.status).toBe(429);
    });
});
