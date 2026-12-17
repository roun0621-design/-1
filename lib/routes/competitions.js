/**
 * Competitions CRUD routes
 *
 * server.js 에서 추출됨 (2단계 모듈 분리 — 5차).
 * 외부 의존성: db, isAdminKey, isOperationKey, isAdminOrManager, opLog, broadcastSSE, kstNow
 *
 * 사용법:
 *   require('./lib/routes/competitions')(app, {
 *     db, isAdminKey, isOperationKey, isAdminOrManager, opLog, broadcastSSE, kstNow
 *   });
 *
 * 라우트 (9개):
 *   GET    /api/competitions                          전체 목록 + auto-status 업데이트
 *   GET    /api/competitions/recent                   현재 진행 윈도우(±3일) / window=all
 *   GET    /api/competitions/by-federation/:code      연맹 코드별
 *   GET    /api/competitions/:id                      단건
 *   POST   /api/competitions                          생성 (admin_key)
 *   PUT    /api/competitions/:id                      수정 (operation_key)
 *   POST   /api/admin/competitions/:id/close          종료 (admin_key)
 *   POST   /api/admin/competitions/:id/reopen         재개 (admin_key)
 *   DELETE /api/competitions/:id                      삭제 + 자동 백업 (admin/manager)
 *
 * ⚠️ 라우트 순서 (Express path match) 매우 중요:
 *   /recent, /by-federation/:code 가 /:id 보다 먼저 등록되어야 함.
 *
 * 회귀 보호: tests/api/02_competitions.test.js (5 tests)
 */
const TZ = require('../tz');   // 대회 시간대 — '오늘' 판정 (2026-09-30)
module.exports = function mountCompetitionsRoutes(app, deps) {
    const { db, isAdminKey, isOperationKey, isAdminOrManager, opLog, broadcastSSE, kstNow, performBackup, org } = deps;
    // 조직 스코프 (멀티테넌시 1단계): 모든 목록·조회는 요청 호스트의 조직(req.org) 것만. 미들웨어가 없으면 기본 조직 1.
    const orgId = (req) => (req.org && req.org.id) || 1;
    const orgTz = (req) => (req.org && TZ.isValidTz(req.org.default_tz) ? req.org.default_tz : TZ.DEFAULT_TZ);
    if (!app || !db || !isAdminKey || !isOperationKey || !isAdminOrManager || !opLog || !broadcastSSE || !kstNow) {
        throw new Error('[competitions.js] mount requires { db, isAdminKey, isOperationKey, isAdminOrManager, opLog, broadcastSSE, kstNow }');
    }

    // Auto-status update — upcoming→active→completed by date
    //   '오늘'은 대회마다 자기 시간대(competition.timezone)로 본다 — 서울 대회와 LA 대회의 날짜가 다를 수 있다 (2026-09-30)
    async function autoUpdateCompetitionStatus() {
        const rows = await db.all("SELECT id, status, start_date, end_date, timezone, manual_status_lock FROM competition WHERE status IN ('upcoming','active')");
        for (const c of rows) {
            const today = TZ.todayIn(TZ.compTz(c));
            let next = c.status;
            // upcoming → active if start_date <= today
            if (next === 'upcoming' && c.start_date && c.start_date <= today) next = 'active';
            // active → completed if end_date < today (예전처럼 한 번에 upcoming → active → completed 까지 간다)
            // 단, 관리자가 '대회 재개'(reopen)로 수동 상태고정한 대회(manual_status_lock=1)는 제외 — 재잠금 방지
            if (next === 'active' && c.end_date && c.end_date < today && !Number(c.manual_status_lock || 0)) next = 'completed';
            if (next !== c.status) await db.run('UPDATE competition SET status=? WHERE id=? AND status=?', next, c.id, c.status);
        }
    }

    // ── 숨김 규칙 ─────────────────────────────────────────────
    //   competition.home_visibility='hidden' 이거나 소속 연맹(federation_list.hidden=1)이 숨김이면
    //   홈(최근 대회 띠·전체 펼침·연도별 목록)과 운영 화면의 대회 선택 목록에서 모두 빠진다.
    //   관리자 페이지처럼 전부 봐야 하는 곳은 ?include_hidden=1 로 조회한다. 직접 링크(대시보드 등)는 그대로 열린다.
    const VISIBLE_SQL = `home_visibility != 'hidden'
              AND (federation IS NULL OR federation = ''
                   OR federation NOT IN (SELECT code FROM federation_list WHERE hidden = 1))`;
    const wantsHidden = (req) => ['1', 'true', 'yes'].includes(String(req.query.include_hidden || '').toLowerCase());

    app.get('/api/competitions', async (req, res) => {
        await autoUpdateCompetitionStatus();
        if (wantsHidden(req)) return res.json(await db.all('SELECT * FROM competition WHERE organization_id=? ORDER BY start_date ASC', orgId(req)));
        res.json(await db.all(`SELECT * FROM competition WHERE organization_id=? AND ${VISIBLE_SQL} ORDER BY start_date ASC`, orgId(req)));
    });

    // 홈 노출 빠른 전환 (홈 화면 관리자 모드 · 관리자 페이지 토글) — 관리자 키 전용
    app.put('/api/competitions/:id/home-visibility', async (req, res) => {
        const { admin_key, home_visibility } = req.body;
        if (!isAdminKey(admin_key)) return res.status(403).json({ error: '관리자 키가 필요합니다.' });
        if (!['auto', 'pinned', 'hidden'].includes(home_visibility)) return res.status(400).json({ error: 'home_visibility 는 auto / pinned / hidden 중 하나' });
        const old = await db.get('SELECT * FROM competition WHERE id=?', req.params.id);
        if (!old) return res.status(404).json({ error: 'Not found' });
        await db.run('UPDATE competition SET home_visibility=? WHERE id=?', home_visibility, old.id);
        const label = home_visibility === 'hidden' ? '대회 숨김' : home_visibility === 'pinned' ? '대회 홈 상단 고정' : '대회 숨김 해제';
        opLog(`${label}: ${old.name}`, 'admin', 'admin', old.id);
        res.json(await db.get('SELECT * FROM competition WHERE id=?', old.id));
    });

    // Competitions within 2 weeks (for home top section) — MUST be before /:id
    // 노출 정책:
    //  - 기본(?window=active): "현재 진행중 대회 기준 ±3일" 윈도우
    //      · 진행중(active) 대회의 [start_date - 3일, end_date + 3일] 안에 걸치는 대회
    //      · 진행중 대회가 없으면 fallback으로 오늘 ±3일 윈도우 사용
    //  - ?window=all: 전체 대회 (펼침 모드)
    //  - home_visibility 강제 설정이 윈도우보다 우선:
    //      · 'pinned' → 윈도우와 무관하게 항상 노출 + 최상단 고정
    //      · 'hidden' → 어느 윈도우에도 표시하지 않음 (숨김 연맹 소속 대회도 동일)
    app.get('/api/competitions/recent', async (req, res) => {
        const window = (req.query.window || 'active').toLowerCase();

        if (window === 'all') {
            // 전체 대회 (펼침 탭에서 사용) — status 우선, 시작일 내림차순. 숨김 대회·숨김 연맹 제외
            const rows = await db.all(`
                SELECT * FROM competition
                WHERE organization_id=? AND ${VISIBLE_SQL}
                ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'upcoming' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
                         start_date DESC
            `, orgId(req));
            return res.json(rows);
        }

        // active 윈도우: 진행중 대회 기준 ±3일 (조직 기본 시간대 기준)
        const today = TZ.todayIn(orgTz(req));
        const addDays = (dateStr, n) => TZ.shiftYmd(dateStr, n);   // 서버 시간대와 무관한 날짜 더하기

        const activeComps = await db.all(`SELECT start_date, end_date FROM competition WHERE organization_id=? AND status='active'`, orgId(req));

        let winStart, winEnd;
        if (activeComps.length > 0) {
            const starts = activeComps.map(c => c.start_date).filter(Boolean).sort();
            const ends = activeComps.map(c => c.end_date).filter(Boolean).sort();
            winStart = addDays(starts[0], -3);
            winEnd = addDays(ends[ends.length - 1], 3);
        } else {
            // fallback: 오늘 ±3일
            winStart = addDays(today, -3);
            winEnd = addDays(today, 3);
        }

        const rows = await db.all(`
            SELECT * FROM competition
            WHERE organization_id=? AND ${VISIBLE_SQL}
              AND (home_visibility = 'pinned'
                   OR status = 'active'
                   OR (end_date >= ? AND start_date <= ?))
            ORDER BY CASE WHEN home_visibility='pinned' THEN 0 ELSE 1 END,
                     CASE WHEN status='active' THEN 0 ELSE 1 END,
                     start_date DESC
        `, orgId(req), winStart, winEnd);
        res.json({ window: { start: winStart, end: winEnd, mode: 'active' }, items: rows });
    });

    // Competitions by federation — MUST be before /:id
    app.get('/api/competitions/by-federation/:code', async (req, res) => {
        const rows = wantsHidden(req)
            ? await db.all('SELECT * FROM competition WHERE organization_id=? AND federation=? ORDER BY start_date DESC', orgId(req), req.params.code)
            : await db.all(`SELECT * FROM competition WHERE organization_id=? AND federation=? AND ${VISIBLE_SQL} ORDER BY start_date DESC`, orgId(req), req.params.code);
        res.json(rows);
    });

    app.get('/api/competitions/:id', async (req, res) => {
        const c = await db.get('SELECT * FROM competition WHERE id=?', req.params.id);
        if (!c || Number(c.organization_id || 1) !== orgId(req)) return res.status(404).json({ error: 'Not found' });   // 다른 조직 대회는 없는 것처럼
        res.json(c);
    });

    app.post('/api/competitions', async (req, res) => {
        const { admin_key, name, start_date, end_date, venue, federation, mode, division_type, video_url, series_id, timezone, name_en, name_ja } = req.body;
        if (!isAdminKey(admin_key)) return res.status(403).json({ error: '관리자 키가 필요합니다.' });
        if (!name || !start_date || !end_date) return res.status(400).json({ error: '대회명, 시작일, 종료일은 필수입니다.' });
        if (timezone !== undefined && timezone !== '' && !TZ.isValidTz(timezone)) return res.status(400).json({ error: `시간대 이름이 올바르지 않습니다: ${timezone} (예: Asia/Seoul, Europe/Paris)` });
        const tz = TZ.isValidTz(timezone) ? timezone : orgTz(req);   // 기본 시간대 = 조직 설정
        const compMode = ['display', 'event'].includes(mode) ? mode : 'operation';
        const allowedDivisions = ['','pro','univ','high','middle','general'];
        const divType = allowedDivisions.includes(division_type) ? division_type : '';
        // series_id: 빈 문자열/0/null/undefined → NULL, 그 외 정수면 사용
        let sId = null;
        if (series_id !== undefined && series_id !== null && series_id !== '' && series_id !== 0) {
            const parsed = parseInt(series_id, 10);
            if (!isNaN(parsed) && parsed > 0) {
                // 실존 시리즈 검증 (선택사항이지만 데이터 정합성을 위해)
                try {
                    const s = await db.get('SELECT id FROM competition_series WHERE id=? AND active=1', parsed);
                    if (s) sId = parsed;
                } catch(e) {}
            }
        }
        try {
            const info = await db.run(
                'INSERT INTO competition (name,start_date,end_date,venue,federation,mode,division_type,video_url,series_id,timezone,name_en,name_ja,organization_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                name, start_date, end_date, venue || '', federation || '', compMode, divType, video_url || '', sId, tz, String(name_en || '').trim(), String(name_ja || '').trim(), orgId(req)
            );
            const comp = await db.get('SELECT * FROM competition WHERE id=?', info.lastInsertRowid);
            opLog(`대회 생성: ${name} (${compMode === 'display' ? '노출용' : '운영용'})${sId ? ' [시리즈 연결]' : ''}`, 'admin', 'admin', comp.id);
            res.json(comp);
        } catch (e) { res.status(400).json({ error: '대회 생성 실패: ' + e.message }); }
    });

    // 다음 대회 복제 (2026-09 Phase 3-⑦): 종목 구조(출전·조·기록 없이)·문서 양식·상장 양식·워드 상장 양식·시간표 틀을 새 대회로.
    //   body: { admin_key, name, start_date, end_date, venue?, copy_timetable?=true }
    //   선수·출전·조·기록·소집 상태·신기록 로그는 복사하지 않는다 (명단은 다음 대회 것을 올린다).
    app.post('/api/competitions/:id/clone', async (req, res) => {
        const { admin_key, name, start_date, end_date, venue, copy_timetable } = req.body || {};
        if (!isAdminKey(admin_key)) return res.status(403).json({ error: '관리자 키가 필요합니다.' });
        const src = await db.get('SELECT * FROM competition WHERE id=?', req.params.id);
        if (!src || Number(src.organization_id || 1) !== orgId(req)) return res.status(404).json({ error: '대회를 찾을 수 없습니다.' });
        if (!name || !start_date || !end_date) return res.status(400).json({ error: '새 대회명, 시작일, 종료일은 필수입니다.' });
        if (String(end_date) < String(start_date)) return res.status(400).json({ error: '종료일이 시작일보다 앞입니다.' });
        const copyTT = copy_timetable === undefined ? true : !!copy_timetable && copy_timetable !== 'false';
        try {
            let newId = null; const stats = { events: 0, sub_events: 0, timetable: 0, templates: [] };
            await db.transaction(async () => {
                const info = await db.run(
                    "INSERT INTO competition (name,start_date,end_date,venue,federation,mode,division_type,video_url,series_id,status,timezone,organization_id) VALUES (?,?,?,?,?,?,?,?,?,'upcoming',?,?)",
                    String(name).trim(), start_date, end_date, venue != null ? venue : (src.venue || ''), src.federation || '', src.mode || 'operation', src.division_type || '', '', src.series_id || null, TZ.compTz(src), Number(src.organization_id || 1)
                );
                newId = info.lastInsertRowid;
                // 종목: 상위 종목 전부 + 종합경기 세부종목. 라운드 상태는 '생성'으로
                const events = await db.all('SELECT * FROM event WHERE competition_id=? AND parent_event_id IS NULL ORDER BY sort_order, id', src.id);
                const idMap = new Map();
                for (const e of events) {
                    const r = await db.run("INSERT INTO event (competition_id, name, category, sort_order, gender, round_type, round_status, division, callroom_event_memo) VALUES (?,?,?,?,?,?,'created',?,?)",
                        newId, e.name, e.category, e.sort_order || 0, e.gender, e.round_type || 'final', e.division || '', '');
                    idMap.set(e.id, r.lastInsertRowid); stats.events++;
                    const subs = await db.all('SELECT * FROM event WHERE parent_event_id=? ORDER BY sort_order, id', e.id);
                    for (const se of subs) {
                        const sr = await db.run("INSERT INTO event (competition_id, name, category, sort_order, gender, round_type, round_status, parent_event_id, division) VALUES (?,?,?,?,?,?,'created',?,?)",
                            newId, se.name, se.category, se.sort_order || 0, se.gender, se.round_type || 'final', r.lastInsertRowid, se.division || '');
                        idMap.set(se.id, sr.lastInsertRowid); stats.sub_events++;
                    }
                }
                // 문서 양식(결과지·스타트리스트·ID카드·종합기록지 설정)
                try {
                    const dt = await db.get('SELECT * FROM doc_template WHERE competition_id=?', src.id);
                    if (dt) {
                        const cols = Object.keys(dt).filter(c => c !== 'competition_id');
                        await db.run(`INSERT INTO doc_template (competition_id, ${cols.join(',')}) VALUES (?${cols.map(() => ',?').join('')})`, newId, ...cols.map(c => dt[c]));
                        stats.templates.push('doc_template');
                    }
                } catch (e) {}
                // 상장(PDF) 양식 — 이 대회 전용 것만
                try {
                    const cts = await db.all('SELECT * FROM certificate_template WHERE competition_id=?', src.id);
                    for (const ct of cts) {
                        const cols = Object.keys(ct).filter(c => c !== 'id' && c !== 'competition_id');
                        await db.run(`INSERT INTO certificate_template (competition_id, ${cols.join(',')}) VALUES (?${cols.map(() => ',?').join('')})`, newId, ...cols.map(c => ct[c]));
                    }
                    if (cts.length) stats.templates.push(`certificate_template×${cts.length}`);
                } catch (e) {}
                // 워드 상장 양식 (scope_key = c<id>)
                try {
                    const aw = await db.get('SELECT config FROM award_docx_template WHERE scope_key=?', `c${src.id}`);
                    if (aw) { await db.run('INSERT OR IGNORE INTO award_docx_template (scope_key, config, updated_at, organization_id) VALUES (?,?,?,?)', `c${newId}`, aw.config, kstNow(), Number(src.organization_id || 1)); stats.templates.push('award_docx_template'); }
                } catch (e) {}
                // 시간표 틀: 일차·시간·종목명·부·라운드는 그대로, 날짜는 새 시작일 기준, 종목 연결은 새 종목 id 로
                if (copyTT) {
                    try {
                        const rows = await db.all('SELECT * FROM timetable WHERE competition_id=? ORDER BY day, sort_order, time, id', src.id);
                        const base = new Date(start_date + 'T00:00:00Z');      // 시간대와 무관하게 날짜만 더한다
                        for (const t of rows) {
                            const d = new Date(base); d.setUTCDate(d.getUTCDate() + (Number(t.day) - 1));
                            const sched = isFinite(d) ? d.toISOString().slice(0, 10) : null;
                            let ids = null;
                            try { const arr = JSON.parse(t.event_ids || 'null'); if (Array.isArray(arr)) ids = JSON.stringify(arr.map(x => idMap.get(Number(x))).filter(Boolean)); } catch (e) {}
                            await db.run('INSERT OR IGNORE INTO timetable (competition_id, day, section, time, event_name, category, round, note, sort_order, event_id, callroom_time, scheduled_date, event_ids) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                                newId, t.day, t.section, t.time, t.event_name, t.category, t.round || '', t.note || '', t.sort_order || 0, idMap.get(Number(t.event_id)) || null, t.callroom_time || null, sched, ids);
                            stats.timetable++;
                        }
                    } catch (e) { console.error('[clone] timetable:', e.message); }
                }
            })();
            const comp = await db.get('SELECT * FROM competition WHERE id=?', newId);
            opLog(`대회 복제: ${src.name} → ${comp.name} (종목 ${stats.events}, 세부 ${stats.sub_events}, 시간표 ${stats.timetable}행)`, 'admin', 'admin', newId);
            res.json({ success: true, competition: comp, stats });
        } catch (e) { res.status(400).json({ error: '대회 복제 실패: ' + e.message }); }
    });

    app.put('/api/competitions/:id', async (req, res) => {
        const { admin_key, name, start_date, end_date, venue, status, video_url, federation, division_type, mode, series_id, home_visibility, timezone, name_en, name_ja } = req.body;
        if (!isOperationKey(admin_key)) return res.status(403).json({ error: '인증 키가 필요합니다.' });
        const old = await db.get('SELECT * FROM competition WHERE id=?', req.params.id);
        if (!old) return res.status(404).json({ error: 'Not found' });
        // 시간대: 전달됐을 때만 검증 후 반영 (빈 값이면 기본 Asia/Seoul)
        if (timezone !== undefined && timezone !== '' && !TZ.isValidTz(timezone)) return res.status(400).json({ error: `시간대 이름이 올바르지 않습니다: ${timezone} (예: Asia/Seoul, Europe/Paris)` });
        const tz = timezone === undefined ? TZ.compTz(old) : (TZ.isValidTz(timezone) ? timezone : TZ.DEFAULT_TZ);
        const compMode = mode ? (['display', 'event'].includes(mode) ? mode : 'operation') : old.mode;
        // 홈 노출 강제 설정: 전달된 경우만 검증 후 반영, 아니면 기존값 유지
        const homeVis = ['auto', 'pinned', 'hidden'].includes(home_visibility) ? home_visibility : (old.home_visibility || 'auto');
        // series_id 처리: undefined → 기존값 유지, null/''/0 → NULL로 해제, 정수 → 검증 후 설정
        let sId = old.series_id ?? null;
        if (series_id !== undefined) {
            if (series_id === null || series_id === '' || series_id === 0) {
                sId = null;
            } else {
                const parsed = parseInt(series_id, 10);
                if (!isNaN(parsed) && parsed > 0) {
                    try {
                        const s = await db.get('SELECT id FROM competition_series WHERE id=? AND active=1', parsed);
                        sId = s ? parsed : sId;
                    } catch(e) {}
                }
            }
        }
        await db.run('UPDATE competition SET name=?,start_date=?,end_date=?,venue=?,status=?,video_url=?,federation=?,division_type=?,mode=?,series_id=?,home_visibility=?,timezone=?,name_en=?,name_ja=? WHERE id=?',
            name||old.name, start_date||old.start_date, end_date||old.end_date,
            venue??old.venue, status||old.status, video_url??old.video_url??'',
            federation??old.federation??'', division_type??old.division_type??'',
            compMode||'operation', sId, homeVis, tz,
            name_en === undefined ? (old.name_en || '') : String(name_en || '').trim(), name_ja === undefined ? (old.name_ja || '') : String(name_ja || '').trim(), old.id);
        res.json(await db.get('SELECT * FROM competition WHERE id=?', old.id));
    });

    // ── 행사(event) 화이트라벨 설정 — slug + 브랜드 로고/워터마크/색 (관리자) ──
    function _slugify(s) {
        return String(s || '').trim().toLowerCase()
            .replace(/[^a-z0-9가-힣\-\s]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    }
    app.post('/api/admin/competitions/:id/event-settings', async (req, res) => {
        try {
            const { admin_key, event_slug, brand_color_point, brand_color_accent, set_event_mode, show_genders, show_rounds } = req.body || {};
            if (!isAdminKey(admin_key)) return res.status(403).json({ error: '관리자 키가 필요합니다.' });
            const comp = await db.get('SELECT * FROM competition WHERE id=?', req.params.id);
            if (!comp) return res.status(404).json({ error: 'Not found' });
            const slug = _slugify(event_slug);
            if (slug) {
                const dup = await db.get('SELECT id FROM competition WHERE event_slug=? AND id<>?', slug, comp.id);
                if (dup) return res.status(409).json({ error: '이미 사용 중인 행사 주소(slug)입니다.' });
            }
            // 노출 override: 배열이면 허용값만 추려 쉼표목록으로, 아니면 'auto'
            const _normList = (v, allowed) => Array.isArray(v) ? (v.filter(x => allowed.includes(x)).join(',') || 'auto') : 'auto';
            const genders = _normList(show_genders, ['M', 'F', 'X']);
            const rounds = _normList(show_rounds, ['wl', 'preliminary', 'semifinal', 'final']);
            const mode = set_event_mode ? 'event' : comp.mode;
            await db.run('UPDATE competition SET mode=?, event_slug=?, brand_color_point=?, brand_color_accent=?, event_show_genders=?, event_show_rounds=? WHERE id=?',
                mode, slug, (brand_color_point || ''), (brand_color_accent || ''), genders, rounds, comp.id);
            res.json(await db.get('SELECT * FROM competition WHERE id=?', comp.id));
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── 공개: slug 로 행사 대회 + 브랜딩 조회 (인증 불필요) ──
    app.get('/api/event/:slug', async (req, res) => {
        try {
            const c = await db.get('SELECT * FROM competition WHERE event_slug=? AND organization_id=?', String(req.params.slug || '').toLowerCase(), orgId(req));
            if (!c) return res.status(404).json({ error: '행사를 찾을 수 없습니다.' });
            res.json({
                id: c.id, name: c.name, mode: c.mode,
                start_date: c.start_date, end_date: c.end_date, venue: c.venue,
                event_slug: c.event_slug,
                brand: {
                    logo: c.brand_logo_path || '', watermark: c.brand_watermark_path || '',
                    point: c.brand_color_point || '', accent: c.brand_color_accent || '',
                },
                // 노출 override: 'auto' 면 null(자동), 아니면 배열
                genders: (c.event_show_genders && c.event_show_genders !== 'auto') ? c.event_show_genders.split(',') : null,
                rounds: (c.event_show_rounds && c.event_show_rounds !== 'auto') ? c.event_show_rounds.split(',') : null,
            });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ------------------------------------------------------------
    // 대회 종료/재개 — 관리자 전용
    // 종료(status='completed') 시 글로벌 쓰기 가드(requireAdminAfterCompEnd)가
    // 운영자/녹화관 키의 모든 쓰기를 차단 → 뷰어모드로 전환됨.
    // ------------------------------------------------------------
    app.post('/api/admin/competitions/:id/close', async (req, res) => {
        const { admin_key } = req.body || {};
        if (!isAdminKey(admin_key)) return res.status(403).json({ error: '관리자 키가 필요합니다.' });
        const comp = await db.get('SELECT * FROM competition WHERE id=?', req.params.id);
        if (!comp) return res.status(404).json({ error: 'Not found' });
        if (comp.status === 'completed') {
            return res.json({ success: true, already_closed: true, status: 'completed' });
        }
        // 수동 종료 시 manual_status_lock 해제 — '재개 보호 플래그'는 "관리자가 현재 강제로 열어둔 상태"만 의미하도록
        await db.run("UPDATE competition SET status='completed', manual_status_lock=0 WHERE id=?", comp.id);
        try { opLog(`대회 종료: ${comp.name}`, 'admin', 'admin', comp.id); } catch(e) {}
        // 종료 시점의 DB 를 영구 스냅샷으로 남긴다 (일반 백업은 7일 뒤 지워진다). 실패해도 종료 처리는 막지 않는다.
        let snapshot = null;
        if (typeof performBackup === 'function') { try { const f = await performBackup(`final${comp.id}`); snapshot = f ? require('path').basename(f) : null; } catch (e) {} }
        broadcastSSE('competition_status', { competition_id: comp.id, status: 'completed' });
        res.json({ success: true, status: 'completed', snapshot, competition: await db.get('SELECT * FROM competition WHERE id=?', comp.id) });
    });

    app.post('/api/admin/competitions/:id/reopen', async (req, res) => {
        const { admin_key } = req.body || {};
        if (!isAdminKey(admin_key)) return res.status(403).json({ error: '관리자 키가 필요합니다.' });
        const comp = await db.get('SELECT * FROM competition WHERE id=?', req.params.id);
        if (!comp) return res.status(404).json({ error: 'Not found' });
        // 시작/종료일과 오늘(대회 시간대)을 비교해 'upcoming' 또는 'active' 로 자동 결정
        // (DB CHECK 제약: status IN ('upcoming','active','completed'))
        const today = TZ.todayIn(TZ.compTz(comp));
        let newStatus = 'active';
        if (comp.start_date && comp.start_date > today) newStatus = 'upcoming';
        // manual_status_lock=1: 종료일이 지난 대회도 날짜 기반 자동갱신으로 재잠금되지 않도록 수동 고정
        await db.run('UPDATE competition SET status=?, manual_status_lock=1 WHERE id=?', newStatus, comp.id);
        try { opLog(`대회 재개: ${comp.name} → ${newStatus}`, 'admin', 'admin', comp.id); } catch(e) {}
        broadcastSSE('competition_status', { competition_id: comp.id, status: newStatus });
        res.json({ success: true, status: newStatus, competition: await db.get('SELECT * FROM competition WHERE id=?', comp.id) });
    });

    app.delete('/api/competitions/:id', async (req, res) => {
        const { admin_key } = req.body;
        if (!isAdminOrManager(admin_key)) return res.status(403).json({ error: '관리자 키가 필요합니다.' });
        const comp = await db.get('SELECT * FROM competition WHERE id=?', req.params.id);
        if (!comp) return res.status(404).json({ error: 'Not found' });

        // 삭제 전 자동 백업 (트랜잭션 시작 전 — 실제 백업은 삭제 직전 DB를 복사해야 의미가 있음)
        try {
            const path = require('path');
            const fs = require('fs');
            const projectRoot = path.join(__dirname, '..', '..'); // lib/routes/competitions.js → 프로젝트 루트
            const backupDir = process.env.BACKUP_DIR ? path.resolve(process.env.BACKUP_DIR) : path.join(projectRoot, 'backups');   // server.js 의 BACKUP_DIR 과 같은 규칙
            if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
            const safeName = (comp.name || 'comp').replace(/[\/\\:*?"<>|]/g, '_');
            const backupName = `deleted_${safeName}_${new Date().toISOString().replace(/[:.]/g,'-')}.db`;
            const dbPath = process.env.SQLITE_PATH || path.join(projectRoot, 'db/competition.db');
            fs.copyFileSync(dbPath, path.join(backupDir, backupName));
            console.log(`[Backup] 삭제 전 백업 완료: ${backupName}`);
        } catch(e) { console.error('[Backup] 삭제 전 백업 실패:', e.message); }

        // 안전 헬퍼: 테이블/컬럼이 존재할 때만 DELETE 실행 (스키마 다변화 대비)
        // lib/db.js 메타 헬퍼 사용 — 양 백엔드 호환 (SQLite=sqlite_master/PRAGMA, PG=information_schema)
        const tableExists = (name) => db.tableExists(name);
        const hasColumn = (table, col) => db.columnExists(table, col);
        const safeRun = async (sql, ...args) => {
            try { return await db.run(sql, ...args); }
            catch(e){ console.warn('[delete-comp] skip:', sql.split('\n')[0].trim(), '|', e.message); return null; }
        };

        try {
            await db.transaction(async () => {
                const events = await db.all('SELECT id FROM event WHERE competition_id=?', comp.id);

                for (const evt of events) {
                    const heats = await db.all('SELECT id FROM heat WHERE event_id=?', evt.id);
                    for (const h of heats) {
                        safeRun('DELETE FROM result WHERE heat_id=?', h.id);
                        safeRun('DELETE FROM height_attempt WHERE heat_id=?', h.id);
                        safeRun('DELETE FROM heat_entry WHERE heat_id=?', h.id);
                    }
                    safeRun('DELETE FROM heat WHERE event_id=?', evt.id);
                    safeRun('DELETE FROM relay_member WHERE event_entry_id IN (SELECT id FROM event_entry WHERE event_id=?)', evt.id);
                    safeRun('DELETE FROM combined_score WHERE event_entry_id IN (SELECT id FROM event_entry WHERE event_id=?)', evt.id);
                    safeRun('DELETE FROM qualification_selection WHERE event_id=?', evt.id);
                    safeRun('DELETE FROM event_entry WHERE event_id=?', evt.id);
                    // event_id 직접 참조 테이블들 (신규 추가 포함)
                    if (tableExists('event_records')) safeRun('DELETE FROM event_records WHERE event_id=?', evt.id);
                    if (tableExists('event_link'))    safeRun('DELETE FROM event_link WHERE event_id_a=? OR event_id_b=?', evt.id, evt.id);
                    if (tableExists('joint_group_member') && hasColumn('joint_group_member','event_id'))
                        safeRun('DELETE FROM joint_group_member WHERE event_id=?', evt.id);
                }

                // pacing 트리: pacing_config(competition_id) → pacing_color(pacing_config_id) → pacing_segment(pacing_color_id)
                if (tableExists('pacing_config')) {
                    const cfgs = await db.all('SELECT id FROM pacing_config WHERE competition_id=?', comp.id);
                    for (const cfg of cfgs) {
                        if (tableExists('pacing_color')) {
                            const colors = await db.all('SELECT id FROM pacing_color WHERE pacing_config_id=?', cfg.id);
                            for (const c of colors) {
                                if (tableExists('pacing_segment')) safeRun('DELETE FROM pacing_segment WHERE pacing_color_id=?', c.id);
                            }
                            safeRun('DELETE FROM pacing_color WHERE pacing_config_id=?', cfg.id);
                        }
                    }
                    safeRun('DELETE FROM pacing_config WHERE competition_id=?', comp.id);
                }

                // competition_id 직접 참조 테이블 일괄 정리
                const compIdTables = [
                    'event', 'athlete', 'audit_log', 'operation_log',
                    'display_roster', 'timetable', 'doc_template',
                    'external_api_log', 'joint_group_member'
                ];
                for (const t of compIdTables) {
                    if (tableExists(t) && hasColumn(t, 'competition_id')) {
                        safeRun(`DELETE FROM ${t} WHERE competition_id=?`, comp.id);
                    }
                }

                // 마지막에 대회 본체 삭제
                safeRun('DELETE FROM competition WHERE id=?', comp.id);
            })();

            // ⭐ 대회 삭제 후 UNIQUE INDEX 재시도
            //    (이전에 중복 데이터로 인해 인덱스 생성이 실패했더라도, 삭제 후엔 성공할 수 있음)
            try {
                db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_event_top_level_div ON event(competition_id, name, gender, round_type, division) WHERE parent_event_id IS NULL`);
                console.log('[delete-comp] ux_event_top_level UNIQUE 인덱스 생성/확인 (대회 삭제 후 재시도)');
            } catch(e) {
                // 다른 대회에 여전히 중복이 있을 수 있음 — 경고만
                console.warn('[delete-comp] ux_event_top_level 재생성 실패:', e.message);
            }
            try {
                db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_athlete_per_competition ON athlete(competition_id, name, team, gender)`);
            } catch(e) {
                console.warn('[delete-comp] ux_athlete_per_competition 재생성 실패:', e.message);
            }

            return res.json({ success: true });
        } catch(e) {
            console.error('[delete-comp] 트랜잭션 실패:', e.message, e.stack);
            return res.status(500).json({ error: '대회 삭제 중 오류: ' + e.message });
        }
    });
};
