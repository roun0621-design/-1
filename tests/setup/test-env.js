/**
 * Vitest setupFiles — 각 테스트 파일 시작 시 실행
 *
 * 역할:
 *  - 테스트 파일마다 **자기만의 임시 DB** 를 쓰게 한다 (2026-09 Phase 4, 이슈 #3)
 *      전에는 전체 실행이 임시 DB 하나를 공유해 실행 순서(vitest 는 소요시간순)에 따라 한 파일이 넣은 전역 데이터(NR/DR 기록 등)가
 *      다른 파일을 깨뜨릴 수 있었다. vitest 는 파일마다 모듈을 새로 불러오므로 여기서 경로만 바꾸면 server.js 가 새 DB 를 만든다.
 *  - 로그 노이즈 감소 (server.js 부팅 로그가 너무 많음)
 */
// 테스트 요청은 IPv6 루프백([::1])으로 보낸다 (2026-12-17)
//   supertest 는 요청마다 app.listen(0) 으로 '모든 주소(::)'의 임시 포트에 서버를 띄우고 127.0.0.1:<포트> 로 요청한다.
//   그런데 운영체제는 다른 프로그램이 **127.0.0.1 에만** 묶어 둔 포트도 '모든 주소'용으로는 비어 있다고 보고 내준다
//   (개발 맥에서는 VS Code · Claude Code 도우미가 임시 포트 범위에서 127.0.0.1 로 듣고 있다). 그러면 127.0.0.1:<포트> 로 보낸 요청이
//   우리 서버가 아니라 그 프로그램으로 가서 — 15초 시간 초과이거나, 엉뚱한 401 · 404 가 돌아온다.
//   "매번 다른 테스트가 두세 번에 한 번꼴로 실패"하던 원인(일부러 겹치게 만들면 29건 실패로 재현된다).
//   같은 서버가 [::1] 로도 듣고 있고 그쪽은 겹치지 않으므로, 주소만 바꿔 보낸다. IPv6 가 없는 환경(주소가 '::' 이 아님)에서는 그대로 둔다.
//   (listen(0, '127.0.0.1') 로 묶는 방법은 못 쓴다 — 주소를 주면 묶기가 비동기라 supertest 가 포트를 바로 읽지 못한다)
try {
    const Test = require('supertest/lib/test.js');
    if (!Test.prototype.serverAddress.__paceLoopback) {
        const orig = Test.prototype.serverAddress;
        const patched = function (app, path) {
            const url = orig.call(this, app, path);
            try { const a = app.address(); if (a && a.family === 'IPv6' && a.address === '::') return url.replace('://127.0.0.1:', '://[::1]:'); } catch (e) {}
            return url;
        };
        patched.__paceLoopback = true;
        Test.prototype.serverAddress = patched;
    }
} catch (e) { /* supertest 없이 도는 테스트 */ }

if ((process.env.TEST_DB_BACKEND || '').toLowerCase() === 'postgres') {
    // PostgreSQL 경로: 파일마다 템플릿 DB(schema.pg.sql 적용본)를 복제해 쓴다 — psql 로 동기 생성
    const { execSync } = require('child_process');
    const u = new URL(process.env.TEST_DATABASE_URL);
    const tpl = u.pathname.replace(/^\//, '');
    const admin = `${u.protocol}//${u.username}${u.password ? ':' + u.password : ''}@${u.hostname}:${u.port || 5432}/postgres`;
    const name = ('prtest_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7)).toLowerCase();
    execSync(`psql "${admin}" -qc "CREATE DATABASE \"${name}\" TEMPLATE \"${tpl}\""`, { stdio: 'ignore' });
    process.env.DB_BACKEND = 'postgres';
    process.env.DATABASE_URL = `${u.protocol}//${u.username}${u.password ? ':' + u.password : ''}@${u.hostname}:${u.port || 5432}/${name}`;
} else {
    const fs = require('fs'), path = require('path'), os = require('os');
    const base = process.env.SQLITE_PATH ? path.dirname(process.env.SQLITE_PATH) : os.tmpdir();   // global-setup 이 만든 임시 폴더 안
    const file = (process.env.VITEST_TEST_FILE || (typeof expect !== 'undefined' && expect.getState && expect.getState().testPath) || '').split('/').pop() || 'file';
    const dir = fs.mkdtempSync(path.join(base, file.replace(/[^A-Za-z0-9_.-]/g, '_') + '-'));
    process.env.SQLITE_PATH = path.join(dir, 'test_competition.db');
    process.env.DB_BACKEND = 'sqlite';
}

// server.js 가 console.log 로 시작 배너를 출력하는데, 테스트에서는 시끄러우니 잠시 무음 처리
// 단, 실패 시 디버깅이 필요하므로 TEST_VERBOSE=1 로 켤 수 있게 함
if (!process.env.TEST_VERBOSE) {
    const origLog = console.log;
    const origInfo = console.info;
    console.log = (...args) => {
        const first = args[0];
        // [DB], [PG cache], Pace Rise... 같은 배너만 음소거
        if (typeof first === 'string' && /^(\[DB\]|\[DB Migration\]|\[PG|\[migrate|\s*Pace Rise|\s*http:|\s*WebSocket|\s*DB)/.test(first)) {
            return;
        }
        origLog(...args);
    };
    console.info = (...args) => {
        // info 도 동일 정책
        const first = args[0];
        if (typeof first === 'string' && /^\[/.test(first)) return;
        origInfo(...args);
    };
}
