/**
 * N+1 찾기 — 모든 GET /api 라우트를 큰 대회로 한 번씩 불러 '요청 하나가 DB 를 몇 번 묻는가'를 잰다.
 *   node scripts/perf/seed_big.js /tmp/perf.db          (대회 id 를 찍는다)
 *   node scripts/perf/query_scan.js /tmp/perf.db <대회 id>
 *   질의 12번 이상이거나 30ms 넘는 라우트만 찍는다. 운영은 PostgreSQL 이라 질의 하나가 왕복 한 번 — 종목·조 수에 비례하면 고친다.
 *   (tests/api/75_query_budget.test.js 가 시간표·라운드 현황·소집 현황의 한도를 지킨다)
 */
if (!process.argv[2]) { console.error('usage: node scripts/perf/query_scan.js <sqlite 경로> [대회 id]'); process.exit(1); }
process.env.SQLITE_PATH = require('path').resolve(process.argv[2]); process.env.DB_BACKEND = 'sqlite'; process.env.NODE_ENV = 'test'; process.env.VITEST = '1';
process.env.ADMIN_PW = 'testadmin1234'; process.env.OPERATION_KEY = 'testopkey'; process.env.INTL_SYNC = 'off'; process.env.RATE_LIMIT_MAX = '100000000';
const fs = require('fs'), path = require('path');
const ROOT = require('path').join(__dirname, '..', '..');
const request = require(ROOT + '/node_modules/supertest');
(async () => {
  const mod = require(ROOT + '/server.js'); const db = mod.db; await mod.ready;
  let n = 0, sqls = [];
  for (const m of ['get', 'all', 'run']) { const o = db[m].bind(db); db[m] = (sql, ...a) => { n++; sqls.push(String(sql).replace(/\s+/g, ' ').slice(0, 80)); return o(sql, ...a); }; }
  const C = parseInt(process.argv[3], 10) || (await db.get('SELECT id FROM competition ORDER BY id DESC LIMIT 1')).id;
  const ev = (await db.get("SELECT id FROM event WHERE competition_id=? AND category='track' ORDER BY id LIMIT 1", C)).id;
  const heat = (await db.get('SELECT id FROM heat WHERE event_id=?', ev)).id;
  const ee = (await db.get('SELECT event_entry_id FROM heat_entry WHERE heat_id=?', heat)).event_entry_id;
  const ath = (await db.get('SELECT athlete_id FROM event_entry WHERE id=?', ee)).athlete_id;
  const files = ['server.js', ...fs.readdirSync(ROOT + '/lib/routes').map(f => 'lib/routes/' + f)];
  const routes = new Set();
  for (const f of files) { const s = fs.readFileSync(path.join(ROOT, f), 'utf8'); let m; const re = /app\.get\(\s*['"`](\/api\/[^'"`]+)['"`]/g; while ((m = re.exec(s))) routes.add(m[1]); }
  const sub = r => r.replace(/:([A-Za-z_]+)\??/g, (m, p, off) => {
    const before = r.slice(0, off);
    if (/comp/i.test(p) || /\/(competitions|timetable|competition|comp|readiness|medals?|documents\/[a-z-]+)\/$/.test(before)) return C;
    if (/heat/i.test(p) || /\/heats\/$/.test(before)) return heat;
    if (/athlete/i.test(p) || /\/athletes?\/$/.test(before)) return ath;
    if (/entry/i.test(p) || /entries\/$/.test(before)) return ee;
    if (/event/i.test(p) || /\/events?\/$/.test(before)) return ev;
    return C;
  });
  const skip = /sse|stream|excel|pdf|xlsx|zip|download|export|backup|docx|image|png|logout|\/auth\/|intl|nsf|kaaf|sync|s3|capture|qr/i;
  const out = [];
  for (const r of [...routes].sort()) {
    if (skip.test(r)) continue;
    const u = sub(r) + `?competition_id=${C}&comp_id=${C}&event_id=${ev}&heat_id=${heat}&athlete_id=${ath}&event_entry_id=${ee}&parent_event_id=${ev}&limit=100&key=testadmin1234&admin_key=testadmin1234`;
    n = 0; sqls = []; const t = process.hrtime.bigint(); let st = 0, len = 0;
    try { const res = await request(mod.app).get(u).set('x-admin-key', 'testadmin1234').timeout(20000); st = res.status; len = (res.text || '').length; } catch (e) { st = 'ERR'; }
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    const c = {}; sqls.forEach(s => c[s] = (c[s] || 0) + 1); const top = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
    out.push({ r, st, n, ms, len, top });
  }
  out.sort((a, b) => b.n - a.n);
  console.log(`라우트 ${out.length}개 (200: ${out.filter(o => o.st === 200).length})`);
  for (const o of out.filter(o => o.n >= 12 || o.ms > 30)) console.log(`${String(o.n).padStart(5)}q ${o.ms.toFixed(0).padStart(5)}ms ${String(o.st).padStart(3)} ${(o.len / 1024).toFixed(0).padStart(5)}KB ${o.r}${o.top && o.top[1] > 5 ? `\n            ${o.top[1]}× ${o.top[0]}` : ''}`);
  process.exit(0);
})();
