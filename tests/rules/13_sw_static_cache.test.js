/**
 * [오프라인] 서비스워커의 화면·정적 파일 처리 (public/sw.js, 2026-12-16) — 브라우저 없이 판단과 흐름만 검증한다.
 *   예전엔 파일을 미리 받아 두기만 하고 꺼내 쓰지 않아, 연결이 끊긴 채 새로고침하면 화면이 뜨지 않았다.
 *   ① 무엇을 어떻게 다루나: 화면(HTML) = 네트워크 먼저 · ?v=<해시> JS/CSS = 캐시 먼저 · 그 밖의 정적 파일 = 네트워크 먼저
 *   ② 건드리지 않는 것: API(따로 처리) · 개인 페이지(/c/<토큰>) · 업로드 파일 · sw.js · 쓰기 요청
 *   ③ 네트워크가 안 되면 캐시본, 캐시에도 없으면 실패를 그대로
 *   ④ 온라인에서는 옛 화면을 주지 않는다(화면은 늘 네트워크 먼저)
 */
const fs = require('fs'), path = require('path'), vm = require('vm');

function loadSW() {
    const store = new Map();          // 캐시: 주소 → 본문
    const keyOf = k => (typeof k === 'string' ? k : k.url.replace('https://x', ''));
    const cache = {
        add: async () => {}, addAll: async () => {},
        put: async (k, r) => { store.set(keyOf(k), r.body); },
        match: async (k) => (store.has(keyOf(k)) ? { body: store.get(keyOf(k)), fromCache: true } : undefined),
    };
    const caches = {
        open: async () => cache, keys: async () => [],
        match: async (k, opts) => {
            const key = keyOf(k);
            if (store.has(key)) return { body: store.get(key), fromCache: true };
            if (opts && opts.ignoreSearch) { const p = key.split('?')[0]; for (const [u, b] of store) if (u.split('?')[0] === p) return { body: b, fromCache: true }; }
            return undefined;
        },
    };
    const ctx = {
        self: { addEventListener() {}, clients: { matchAll: async () => [] }, location: { origin: 'https://x' }, skipWaiting() {} },
        caches, indexedDB: {}, console, setTimeout, clearTimeout, AbortController, URL, Response: class {}, Promise, JSON, Date, Map, Object, String, Math, Array,
    };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/sw.js'), 'utf8'), ctx);
    let online = true; const fetched = [];
    ctx.fetch = async (req) => {
        const u = keyOf(req); fetched.push(u);
        if (!online) throw new TypeError('Failed to fetch');
        const body = 'net:' + u;
        return { status: 200, type: 'basic', body, clone() { return { status: 200, type: 'basic', body }; } };
    };
    const kind = (u, o = {}) => vm.runInContext(`staticKind(${JSON.stringify({ method: o.method || 'GET', mode: o.mode || 'no-cors' })}, new URL(${JSON.stringify('https://x' + u)}))`, ctx);
    const serve = async (u, mode) => {
        ctx.__ev = { request: { url: 'https://x' + u, method: 'GET', mode: mode || 'no-cors' }, waitUntil(p) { ctx.__bg = p; } };
        ctx.__bg = null;
        const r = await vm.runInContext(`(function(){ const url = new URL(__ev.request.url); return serveStatic(__ev, staticKind(__ev.request, url), url); })()`, ctx);
        if (ctx.__bg) await ctx.__bg;
        return r;
    };
    return { kind, serve, store, fetched, setOnline: v => { online = v; } };
}
const H = 'abcdef0123';   // 서버가 붙이는 파일 해시 꼴(16진수 10자)

describe('① 무엇을 어떻게 다루나', () => {
    const { kind } = loadSW();
    it('화면: /, /*.html, /e/<대회 주소>[/입력]', () => {
        for (const u of ['/', '/dashboard.html?comp=4', '/record.html?comp=4&key=k', '/e/2026-open', '/e/2026-open/record']) expect([u, kind(u, { mode: 'navigate' })]).toEqual([u, 'page']);
    });
    it('해시가 붙은 JS/CSS 는 캐시 먼저 — 손으로 적은 번호·버전 없음은 네트워크 먼저', () => {
        expect(kind(`/common.js?v=${H}`)).toBe('hashed');
        expect(kind(`/lib/responsive.css?v=${H}`)).toBe('hashed');
        for (const u of ['/common.js?v=107', '/common.js', '/ga.js', '/locales/en.json?v=22', '/fonts/d2coding-subset.woff2', '/icons/icon-192.png', '/brand/wordmark.svg', '/manifest.json']) expect([u, kind(u)]).toEqual([u, 'asset']);
    });
});

describe('② 건드리지 않는 것', () => {
    const { kind } = loadSW();
    it('개인 페이지 · 업로드 · sw.js · 쓰기 요청 · 화면이 아닌 이동', () => {
        expect(kind('/c/sometoken', { mode: 'navigate' })).toBe(null);          // 상장 안내 페이지(개인 정보) — 캐시에 남기지 않는다
        expect(kind('/c/sometoken/pdf', { mode: 'navigate' })).toBe(null);
        expect(kind('/uploads/brand/logo.png')).toBe(null);                     // 관리자가 같은 이름으로 다시 올린다
        expect(kind('/sw.js')).toBe(null);
        expect(kind('/common.js', { method: 'POST' })).toBe(null);
        expect(kind('/open', { mode: 'navigate' })).toBe(null);
        expect(kind('/some/unknown/path', { mode: 'navigate' })).toBe(null);
    });
});

describe('③④ 네트워크와 캐시', () => {
    it('화면은 늘 네트워크 먼저 — 받으면 쿼리를 뺀 주소로 캐시에 넣고, 끊기면 그 캐시본을 준다', async () => {
        const sw = loadSW();
        const r1 = await sw.serve('/dashboard.html?comp=4', 'navigate');
        expect(r1.body).toBe('net:/dashboard.html?comp=4');
        expect(sw.store.has('/dashboard.html')).toBe(true);
        sw.store.set('/dashboard.html', 'old page');                 // 캐시에 옛 화면이 있어도
        const r2 = await sw.serve('/dashboard.html?comp=9', 'navigate');
        expect(r2.body).toBe('net:/dashboard.html?comp=9');          // 온라인이면 네트워크 것
        sw.setOnline(false);
        const r3 = await sw.serve('/dashboard.html?comp=4', 'navigate');
        expect(r3.fromCache).toBe(true);
    });
    it('/e/<대회 주소> 는 캐시에 없으면 대시보드 화면으로', async () => {
        const sw = loadSW();
        await sw.serve('/dashboard.html', 'navigate');
        sw.setOnline(false);
        expect((await sw.serve('/e/my-meet', 'navigate')).fromCache).toBe(true);
    });
    it('해시 JS 는 한 번 받으면 네트워크를 타지 않는다 · 끊겼을 때 다른 해시뿐이면 그것으로', async () => {
        const sw = loadSW();
        await sw.serve(`/common.js?v=${H}`);
        expect(sw.fetched.length).toBe(1);
        const again = await sw.serve(`/common.js?v=${H}`);
        expect(again.fromCache).toBe(true); expect(sw.fetched.length).toBe(1);
        sw.setOnline(false);
        expect((await sw.serve('/common.js?v=0123456789')).fromCache).toBe(true);
    });
    it('글꼴·아이콘·사전은 네트워크 먼저, 끊기면 캐시', async () => {
        const sw = loadSW();
        expect((await sw.serve('/locales/en.json?v=22')).body).toBe('net:/locales/en.json?v=22');
        expect((await sw.serve('/locales/en.json?v=22')).body).toBe('net:/locales/en.json?v=22');   // 온라인이면 다시 묻는다(서버가 304 로 답한다)
        sw.setOnline(false);
        expect((await sw.serve('/locales/en.json?v=22')).fromCache).toBe(true);
    });
    it('끊겼고 캐시에도 없으면 실패를 그대로 — 엉뚱한 화면을 주지 않는다', async () => {
        const sw = loadSW();
        sw.setOnline(false);
        await expect(sw.serve('/record.html', 'navigate')).rejects.toThrow();
        await expect(sw.serve(`/record.js?v=${H}`)).rejects.toThrow();
    });
});
