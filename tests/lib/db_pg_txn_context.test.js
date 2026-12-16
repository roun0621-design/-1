/**
 * PostgreSQL 어댑터 — 트랜잭션이 끝난 뒤의 뒷작업은 그 트랜잭션의 연결을 쓰지 않는다 (lib/db.js, 2026-12-17)
 *
 *   트랜잭션 안에서 시작해 기다리지 않고 흘려보낸 작업(감사 로그 · 운영 로그 · 실시간 신호의 대회 조회 …)은
 *   트랜잭션이 끝난 뒤에도 같은 비동기 문맥을 물고 있다. 예전엔 그 작업의 다음 질의가 이미 풀에 반납된 연결로 나갔고,
 *   그 연결을 다른 요청의 트랜잭션이 쓰고 있으면 **남의 트랜잭션 안에 끼어들었다** — 그 트랜잭션이 되돌려지면 같이 사라지고,
 *   끼어든 질의가 실패하면 남의 트랜잭션을 깨뜨렸다. (PostgreSQL 전체 테스트가 두 번에 한 번꼴로 엉뚱한 곳에서 실패하던 원인)
 *
 *   SQLite 는 동기 · 연결 하나라 해당 없음 → PostgreSQL 로 돌릴 때만 실행한다(TEST_DB_BACKEND=postgres).
 */
const PG = (process.env.TEST_DB_BACKEND || '').toLowerCase() === 'postgres';

describe.skipIf(!PG)('PG 트랜잭션 문맥', () => {
    let db;
    beforeAll(async () => { const mod = require('../../server.js'); db = mod.db; await mod.ready; });
    const pid = async () => Number((await db.get('SELECT pg_backend_pid() AS pid')).pid);
    const probe = key => db.get('SELECT value FROM system_config WHERE key=?', key);

    it('트랜잭션 안의 질의는 한 연결에서, 끝난 뒤의 뒷작업은 그 연결 밖에서 나간다', async () => {
        let open; const gate = new Promise(r => { open = r; });
        let detached = null;
        const inTx = await db.transaction(async () => {
            const a = await pid(), b = await pid();
            expect(a).toBe(b);                                             // 트랜잭션 안에서는 같은 연결
            detached = (async () => { await gate; return pid(); })();      // 기다리지 않는 뒷작업 — 트랜잭션이 끝난 뒤에 질의한다
            return a;
        })();
        // 같은 연결을 다시 잡은 두 번째 트랜잭션 안에서 뒷작업을 깨운다
        await db.transaction(async () => {
            const mine = await pid();
            open();
            const theirs = await detached;
            if (mine === inTx) expect(theirs).not.toBe(mine);              // 풀이 같은 연결을 줬다면: 뒷작업은 남의 트랜잭션 연결에 끼어들지 않는다
        })();
        expect(await detached).toBeGreaterThan(0);
    });

    it('뒷작업의 쓰기가 남의 트랜잭션과 함께 되돌려지지 않는다', async () => {
        const key = 'txn_ctx_probe_' + Date.now();
        let open; const gate = new Promise(r => { open = r; });
        let detached = null;
        await db.transaction(async () => {
            await db.get('SELECT 1 AS x');
            detached = (async () => { await gate; await db.run('INSERT INTO system_config (key, value) VALUES (?, ?)', key, 'kept'); })();
        })();
        // 다음 트랜잭션: 뒷작업이 쓰는 동안 열려 있다가 되돌린다
        await expect(db.transaction(async () => {
            await db.get('SELECT 1 AS x');
            open(); await detached;
            throw new Error('되돌리기');
        })()).rejects.toThrow('되돌리기');
        expect((await probe(key)).value).toBe('kept');                     // 예전엔 되돌려진 트랜잭션과 함께 사라졌다
        await db.run('DELETE FROM system_config WHERE key=?', key);
    });

    it('뒷작업의 실패가 남의 트랜잭션을 깨뜨리지 않는다', async () => {
        const key = 'txn_ctx_ok_' + Date.now();
        let open; const gate = new Promise(r => { open = r; });
        let detached = null;
        await db.transaction(async () => {
            await db.get('SELECT 1 AS x');
            detached = (async () => { await gate; await db.get('SELECT * FROM table_that_does_not_exist_xyz'); })().catch(e => e);
        })();
        await db.transaction(async () => {
            await db.run('INSERT INTO system_config (key, value) VALUES (?, ?)', key, 'v');
            open(); expect(await detached).toBeInstanceOf(Error);          // 뒷작업은 실패한다
            await db.run('UPDATE system_config SET value=? WHERE key=?', 'v2', key);   // 예전엔 여기서 "current transaction is aborted"
        })();
        expect((await probe(key)).value).toBe('v2');
        await db.run('DELETE FROM system_config WHERE key=?', key);
    });

    it('트랜잭션 안에서 던지면 되돌려지고, 중첩 트랜잭션은 바깥 문맥을 해치지 않는다', async () => {
        const key = 'txn_ctx_rb_' + Date.now();
        await expect(db.transaction(async () => { await db.run('INSERT INTO system_config (key, value) VALUES (?, ?)', key, 'x'); throw new Error('실패'); })()).rejects.toThrow('실패');
        expect(await probe(key)).toBeUndefined();
        await db.transaction(async () => {
            const outer = await pid();
            await db.transaction(async () => { expect(await pid()).not.toBe(outer); })();   // 안쪽은 다른 연결
            expect(await pid()).toBe(outer);                                                 // 안쪽이 끝나도 바깥은 자기 연결 그대로
        })();
    });
});
