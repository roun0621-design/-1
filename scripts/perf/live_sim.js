/**
 * 실시간 부하 모의 — 대시보드 N개가 실시간 신호(SSE)를 듣고, 심판 10명이 기록을 저장한다.
 *   1) node scripts/perf/seed_big.js /tmp/perf.db
 *   2) DB_BACKEND=sqlite SQLITE_PATH=/tmp/perf.db PORT=3100 RATE_LIMIT_MAX=100000000 ADMIN_PW=testadmin1234 OPERATION_KEY=testopkey INTL_SYNC=off node server.js
 *   3) DBP=/tmp/perf.db COMP=<대회 id> MODE=new CLIENTS=300 SECS=20 node scripts/perf/live_sim.js http://localhost:3100
 *   MODE=new   : 지금 화면 코드 — 대회 구독 + 모아서 가벼운 새로고침(API 3개), 기록 신호는 15~25초에 한 번
 *   MODE=naive : 2026-12-16 이전 화면 코드 — 신호마다 즉시 API 6개, 구독 없음 (옛 서버에 붙여 비교할 때)
 *   심판 저장 지연과 화면이 부른 API 수를 찍는다. docs/PERFORMANCE.md §6.
 */
const http = require('http');
const USAGE = 'usage: DBP=<sqlite> COMP=<대회 id> [MODE=new|naive] [CLIENTS=300] [SECS=20] node scripts/perf/live_sim.js <base url>';
if (!process.argv[2] || !process.env.DBP || !+process.env.COMP) { console.error(USAGE); process.exit(1); }
const D = require(require('path').join(__dirname, '..', '..', 'node_modules', 'better-sqlite3')); const db = new D(process.env.DBP);
const base = process.argv[2]; const u = new URL(base);
const MODE = process.env.MODE || 'new', CLIENTS = +(process.env.CLIENTS || 300), SECS = +(process.env.SECS || 20), C = +(process.env.COMP || 0);
const agent = new http.Agent({ keepAlive: true, maxSockets: 400 });
let reqs = 0, errs = 0, s429 = 0; const lat = [];
const etags = new Map();
function get(path, cid) { return new Promise(res => { const t = process.hrtime.bigint(); const k = cid + path; const h = {}; if (etags.has(k)) h['If-None-Match'] = etags.get(k);
  const r = http.get({ host: u.hostname, port: u.port, path, agent, headers: h }, rs => { if (rs.headers.etag) etags.set(k, rs.headers.etag); if (rs.statusCode === 429) s429++; rs.on('data', () => {}); rs.on('end', () => { reqs++; lat.push(Number(process.hrtime.bigint() - t) / 1e6); res(); }); });
  r.on('error', () => { errs++; res(); }); }); }
const FULL = [`/api/events?competition_id=${C}`, `/api/public/callroom-status`, `/api/competitions/${C}`, `/api/public/pacing?competition_id=${C}`, `/api/timetable/${C}/event-schedule`, `/api/timetable/${C}`];
const LIGHT = [`/api/events?competition_id=${C}`, `/api/public/callroom-status?competition_id=${C}`, `/api/timetable/${C}`];
function client(i) {
  let timer = null, due = 0, running = false, again = false;
  const load = async list => { for (const p of list) await get(p, i); };
  const run = async () => { timer = null; if (running) { again = true; return; } running = true; await load(LIGHT); running = false; if (again) { again = false; sched(300, 900); } };
  const sched = (min, jit) => { const at = Date.now() + min + Math.random() * jit; if (timer && at >= due) return; clearTimeout(timer); due = at; timer = setTimeout(run, at - Date.now()); };
  const onSignal = ev => { if (MODE === 'naive') { if (/result_update|event_status_changed|event_completed|callroom_complete|heat_update/.test(ev)) load(FULL); return; }
    if (ev === 'result_update') sched(15000, 10000); else if (/event_status_changed|event_completed|callroom_complete|event_reverted/.test(ev)) sched(300, 900); };
  const req = http.get({ host: u.hostname, port: u.port, path: '/api/sse' + (MODE === 'new' ? `?competition_id=${C}` : ''), agent: new http.Agent() }, rs => { rs.setEncoding('utf8'); rs.on('data', c => { for (const m of c.matchAll(/^event: (\w+)$/gm)) if (m[1] !== 'connected') onSignal(m[1]); }); });
  req.on('error', () => {}); return req;
}
(async () => {
  const evs = db.prepare("SELECT id FROM event WHERE competition_id=? AND name IN ('100m','200m') AND round_type='preliminary'").all(C).map(r => r.id);
  for (const id of evs) db.prepare("UPDATE event SET round_status='in_progress' WHERE id=?").run(id);
  const slots = db.prepare(`SELECT he.heat_id, he.event_entry_id FROM heat_entry he JOIN heat h ON h.id=he.heat_id WHERE h.event_id IN (${evs.join(',')})`).all();
  // 다른 대회(1번)의 저장도 섞는다 — 옛 방식에서는 이것도 모든 화면을 깨운다
  const o = db.prepare("SELECT he.heat_id, he.event_entry_id FROM heat_entry he JOIN heat h ON h.id=he.heat_id JOIN event e ON e.id=h.event_id WHERE e.competition_id<>? AND e.round_status='in_progress' LIMIT 8").all(C);
  const conns = Array.from({ length: CLIENTS }, (_, i) => client(i));
  await new Promise(r => setTimeout(r, 1500));
  const saveLat = []; let saves = 0; const t0 = Date.now();
  const judge = async (k) => { while (Date.now() - t0 < SECS * 1000) { const s = (k % 5 === 4 && o.length) ? o[saves % o.length] : slots[(k * 37 + saves) % slots.length]; const t = process.hrtime.bigint();
      const r = await fetch(base + '/api/results/upsert', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': 'testopkey' }, body: JSON.stringify({ heat_id: s.heat_id, event_entry_id: s.event_entry_id, time_seconds: 11 + Math.random(), admin_key: 'testopkey' }) }); await r.arrayBuffer();
      saveLat.push(Number(process.hrtime.bigint() - t) / 1e6); saves++; await new Promise(r => setTimeout(r, 2000)); } };
  await Promise.all(Array.from({ length: 10 }, (_, k) => judge(k)));      // 심판 10명, 각자 2초에 한 건 = 초당 5건
  await new Promise(r => setTimeout(r, MODE === 'new' ? 26000 : 3000));   // 미뤄 둔 새로고침까지 다 돌게
  const q = (a, p) => { a = a.slice().sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0; };
  console.log(`[${MODE}] 대시보드 ${CLIENTS}개 · 심판 저장 ${saves}건(${SECS}초) → 화면이 부른 API ${reqs}개 (저장 1건당 ${(reqs / saves).toFixed(1)}개) · 429 ${s429} · 오류 ${errs}`);
  console.log(`        심판 저장 지연: 중앙값 ${q(saveLat, 0.5).toFixed(1)}ms · p95 ${q(saveLat, 0.95).toFixed(1)}ms · 최대 ${q(saveLat, 1).toFixed(0)}ms  |  화면 API 지연: 중앙값 ${q(lat, 0.5).toFixed(1)}ms · p95 ${q(lat, 0.95).toFixed(0)}ms · 최대 ${q(lat, 1).toFixed(0)}ms`);
  process.exit(0);
})();
