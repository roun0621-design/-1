'use strict';
/**
 * 디자인 점검 (2026-12-17) — 화면을 실제로 띄워 찍고, 계산된 스타일로 디자인 틀(docs/DESIGN_SYSTEM.md) 위반을 센다.
 *   node scripts/design/seed.js  <sqlite> <ids.json>                       가상 대회 만들기 (한 번)
 *   node scripts/design/audit.js <sqlite> <ids.json> <출력 폴더> [이름 필터 정규식] [포트=3360]
 *     → <출력 폴더>/<화면>.png · report.json, 화면마다 한 줄 요약을 찍는다. 마지막 줄이 전체 합계.
 *   화면: 관전(폰 390 · 360, PC 1440) · 운영(태블릿 1180, PC) · 관리자 전 화면과 하위 탭 · 방송 오버레이 — 67장. 브라우저 시계는 12:14 로 고정(LIVE/NEXT 판정이 늘 같게).
 *   재는 것(보이는 글자 기준, 화면 3장 높이까지):
 *     <12px   12px 미만 글자 수 — 0 이어야 한다(§1, 방송 오버레이 제외). 대시보드 종목 줄의 칩·라운드 버튼(미세 단계 10~11px, 2026-12-18)은 chip 으로 따로 센다
 *     off     6단계(12·13·14·16·20·28) 밖의 크기 — 참고(브랜드 글자 · 키패드 숫자 · 전광판은 예외)
 *     contrast 대비 4.5:1(큰 글자 3:1) 미만 — 그라데이션·이미지 위는 못 잰다
 *     taps    폰에서 40px 미만 터치 대상 — 참고
 *     glyph   글자 기호(▼ ▶ ← ● ★ …)가 보이는 곳 — 문장 속 화살표는 예외
 *     wrap    한 줄이어야 하는 것(버튼·칩·배지·탭·표 머리글)이 두 줄로 꺾인 곳 — 고치기 전과 비교해 늘면 회귀
 *     clip    말줄임 없이 잘린 곳 · hov 가로 넘침(px) — 0 이어야 한다
 *   전후 비교는 출력 폴더를 따로 두고 report.json 끼리 견준다. 서버는 임시 포트로 따로 띄우며 운영 DB 를 건드리지 않는다.
 */
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const puppeteer = require('puppeteer');
const [,, DBP0, IDSP, OUT0, FILTER = '', PORT_ARG = '3360'] = process.argv;
if (!DBP0 || !IDSP || !OUT0) { console.error('usage: node scripts/design/audit.js <sqlite> <ids.json> <출력 폴더> [이름 필터 정규식] [포트]'); process.exit(1); }
// 서버는 저장소 폴더에서 뜬다 — 상대 경로를 그대로 넘기면 저장소 안에 빈 DB 가 새로 생기고 화면이 전부 비어 찍힌다. 절대 경로로 바꾸고, 없는 파일이면 멈춘다.
const DBP = path.resolve(DBP0), OUT = path.resolve(OUT0);
if (!fs.existsSync(DBP)) { console.error('DB 파일이 없습니다: ' + DBP + ' — 먼저 node scripts/design/seed.js 로 만드세요'); process.exit(1); }
const ids = JSON.parse(fs.readFileSync(IDSP, 'utf8'));
const PORT = Number(PORT_ARG), BASE = `http://localhost:${PORT}`, ADMIN = 'testadmin1234';
const DESK = { width: 1440, height: 900, deviceScaleFactor: 1 };
const TAB = { width: 1180, height: 820, deviceScaleFactor: 1, isMobile: true, hasTouch: true };
const MOB = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FAKE_NOW = (() => { const d = new Date(); d.setHours(12, 14, 0, 0); return d.getTime(); })();

async function startServer() {
    const env = { ...process.env, BACKUP_DIR: path.join(OUT, 'backups'), SQLITE_PATH: path.resolve(DBP), DB_BACKEND: 'sqlite', PORT: String(PORT), NODE_ENV: 'test', ADMIN_PW: ADMIN, OPERATION_KEY: 'testopkey', INTL_SYNC: 'off', AUTH_RATE_LIMIT_MAX: '5000', RATE_LIMIT_MAX: '100000' };
    const p = spawn('node', ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const log = fs.createWriteStream(path.join(OUT, 'server.log')); p.stdout.pipe(log); p.stderr.pipe(log);
    for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/api/health'); if (r.ok) return p; } catch (e) {} await sleep(500); }
    throw new Error('server did not start');
}
const top = async p => { await sleep(1200); await p.evaluate(() => { window.scrollTo(0, 0); const r = document.getElementById('events-scroll-region'); if (r) r.scrollTop = 0; }); await sleep(400); };
const C = ids.comp;
const sub = (id, k) => ({ ...adm(id, async p => { await p.evaluate(i => { const b = document.querySelectorAll('.admin-main .adm-subtabs button'); const vis = [...b].filter(x => x.offsetParent); if (vis[i]) vis[i].click(); }, k); await sleep(1500); }), name: 'admin_' + id + '_s' + k });
const adm = (id, extra) => ({ name: 'admin_' + id, url: `/admin.html?comp=${C}`, vp: DESK, wait: 3200, role: 'admin', action: async p => { await p.evaluate(i => sidebarNavigate(i), id); await sleep(2200); if (extra) await extra(p); } });
const SHOTS = [
    // 관전 — 폰
    { name: 'm_home', url: '/index.html', vp: MOB, wait: 3000 },
    { name: 'm_dash_top', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 3200, action: top },
    { name: 'm_dash_now', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 4200 },
    { name: 'm_dash_filter', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 3200, action: async p => { await top(p); await p.evaluate(() => toggleFilterPanel(true)); await sleep(500); } },
    { name: 'm_result', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 3000, action: async p => { await p.evaluate(id => openResult(id), ids.m100f); await sleep(2200); } },
    { name: 'm_live', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 3000, action: async p => { await p.evaluate(id => openLiveResult(id), ids.w100f); await sleep(2200); } },
    { name: 'm_live_field', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 3000, action: async p => { await p.evaluate(id => openLiveResult(id), ids.wlj); await sleep(2200); } },
    { name: 'm_result_hj', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 3000, action: async p => { await p.evaluate(id => openResult(id), ids.mhj); await sleep(2200); } },
    { name: 'm_roster', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 3000, action: async p => { await p.evaluate(id => openRosterModal(id, '세단뛰기'), ids.ulj); await sleep(2000); } },
    { name: 'm_timetable', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 3000, action: async p => { await p.evaluate(c => openTimetable(c), C); await sleep(2000); } },
    { name: 'm_menu', url: `/dashboard.html?comp=${C}`, vp: MOB, wait: 3000, action: async p => { await top(p); await p.evaluate(() => openMobileMenu()); await sleep(600); } },
    { name: 'm_login', url: '/login.html', vp: MOB, wait: 2000 },
    { name: 'm_results_page', url: `/results.html?comp=${C}`, vp: MOB, wait: 3000 },
    // 관전 — PC
    { name: 'd_home', url: '/index.html', vp: DESK, wait: 3000 },
    { name: 'd_dash', url: `/dashboard.html?comp=${C}`, vp: DESK, wait: 3200, action: top },
    { name: 'd_result', url: `/dashboard.html?comp=${C}`, vp: DESK, wait: 3000, action: async p => { await p.evaluate(id => openResult(id), ids.m100f); await sleep(2200); } },
    { name: 'd_live_field', url: `/dashboard.html?comp=${C}`, vp: DESK, wait: 3000, action: async p => { await p.evaluate(id => openLiveResult(id), ids.wlj); await sleep(2200); } },
    { name: 'd_results_page', url: `/results.html?comp=${C}`, vp: DESK, wait: 3000 },
    { name: 'd_login', url: '/login.html', vp: DESK, wait: 2000 },
    { name: 'd_monitor', url: `/monitor.html?comp=${C}`, vp: DESK, wait: 3500 },
    { name: 'd_callroom_monitor', url: `/callroom-monitor.html?comp=${C}`, vp: DESK, wait: 3500 },
    // 운영 — 태블릿·PC
    { name: 't_record_track', url: `/record.html?comp=${C}&event_id=${ids.w100f}`, vp: TAB, wait: 4000, role: 'admin' },
    { name: 't_record_field', url: `/record.html?comp=${C}&event_id=${ids.wlj}`, vp: TAB, wait: 4000, role: 'admin' },
    { name: 't_record_height', url: `/record.html?comp=${C}&event_id=${ids.mhj}`, vp: TAB, wait: 4000, role: 'admin' },
    { name: 't_callroom', url: `/callroom.html?comp=${C}&event_id=${ids.w100f}`, vp: TAB, wait: 4000, role: 'admin' },
    { name: 'd_record_matrix', url: `/record.html?comp=${C}`, vp: DESK, wait: 4000, role: 'admin' },
    { name: 'd_record_track', url: `/record.html?comp=${C}&event_id=${ids.w100f}`, vp: DESK, wait: 4000, role: 'admin' },
    { name: 'd_record_relay', url: `/record.html?comp=${C}&event_id=${ids.mrel}`, vp: DESK, wait: 4000, role: 'admin' },
    { name: 'd_record_combined', url: `/record.html?comp=${C}&event_id=${ids.mdec}`, vp: DESK, wait: 4000, role: 'admin' },
    { name: 'd_callroom', url: `/callroom.html?comp=${C}`, vp: DESK, wait: 4000, role: 'admin' },
    { name: 'd_oplog', url: `/oplog.html?comp=${C}`, vp: DESK, wait: 3500, role: 'admin' },
    { name: 'd_display_manage', url: `/display-manage.html?comp=${C}`, vp: DESK, wait: 3500, role: 'admin' },
    { name: 'd_account', url: `/account.html`, vp: DESK, wait: 2500, role: 'admin' },
    // 관리자
    ...['overview', 'comp', 'readiness', 'import', 'athletes', 'events', 'records', 'timing', 'joint', 'activity', 'docs', 'certs', 'notify', 'access', 'pacing', 'brand', 'masters', 'orgs', 'backup'].map(i => adm(i)),
    sub('comp', 1), sub('timing', 1), sub('docs', 1), sub('docs', 2), sub('certs', 1), sub('certs', 2), sub('notify', 1), sub('notify', 2), sub('access', 1), sub('access', 2), sub('access', 3),
    { name: 'admin_top', url: `/admin.html?comp=${C}`, vp: DESK, wait: 3500, role: 'admin' },
    { name: 'm_dash_360', url: `/dashboard.html?comp=${C}`, vp: { width: 360, height: 760, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, wait: 3200, action: top },
    { name: 'm_result_360', url: `/dashboard.html?comp=${C}`, vp: { width: 360, height: 760, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, wait: 3000, action: async p => { await p.evaluate(id => openResult(id), ids.m100f); await sleep(2200); } },
    // 방송
    { name: 'd_overlay_scoreboard', url: `/overlay-scoreboard.html?comp=${C}`, vp: DESK, wait: 3500 },
];

const AUDIT = (isPhone) => {
    const SCALE = new Set([12, 13, 14, 16, 20, 28]);
    const isVis = el => { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; let a = el; while (a && a !== document.documentElement) { const cs = getComputedStyle(a); if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false; a = a.parentElement; } return true; };
    const selOf = el => { const one = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : ''); const p = el.parentElement; return (p && p !== document.body ? one(p) + ' > ' : '') + one(el); };
    const parseC = s => { const m = /rgba?\(([^)]+)\)/.exec(s || ''); if (!m) return null; const p = m[1].split(',').map(x => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
    const bgOf = el => { const layers = []; let a = el, img = false; while (a) { const cs = getComputedStyle(a); if (cs.backgroundImage && cs.backgroundImage !== 'none') img = true; const c = parseC(cs.backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; } a = a.parentElement; } let base = { r: 255, g: 255, b: 255, a: 1 }; for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base); return { c: base, img }; };
    const hex = c => '#' + [c.r, c.g, c.b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
    const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
    // 미세 단계(§1): 대시보드 종목 줄(.matrix-table tr[data-row-gender])의 칩 · 라운드 버튼만 10~11px 를 쓴다
    const CHIP = '.matrix-table .card-chip, .matrix-table .status-badge, .matrix-table .round-btn, .matrix-table .gender-badge, .matrix-table .spot-chip, .matrix-table .ico-callroom, .matrix-table .div-chip';
    const out = { chips: 0, wrapped: {}, clipped: {}, fonts: {}, small: {}, offscale: {}, contrast: {}, taps: {}, radii: {}, btnH: {}, btnFill: {}, glyphs: {}, families: {}, colors: {}, hOverflow: document.documentElement.scrollWidth - innerWidth, beyond: {}, textNodes: 0 };
    const BAN = /[⚠⭐♂♀※①-⑳▼▲○●★☆▶◀↗×•├└☰✖✕❌✔✅➡←-↓\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
        const t = n.textContent.replace(/\s+/g, ' ').trim(); if (!t) continue;
        const el = n.parentElement; if (!el || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION'].includes(el.tagName)) continue;
        if (!isVis(el)) continue;
        const r = el.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight * 3) continue;   // 화면 3장 안
        const cs = getComputedStyle(el); const fs = Math.round(parseFloat(cs.fontSize) * 10) / 10;
        out.textNodes++; bump(out.fonts, fs);
        const key = selOf(el);
        if (fs < 12) { if (el.closest(CHIP)) out.chips++; else (out.small[key] = out.small[key] || { fs, n: 0, ex: t.slice(0, 24) }).n++; }
        else if (!SCALE.has(fs)) { (out.offscale[key] = out.offscale[key] || { fs, n: 0, ex: t.slice(0, 24) }).n++; }
        bump(out.families, cs.fontFamily.split(',')[0].replace(/["']/g, '').trim());
        const fg = parseC(cs.color); const bg = bgOf(el);
        if (fg) { const fgc = fg.a < 1 ? over(fg, bg.c) : fg; bump(out.colors, hex(fgc));
            if (!bg.img) { const L1 = lum(fgc), L2 = lum(bg.c); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); const large = fs >= 24 || (fs >= 18.66 && parseInt(cs.fontWeight, 10) >= 700);
                if (ratio < (large ? 3 : 4.5)) { const k = key; (out.contrast[k] = out.contrast[k] || { ratio: Math.round(ratio * 100) / 100, fg: hex(fgc), bg: hex(bg.c), fs, n: 0, ex: t.slice(0, 24) }).n++; } } }
        if (BAN.test(t)) { const m = t.match(BAN)[0]; (out.glyphs[key] = out.glyphs[key] || { ch: m, n: 0, ex: t.slice(0, 24) }).n++; }
        if (r.right > innerWidth + 1 && r.left < innerWidth) { let sc = false, a = el.parentElement; while (a && a !== document.body) { const o = getComputedStyle(a).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') { sc = true; break; } a = a.parentElement; } if (!sc) bump(out.beyond, key); }
    }
    for (const el of document.querySelectorAll('button, a[href], [onclick], input:not([type=hidden]), select, textarea, [role=button], summary')) {
        if (!isVis(el)) continue; const r = el.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight * 3) continue;
        if (isPhone && (r.height < 40 || r.width < 40) && !(el.tagName === 'A' && getComputedStyle(el).display === 'inline')) { const k = selOf(el); (out.taps[k] = out.taps[k] || { w: Math.round(r.width), h: Math.round(r.height), n: 0, ex: (el.textContent || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim().slice(0, 16) }).n++; }
        if (el.tagName === 'BUTTON' || /\bbtn\b/.test(el.className || '')) { bump(out.btnH, Math.round(r.height)); const c = parseC(getComputedStyle(el).backgroundColor); if (c && c.a > 0.5) { const h = hex(c); if (!/^#(f|e)[0-9a-f](f|e)[0-9a-f](f|e)[0-9a-f]$/.test(h)) bump(out.btnFill, h); } }
    }
    // 한 줄이어야 하는 것(버튼·칩·배지·탭·표 머리글)이 두 줄로 꺾였는지, 말줄임 없이 잘렸는지
    for (const el of document.querySelectorAll('button, .btn, th, [class*="chip"], [class*="badge"], [class*="tag"], [class*="pill"], [class*="-tab"], [class*="tab-"], [class*="label"]')) {
        if (el.children.length > 3 || !isVis(el)) continue; const txt = (el.textContent || '').replace(/\s+/g, ' ').trim(); if (!txt || txt.length > 30) continue;
        const r = el.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight * 3) continue;
        // 줄 수: 글자 조각들의 위쪽 좌표를 줄 높이의 0.7배 간격으로 묶는다 — 아이콘과 글자가 한 줄에 있을 때(위치가 2~3px 다르다) 두 줄로 세지 않게
        const range = document.createRange(); range.selectNodeContents(el); const ys = []; for (const q of range.getClientRects()) if (q.width > 1 && q.height > 1) ys.push(q.top + q.height / 2);
        ys.sort((x, y) => x - y); const gap = Math.max(8, parseFloat(getComputedStyle(el).fontSize) * 0.7); const tops = new Set(); let last = -1e9; for (const y of ys) { if (y - last > gap) tops.add(y); last = y; }
        if (tops.size >= 2 && el.querySelectorAll('br, div, p').length === 0) { const k = selOf(el); (out.wrapped[k] = out.wrapped[k] || { n: 0, ex: txt.slice(0, 20) }).n++; }
        const cs = getComputedStyle(el); if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== 'ellipsis') { const k = selOf(el); (out.clipped[k] = out.clipped[k] || { n: 0, ex: txt.slice(0, 20) }).n++; }
    }
    for (const el of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(el); const rad = cs.borderTopLeftRadius; if (!rad || rad === '0px') continue;
        const hasBox = (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') || (parseC(cs.backgroundColor) || { a: 0 }).a > 0; if (!hasBox) continue;
        if (!isVis(el)) continue; const r = el.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight * 3) continue;
        bump(out.radii, rad);
    }
    const topN = (o, n, by) => Object.entries(o).sort((a, b) => (by ? by(b[1]) - by(a[1]) : b[1] - a[1])).slice(0, n);
    return { chips: out.chips, wrapped: topN(out.wrapped, 30, v => v.n), clipped: topN(out.clipped, 20, v => v.n), textNodes: out.textNodes, hOverflow: out.hOverflow, fonts: out.fonts, families: topN(out.families, 6), colors: topN(out.colors, 14), radii: topN(out.radii, 12), btnH: topN(out.btnH, 12), btnFill: topN(out.btnFill, 10),
        small: topN(out.small, 30, v => v.n), offscale: topN(out.offscale, 30, v => v.n), contrast: topN(out.contrast, 25, v => v.n), taps: topN(out.taps, 25, v => v.n), glyphs: topN(out.glyphs, 20, v => v.n), beyond: topN(out.beyond, 10) };
};

(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const server = await startServer();
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--lang=ko-KR'] });
    const report = {}; const re = FILTER ? new RegExp(FILTER) : null;
    try {
        for (const s of SHOTS.filter(x => !re || re.test(x.name))) {
            const ctx = await browser.createBrowserContext(); const page = await ctx.newPage(); await page.setViewport(s.vp);
            const errors = [];
            page.on('pageerror', e => errors.push('PAGEERROR ' + String(e.message || e).slice(0, 200)));
            page.on('console', m => { if (m.type() === 'error') { const t = m.text(); if (!/google-analytics|gtag|\/api\/sse|ERR_ABORTED|favicon/.test(t)) errors.push(t.slice(0, 200)); } });
            await page.evaluateOnNewDocument((comp, role, key, fakeNow) => {
                try { const Real = Date; const delta = fakeNow - Real.now();
                    class FakeDate extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + delta); } static now() { return Real.now() + delta; } }
                    window.Date = FakeDate; } catch (e) {}
                try { localStorage.setItem('pace_lang', 'ko'); localStorage.setItem('pace_competition_id', String(comp)); sessionStorage.setItem('pr_splash', '1'); localStorage.setItem('pace_ga_consent', 'denied'); localStorage.setItem('pace_sort_mode_' + comp, 'time');
                    if (role) { localStorage.setItem('pace_admin_key', key); localStorage.setItem('pace_role', role); localStorage.setItem('pace_judge_name', '박성훈'); } } catch (e) {}
            }, C, s.role || '', ADMIN, FAKE_NOW);
            try {
                await page.goto(BASE + s.url, { waitUntil: 'networkidle2', timeout: 30000 });
                await sleep(s.wait || 3000);
                if (s.action) await s.action(page);
                await page.screenshot({ path: path.join(OUT, s.name + '.png') });
                const a = await page.evaluate(AUDIT, !!s.vp.isMobile && s.vp.width < 700);
                report[s.name] = { url: s.url, vp: s.vp.width + 'x' + s.vp.height, errors, ...a };
                const small = a.small.reduce((x, [, v]) => x + v.n, 0), off = a.offscale.reduce((x, [, v]) => x + v.n, 0), con = a.contrast.reduce((x, [, v]) => x + v.n, 0), tap = a.taps.reduce((x, [, v]) => x + v.n, 0);
                console.log(`${s.name.padEnd(22)} text=${String(a.textNodes).padStart(4)} <12px=${String(small).padStart(3)} off=${String(off).padStart(3)} contrast=${String(con).padStart(3)} taps=${String(tap).padStart(3)} glyph=${a.glyphs.length} wrap=${a.wrapped.reduce((x, [, v]) => x + v.n, 0)} clip=${a.clipped.reduce((x, [, v]) => x + v.n, 0)} hov=${a.hOverflow}${errors.length ? ' ERR=' + errors.length : ''}`);
            } catch (e) { report[s.name] = { url: s.url, errors: [...errors, 'CAPTURE ' + e.message] }; console.log(`ERR ${s.name}: ${e.message.slice(0, 160)}`); }
            await ctx.close();
        }
    } finally { await browser.close(); server.kill(); }
    const rp = path.join(OUT, 'report.json'); let prev = {}; try { prev = JSON.parse(fs.readFileSync(rp, 'utf8')); } catch (e) {}
    const all = { ...prev, ...report };
    fs.writeFileSync(rp, JSON.stringify(all, null, 1));
    const sum = (v, k) => (v[k] || []).reduce((x, [, o]) => x + (o.n || 0), 0); const tot = { text: 0, small: 0, chips: 0, contrast: 0, wrapped: 0, clipped: 0, hov: 0 };
    for (const [name, v] of Object.entries(all)) { if (!v.fonts) continue; tot.text += v.textNodes; if (!/overlay/.test(name)) tot.small += sum(v, 'small'); tot.chips += v.chips || 0; tot.contrast += sum(v, 'contrast'); tot.wrapped += sum(v, 'wrapped'); tot.clipped += sum(v, 'clipped'); tot.hov += Math.max(0, v.hOverflow || 0); }
    console.log(`합계: 화면 ${Object.keys(all).length} · 글자 ${tot.text} · 12px 미만 ${tot.small} (칩 ${tot.chips} 따로) · 대비 부족 ${tot.contrast} (${tot.text ? (tot.contrast / tot.text * 100).toFixed(1) : 0}%) · 꺾임 ${tot.wrapped} · 잘림 ${tot.clipped} · 가로 넘침 ${tot.hov}px`);
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
