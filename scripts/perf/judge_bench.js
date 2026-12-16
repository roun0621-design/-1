/**
 * 심판 기록 저장(POST /api/results/upsert) 지연 — 키 종류별, 그리고 심판 10명이 동시에 저장할 때 관중 조회가 얼마나 밀리는가.
 *   (서버 띄우는 법은 live_sim.js 머리말)  DBP=/tmp/perf.db COMP=<대회 id> node scripts/perf/judge_bench.js http://localhost:3100
 *   2026-12-16: 키 검사가 요청마다 bcrypt 를 돌려 건당 115ms 를 멈추던 것 → 0.9ms (lib/keyMemo.js). docs/PERFORMANCE.md §6.
 */
const D = require(require('path').join(__dirname, '..', '..', 'node_modules', 'better-sqlite3'));
const base = process.argv[2]; const C = +(process.env.COMP || 0);
if (!base || !process.env.DBP || !C) { console.error('usage: DBP=<sqlite> COMP=<대회 id> node scripts/perf/judge_bench.js <base url>'); process.exit(1); }
const db = new D(process.env.DBP);
const j = async (m, u, b, h) => { const r = await fetch(base + u, { method: m, headers: Object.assign({ 'Content-Type': 'application/json' }, h || {}), body: b ? JSON.stringify(b) : undefined }); let t = null; try { t = await r.json(); } catch (e) {} return { status: r.status, body: t }; };
const med = a => { a = a.slice().sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
(async () => {
  const ev = db.prepare("SELECT e.id FROM event e WHERE e.competition_id=? AND e.name='200m' AND e.round_type='preliminary' LIMIT 1").get(C).id;
  db.prepare("UPDATE event SET round_status='in_progress' WHERE id=?").run(ev);
  const heat = db.prepare('SELECT id FROM heat WHERE event_id=? LIMIT 1').get(ev).id;
  const entries = db.prepare('SELECT event_entry_id FROM heat_entry WHERE heat_id=?').all(heat).map(r => r.event_entry_id);
  const KEY = 'judge7777';
  const mk = await j('POST', '/api/admin/operation-keys', { admin_key: 'testadmin1234', judge_name: '벤치심판', key_value: KEY });
  console.log('op key create:', mk.status, mk.body && (mk.body.error || 'ok'));
  for (const [label, key] of [['심판 개인 운영키', KEY], ['기본 운영키', 'testopkey'], ['관리자 키(legacy)', 'testadmin1234']]) {
    const ts = []; let st;
    for (let i = 0; i < 24; i++) { const t = process.hrtime.bigint(); const r = await j('POST', '/api/results/upsert', { heat_id: heat, event_entry_id: entries[i % entries.length], time_seconds: 22 + (i % 50) / 100, admin_key: key }, { 'x-admin-key': key }); ts.push(Number(process.hrtime.bigint() - t) / 1e6); st = r.status; if (r.status !== 200 && i === 0) console.log('   ', r.status, JSON.stringify(r.body).slice(0, 120)); }
    const g = []; for (let i = 0; i < 12; i++) { const t = process.hrtime.bigint(); await j('GET', `/api/heats/${heat}/entries?key=${key}`); g.push(Number(process.hrtime.bigint() - t) / 1e6); }
    console.log(`${label.padEnd(18)} 기록 저장 POST /api/results/upsert: 중앙값 ${med(ts).toFixed(1)}ms (status ${st})  |  GET heats/entries?key=: ${med(g).toFixed(1)}ms`);
  }
  // 동시성: 심판 10명이 동시에 저장하는 동안 관중 조회가 얼마나 밀리는가
  let stop = false; const lat = [];
  const spectators = (async () => { while (!stop) { const t = process.hrtime.bigint(); await fetch(base + '/api/competitions/' + C).then(r => r.arrayBuffer()); lat.push(Number(process.hrtime.bigint() - t) / 1e6); } })();
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 10 }, (_, k) => (async () => { for (let i = 0; i < 10; i++) await j('POST', '/api/results/upsert', { heat_id: heat, event_entry_id: entries[(k + i) % entries.length], time_seconds: 22.5, admin_key: KEY }); })()));
  const dur = Date.now() - t0; stop = true; await spectators; lat.sort((a, b) => a - b);
  console.log(`심판 10명 × 10건 동시 저장: ${dur}ms (건당 ${(dur / 100).toFixed(1)}ms) — 그동안 관중 조회 중앙값 ${med(lat).toFixed(1)}ms · p95 ${lat[Math.floor(lat.length * 0.95)].toFixed(1)}ms · 최대 ${lat[lat.length - 1].toFixed(0)}ms`);
})();
