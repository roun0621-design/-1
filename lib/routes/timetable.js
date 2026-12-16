/**
 * Timetable (대회 일정/타임테이블) routes
 *
 * server.js 에서 추출됨 (2단계 모듈 분리 — 9차).
 * 외부 의존성: db, isAdminKey, isOperationKey, opLog, upload, XLSX
 *
 * 라우트 (12개):
 *   GET    /api/timetable/:compId                       대회 일정 조회 (정렬: time, sort_order)
 *   POST   /api/timetable/upload                        Excel 파일 업로드 → 일괄 등록
 *   DELETE /api/timetable/:compId                       대회 전체 일정 삭제
 *   DELETE /api/timetable/:compId/:day                  특정 일자 일정 삭제
 *   PUT    /api/timetable/:id/link                      timetable ↔ event 연결
 *   PUT    /api/timetable/:id/unlink                    연결 해제
 *   PUT    /api/timetable/entry/:id                     일정 항목 수정
 *   POST   /api/timetable/entry                         일정 항목 추가
 *   DELETE /api/timetable/entry/:id                     일정 항목 삭제
 *   POST   /api/timetable/:compId/rematch               자동 매칭 재실행
 *   GET    /api/timetable/:compId/today                 오늘자 일정 (KST)
 *   GET    /api/timetable/:compId/event-schedule        종목별 스케줄
 */
const TZ = require('../tz');   // 대회 시간대 — '오늘'·날짜 계산 (2026-09-30)
module.exports = function mountTimetableRoutes(app, deps) {
    const { db, isAdminKey, isOperationKey, opLog, upload, XLSX, excelTimeToHHMM, cleanTimetableEventName } = deps;
    if (typeof excelTimeToHHMM !== 'function' || typeof cleanTimetableEventName !== 'function') {
        throw new Error('[timetable.js] mount requires { excelTimeToHHMM, cleanTimetableEventName } — Excel 업로드 파싱 헬퍼 누락');
    }
    if (!app || !db || !isAdminKey || !isOperationKey || !opLog || !upload || !XLSX) {
        throw new Error('[timetable.js] mount requires { db, isAdminKey, isOperationKey, opLog, upload, XLSX }');
    }

app.get('/api/timetable/:compId', async (req, res) => {
    // FIX: time 우선 정렬 (HH:MM 문자열 정렬은 24시간 형식에서 안전), 같은 시간이면 sort_order
    const rows = await db.all('SELECT * FROM timetable WHERE competition_id=? ORDER BY day, time, section, sort_order', req.params.compId);
    // Include competition start_date for auto-day detection
    const comp = await db.get('SELECT start_date, sync_source FROM competition WHERE id=?', req.params.compId);
    // 국제대회: 관심 국가(KOR) 선수가 출전하는 종목의 행에 표시 (같은 종목의 다른 라운드도 함께)
    let spotEvents = null, spotlight = null;
    try {
        const src = comp && comp.sync_source ? JSON.parse(comp.sync_source) : null;
        if (src && src.spotlight) {
            spotlight = src.spotlight;
            const ev = await db.all(`SELECT DISTINCT e.id, e.external_key FROM event e JOIN event_entry ee ON ee.event_id=e.id JOIN athlete a ON a.id=ee.athlete_id WHERE e.competition_id=? AND a.team=?`, req.params.compId, spotlight);
            const bases = new Set(ev.map(x => String(x.external_key || '').split('#')[0]).filter(Boolean));
            const all = await db.all('SELECT id, external_key FROM event WHERE competition_id=?', req.params.compId);
            spotEvents = new Set([...ev.map(x => Number(x.id)), ...all.filter(x => x.external_key && bases.has(String(x.external_key).split('#')[0])).map(x => Number(x.id))]);
        }
    } catch (e) {}
    // 행별 출전 인원·레인 배정 인원 — 경기 전 행에 '엔트리'/'명단' 표시용 (한 번에 집계)
    const entryCount = new Map(), laneCount = new Map();
    try {
        for (const x of await db.all('SELECT ee.event_id, COUNT(*) AS c FROM event_entry ee JOIN event e ON e.id=ee.event_id WHERE e.competition_id=? GROUP BY ee.event_id', req.params.compId)) entryCount.set(Number(x.event_id), Number(x.c));
        for (const x of await db.all('SELECT h.event_id, COUNT(he.id) AS c FROM heat h JOIN heat_entry he ON he.heat_id=h.id JOIN event e ON e.id=h.event_id WHERE e.competition_id=? GROUP BY h.event_id', req.params.compId)) laneCount.set(Number(x.event_id), Number(x.c));
    } catch (e) {}
    // 연결된 종목의 result_url · round_status — 행마다 한 번씩 묻던 것을 한 번에 (대시보드를 열 때마다 부르는 길, 종목 230개면 질의 230번이었다)
    const evtInfo = new Map();
    for (const x of await db.all('SELECT id, result_url, round_status FROM event WHERE id IN (SELECT event_id FROM timetable WHERE competition_id=? AND event_id IS NOT NULL)', req.params.compId)) evtInfo.set(Number(x.id), x);
    // Group by day
    const days = {};
    for (const r of rows) {
        if (!days[r.day]) days[r.day] = { track: [], field: [] };
        const s = r.section === 'field' ? 'field' : 'track';
        // Include result_url + round_status from linked event (if any)
        let result_url = null;
        let round_status = null;
        if (r.event_id) {
            const evt = evtInfo.get(Number(r.event_id));
            if (evt) {
                result_url = evt.result_url || null;
                round_status = evt.round_status || null;
            }
        }
        if (r.section === 'ceremony') continue;     // 시상식은 시간표에 싣지 않는다 (국제대회 동기화가 넣던 것)
        days[r.day][s].push({ spotlight: spotEvents && r.event_id && spotEvents.has(Number(r.event_id)) ? spotlight : null, entry_count: r.event_id ? (entryCount.get(Number(r.event_id)) || 0) : 0, lane_count: r.event_id ? (laneCount.get(Number(r.event_id)) || 0) : 0, id: r.id, time: r.time, event_name: r.event_name, category: r.category, round: r.round, note: r.note, event_id: r.event_id, callroom_time: r.callroom_time, scheduled_date: r.scheduled_date, result_url, round_status });
    }
    res.json({ competition_id: parseInt(req.params.compId), days, start_date: comp ? comp.start_date : null });
});

// Upload timetable Excel
app.post('/api/timetable/upload', upload.single('file'), async (req, res) => {
    try {
        const { competition_id, admin_key } = req.body;
        if (!competition_id) return res.status(400).json({ error: 'competition_id required' });
        if (!isOperationKey(admin_key) && !isAdminKey(admin_key)) return res.status(403).json({ error: '권한 없음' });
        if (!req.file) return res.status(400).json({ error: '파일이 없습니다.' });

        const wb = XLSX.readFile(req.file.path);
        let allEntries = [];

        // 대회 시작일을 미리 조회 (날짜 컬럼이 있을 때 day 계산용)
        const _compStartRow = await db.get('SELECT start_date FROM competition WHERE id=?', parseInt(competition_id));
        const _startDateMs = (_compStartRow && _compStartRow.start_date)
            ? new Date(_compStartRow.start_date + 'T00:00:00').getTime() : null;

        // 한국어 날짜 문자열 → YYYY-MM-DD 파싱 (예: "2026. 4. 30(목)" → "2026-04-30")
        function parseKoreanDate(s) {
            if (!s) return null;
            if (s instanceof Date) {
                const y = s.getFullYear(), mo = s.getMonth()+1, dd = s.getDate();
                return `${y}-${String(mo).padStart(2,'0')}-${String(dd).padStart(2,'0')}`;
            }
            const str = s.toString().trim();
            // 숫자(엑셀 시리얼) 처리
            if (/^\d+(\.\d+)?$/.test(str)) {
                const n = parseFloat(str);
                if (n > 25000 && n < 80000) {
                    const d = new Date(Date.UTC(1899, 11, 30) + n * 86400000);
                    const y = d.getUTCFullYear(), mo = d.getUTCMonth()+1, dd = d.getUTCDate();
                    return `${y}-${String(mo).padStart(2,'0')}-${String(dd).padStart(2,'0')}`;
                }
            }
            // "2026. 4. 30(목)" / "2026-04-30" / "2026/4/30" 모두 매칭
            const m = str.match(/(\d{4})[.\-\/]\s*(\d{1,2})[.\-\/]\s*(\d{1,2})/);
            if (m) return `${m[1]}-${String(m[2]).padStart(2,'0')}-${String(m[3]).padStart(2,'0')}`;
            return null;
        }

        // Process each sheet as a day
        wb.SheetNames.forEach((sheetName, idx) => {
            const ws = wb.Sheets[sheetName];
            const data = XLSX.utils.sheet_to_json(ws, { defval: '' });
            // Determine day number from sheet name or index (fallback)
            let sheetDayNum = idx + 1;
            const dayMatch = sheetName.match(/(\d+)/);
            if (dayMatch) sheetDayNum = parseInt(dayMatch[1]);

            data.forEach((row, rowIdx) => {
                // Expected columns: 날짜(date), 구분(section), 시간(time), 종목(event), 부별/종별(category), 라운드(round), 비고(note)
                const section = (row['구분'] || row['section'] || row['Section'] || '').toString().trim().toLowerCase();
                const rawTime = row['시간'] !== undefined ? row['시간'] : (row['time'] !== undefined ? row['time'] : row['Time']);
                // FIX: Excel 시간 셀이 분수(0.4166…)로 들어오는 경우 HH:MM 으로 변환
                const time = excelTimeToHHMM(rawTime);
                const eventName = cleanTimetableEventName(row['종목'] || row['event'] || row['Event'] || row['event_name'] || '');
                const category = (row['부별'] || row['종별'] || row['category'] || row['Category'] || '').toString().replace(/[\u00A0\s]+/g, ' ').trim();
                const round = (row['라운드'] || row['round'] || row['Round'] || '').toString().replace(/[\u00A0\s]+/g, ' ').trim();
                const note = (row['비고'] || row['note'] || row['Note'] || '').toString().replace(/[\u00A0\s]+/g, ' ').trim();

                if (!time || !eventName) return; // skip empty rows

                // FIX: 날짜 컬럼이 있으면 day 번호를 행별로 산출 (한 시트에 여러 날짜가 섞인 케이스 지원)
                let dayNum = sheetDayNum;
                let scheduledDate = null;
                const rawDate = row['날짜'] || row['date'] || row['Date'] || row['일자'];
                if (rawDate !== undefined && rawDate !== '') {
                    const ymd = parseKoreanDate(rawDate);
                    if (ymd) {
                        scheduledDate = ymd;
                        if (_startDateMs !== null) {
                            const rowMs = new Date(ymd + 'T00:00:00').getTime();
                            const diff = Math.round((rowMs - _startDateMs) / 86400000) + 1;
                            if (diff >= 1 && diff <= 30) dayNum = diff;
                        }
                    }
                }

                const sec = (section.includes('필드') || section.includes('field')) ? 'field' : 'track';
                allEntries.push({
                    competition_id: parseInt(competition_id),
                    day: dayNum,
                    section: sec,
                    time: time,
                    event_name: eventName,
                    category: category,
                    round: round,
                    note: note,
                    sort_order: rowIdx,
                    scheduled_date: scheduledDate || undefined
                });
            });
        });

        // ─── 완전 동일 행(day·section·시간·종목·종별·라운드) 중복 제거 ───
        //   DB UNIQUE(competition_id,day,section,time,event_name,category,round) 위반으로
        //   업로드 전체가 실패하던 문제 방지. 중복은 첫 행만 남기고 제거(개수 안내).
        //   ※ 종별(부)이 다르면(예: 여자일반부 vs 여자고등부) 같은 시간이어도 중복 아님 — 정상 허용.
        let dupDropped = 0;
        {
            const _seen = new Set();
            allEntries = allEntries.filter(e => {
                const k = `${e.day}|${e.section}|${e.time}|${e.event_name}|${e.category}|${e.round}`;
                if (_seen.has(k)) { dupDropped++; return false; }
                _seen.add(k);
                return true;
            });
        }

        if (allEntries.length === 0) {
            // Clean up temp file
            try { fs.unlinkSync(req.file.path); } catch(e) {}
            return res.status(400).json({ error: '시간표 데이터가 없습니다. 엑셀 형식을 확인하세요.' });
        }

        // Determine which days are in the uploaded file
        const uploadedDays = [...new Set(allEntries.map(e => e.day))].sort((a, b) => a - b);

        // ─── OPTION C: PRESERVE PAST + DIFF MERGE FOR FUTURE/TODAY ───
        const overwriteMode = req.body.overwrite_mode || 'smart'; // 'smart' (default) | 'force'

        // Compute scheduled_date for each entry (based on competition start_date) — 날짜 계산은 서버 시간대와 무관하게(TZ.shiftYmd)
        const compRow = await db.get('SELECT start_date, timezone FROM competition WHERE id=?', parseInt(competition_id));
        const todayStr = TZ.todayIn(TZ.compTz(compRow));   // 대회 시간대 기준 '오늘'
        if (compRow && compRow.start_date) {
            allEntries.forEach(e => { e.scheduled_date = TZ.shiftYmd(compRow.start_date, e.day - 1); });
        }

        // Filter out past-day entries unless force mode
        let filteredEntries = allEntries;
        let skippedPastDays = [];
        if (overwriteMode !== 'force') {
            const pastDaysSet = new Set();
            filteredEntries = allEntries.filter(e => {
                if (e.scheduled_date && e.scheduled_date < todayStr) {
                    pastDaysSet.add(e.day);
                    return false;
                }
                return true;
            });
            skippedPastDays = [...pastDaysSet].sort((a, b) => a - b);
        }
        const effectiveDays = [...new Set(filteredEntries.map(e => e.day))].sort((a, b) => a - b);

        let mergeStats = { addedCount: 0, updatedCount: 0, deletedCount: 0, preservedCount: 0 };

        if (overwriteMode === 'force') {
            // LEGACY: full delete for uploaded days
            await db.transaction(async () => {
                for (const d of uploadedDays) {
                    await db.run('DELETE FROM timetable WHERE competition_id=? AND day=?', parseInt(competition_id), d);
                }
                for (const e of allEntries) {
                    await db.run('INSERT INTO timetable (competition_id, day, section, time, event_name, category, round, note, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                        e.competition_id, e.day, e.section, e.time, e.event_name, e.category, e.round, e.note, e.sort_order);
                }
            })();
            mergeStats.addedCount = allEntries.length;
        } else {
            // SMART MERGE: 행 단위 diff (과거 일차 보존)
            const INSERT_SQL = 'INSERT INTO timetable (competition_id, day, section, time, event_name, category, round, note, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)';
            const UPDATE_SQL = 'UPDATE timetable SET section=?, note=?, sort_order=? WHERE id=?';
            const DELETE_ONE_SQL = 'DELETE FROM timetable WHERE id=?';

            // 수동 매칭 보호: event_name+round+category 가 같으면 (time/sort 만 바뀐 경우)
            //                event_id 를 새 행에 이전시킴. 새로 INSERT 된 행도 LAST_INSERT_ROWID 로 회수.
            const _ttNorm = s => (s || '').replace(/[,\s]+/g, '').toLowerCase().replace(/×/g, 'x').replace(/X/g, 'x');
            const buildSoftKey = (r) => `${_ttNorm(r.event_name)}|${_ttNorm(r.category)}|${_ttNorm(r.round)}`;

            const INSERT_RETURN_SQL = INSERT_SQL;  // last insert rowid 회수용 alias

            const tx = db.transaction(async () => {
                for (const day of effectiveDays) {
                    const existingRows = await db.all('SELECT * FROM timetable WHERE competition_id=? AND day=?', parseInt(competition_id), day);

                    // Safety: skip if past day
                    const sampleRow = existingRows[0];
                    if (sampleRow && sampleRow.scheduled_date && sampleRow.scheduled_date < todayStr) {
                        mergeStats.preservedCount += existingRows.length;
                        continue;
                    }

                    const buildKey = (r) => `${r.time||''}|${(r.event_name||'').trim()}|${(r.category||'').trim()}|${(r.round||'').trim()}`;
                    const existingByKey = new Map();
                    const existingBySoftKey = new Map();  // 약한 매칭: event_name+round+category 동일 → event_id 이전 후보
                    existingRows.forEach(r => {
                        const k = buildKey(r);
                        if (!existingByKey.has(k)) existingByKey.set(k, []);
                        existingByKey.get(k).push(r);
                        const sk = buildSoftKey(r);
                        if (!existingBySoftKey.has(sk)) existingBySoftKey.set(sk, []);
                        existingBySoftKey.get(sk).push(r);
                    });

                    const newEntries = filteredEntries.filter(e => e.day === day);
                    const matchedIds = new Set();
                    // event_id 가 이미 회수된 기존 행은 두 번 이전되지 않도록 추적
                    const consumedEventIds = new Set();
                    // 새로 INSERT 된 행에 event_id 를 옮겨붙이기 위해 등록
                    const pendingEventIdInherit = [];  // { newRowId, eventId, eventIdsJson }

                    for (const e of newEntries) {
                        const k = buildKey(e);
                        const candidates = existingByKey.get(k);
                        if (candidates && candidates.length > 0) {
                            const target = candidates.shift();
                            matchedIds.add(target.id);
                            // 강한 매칭 → 단순 UPDATE (event_id 그대로 유지됨)
                            await db.run(UPDATE_SQL, e.section, e.note || target.note, e.sort_order, target.id);
                            mergeStats.updatedCount++;
                            if (target.event_id) consumedEventIds.add(target.event_id);
                        } else {
                            // 강한 매칭 실패 — INSERT 하지만, 약한 매칭으로 event_id 회수 시도
                            const ins = await db.run(INSERT_RETURN_SQL, e.competition_id, e.day, e.section, e.time, e.event_name, e.category, e.round, e.note, e.sort_order);
                            mergeStats.addedCount++;
                            const sk = buildSoftKey(e);
                            const softCands = existingBySoftKey.get(sk);
                            if (softCands && softCands.length > 0) {
                                // 가장 가까운 기존 행 (event_id 가 있고 아직 회수 안 된 것) 선택
                                const inheritFrom = softCands.find(r => r.event_id && !consumedEventIds.has(r.event_id));
                                if (inheritFrom) {
                                    pendingEventIdInherit.push({
                                        newRowId: ins.lastInsertRowid,
                                        eventId: inheritFrom.event_id,
                                        eventIdsJson: inheritFrom.event_ids || null,
                                    });
                                    consumedEventIds.add(inheritFrom.event_id);
                                }
                            }
                        }
                    }

                    // 새 행에 event_id 이전 적용 (수동 매칭 보호)
                    for (const inh of pendingEventIdInherit) {
                        await db.run('UPDATE timetable SET event_id=?, event_ids=? WHERE id=?', inh.eventId, inh.eventIdsJson, inh.newRowId);
                        mergeStats.preservedLinks = (mergeStats.preservedLinks || 0) + 1;
                    }

                    for (const r of existingRows) {
                        if (!matchedIds.has(r.id)) {
                            await db.run(DELETE_ONE_SQL, r.id);
                            mergeStats.deletedCount++;
                        }
                    }
                }

                if (skippedPastDays.length > 0) {
                    const cnt = await db.get(`SELECT COUNT(*) AS c FROM timetable WHERE competition_id=? AND day IN (${skippedPastDays.map(()=>'?').join(',')})`, parseInt(competition_id), ...skippedPastDays);
                    mergeStats.preservedCount += (cnt && cnt.c) || 0;
                }
            });
            await tx();
        }

        // Auto-link timetable entries to events
        try {
            await autoLinkTimetable(parseInt(competition_id));
        } catch(linkErr) {
            console.warn('Timetable auto-link warning:', linkErr.message);
        }

        // Auto-compute callroom_time (WA standard: 30 min before event time for track, 45 min for field)
        try {
            const needCR = await db.all('SELECT id, time, section FROM timetable WHERE competition_id=? AND callroom_time IS NULL', parseInt(competition_id));
            for (const tt of needCR) {
                const m = (tt.time || '').match(/^(\d{1,2}):(\d{2})/);
                if (!m) continue;
                let h = parseInt(m[1]), min = parseInt(m[2]);
                const offset = (tt.section === 'field') ? 45 : 30; // WA standard offsets
                min -= offset;
                while (min < 0) { min += 60; h -= 1; }
                if (h < 0) continue; // invalid
                const crTime = String(h).padStart(2, '0') + ':' + String(min).padStart(2, '0');
                await db.run('UPDATE timetable SET callroom_time=? WHERE id=? AND callroom_time IS NULL', crTime, tt.id);
            }
        } catch(crErr) {
            console.warn('Callroom time auto-compute warning:', crErr.message);
        }

        // Compute scheduled_date for any rows still missing it
        try {
            const comp = await db.get('SELECT start_date FROM competition WHERE id=?', parseInt(competition_id));
            if (comp && comp.start_date) {
                for (const d of effectiveDays) {
                    const dateStr = TZ.shiftYmd(comp.start_date, d - 1);
                    await db.run('UPDATE timetable SET scheduled_date=? WHERE competition_id=? AND day=? AND scheduled_date IS NULL', dateStr, parseInt(competition_id), d);
                }
            }
        } catch(dateErr) {
            console.warn('Timetable date computation warning:', dateErr.message);
        }

        // Clean up temp file
        try { fs.unlinkSync(req.file.path); } catch(e) {}

        // Build human-readable message
        let msg;
        if (overwriteMode === 'force') {
            msg = `[강제덮어쓰기] ${effectiveDays.map(d=>d+'일차').join(', ')} 시간표 ${allEntries.length}건 등록됨`;
        } else {
            const parts = [];
            if (mergeStats.addedCount) parts.push(`추가 ${mergeStats.addedCount}`);
            if (mergeStats.updatedCount) parts.push(`수정 ${mergeStats.updatedCount}`);
            if (mergeStats.deletedCount) parts.push(`삭제 ${mergeStats.deletedCount}`);
            if (skippedPastDays.length > 0) parts.push(`과거 ${skippedPastDays.map(d=>d+'일차').join('·')} 보존`);
            msg = `[스마트머지] ${parts.join(' · ') || '변경 없음'}`;
        }
        // (2026-09) 파일의 모든 일차가 '지난 날'이라 아무것도 반영되지 않은 경우 — 예전엔 성공 메시지("보존")만 떠서
        //   올린 사람이 반영된 줄 알았다. 대회가 끝난 뒤 정정본을 올릴 때마다 생기는 상황 → 분명히 알리고 강제 모드를 안내한다.
        const nothingApplied = overwriteMode !== 'force' && skippedPastDays.length > 0
            && !mergeStats.addedCount && !mergeStats.updatedCount && !mergeStats.deletedCount && effectiveDays.length === 0;
        if (nothingApplied) msg = `반영된 내용이 없습니다 — 파일의 ${skippedPastDays.map(d=>d+'일차').join('·')}는 이미 지난 날짜라 보호되었습니다. 지난 일차를 고치려면 '강제 덮어쓰기'로 다시 올리세요.`;
        if (dupDropped) msg += ` · 중복 ${dupDropped}행 자동제외`;

        opLog(`시간표 업로드 (대회ID=${competition_id}, ${msg})`, 'admin', 'admin');
        res.json({
            success: true,
            count: filteredEntries.length,
            days: effectiveDays,
            skippedPastDays,
            mode: overwriteMode,
            nothing_applied: nothingApplied,
            needs_force: nothingApplied,
            dup_dropped: dupDropped,
            ...mergeStats,
            message: msg
        });
    } catch(e) {
        console.error('Timetable upload error:', e);
        try { if (req.file) fs.unlinkSync(req.file.path); } catch(ex) {}
        res.status(500).json({ error: '시간표 업로드 실패: ' + e.message });
    }
});

// Delete timetable for a competition (all days)
app.delete('/api/timetable/:compId', async (req, res) => {
    const { admin_key } = req.body || {};
    if (!isOperationKey(admin_key) && !isAdminKey(admin_key)) return res.status(403).json({ error: '권한 없음' });
    await db.run('DELETE FROM timetable WHERE competition_id=?', req.params.compId);
    opLog(`시간표 전체 삭제 (대회ID=${req.params.compId})`, 'admin', 'admin');
    res.json({ success: true });
});

// Delete timetable for a specific day
app.delete('/api/timetable/:compId/:day', async (req, res) => {
    const { admin_key } = req.body || {};
    if (!isOperationKey(admin_key) && !isAdminKey(admin_key)) return res.status(403).json({ error: '권한 없음' });
    const { compId, day } = req.params;
    await db.run('DELETE FROM timetable WHERE competition_id=? AND day=?', compId, parseInt(day));
    opLog(`시간표 ${day}일차 삭제 (대회ID=${compId})`, 'admin', 'admin');
    res.json({ success: true });
});

// Manual link: connect timetable entry to event
app.put('/api/timetable/:id/link', async (req, res) => {
    const { admin_key, event_id } = req.body || {};
    if (!isOperationKey(admin_key) && !isAdminKey(admin_key)) return res.status(403).json({ error: '권한 없음' });
    if (!event_id) return res.status(400).json({ error: 'event_id required' });
    const tt = await db.get('SELECT * FROM timetable WHERE id=?', req.params.id);
    if (!tt) return res.status(404).json({ error: '시간표 항목 없음' });
    // Prevent duplicate: check if this event_id is already linked to another timetable entry in the same competition
    const existing = await db.get('SELECT id FROM timetable WHERE competition_id=? AND event_id=? AND id!=?', tt.competition_id, event_id, req.params.id);
    if (existing) return res.status(400).json({ error: '이 종목은 이미 다른 시간표 항목에 연결되어 있습니다.' });
    await db.run('UPDATE timetable SET event_id=? WHERE id=?', event_id, req.params.id);
    // Auto-compute callroom_time if not set
    if (!tt.callroom_time && tt.time) {
        const m = tt.time.match(/^(\d{1,2}):(\d{2})/);
        if (m) {
            let h = parseInt(m[1]), min = parseInt(m[2]);
            const offset = (tt.section === 'field') ? 45 : 30;
            min -= offset;
            while (min < 0) { min += 60; h -= 1; }
            if (h >= 0) {
                const crTime = String(h).padStart(2, '0') + ':' + String(min).padStart(2, '0');
                await db.run('UPDATE timetable SET callroom_time=? WHERE id=?', crTime, req.params.id);
            }
        }
    }
    res.json({ success: true });
});

// Manual unlink: disconnect timetable entry from event
app.put('/api/timetable/:id/unlink', async (req, res) => {
    const { admin_key } = req.body || {};
    if (!isOperationKey(admin_key) && !isAdminKey(admin_key)) return res.status(403).json({ error: '권한 없음' });
    await db.run('UPDATE timetable SET event_id=NULL WHERE id=?', req.params.id);
    res.json({ success: true });
});

// Edit single timetable entry (inline edit from display-manage)
// Allows editing: time, event_name, category(jongbyul), round, note, callroom_time, section, day, scheduled_date
app.put('/api/timetable/entry/:id', async (req, res) => {
    try {
        const { admin_key, time, event_name, category, round, note, callroom_time, section, day, scheduled_date, event_id } = req.body || {};
        if (!isOperationKey(admin_key) && !isAdminKey(admin_key)) return res.status(403).json({ error: '권한 없음' });
        const tt = await db.get('SELECT * FROM timetable WHERE id=?', req.params.id);
        if (!tt) return res.status(404).json({ error: '시간표 항목 없음' });

        const fields = [];
        const values = [];
        const setIf = (col, val) => { if (val !== undefined) { fields.push(`${col}=?`); values.push(val); } };
        setIf('time', time);
        setIf('event_name', event_name);
        setIf('category', category);
        setIf('round', round);
        setIf('note', note);
        setIf('callroom_time', callroom_time);
        setIf('section', section);
        setIf('day', day !== undefined ? parseInt(day) : undefined);
        setIf('scheduled_date', scheduled_date);
        if (event_id !== undefined) {
            // event_id can be null to unlink
            fields.push('event_id=?');
            values.push(event_id || null);
        }
        if (fields.length === 0) return res.status(400).json({ error: '수정할 필드가 없습니다.' });

        values.push(req.params.id);
        await db.run(`UPDATE timetable SET ${fields.join(', ')} WHERE id=?`, ...values);

        // If time changed and callroom_time wasn't explicitly provided, recompute it
        if (time !== undefined && callroom_time === undefined) {
            const updated = await db.get('SELECT * FROM timetable WHERE id=?', req.params.id);
            const m = (updated.time || '').match(/^(\d{1,2}):(\d{2})/);
            if (m) {
                let h = parseInt(m[1]), min = parseInt(m[2]);
                const offset = (updated.section === 'field') ? 45 : 30;
                min -= offset;
                while (min < 0) { min += 60; h -= 1; }
                if (h >= 0) {
                    const crTime = String(h).padStart(2, '0') + ':' + String(min).padStart(2, '0');
                    await db.run('UPDATE timetable SET callroom_time=? WHERE id=?', crTime, req.params.id);
                }
            }
        }

        opLog(`시간표 항목 수정 (ID=${req.params.id}, 대회ID=${tt.competition_id})`, 'admin', 'admin', tt.competition_id);
        res.json({ success: true });
    } catch(e) {
        console.error('Timetable entry edit error:', e);
        res.status(500).json({ error: '수정 실패: ' + e.message });
    }
});

// Add new timetable entry (single row)
app.post('/api/timetable/entry', async (req, res) => {
    try {
        const { admin_key, competition_id, day, section, time, event_name, category, round, note, callroom_time, scheduled_date } = req.body || {};
        if (!isOperationKey(admin_key) && !isAdminKey(admin_key)) return res.status(403).json({ error: '권한 없음' });
        if (!competition_id) return res.status(400).json({ error: 'competition_id required' });
        if (!day || !time || !event_name) return res.status(400).json({ error: 'day, time, event_name 필수' });

        // Compute scheduled_date if not provided
        let schedDate = scheduled_date || null;
        if (!schedDate) {
            const comp = await db.get('SELECT start_date FROM competition WHERE id=?', parseInt(competition_id));
            if (comp && comp.start_date) {
                const d = new Date(comp.start_date + 'T00:00:00');
                d.setDate(d.getDate() + parseInt(day) - 1);
                schedDate = d.toISOString().split('T')[0];
            }
        }

        // Compute callroom_time if not provided
        let cr = callroom_time || null;
        if (!cr && time) {
            const m = time.match(/^(\d{1,2}):(\d{2})/);
            if (m) {
                let h = parseInt(m[1]), min = parseInt(m[2]);
                const offset = (section === 'field') ? 45 : 30;
                min -= offset;
                while (min < 0) { min += 60; h -= 1; }
                if (h >= 0) cr = String(h).padStart(2, '0') + ':' + String(min).padStart(2, '0');
            }
        }

        // Get next sort_order for the day
        const maxSort = await db.get('SELECT MAX(sort_order) AS m FROM timetable WHERE competition_id=? AND day=?', parseInt(competition_id), parseInt(day));
        const sortOrder = (maxSort && maxSort.m !== null ? maxSort.m : -1) + 1;

        const result = await db.run(`INSERT INTO timetable
            (competition_id, day, section, time, event_name, category, round, note, sort_order, callroom_time, scheduled_date)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, parseInt(competition_id), parseInt(day), section || 'track', time, event_name, category || '', round || '', note || '', sortOrder, cr, schedDate);
        opLog(`시간표 항목 추가 (대회ID=${competition_id}, ${day}일차, ${event_name})`, 'admin', 'admin', parseInt(competition_id));
        res.json({ success: true, id: result.lastInsertRowid });
    } catch(e) {
        console.error('Timetable entry add error:', e);
        res.status(500).json({ error: '추가 실패: ' + e.message });
    }
});

// Delete single timetable entry
app.delete('/api/timetable/entry/:id', async (req, res) => {
    try {
        const adminKey = req.body?.admin_key || req.query?.admin_key || req.headers['x-admin-key'];
        if (!isOperationKey(adminKey) && !isAdminKey(adminKey)) return res.status(403).json({ error: '권한 없음' });
        const tt = await db.get('SELECT * FROM timetable WHERE id=?', req.params.id);
        if (!tt) return res.status(404).json({ error: '시간표 항목 없음' });
        await db.run('DELETE FROM timetable WHERE id=?', req.params.id);
        opLog(`시간표 항목 삭제 (ID=${req.params.id}, 대회ID=${tt.competition_id}, ${tt.event_name})`, 'admin', 'admin', tt.competition_id);
        res.json({ success: true });
    } catch(e) {
        console.error('Timetable entry delete error:', e);
        res.status(500).json({ error: '삭제 실패: ' + e.message });
    }
});

const EM = require('../eventMatch');
// ---- Shared timetable auto-link function ----
// options.force = true 면 이미 event_id 가 채워진 행도 다시 매칭 시도 (라운드 생성 직후 등)
async function autoLinkTimetable(compId, options = {}) {
    const force = options.force === true;
    const compEvents = await db.all('SELECT id, name, gender, category, round_type FROM event WHERE competition_id=? AND parent_event_id IS NULL', compId);
    // 중복 종목 처리: 같은 (normalized_name, gender, round_type) 그룹에서 데이터 많은 종목을 우선 선택할 수 있도록 enrich
    // (heat/entry/result 수 합산 → 점수)
    const evScoreMap = new Map();
    for (const e of compEvents) {
        const hc = (await db.get('SELECT COUNT(*) AS c FROM heat WHERE event_id=?', e.id))?.c || 0;
        const ec = (await db.get('SELECT COUNT(*) AS c FROM event_entry WHERE event_id=?', e.id))?.c || 0;
        const rc = (await db.get('SELECT COUNT(*) AS c FROM result r JOIN heat h ON h.id=r.heat_id WHERE h.event_id=?', e.id))?.c || 0;
        evScoreMap.set(e.id, hc * 1 + ec * 10 + rc * 100);  // 기록 > 엔트리 > 조 가중치
    }

    // force=true 면 모든 행, 아니면 NULL 행만
    const ttRows = force
        ? await db.all('SELECT id, event_name, category, round, event_id FROM timetable WHERE competition_id=?', compId)
        : await db.all('SELECT id, event_name, category, round, event_id FROM timetable WHERE competition_id=? AND event_id IS NULL', compId);

    // Determine competition federation and division_type (for A6 filtering)
    const comp = await db.get('SELECT federation, division_type FROM competition WHERE id=?', compId);
    const federation = (comp && comp.federation) || '';
    const divisionType = (comp && comp.division_type) || '';

    // 이름 정규화·종별 해석은 공통 규칙 (lib/eventMatch.js)
    const { parseCategory, combinedParentName, findEvents, pickByGender } = EM;

    // A6: Check if timetable category is applicable to this competition's federation/division
    // KTFL (실업) or division_type=pro → skip "대학" only items
    // KUAF (대학) or division_type=univ → skip "실업" only items
    function isDivisionMatch(parsedCat) {
        if (parsedCat.divisions.length === 0) return true; // No division specified → always match
        
        // Map federation OR division_type to allowed divisions
        const fedLower = federation.toLowerCase();
        let myDiv = null;
        if (fedLower.includes('ktfl') || fedLower.includes('실업') || divisionType === 'pro') myDiv = '실업';
        else if (fedLower.includes('kuaf') || fedLower.includes('대학') || divisionType === 'univ') myDiv = '대학';
        else if (divisionType === 'high') myDiv = '고등';
        else if (divisionType === 'middle') myDiv = '중등';
        else if (divisionType === 'general') myDiv = '일반';
        
        if (!myDiv) return true; // Unknown federation/division → allow all
        
        // If the timetable row ONLY has the OTHER division, skip it
        // e.g., KTFL competition + "대학(남)" only → skip
        // e.g., KTFL competition + "대학/실업(남)" → allow (includes 실업)
        return parsedCat.divisions.includes(myDiv);
    }

    // Parse round from timetable: handle "결승", "4-1+4", "10종(3)", "결승2조", "결승(A,B)" etc.
    function parseRound(roundStr, eventName) {
        const r = (roundStr || '').trim();
        // Combined event sub-events: "10종(N)", "7종(N)", "5종(N)" → 부모 종목
        const parent = combinedParentName(r);
        if (parent) return { round: 'final', isCombinedSub: true, parentName: parent };
        // Preliminary patterns: "N-N+N" format
        if (/^\d+-\d+\+\d+$/.test(r)) return { round: 'preliminary' };
        // Final variants: "결승", "결승2조", "결승(A,B)"
        if (r.startsWith('결승') || r === 'final') return { round: 'final' };
        if (r === '예선' || r === 'preliminary') return { round: 'preliminary' };
        if (r === '준결승' || r === '준결' || r === 'semifinal') return { round: 'semifinal' };
        // Default: final
        return { round: 'final' };
    }

    let linked = 0;
    for (const tt of ttRows) {
        const parsed = parseRound(tt.round, tt.event_name);
        const ttRound = parsed.round;
        const catInfo = parseCategory(tt.category);

        // A6: Skip if division doesn't match this competition's federation
        if (!isDivisionMatch(catInfo)) continue;

        // For combined sub-events (10종/7종/5종), match to the combined event
        const targetName = parsed.isCombinedSub ? parsed.parentName : tt.event_name;

        // A7: 이름·라운드·성별이 맞는 종목 전부 (남녀 동시출발 행은 두 종목) — 공통 규칙
        const { matches } = findEvents(compEvents, { name: targetName, genders: catInfo.genders, round: ttRound });

        if (matches.length > 0) {
            // 중복 종목 robustness: 성별마다 데이터 가장 많은 종목을 대표로 (기록 > 엔트리 > 조)
            const representatives = pickByGender(matches, e => evScoreMap.get(e.id) || 0);
            const primaryId = representatives[0].id;
            const allIds = representatives.map(m => m.id);
            const eventIdsJson = allIds.length > 1 ? JSON.stringify(allIds) : null;
            await db.run('UPDATE timetable SET event_id=?, event_ids=? WHERE id=?', primaryId, eventIdsJson, tt.id);
            linked++;
        } else if (force && tt.event_id !== null) {
            // force 모드 + 이번 매칭 실패 → 기존 매칭이 stale 한 게 아닌 한 그대로 둠 (수동 매칭 보호)
            // 단 event_id 가 가리키던 종목이 더 이상 존재하지 않으면 NULL 로 리셋
            const stillExists = compEvents.some(e => e.id === tt.event_id);
            if (!stillExists) {
                await db.run('UPDATE timetable SET event_id=NULL, event_ids=NULL WHERE id=?', tt.id);
            }
        }
    }
    return { linked, total: ttRows.length };
}

// Re-run auto-matching for a competition's timetable
app.post('/api/timetable/:compId/rematch', async (req, res) => {
    const { admin_key } = req.body || {};
    if (!isOperationKey(admin_key) && !isAdminKey(admin_key)) return res.status(403).json({ error: '권한 없음' });
    const compId = parseInt(req.params.compId);
    // Clear existing links first so we can re-match everything
    await db.run('UPDATE timetable SET event_id=NULL WHERE competition_id=?', compId);
    const result = await autoLinkTimetable(compId);
    res.json({ success: true, linked: result.linked, total: result.total });
});

// GET today's scheduled events (for monitor/app notifications)
app.get('/api/timetable/:compId/today', async (req, res) => {
    const compId = req.params.compId;
    const today = TZ.todayIn(TZ.compTz(await db.get('SELECT timezone FROM competition WHERE id=?', compId)));   // 대회 시간대 기준 '오늘'

    // Try to find rows by scheduled_date first, then fall back to day-based lookup
    let rows = await db.all('SELECT t.*, e.round_status as event_round_status, e.id as linked_event_id FROM timetable t LEFT JOIN event e ON t.event_id = e.id WHERE t.competition_id=? AND t.scheduled_date=? ORDER BY t.sort_order, t.time', compId, today);
    
    if (rows.length === 0) {
        // Fall back: determine day from competition start_date
        const comp = await db.get('SELECT start_date FROM competition WHERE id=?', compId);
        if (comp && comp.start_date) {
            const start = new Date(comp.start_date + 'T00:00:00');
            const now = new Date(today + 'T00:00:00');
            const dayNum = Math.floor((now - start) / (24 * 60 * 60 * 1000)) + 1;
            if (dayNum > 0) {
                rows = await db.all('SELECT t.*, e.round_status as event_round_status, e.id as linked_event_id FROM timetable t LEFT JOIN event e ON t.event_id = e.id WHERE t.competition_id=? AND t.day=? ORDER BY t.sort_order, t.time', compId, dayNum);
            }
        }
    }
    
    res.json(rows.map(r => ({
        id: r.id,
        time: r.time,
        event_name: r.event_name,
        category: r.category,
        round: r.round,
        section: r.section,
        note: r.note,
        event_id: r.event_id || r.linked_event_id,
        callroom_time: r.callroom_time,
        scheduled_date: r.scheduled_date,
        event_round_status: r.event_round_status
    })));
});

// GET timetable schedule info for events (for matrix dot indicators)
app.get('/api/timetable/:compId/event-schedule', async (req, res) => {
    const compId = req.params.compId;
    const _now = TZ.nowIn(TZ.compTz(await db.get('SELECT timezone FROM competition WHERE id=?', compId)));   // 대회 시간대 기준 '오늘'·지금
    const today = _now.ymd, nowHm = _now.hm;
    const allRows = await db.all(`SELECT t.event_id, t.event_ids, t.time, t.callroom_time, t.scheduled_date, t.event_name, t.round, t.day, e.round_status
         FROM timetable t LEFT JOIN event e ON t.event_id = e.id
         WHERE t.competition_id=? AND t.event_id IS NOT NULL
         ORDER BY t.scheduled_date, t.time`, compId);
    // 한 종목에 시간표 줄이 여럿(10종·7종은 이틀에 걸쳐 세부종목 줄 + 마지막 날 총점 줄)이면 '지금 있는 줄'을 고른다 — 마지막 줄을 쓰면 첫날 진행 중인 10종이 다음 날 칸에 가 있었다(2026-10-18)
    //   오늘 줄이 있으면: 아직 안 시작한 오늘 첫 줄, 없으면 오늘 마지막 줄 / 오늘 줄이 없으면: 다음 날 첫 줄 / 다 지났으면 마지막 줄
    const byEvent = new Map();
    for (const r of allRows) { const k = Number(r.event_id); if (!byEvent.has(k)) byEvent.set(k, []); byEvent.get(k).push(r); }
    const rows = [];
    for (const list of byEvent.values()) {
        if (list.length === 1 || list.some(r => !r.scheduled_date)) { rows.push(list[list.length - 1]); continue; }
        const todays = list.filter(r => r.scheduled_date === today);
        let pick = null;
        if (todays.length) pick = todays.find(r => String(r.time || '') >= nowHm) || todays[todays.length - 1];
        else pick = list.find(r => r.scheduled_date > today) || list[list.length - 1];
        rows.push(pick);
    }
    // Return a map: event_id -> schedule info
    // A7: Also map additional event_ids from multi-linked rows
    const schedule = {};
    rows.forEach(r => {
        const info = {
            time: r.time,
            callroom_time: r.callroom_time,
            scheduled_date: r.scheduled_date,
            day: r.day,
            is_today: r.scheduled_date === today,
            round_status: r.round_status
        };
        schedule[r.event_id] = info;
        // A7: If event_ids JSON exists, map all additional events to same schedule
        if (r.event_ids) {
            try {
                const ids = JSON.parse(r.event_ids);
                if (Array.isArray(ids)) {
                    ids.forEach(id => { if (!schedule[id]) schedule[id] = info; });
                }
            } catch(e) {}
        }
    });
    res.json(schedule);
});

// server.js 의 autoLinkDisplayTimetable 이 결승/준결승 생성 직후 폴백으로 재사용 (업로드·재매칭과 동일 로직)
return { autoLinkTimetable };
};
