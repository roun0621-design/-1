/**
 * PACE RISE : Node — record.js v3
 * Dashboard-style Record Entry: event matrix + inline editing
 * v3: sort toggles, unified small-number, pass/-  standardization, wind UI improvements,
 *     heat count for semi/final, manual heat edit, Q/q badges everywhere
 */

// Helper: bib() is shared from common.js (loaded before record.js)

// Helper: heat display label (custom name or "Heat N")
function heatLabel(h) { return h.heat_name || ('Heat ' + h.heat_number); }

// ─── 오프라인 응답 감지 헬퍼 ─────────────────────────────────
// SW 가 오프라인 큐잉 응답을 줄 때 { queued: true, offline: true } 가 들어있음.
// 옵티미스틱 업데이트 후 서버 fetch 가 의미없으므로 (캐시는 stale) 이 경우 skip.
function isOfflineResp(r) { return r && (r.queued === true || r.offline === true); }

// 옵티미스틱: state.results 배열에 임시 result 객체를 삽입/갱신.
// 서버 응답을 못 받아도 화면이 즉시 입력값을 반영하도록.
// 동시 편집 보호 (C6): 화면이 마지막으로 본 결과 행의 updated_at — 서버가 그 사이 바뀌었으면 409 CONFLICT_STALE
function _expUpd(eid, attempt) { const r = (state.results || []).find(x => x.event_entry_id === eid && ((attempt == null && x.attempt_number == null) || x.attempt_number === attempt)); return r && r.updated_at ? r.updated_at : undefined; }
function _isStale(resp) { return !!(resp && (resp.error === 'CONFLICT_STALE' || (resp.status === 409 && resp.body && resp.body.error === 'CONFLICT_STALE'))); }
async function _onStale() { showToast('다른 입력자가 먼저 저장했습니다 — 최신 기록으로 새로 고쳤습니다', 'error', 3500); try { if (typeof loadTrackHeatData === 'function') await loadTrackHeatData(); } catch (e) {} }
// 도로 종목 건타임 (총성 기준) — 기록 칸은 넷(칩) 타임
async function saveGunTime(inp) {
    const eid = parseInt(inp.dataset.eid, 10); const hid = getSaveHeatId(eid);
    const v = String(inp.value || '').trim(); let sec = null;
    if (v) { const p = v.split(':').map(Number); if (p.some(n => isNaN(n))) { inp.classList.add('error'); return; } sec = p.reduce((a, n) => a * 60 + n, 0); }
    try { const resp = await API.upsertResult({ heat_id: hid, event_entry_id: eid, gun_time: sec }); if (_isStale(resp)) return _onStale(); inp.classList.add('has-value'); } catch (e) { if (e && e.error === 'CONFLICT_STALE') return _onStale(); showToast('건타임 저장 실패', 'error'); }
}
function _progressionOf(evt) { return String((evt && evt.height_progression) || '').split(/[,\s]+/).map(Number).filter(n => n > 0 && n < 10); }
function _optimisticUpsertResult(eid, attempt, fields) {
    const idx = state.results.findIndex(r =>
        r.event_entry_id === eid &&
        (attempt == null ? r.attempt_number == null : r.attempt_number === attempt)
    );
    const base = idx >= 0 ? { ...state.results[idx] } : {
        event_entry_id: eid,
        attempt_number: attempt ?? null,
        heat_id: state.heatId,
        distance_meters: null, time_seconds: null,
        status_code: '', wind: null, remark: ''
    };
    Object.assign(base, fields, { _optimistic: true, updated_at: new Date().toISOString() });
    if (idx >= 0) state.results[idx] = base;
    else state.results.push(base);
}

// 옵티미스틱 (콤바인드 서브): _cSubFieldData.results 갱신
function _cSubOptimisticUpsert(eid, attempt, fields) {
    if (typeof _cSubFieldData === 'undefined' || !_cSubFieldData) return;
    if (!Array.isArray(_cSubFieldData.results)) _cSubFieldData.results = [];
    const idx = _cSubFieldData.results.findIndex(r =>
        r.event_entry_id === eid &&
        (attempt == null ? r.attempt_number == null : r.attempt_number === attempt)
    );
    const base = idx >= 0 ? { ..._cSubFieldData.results[idx] } : {
        event_entry_id: eid,
        attempt_number: attempt ?? null,
        heat_id: _cSubFieldData.heatId,
        distance_meters: null, time_seconds: null,
        status_code: '', wind: null, remark: ''
    };
    Object.assign(base, fields, { _optimistic: true, updated_at: new Date().toISOString() });
    if (idx >= 0) _cSubFieldData.results[idx] = base;
    else _cSubFieldData.results.push(base);
}

// ============================================================
// 장대높이뛰기 / 높이뛰기 (field_height) — 단순 모델 (2026-05 리빌드)
// ============================================================
// 설계 원칙:
//   1. 단일 진실 공급원(SSOT): 서버 응답이 도착할 때까지 state 를 건드리지 않는다.
//      옵티미스틱 머지는 race 의 근원이므로 모두 제거.
//   2. 클릭 시: 즉시 버튼을 disabled + busy 표시 → 서버 호출 → 응답으로 통째 reload → 다시 렌더.
//   3. 셀별 직렬화: 같은 셀에 대해 빠른 연속 클릭이 발생해도 큐로 순서 보장.
//   4. WA Rule 30:
//        시도 마크 cycle:  empty → X → O → '-' (pass) → empty
//        3 X 이면 탈락,  O 이후 같은 높이의 남은 시도는 자동 건너뜀.
//        모든 높이를 통과하지 못해 최고기록 없음 → NM.
//   5. 호환성: 다른 곳에서 호출되던 옵티미스틱/플러시 헬퍼는 빈 stub 로 유지하여 깨지지 않게.

// ─── 셀별 클릭 직렬화 락 ───────────────────────────────────────────────
//     같은 셀(entry+bar+attempt) 에 대해서는 이전 요청이 끝나기 전까지 다음 클릭을 큐잉.
//     렌더에서 진행 중인 버튼을 disabled 로 표시하므로 사실상 동시 클릭이 잘 들어오지 않지만,
//     이중 클릭/터치 더블탭에 대한 안전망.
const _heightCellLocks = new Map();  // cellKey → Promise(현재 진행 중 작업)
function _heightCellKey(eid, barHeight, attemptNumber) {
    return `${eid}|${barHeight}|${attemptNumber}`;
}
function _heightCellRunSerial(cellKey, op) {
    const prev = _heightCellLocks.get(cellKey) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => op());
    _heightCellLocks.set(cellKey, next);
    next.finally(() => {
        if (_heightCellLocks.get(cellKey) === next) _heightCellLocks.delete(cellKey);
    });
    return next;
}

// 진행 중인 클릭 추적 — 렌더에서 spinner / disabled 표시에 사용.
//   key = cellKey, value = true (진행 중)
const _heightCellBusy = new Set();
function _heightCellMarkBusy(cellKey, busy) {
    if (busy) _heightCellBusy.add(cellKey);
    else _heightCellBusy.delete(cellKey);
}
function _heightCellIsBusy(cellKey) { return _heightCellBusy.has(cellKey); }

// 다음 마크 계산 (WA Rule 30 cycle).
//   empty → X → O → '-' (pass) → empty
function _heightNextMark(currentMark) {
    const cycle = { '': 'X', 'X': 'O', 'O': '-', '-': '', 'PASS': '' };
    return currentMark in cycle ? cycle[currentMark] : 'X';
}

// ─── 호환성 stub (옵티미스틱 헬퍼는 더 이상 사용하지 않지만 호출 흔적이 남아있으므로 no-op 유지)
function _cSubOptimisticHeight() { /* deprecated — no-op (height 는 서버 응답으로만 갱신) */ }
function _optimisticUpsertHeightAttempt() { /* deprecated — no-op */ }
async function waitForOptimisticHeightFlush() { return true; /* deprecated — 옵티미스틱 없으므로 항상 통과 */ }

// ============================================================
// State
// ============================================================
const state = {
    events: [], currentGender: 'M',
    selectedEventId: null, selectedEvent: null,
    heats: [], heatId: null, heatEntries: [], results: [], heightAttempts: [],
    currentBarHeight: 2.10, fieldMode: 'input', heightMode: 'input',
    _pendingInlineTrack: {},
    _activeFieldCell: null,   // { entryId, attempt } for inline field editing
    _activeWindCell: null,    // { entryId, attempt } for inline wind editing
    // Combined
    combinedEntries: [], combinedScores: [], combinedSubEvents: [],
};

// ============================================================
// Init
// ============================================================
document.addEventListener('DOMContentLoaded', async () => {
    if (!(await requireCompetition())) return;
    renderPageNav('record');
    // [정책] 종료된 대회 + 운영진(operation) → 진입 차단, dashboard 로 리다이렉트
    if (typeof guardEndedCompForOperation === 'function') await guardEndedCompForOperation('record');

    // ─── 오프라인 동기화 완료 시 현재 화면 데이터 다시 fetch (옵티미스틱 값을 서버 값으로 reconcile)
    // 실시간 연결(SSE)이 끊겼다 다시 붙으면 그 사이의 변경을 놓쳤을 수 있다 → 입력 중이 아닐 때만 현재 화면을 다시 읽는다
    if (typeof onSSEReconnect === 'function') onSSEReconnect(() => {
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;   // 입력칸에 있는 동안에는 다시 그리지 않는다
        if (typeof apiWritesInFlight === 'function' && apiWritesInFlight() > 0) return;                         // 저장이 끝나면 저장 쪽이 다시 읽는다
        if (typeof window.onSyncComplete === 'function') window.onSyncComplete();
    });
    window.onSyncComplete = async function() {
        try {
            if (state.selectedEvent) {
                const cat = state.selectedEvent.category;
                if (cat === 'track' || cat === 'relay' || cat === 'road') await loadTrackHeatData();
                else if (cat === 'field_distance') await loadFieldDistanceData();
                else if (cat === 'field_height') await loadFieldHeightData();
            }
        } catch(e) { console.warn('[sync] reload after sync failed:', e); }
    };

    // Check if competition has ended and user is not admin - show lock banner
    let _compLocked = false;
    try {
        const comp = await API.getCompetition(getCompetitionId());
        state.competition = comp;      // 연맹(KJAF)·부 구분 등 규칙 안내에 쓴다
        const today = new Date().toISOString().slice(0, 10);
        const role = localStorage.getItem('pace_role') || 'viewer';
        if (comp && (comp.status === 'completed' || (comp.end_date && comp.end_date < today))) {
            if (role !== 'admin') {
                _compLocked = true;
                const lockBanner = document.createElement('div');
                lockBanner.style.cssText = 'background:#FEF6DC;border:1px solid #ffc107;border-radius:8px;padding:12px 20px;margin-bottom:16px;display:flex;align-items:center;gap:10px;font-size:13px;color:#8A5A00;';
                lockBanner.innerHTML = '<span style="font-size:18px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="ui-emoji"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span> <strong>대회가 종료되었습니다.</strong> 기록 수정은 관리자 권한으로만 가능합니다.';
                document.querySelector('.main-content')?.insertBefore(lockBanner, document.querySelector('.main-content')?.children[1]);
            }
        }
    } catch(e) {}
    window._compLocked = _compLocked;

    // Parallel: comp selector + info bar + events load simultaneously
    uiState('record-matrix', 'loading', { title: '종목을 불러오는 중…' });
    let events;
    try {
        [, , events] = await Promise.all([
            renderCompSelector('record'),
            renderCompInfoBar(),
            API.getAllEvents(getCompetitionId())
        ]);
    } catch (e) {
        uiState('record-matrix', 'error', { title: '종목을 불러오지 못했습니다', hint: (e && (e.error || e.message)) || '네트워크나 서버 상태를 확인하세요.' });
        throw e;
    }
    state.events = events;
    setupGenderTabs();
    setupFieldModal();
    setupHeightModal();
    setupFieldClickOutside();
    renderMatrix();

    // If event_id in URL, auto-select
    const urlEventId = getParam('event_id');
    if (urlEventId) {
        const evt = state.events.find(e => e.id === +urlEventId);
        if (evt) {
            state.currentGender = evt.gender;
            document.querySelectorAll('.gender-tab').forEach(b => b.classList.toggle('active', b.dataset.gender === state.currentGender));
            renderMatrix();
            await selectEvent(evt.id);
        }
    }

    renderAuditLog();

    // 단축키 표 (? 로 열림) + Ctrl/⌘+S 로 현재 조 트랙 기록 전체 저장
    if (typeof registerShortcuts === 'function') {
        registerShortcuts('트랙 기록 칸', [['Enter', '이 선수 저장'], ['Tab / ↓', '저장하고 다음 선수'], ['Shift+Tab / ↑', '이전 선수'], ['Esc', '입력 취소(원래 값)'], ['Ctrl+S / ⌘S', '현재 조 전체 저장']]);
        registerShortcuts('필드(거리) 키패드 — 칸을 고른 뒤', [['0-9 .', '거리 입력'], ['Enter', '저장'], ['X', '파울'], ['P', '패스'], ['+ / -', '풍속 입력으로'], ['Tab', '거리 ↔ 풍속'], ['Backspace', '한 글자 지움'], ['Delete', '칸 비움']]);
        registerShortcuts('높이 · 종합경기', [['O / X / – 버튼', '높이 시기는 버튼(터치)으로'], ['Enter', '세부종목 기록 저장'], ['Tab / ↓', '다음 선수']]);
        document.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S') && !e.altKey) {
                if (!state.selectedEvent) return;
                const cat = state.selectedEvent.category;
                if (cat === 'track' || cat === 'relay' || cat === 'road') { e.preventDefault(); if (typeof saveAllTrackInline === 'function') saveAllTrackInline(); }
            }
        });
    }

    // SSE real-time listeners
    //   (2026-12-16) 신호가 실제로 바로 도착하게 되면서 두 가지를 지킨다:
    //   ① 지금 화면의 조·종목에 해당하는 신호에만 반응한다 — 예전 코드는 어느 조의 저장이든 표를 다시 그렸다.
    //   ② 심판이 입력칸에 있는 동안에는 표를 다시 그리지 않는다(다시 그리면 치던 칸의 포커스가 사라진다) — 입력칸을 벗어나면 그때 한 번 반영한다.
    //   (2026-12-17 검토) ③ 내 화면의 일인지: 같은 조 · (조를 모르면) 같은 종목 · 종합경기 세부종목이면 부모 종목(소집은 부모에서 처리되고 세부종목 명단에 반영된다) ·
    //      합동 종목이면 함께 뛰는 대회의 조·종목.  ④ 저장이 진행 중일 때도 다시 그리지 않는다 — 저장 중인 칸은 disabled 라 포커스가 없는 것처럼 보이고,
    //      그 틈에 표가 다시 정렬되면 Tab 으로 넘어가는 '다음 칸'이 다른 선수가 된다.
    const _sigForThisHeat = data => {
        if (!data) return true;
        const hasHeat = data.heat_id != null, hasEvent = data.event_id != null;
        if (!hasHeat && !hasEvent) return true;        // 어느 조인지 모르는 신호(대회 단위 가져오기 등)는 반영한다
        const ev = state.selectedEvent, joint = isJointMode();
        if (hasHeat && (String(data.heat_id) === String(state.heatId) || (joint && _jointHeatIds.has(String(data.heat_id))))) return true;
        if (hasEvent && ev) {
            if (ev.parent_event_id && String(data.event_id) === String(ev.parent_event_id)) return true;
            if (!hasHeat && String(data.event_id) === String(ev.id)) return true;
            if (!hasHeat && joint && _jointOtherMembers().some(m => String(m.event_id) === String(data.event_id))) return true;
        }
        return false;
    };
    const _judgeTyping = () => { const ae = document.activeElement; return !!ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT'); };
    const _judgeBusy = () => _judgeTyping() || (typeof apiWritesInFlight === 'function' && apiWritesInFlight() > 0);
    const _liveDeferred = new Map();                   // 종류 → 미뤄 둔 갱신 (같은 종류는 마지막 하나만)
    const _liveRefresh = (kind, fn) => {
        if (_judgeBusy()) { _liveDeferred.set(kind, fn); return; }
        return fn();
    };
    const _flushDeferred = () => setTimeout(() => {
        if (!_liveDeferred.size || _judgeBusy()) return;
        const fns = Array.from(_liveDeferred.values()); _liveDeferred.clear();
        fns.forEach(f => { try { Promise.resolve(f()).catch(() => {}); } catch (e) {} });
    }, 300);
    document.addEventListener('focusout', _flushDeferred);
    document.addEventListener('pace:writes-idle', _flushDeferred);   // 저장이 끝났고 입력칸에도 없으면 미뤄 둔 갱신을 반영
    onSSE('entry_status', (data) => {
        // Refresh current heat data if we're viewing an event
        if (!(state.heatId && state.selectedEvent) || !_sigForThisHeat(data)) return;
        _liveRefresh('entries', async () => {
            if (!(state.heatId && state.selectedEvent)) return;
            const cat = state.selectedEvent.category;
            if (cat === 'track' || cat === 'relay' || cat === 'road') await loadTrackHeatData();
            else if (cat === 'field_distance') await loadFieldDistanceData();
            else if (cat === 'field_height') await loadFieldHeightData();
        });
    });
    onSSE('result_update', (data) => {
        if (!(state.heatId && state.selectedEvent) || !_sigForThisHeat(data)) return;
        _liveRefresh('results', async () => {
            if (!(state.heatId && state.selectedEvent)) return;
            const cat = state.selectedEvent.category;
            if (cat === 'track' || cat === 'relay' || cat === 'road') {
                const rows = await _readHeatResults(); if (!rows) return;                                      // 읽는 사이에 조를 바꿨다
                state.results = rows;
                if (_judgeBusy()) { _liveDeferred.set('results-draw', () => renderTrackTable()); return; }     // 읽는 사이에 입력·저장을 시작했으면 그리기만 미룬다
                renderTrackTable();
            } else if (cat === 'field_distance') {
                const rows = await _readHeatResults(); if (!rows) return;
                state.results = rows;
                if (_judgeBusy()) { _liveDeferred.set('results-draw', () => renderFieldDistanceContent()); return; }
                renderFieldDistanceContent();
            }
        });
    });
    onSSE('height_update', (data) => {
        if (!(state.heatId && state.selectedEvent && state.selectedEvent.category === 'field_height' && _sigForThisHeat(data))) return;
        _liveRefresh('height', async () => {                 // 바 높이 칸 등에 입력 중이면 벗어난 뒤에
        if (state.heatId && state.selectedEvent && state.selectedEvent.category === 'field_height') {
            // ─── 옵티미스틱 우선 머지 (race 방지):
            //     SSE 도착 시 통째 교체하면 직전에 클릭한 옵티미스틱 'O' 가 서버 응답에 아직 반영 안 된
            //     이전 'X' 로 되돌아가는 race 가 발생. → 같은 키여도 옵티미스틱이 우선.
            try {
                const fresh = await _readHeatHeightAttempts(); if (!fresh) return;
                const optimisticPending = (state.heightAttempts || []).filter(a => a && a._optimistic);
                const key = a => `${a.event_entry_id}|${a.bar_height}|${a.attempt_number}`;
                const freshMap = new Map(fresh.map(a => [key(a), a]));
                for (const opt of optimisticPending) {
                    freshMap.set(key(opt), opt); // 옵티미스틱 우선
                }
                state.heightAttempts = Array.from(freshMap.values());
                if (_judgeBusy()) { _liveDeferred.set('height-draw', () => renderHeightContent()); return; }
                renderHeightContent();
            } catch (e) { console.error('SSE height_update merge error:', e); }
        }
        });
    });
    onSSE('wind_update', (data) => {
        if (state.heatId && data.heat_id === state.heatId && state.selectedEvent) {
            if (requiresWindMeasurement(state.selectedEvent.name, 'track')) _liveRefresh('wind', () => loadHeatWind());   // 풍속 칸에 입력 중이면 벗어난 뒤에
        }
    });
    onSSE('combined_update', async (data) => {
        // Refresh combined scores if viewing combined event
        if (_combinedParentEvt) {
            state.combinedScores = await API.getCombinedScores(_combinedParentEvt.id);
            // If on scoreboard tab, refresh it
            if (_combinedActiveTab === 0) {
                const c = document.getElementById('combined-content');
                if (c) await _renderScoreboard(c);
            }
        }
    });
    onSSE('event_completed', async () => {
        state.events = await API.getAllEvents(getCompetitionId());
        renderMatrix();
    });
    onSSE('event_reverted', async (data) => {
        state.events = await API.getAllEvents(getCompetitionId());
        // Update current event status so UI reflects revert immediately
        if (state.selectedEvent && data && data.event_id === state.selectedEvent.id) {
            state.selectedEvent = await API.getEvent(data.event_id);
        }
        renderMatrix();
    });
    onSSE('event_status_changed', async (data) => {
        state.events = await API.getAllEvents(getCompetitionId());
        renderMatrix();
        // Update current event if it's the one that changed
        if (state.selectedEvent && state.selectedEvent.id === data.event_id) {
            state.selectedEvent = await API.getEvent(data.event_id);
        }
        // If a sub-event changed status, refresh combined parent
        if (_combinedParentEvt) {
            const subEvts = state.events.filter(e => e.parent_event_id === _combinedParentEvt.id);
            if (subEvts.some(s => s.id === data.event_id)) {
                state.combinedScores = await API.getCombinedScores(_combinedParentEvt.id);
            }
        }
    });
});

// ============================================================
// Completed Event Edit Confirmation
// ============================================================
function confirmCompletedEdit() {
    if (state.selectedEvent && state.selectedEvent.round_status === 'completed') {
        const role = localStorage.getItem('pace_role') || 'viewer';
        if (role !== 'admin') {
            showToast('완료된 경기의 기록 수정은 관리자만 가능합니다.', 'error');
            return false;
        }
        return confirm('이 경기는 이미 완료된 경기입니다.\n대회 결과를 정정하시겠습니까?');
    }
    return true;
}

// ============================================================
// Gender Tabs
// ============================================================
function setupGenderTabs() {
    document.querySelectorAll('.gender-tab').forEach(btn => {
        btn.addEventListener('click', () => {
            checkUnsavedBeforeAction(() => {
                document.querySelectorAll('.gender-tab').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                state.currentGender = btn.dataset.gender;
                renderMatrix();
                state.selectedEventId = null;
                showPlaceholder();
            });
        });
    });
}

// ============================================================
// Event Matrix (Left Panel — same structure as main dashboard)
// ============================================================
function renderMatrix() {
    const container = document.getElementById('record-matrix');
    const events = state.events.filter(e => e.gender === state.currentGender && !e.parent_event_id);
    // Collect sub-events (10종/7종 세부종목)
    const subEvents = state.events.filter(e => e.gender === state.currentGender && e.parent_event_id);

    const categories = [
        { key: 'track', label: 'TRACK', match: c => c === 'track' },
        { key: 'field', label: 'FIELD', match: c => c === 'field_distance' || c === 'field_height' },
        { key: 'combined', label: 'COMBINED', match: c => c === 'combined' },
        { key: 'relay', label: 'RELAY', match: c => c === 'relay' },
        { key: 'road', label: 'ROAD', match: c => c === 'road' },
    ];

    const eventGroups = {};
    events.forEach(e => {
        const gKey = e.name + '|' + e.category;
        if (!eventGroups[gKey]) eventGroups[gKey] = { name: e.name, category: e.category, rounds: [] };
        eventGroups[gKey].rounds.push(e);
    });

    let html = '';
    categories.forEach(cat => {
        const groups = Object.values(eventGroups).filter(g => cat.match(g.category));
        if (groups.length === 0) return;

        html += `<div class="matrix-section matrix-section-compact">
            <div class="matrix-section-title">${cat.label}</div>
            <table class="matrix-table matrix-table-compact">
                <thead><tr>
                    <th>종목</th>
                    <th>예선</th>
                    <th>준결승</th>
                    <th>결승</th>
                </tr></thead>
                <tbody>`;

        groups.forEach(g => {
            const prelim = g.rounds.find(r => r.round_type === 'preliminary');
            const semi = g.rounds.find(r => r.round_type === 'semifinal');
            const fin = g.rounds.find(r => r.round_type === 'final');

            html += `<tr>
                <td class="rec-matrix-event">${g.name}</td>
                <td class="round-cell">${renderRecordBtn(prelim)}</td>
                <td class="round-cell">${renderRecordBtn(semi)}</td>
                <td class="round-cell">${renderRecordBtn(fin)}</td>
            </tr>`;

            // For combined events (10종/7종): show sub-events expanded by default
            if (cat.key === 'combined') {
                const parentIds = g.rounds.map(r => r.id);
                const subs = subEvents.filter(se => parentIds.includes(se.parent_event_id));
                if (subs.length > 0) {
                    // Group sub-events by name, preserve order
                    const subGroups = {};
                    const subOrder = [];
                    subs.forEach(se => {
                        const seName = se.name;
                        if (!subGroups[seName]) { subGroups[seName] = []; subOrder.push(seName); }
                        subGroups[seName].push(se);
                    });
                    const parentKey = 'combined-subs-' + (parentIds[0] || g.name);
                    // Count completed sub-events
                    const doneCount = subOrder.filter(sn => {
                        const rs = subGroups[sn];
                        return rs.some(r => r.round_status === 'completed' || r.round_status === 'in_progress');
                    }).length;
                    html += `<tr class="combined-sub-toggle-row">
                        <td colspan="4" style="padding:4px 8px;background:#F6E4DF;border-left:3px solid #B8432A;">
                            <div style="display:flex;align-items:center;gap:8px;">
                                <button onclick="toggleCombinedSubs('${parentKey}')" class="btn btn-sm btn-ghost" style="font-size:12px;padding:2px 10px;" id="toggle-btn-${parentKey}">
                                    ${uiChevron('down', 12)} 세부종목 ${subOrder.length}개
                                </button>
                                <span style="font-size:12px;color:#B8432A;font-weight:600;">${doneCount}/${subOrder.length} 진행</span>
                            </div>
                        </td>
                    </tr>`;
                    subOrder.forEach((seName, idx) => {
                        const seRounds = subGroups[seName];
                        const seFin = seRounds.find(r => r.round_type === 'final');
                        const sePrelim = seRounds.find(r => r.round_type === 'preliminary');
                        const seSemi = seRounds.find(r => r.round_type === 'semifinal');
                        const shortName = seName.replace(/^\[.*?\]\s*/, '');
                        const isLast = idx === subOrder.length - 1;
                        const prefix = '';   // 트리 기호(├ └)는 쓰지 않는다 — 들여쓰기 + 상태 점 (DESIGN_SYSTEM §2)
                        // Determine sub-event status for visual indicator
                        const seStatus = (seFin || sePrelim || seSemi);
                        const statusDot = seStatus ? (
                            seStatus.round_status === 'completed' ? uiDot('#C24A2E') :
                            seStatus.round_status === 'in_progress' ? uiDot('#e5a100') :
                            uiDot()
                        ) : uiDot();
                        html += `<tr class="combined-sub-row ${parentKey}">
                            <td class="rec-matrix-event" style="padding-left:24px;font-size:12px;color:#4A4743;">
                                <span style="color:#a78bfa;margin-right:4px;">${prefix}</span>
                                ${statusDot} 
                                <strong>${shortName}</strong>
                            </td>
                            <td class="round-cell">${renderRecordBtn(sePrelim)}</td>
                            <td class="round-cell">${renderRecordBtn(seSemi)}</td>
                            <td class="round-cell">${renderRecordBtn(seFin)}</td>
                        </tr>`;
                    });
                }
            }
        });

        html += `</tbody></table></div>`;
    });

    if (!html) html = state.events.filter(e => !e.parent_event_id).length
        ? uiStateHtml('empty', { title: '이 성별의 종목이 없습니다', hint: '위의 성별 탭을 바꿔 보세요.' })
        : uiStateHtml('empty', { title: '등록된 종목이 없습니다', hint: '관리자에서 종목을 만들거나 연맹 명단을 올리면 여기에 나타납니다.' });
    container.innerHTML = html;
}

// Toggle combined sub-events visibility
function toggleCombinedSubs(parentKey) {
    const rows = document.querySelectorAll(`.combined-sub-row.${parentKey}`);
    const visible = rows.length > 0 && rows[0].style.display !== 'none';
    rows.forEach(r => r.style.display = visible ? 'none' : '');
    const toggleBtn = document.getElementById('toggle-btn-' + parentKey);
    if (toggleBtn) toggleBtn.innerHTML = uiChevron(visible ? 'right' : 'down', 12) + ` 세부종목 ${rows.length}개`;
}

function renderRecordBtn(evt) {
    if (!evt) return '<span class="round-btn status-none rec-round-btn">—</span>';
    const cls = getRecStatusClass(evt);
    const activeClass = (evt.id === state.selectedEventId) ? ' rec-btn-active' : '';
    const roundLabel = fmtRound(evt.round_type);
    return `<a class="round-btn ${cls}${activeClass} rec-round-btn" href="javascript:void(0)" 
        data-event-id="${evt.id}" onclick="selectEventSafe(${evt.id})" 
        title="${roundLabel} 기록">기록</a>`;
}

function getRecStatusClass(evt) {
    const st = evt.round_status;
    if (st === 'completed') return 'status-done';
    if (st === 'in_progress') return 'status-active';
    if (st === 'heats_generated') return 'status-ready';
    return 'status-created';
}

function highlightSelected() {
    document.querySelectorAll('.rec-round-btn[data-event-id]').forEach(b => {
        b.classList.toggle('rec-btn-active', +b.dataset.eventId === state.selectedEventId);
    });
}

function selectEventSafe(eventId) {
    checkUnsavedBeforeAction(async () => { await selectEvent(eventId); });
}

async function selectEvent(eventId) {
    state.selectedEventId = eventId;
    highlightSelected();
    setParams({ event_id: eventId });

    // Show loading spinner
    document.getElementById('record-detail').innerHTML = `<div class="loading-overlay"><div class="loading-spinner"></div><p>데이터 불러오는 중...</p></div>`;

    state.selectedEvent = await API.getEvent(eventId);
    state._pendingInlineTrack = {};
    state._activeFieldCell = null;
    state._activeWindCell = null;
    clearUnsaved();

    // Detect joint group membership
    state._jointGroup = null;
    try {
        const jg = await api('GET', `/api/joint-groups/by-event/${eventId}`);
        if (jg && jg.length > 0) state._jointGroup = jg[0];
    } catch(e) {}
    // 합동 종목이면 함께 뛰는 대회의 실시간 신호도 받는다(상대 대회 심판의 저장이 이 화면에 반영되게). 아니면 자기 대회 것만.
    try { if (typeof sseSubscribeCompetition === 'function') sseSubscribeCompetition(getCompetitionId(), state._jointGroup ? _jointOtherMembers().map(m => m.competition_id).filter(Boolean) : []); } catch (e) {}

    await renderDetail();
}

// ============================================================
// Detail Panel
// ============================================================

// Video link button for event header (operation key holders can edit)
function buildVideoLinkHTML(evt) {
    const role = localStorage.getItem('pace_role');
    const canEdit = (role === 'admin' || role === 'operation');
    return `<div class="event-video-bar" id="event-video-bar" style="display:flex;align-items:center;gap:8px;margin:6px 0 4px;flex-wrap:wrap;">
        <button class="btn btn-sm btn-outline" onclick="playEventVideo()" id="btn-play-video" style="display:none;" title="종목 영상 재생">${uiIcon('play', 12)} 영상</button>
        ${canEdit ? `<button class="btn btn-sm btn-outline" onclick="editEventVideoUrl()" title="종목 영상 URL 입력/수정">${uiIcon('external', 12)} 영상 링크</button>` : ''}
        <button class="btn btn-sm btn-outline" onclick="playCompVideo()" id="btn-play-comp-video" style="display:none;" title="대회 대표 영상 재생">${uiIcon('play', 12)} 대회 영상</button>
    </div>`;
}
async function loadEventVideoButtons() {
    try {
        const res = await API.getEventVideoUrl(state.selectedEvent.id);
        const btn = document.getElementById('btn-play-video');
        if (btn && res.video_url) { btn.style.display = ''; btn.dataset.url = res.video_url; }
        // Check competition video
        const comp = await API.getCompetition(getCompetitionId());
        const cbtn = document.getElementById('btn-play-comp-video');
        if (cbtn && comp.video_url) { cbtn.style.display = ''; cbtn.dataset.url = comp.video_url; }
    } catch(e) {}
}
function playEventVideo() {
    const btn = document.getElementById('btn-play-video');
    if (!btn || !btn.dataset.url) { showToast('영상 URL이 없습니다.', 'warning'); return; }
    openVideoModal(btn.dataset.url, state.selectedEvent ? state.selectedEvent.name : '종목 영상');
}
function playCompVideo() {
    const btn = document.getElementById('btn-play-comp-video');
    if (!btn || !btn.dataset.url) { showToast('대회 영상 URL이 없습니다.', 'warning'); return; }
    openVideoModal(btn.dataset.url, '대회 대표 영상');
}
async function editEventVideoUrl() {
    const current = document.getElementById('btn-play-video')?.dataset?.url || '';
    const url = await uiPrompt('종목 영상 URL을 입력하세요 (YouTube):', current);
    if (url === null) return; // cancelled
    try {
        const key = localStorage.getItem('accessKey') || '';
        await API.setEventVideoUrl(state.selectedEvent.id, url.trim(), key);
        showToast(url.trim() ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 영상 URL 저장' : '영상 URL 삭제됨');
        await loadEventVideoButtons();
    } catch(e) { showToast('저장 실패: ' + (e.error||e.message), 'error'); }
}

// Build joint group info bar for record detail
function buildJointInfoHTML() {
    const jg = state._jointGroup;
    if (!jg) return '';
    const fedColors = ['#6b6b6b', '#dc2626', '#1F7A6D', '#ea580c', '#B8432A'];
    const memberBadges = jg.members.map((m, i) => {
        const color = fedColors[i % fedColors.length];
        const isCurrent = m.event_id === state.selectedEventId;
        return `<span style="background:${color};color:#fff;padding:1px 6px;border-radius:4px;font-size:12px;font-weight:600;${isCurrent ? 'outline:2px solid #000;outline-offset:1px;' : ''}">${m.federation || m.comp_name}</span>`;
    }).join(' ');
    return `<div style="margin:6px 0 10px;padding:8px 12px;background:linear-gradient(135deg,#FEF6DC,#EBD896);border-radius:6px;border-left:4px solid #f59e0b;font-size:12px;">
        <div style="display:flex;align-items:center;gap:6px;">
            <span style="font-size:12px;font-weight:700;color:#B8432A;">LINK</span>
            <strong>합동 종목</strong>
            <span style="font-size:12px;color:#8A5A00;">키: ${jg.joint_scoreboard_key || '-'}</span>
            <span style="margin-left:auto;">${memberBadges}</span>
        </div>
    </div>`;
}

// ============================================================
// JOINT GROUP HELPERS (대회 합동 입력 지원)
// ----------------------------------------------------------------
// state._jointGroup 가 셋팅돼 있으면 (selectEvent 에서 fetch)
// 트랙/필드/높이 화면에서 다른 대회 멤버의 entries/results/height_attempts
// 도 모두 함께 로드해서 한 화면에 표시한다.
// 각 entry/result/attempt 에 _sourceHeatId 를 부착해서
// 저장 시 entry 의 원래 대회 heat 로 보내도록 한다.
// ============================================================

// 현재 selected event 가 속한 joint group 의 "다른 대회" 멤버들의
// (current event 가 아닌) 멤버 리스트 반환. 합동 아니면 [].
function _jointOtherMembers() {
    const jg = state._jointGroup;
    if (!jg || !Array.isArray(jg.members)) return [];
    return jg.members.filter(m => m.event_id !== state.selectedEventId);
}

// 합동 모드인지 (= 다른 대회 멤버가 1개 이상 있는지)
function isJointMode() {
    return _jointOtherMembers().length > 0;
}

// 한 멤버 event 의 (heatIndex 순서에 맞는) heat_id 를 구한다.
// 합동은 보통 같은 round_type / 같은 heat 구조이므로 heat_number 일치를 우선,
// 없으면 정렬 순 첫 heat 사용.
async function _getMemberHeatId(memberEventId, currentHeatNumber) {
    const heats = await API.getHeats(memberEventId);
    if (!heats || heats.length === 0) return null;
    if (currentHeatNumber != null) {
        const matched = heats.find(h => h.heat_number === currentHeatNumber);
        if (matched) return matched.id;
    }
    return heats[0].id;
}

// 함께 뛰는 대회의 조 id — 실시간 신호가 '내 화면의 일'인지 가리는 데 쓴다 (조를 읽을 때마다 갱신)
const _jointHeatIds = new Set();
// 지금 조의 기록 — 합동 종목이면 함께 뛰는 대회의 줄까지. 읽는 사이에 조가 바뀌었으면 null (옛 조의 기록으로 덮어쓰지 않게)
async function _readHeatResults() {
    const hid = state.heatId;
    let rows = await API.getResults(hid);
    if (isJointMode()) rows = rows.concat(await fetchJointExtraResults());
    return hid === state.heatId ? rows : null;
}
async function _readHeatHeightAttempts() {
    const hid = state.heatId;
    let rows = await API.getHeightAttempts(hid);
    if (isJointMode()) rows = rows.concat(await fetchJointExtraHeightAttempts());
    return hid === state.heatId ? rows : null;
}

// 합동 모드일 때 다른 멤버 대회들의 heat_entries 를 fetch 해서
// 각각 _sourceHeatId / _federation / _compName 부착 후 반환.
// 합동 아니면 빈 배열.
async function fetchJointExtraEntries() {
    if (!isJointMode()) return [];
    const currentHeat = state.heats?.find(h => h.id === state.heatId);
    const curHeatNum = currentHeat ? currentHeat.heat_number : null;
    const extra = [];
    _jointHeatIds.clear();
    for (const m of _jointOtherMembers()) {
        try {
            const mHeatId = await _getMemberHeatId(m.event_id, curHeatNum);
            if (!mHeatId) continue;
            _jointHeatIds.add(String(mHeatId));
            const entries = await API.getHeatEntries(mHeatId);
            entries.forEach(e => {
                e._sourceHeatId = mHeatId;
                e._sourceEventId = m.event_id;
                e._federation = m.federation || m.comp_name || '';
                e._compName = m.comp_name || '';
                e._compId = m.competition_id;
            });
            extra.push(...entries);
        } catch (err) { console.warn('[joint] fetch entries failed for', m.event_id, err); }
    }
    return extra;
}

// 합동 모드일 때 다른 멤버 heat 들의 results 를 모아서 반환.
// 각 result 에 _sourceHeatId 부착.
async function fetchJointExtraResults() {
    if (!isJointMode()) return [];
    const currentHeat = state.heats?.find(h => h.id === state.heatId);
    const curHeatNum = currentHeat ? currentHeat.heat_number : null;
    const extra = [];
    for (const m of _jointOtherMembers()) {
        try {
            const mHeatId = await _getMemberHeatId(m.event_id, curHeatNum);
            if (!mHeatId) continue;
            const results = await API.getResults(mHeatId);
            results.forEach(r => { r._sourceHeatId = mHeatId; });
            extra.push(...results);
        } catch (err) { console.warn('[joint] fetch results failed for', m.event_id, err); }
    }
    return extra;
}

// 합동 모드일 때 다른 멤버 heat 들의 height_attempts 를 모아서 반환.
async function fetchJointExtraHeightAttempts() {
    if (!isJointMode()) return [];
    const currentHeat = state.heats?.find(h => h.id === state.heatId);
    const curHeatNum = currentHeat ? currentHeat.heat_number : null;
    const extra = [];
    for (const m of _jointOtherMembers()) {
        try {
            const mHeatId = await _getMemberHeatId(m.event_id, curHeatNum);
            if (!mHeatId) continue;
            const atts = await API.getHeightAttempts(mHeatId);
            atts.forEach(a => { a._sourceHeatId = mHeatId; });
            extra.push(...atts);
        } catch (err) { console.warn('[joint] fetch height_attempts failed for', m.event_id, err); }
    }
    return extra;
}

// entry_id 로 해당 entry 가 어느 heat 에 속하는지 lookup.
// state.heatEntries 에서 찾으면 _sourceHeatId 우선, 없으면 state.heatId.
function getSaveHeatId(eid) {
    const e = (state.heatEntries || []).find(x =>
        x.event_entry_id === eid || x.event_entry_id === +eid
    );
    if (e && e._sourceHeatId) return e._sourceHeatId;
    return state.heatId;
}

// 합동 모드용: entry 객체로 소속 대회 뱃지 HTML 생성
function jointBadgeHTML(entry) {
    if (!entry || !entry._federation) return '';
    // 색상 팔레트 — federation 별 안정적 색상 (joint info bar 와 동일 색)
    const palette = ['#6b6b6b', '#dc2626', '#1F7A6D', '#ea580c', '#B8432A', '#2563eb', '#059669'];
    let idx = 0;
    if (state._jointGroup && Array.isArray(state._jointGroup.members)) {
        const m = state._jointGroup.members.find(mm => mm.event_id === entry._sourceEventId);
        if (m) {
            idx = state._jointGroup.members.indexOf(m);
            if (idx < 0) idx = 0;
        }
    }
    const color = palette[idx % palette.length];
    return `<span class="joint-fed-badge" style="display:inline-block;background:${color};color:#fff;padding:1px 6px;border-radius:4px;font-size:12px;font-weight:700;margin-right:4px;vertical-align:middle;" title="${entry._compName || entry._federation}">${entry._federation}</span>`;
}

// 현재 selected event 의 federation/comp_name (current event 멤버용)
function _currentMemberInfo() {
    const jg = state._jointGroup;
    if (!jg || !Array.isArray(jg.members)) return null;
    return jg.members.find(m => m.event_id === state.selectedEventId);
}

// 현재 event 소속 entry 에 _federation 부착 (badge 표시 용)
function _attachCurrentEventBadge(entries) {
    if (!isJointMode()) return entries;
    const me = _currentMemberInfo();
    if (!me) return entries;
    entries.forEach(e => {
        if (e._federation) return; // 이미 다른 대회 entry 면 skip
        e._sourceEventId = state.selectedEventId;
        e._federation = me.federation || me.comp_name || '';
        e._compName = me.comp_name || '';
        e._compId = me.competition_id;
        // _sourceHeatId 는 부착하지 않음 — 그래야 getSaveHeatId 에서 state.heatId 사용
    });
    return entries;
}

function showPlaceholder() {
    document.getElementById('record-detail').innerHTML = `
        <div class="detail-placeholder">
            <div class="placeholder-icon" style="font-size:28px;color:#B8B4AB;font-weight:700;">REC</div>
            <p>왼쪽에서 종목을 선택하세요</p>
        </div>`;
}

// 종목명으로 세부종목의 실제 카테고리 추정 (잘못된 category 방어용)
function _guessSubCategory(name) {
    const n = (name || '').replace(/^\[.*?\]\s*/, '').replace(/\s+/g, '');
    if (/높이뛰기|장대높이뛰기/.test(n)) return 'field_height';
    if (/멀리뛰기|세단뛰기|포환던지기|원반던지기|창던지기|해머던지기|던지기|뛰기/.test(n)) return 'field_distance';
    return 'track'; // 100mH/200m/800m 등
}

async function renderDetail() {
    const evt = state.selectedEvent;
    if (!evt) return showPlaceholder();

    state.heats = await API.getHeats(evt.id);
    let cat = evt.category;

    // 방어: 세부종목(parent_event_id 있음)은 절대 combined 가 될 수 없음.
    // category 가 'combined'(또는 누락)로 잘못 저장된 트랙/필드 세부종목을 종목명으로 올바르게 라우팅.
    // (이 버그로 트랙 세부종목 클릭 시 종합순위 화면만 떠서 기록 입력이 안 되던 문제 해결)
    if (evt.parent_event_id && (cat === 'combined' || !cat)) {
        cat = _guessSubCategory(evt.name);
    }

    if (cat === 'track' || cat === 'relay' || cat === 'road') await renderTrackDetail(evt);
    else if (cat === 'field_distance') await renderFieldDistanceDetail(evt);
    else if (cat === 'field_height') await renderFieldHeightDetail(evt);
    else if (cat === 'combined') await renderCombinedDetail(evt);
    else showPlaceholder();
}

// ============================================================
// TRACK DETAIL
// ============================================================
async function renderTrackDetail(evt) {
    const detail = document.getElementById('record-detail');
    const isLong = isLongTimeEvent(evt.name);
    const isRoad = isRoadEvent(evt.name);
    const placeholder = getTimePlaceholder(evt.name);
    const hintText = isRoad
        ? 'H:MM:SS.xx 형식 (예: 1:02:33.15). Enter=저장, Tab=다음'
        : isLong
        ? 'M:SS.xx 형식 (예: 3:52.45). Enter=저장, Tab=다음'
        : 'SS.xx 또는 SS.xxx 형식 (예: 10.23, 10.213). Enter=저장, Tab=다음';

    // Parent link for combined sub-events
    let parentLink = '';
    if (evt.parent_event_id) {
        const pe = state.events.find(e => e.id === evt.parent_event_id);
        parentLink = `<div class="parent-link-bar">
            <span class="sub-event-tag">혼성 세부종목</span>
            <a href="/record.html?event_id=${evt.parent_event_id}" class="btn btn-sm btn-outline">${uiChevron('left', 12)} ${pe ? pe.name : '종합경기'} 현황</a>
        </div>`;
    }

    let heatTabs = state.heats.map((h, i) =>
        `<button class="heat-tab ${i === 0 ? 'active' : ''}" data-heat-id="${h.id}" onclick="switchTrackHeat(${h.id}, this)">${heatLabel(h)}</button>`
    ).join('');

    detail.innerHTML = `
        <div class="cr-detail-header">
            <h3>${evt.name} <span class="page-sub">${fmtRound(evt.round_type)}</span></h3>
            <span class="context-badge">${evt.gender === 'M' ? '남자' : evt.gender === 'F' ? '여자' : '혼성'}</span>
        </div>
        ${buildVideoLinkHTML(evt)}
        ${parentLink}
        ${buildJointInfoHTML()}
        <div class="track-hint">${hintText}</div>
        ${requiresWindMeasurement(evt.name, 'track') ? `
        <div class="wind-input-bar wind-input-bar-large" id="wind-bar">
            <label><strong><span class="ico ico-wind">WIND</span> 풍속 (Wind):</strong></label>
            <button id="wind-plus-btn" class="btn btn-sm btn-outline" onclick="document.getElementById('heat-wind-input').value='+';document.getElementById('heat-wind-input').focus();this.style.display='none';" style="padding:6px 12px;font-size:16px;font-weight:700;display:inline-block;" title="양수 풍속 입력">+</button>
            <input type="text" inputmode="decimal" step="0.1" id="heat-wind-input" placeholder="예: +1.8"
                style="width:120px;padding:8px 12px;border:2px solid var(--primary);border-radius:var(--radius);font-size:16px;font-weight:700;text-align:center;"
                onkeydown="if(event.key==='Enter'){event.preventDefault();saveHeatWind();}">
            <span style="font-size:14px;font-weight:600;color:var(--text-muted);">m/s</span>
            <button class="btn btn-sm btn-primary" onclick="saveHeatWind()" title="현재 히트 풍속 저장" style="padding:8px 16px;font-size:13px;">저장</button>
            <span id="wind-status" style="font-size:12px;margin-left:6px;"></span>
            <span id="wind-record-badge" style="font-size:12px;margin-left:6px;"></span>
            <span id="wind-warning-inline" style="display:none;font-size:12px;color:#B8432A;font-weight:700;margin-left:6px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#d97706;" class="ui-emoji"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> 풍속 미입력</span>
        </div>` : ''}
        <div class="heat-tabs">
            ${heatTabs}
            <button class="btn btn-sm btn-outline" onclick="showHeatEditModal(state.selectedEvent)" style="margin-left:auto;font-size:12px;" title="조/레인 수동 수정"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="ui-emoji"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg> 조/레인 수정</button>
            <button class="btn btn-sm btn-outline" onclick="validateWARegulations()" style="font-size:12px;" title="WA 규정 검증"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> WA 검증</button>
        </div>
        <div id="track-content"></div>
        <div class="track-actions" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px;">
            <button class="btn btn-primary btn-sm" id="track-save-all-btn" onclick="saveAllTrackInline()" title="현재 조의 모든 기록을 한번에 저장합니다"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 기록 저장</button>
            <button class="btn btn-outline btn-sm" onclick="resetSubEventResults(${evt.id}, '${evt.name}')" title="이 종목의 모든 기록을 초기화합니다" style="color:#B4232C;">기록 초기화</button>
            ${evt.round_type === 'preliminary' ? `
                <button class="btn btn-outline btn-sm" onclick="openSemifinalQualification()" title="모든 조의 결과를 통합하여 준결승 진출자를 선택합니다">준결승 진출자 선택</button>
                <button class="btn btn-outline btn-sm" onclick="openTrackQualification()" title="모든 조의 결과를 통합하여 결승 진출자를 선택합니다">결승 진출자 선택</button>
            ` : evt.round_type === 'semifinal' ? `
                <button class="btn btn-outline btn-sm" onclick="openTrackQualification()" title="모든 조의 결과를 통합하여 결승 진출자를 선택합니다">결승 진출자 선택</button>
            ` : ''}
            ${_buildCompleteUI(evt)}
        </div>
        <div id="track-qual-section" class="qual-panel" style="display:none;"></div>`;

    if (state.heats.length > 0) {
        state.heatId = state.heats[0].id;
        await loadTrackHeatData({ reset: true });
        // Load wind for first heat if wind measurement required
        if (requiresWindMeasurement(evt.name, 'track')) await loadHeatWind();
    }
    loadEventVideoButtons();
}

async function switchTrackHeat(heatId, btn) {
    checkUnsavedBeforeAction(async () => {
        state.heatId = heatId;
        document.querySelectorAll('.heat-tab').forEach(b => b.classList.remove('active'));
        if (btn) btn.classList.add('active');
        const tc = document.getElementById('track-content');
        if (tc) tc.innerHTML = '<div class="loading-overlay"><div class="loading-spinner"></div></div>';
        await loadTrackHeatData({ reset: true });
        if (state.selectedEvent && requiresWindMeasurement(state.selectedEvent.name, 'track')) await loadHeatWind();
    });
}

// opts.reset: 조·종목을 바꿔 새로 여는 경우에만 true — 그때만 '치다 만 기록'을 비운다.
//   (2026-12-17 검토) 예전엔 부를 때마다 비워서, 다른 칸을 저장하거나(Enter) 실시간 신호·재연결로 다시 읽으면 아직 저장하지 않은 칸의 값이 사라졌다.
//   이제 기본은 보존: 명단에서 빠진 선수의 것만 지우고, renderTrackTable 이 입력칸에 그대로 다시 채운다.
async function loadTrackHeatData(opts) {
    // 읽는 사이에 조·종목을 바꿨으면 버린다 — 늦게 도착한 옛 조의 명단·기록이 새 종목 화면을 덮어쓰지 않게 (재연결·신호로 인한 다시 읽기가 종목 전환과 겹칠 수 있다)
    const _hid = state.heatId, _evId = state.selectedEventId;
    if (!_hid) return;
    const _stale = () => state.heatId !== _hid || state.selectedEventId !== _evId;
    // Show checked_in athletes + no_show as DNS
    let allEntries = await API.getHeatEntries(_hid);
    // [JOINT] 합동 모드: 다른 대회 멤버 heat 의 entries 도 합치기
    if (isJointMode()) {
        _attachCurrentEventBadge(allEntries);
        const extra = await fetchJointExtraEntries();
        allEntries = allEntries.concat(extra);
    }

    let allResults = await API.getResults(_hid);
    if (isJointMode()) {
        const extraR = await fetchJointExtraResults();
        allResults = allResults.concat(extraR);
    }
    if (_stale()) return;
    state.heatEntries = allEntries.filter(e => e.status === 'checked_in' || e.status === 'no_show');
    state.results = allResults;

    if (opts && opts.reset) state._pendingInlineTrack = {};
    else {
        const alive = new Set(state.heatEntries.map(e => String(e.event_entry_id)));
        for (const k of Object.keys(state._pendingInlineTrack || {})) if (!alive.has(String(k))) delete state._pendingInlineTrack[k];
    }
    if (!state._pendingInlineTrack) state._pendingInlineTrack = {};
    if (Object.keys(state._pendingInlineTrack).length === 0) clearUnsaved();
    await renderTrackTable();
    // After rendering, check wind warning
    if (state.selectedEvent && requiresWindMeasurement(state.selectedEvent.name, 'track')) {
        try { const wd = await API.getHeatWind(state.heatId); checkWindWarning(wd.wind); } catch(e) {}
    }
}

async function renderTrackTable() {
    if (state.heatEntries.length === 0) {
        document.getElementById('track-content').innerHTML = `
            <div class="empty-state" style="padding:30px 0;">
                <div style="font-size:24px;margin-bottom:8px;">∅</div>
                <p style="font-weight:600;">소집이 완료된 선수가 없습니다</p>
                <p style="font-size:12px;color:var(--text-muted);margin-top:4px;">소집실에서 선수 출석 처리를 먼저 진행하세요</p>
                <a href="/callroom.html?event_id=${state.selectedEventId}" class="btn btn-sm btn-primary" style="margin-top:12px;">소집실로 이동</a>
            </div>`;
        return;
    }
    const rows = state.heatEntries.map(e => {
        const r = state.results.find(r => r.event_entry_id === e.event_entry_id);
        // Auto-DNS for no_show athletes from callroom
        const autoStatus = e.status === 'no_show' ? 'DNS' : '';
        return { ...e, time_seconds: r ? r.time_seconds : null, status_code: r ? (r.status_code||'') : autoStatus, remark: r ? (r.remark||'') : '', _saved: !!r, _isNoShow: e.status === 'no_show' };
    });

    // Lane numbers are stored as-is from Excel (A:1-18, B:19-26) — no renumbering needed

    rows.sort((a, b) => {
        // Status codes (DQ/DNS/DNF) always at bottom
        const scA = a.status_code, scB = b.status_code;
        if (scA && !scB) return 1; if (!scA && scB) return -1;
        if (a.time_seconds == null && b.time_seconds == null) return (a.lane_number || 99) - (b.lane_number || 99);
        if (a.time_seconds == null) return 1;
        if (b.time_seconds == null) return -1;
        return a.time_seconds - b.time_seconds;
    });

    let rk = 1;
    rows.forEach((r, i) => {
        if (r.status_code) { r.rank = r.status_code; return; }
        if (r.time_seconds == null) r.rank = '';
        else { r.rank = (i > 0 && rows[i - 1].time_seconds === r.time_seconds && !rows[i-1].status_code) ? rows[i - 1].rank : rk; rk = i + 2; }
    });

    const isLong = isLongTimeEvent(state.selectedEvent?.name);
    const _isRoad = isRoadEvent(state.selectedEvent?.name);
    const _roadFmt = _isRoad ? { noDecimal: true } : undefined;
    const placeholder = _isRoad ? '0:00:00' : isLong ? '0:00.00' : '00.00';

    const smallNumLabel = getSmallNumberLabel(state.selectedEvent?.name, state.selectedEvent?.category);

    // Load Q/q badges if preliminary/semifinal
    let quals = [];
    if (state.selectedEvent && (state.selectedEvent.round_type === 'preliminary' || state.selectedEvent.round_type === 'semifinal')) {
        try { quals = await API.getQualifications(state.selectedEvent.id); } catch(e) {}
    }

    // Load relay members batch if relay event
    const isRelayEvent = state.selectedEvent?.category === 'relay';
    let relayMembersMap = {};
    if (isRelayEvent) {
        try { relayMembersMap = await API.getRelayMembersBatch(state.selectedEvent.id); } catch(e) { console.warn('relay members batch failed', e); }
    }

    document.getElementById('track-content').innerHTML = `
        <table class="data-table">
            <thead><tr>
                <th style="width:50px;">RANK</th><th style="width:50px;">${smallNumLabel}</th>
                <th style="width:60px;">BIB</th><th style="text-align:left;">${isRelayEvent ? '팀명' : '선수명'}</th><th style="text-align:left;">소속</th>
                <th style="width:140px;">${_isRoad ? '넷타임' : '기록'}</th>${_isRoad ? '<th style="width:110px;" title="총성 기준 시간">건타임</th>' : ''}
                <th style="width:80px;" title="DQ/DNS/DNF/NM 입력">상태</th>
                <th style="width:100px;">비고</th>
            </tr></thead>
            <tbody>${rows.map((r, idx) => {
                const currentVal = r.time_seconds != null ? formatTime(r.time_seconds, _roadFmt) : '';
                const pendingVal = state._pendingInlineTrack[r.event_entry_id];
                const displayVal = pendingVal !== undefined ? pendingVal : currentVal;
                const savedClass = (r.time_seconds != null && pendingVal === undefined) ? 'has-value' : '';
                const rowSavedClass = r._saved ? 'row-saved' : '';
                const scBadge = r.status_code ? `<span class="sc-badge sc-${r.status_code}">${r.status_code}</span>` : '';
                const qualEntry = quals.find(q => q.event_entry_id === r.event_entry_id && q.selected);
                const qualBadge = qualEntry ? `<span class="result-qual-badge result-qual-${qualEntry.qualification_type || 'Q'}">${qualEntry.qualification_type || 'Q'}</span>` : '';
                // Relay member display
                let relayMemberHtml = '';
                if (isRelayEvent) {
                    const rm = relayMembersMap[r.event_entry_id];
                    if (rm && rm.members && rm.members.length > 0) {
                        const memberList = rm.members.map(m =>
                            `<span class="relay-member-tag" title="${m.team || ''}">${m.leg_order ? m.leg_order + '주 ' : ''}${m.name}</span>`
                        ).join('');
                        relayMemberHtml = `<div class="relay-members-row" style="margin-top:3px;display:flex;flex-wrap:wrap;gap:3px;">${memberList}</div>`;
                    } else {
                        relayMemberHtml = `<div style="margin-top:2px;font-size:12px;color:var(--text-muted);">멤버 미등록</div>`;
                    }
                }
                return `<tr class="${rowSavedClass}">
                    <td>${r.status_code ? scBadge : (r.rank || '<span class="no-rank">—</span>')}</td>
                    <td>${r.lane_number || '—'}</td>
                    <td><strong>${bib(r.bib_number)}</strong></td>
                    <td style="text-align:left;">${jointBadgeHTML(r)}${r.name}${qualBadge}${relayMemberHtml}</td>
                    <td style="font-size:12px;text-align:left;">${r.team || ''}</td>
                    <td><input class="track-time-input ${savedClass}" type="text" inputmode="decimal" data-eid="${r.event_entry_id}" data-row="${idx}"
                        value="${displayVal}" placeholder="${placeholder}" ${r.status_code ? 'disabled' : ''}
                        onkeydown="trackInlineKeydown(event,this)" oninput="trackInlineInput(this)" onfocus="this.select()"></td>${_isRoad ? `<td><input class="track-time-input${r.gun_time != null ? ' has-value' : ''}" type="text" inputmode="decimal" data-eid="${r.event_entry_id}" value="${r.gun_time != null ? formatTime(r.gun_time, _roadFmt) : ''}" placeholder="h:mm:ss" onchange="saveGunTime(this)" onfocus="this.select()"></td>` : ''}
                    <td><select class="sc-select" data-eid="${r.event_entry_id}" onchange="setStatusCode(this)" title="DQ=실격, DNS=불출발, DNF=미완주, NM=기록없음">
                        <option value="">—</option><option value="DQ" ${r.status_code==='DQ'?'selected':''}>DQ</option>
                        <option value="DNS" ${r.status_code==='DNS'?'selected':''}>DNS</option>
                        <option value="DNF" ${r.status_code==='DNF'?'selected':''}>DNF</option>
                        <option value="NM" ${r.status_code==='NM'?'selected':''}>NM</option>
                    </select></td>
                    <td><input class="remark-input" data-eid="${r.event_entry_id}" value="${r.remark||''}" placeholder="비고"
                        onchange="saveRemark(this)" title="선수별 비고 입력 (결과지에 표시됩니다)"></td>
                </tr>`;
            }).join('')}</tbody>
        </table>`;
}

function trackInlineInput(inp) {
    const eid = +inp.dataset.eid;
    const existing = state.results.find(r => r.event_entry_id === eid);
    const _rFmt = isRoadEvent(state.selectedEvent?.name) ? { noDecimal: true } : undefined;
    const existingVal = existing ? formatTime(existing.time_seconds, _rFmt) : '';
    if (inp.value.trim() !== existingVal) { state._pendingInlineTrack[eid] = inp.value; markUnsaved(); }
    else { delete state._pendingInlineTrack[eid]; if (Object.keys(state._pendingInlineTrack).length === 0) clearUnsaved(); }
}

function trackInlineKeydown(e, inp) {
    if (e.key === 'Enter') { e.preventDefault(); saveSingleTrackInline(inp); }
    else if (e.key === 'Escape') {
        e.preventDefault();
        const eid = +inp.dataset.eid;
        const existing = state.results.find(r => r.event_entry_id === eid);
        const _rFmt2 = isRoadEvent(state.selectedEvent?.name) ? { noDecimal: true } : undefined;
        inp.value = existing ? formatTime(existing.time_seconds, _rFmt2) : '';
        delete state._pendingInlineTrack[eid];
        if (Object.keys(state._pendingInlineTrack).length === 0) clearUnsaved();
        inp.blur();
    } else if (e.key === 'Tab' || e.key === 'ArrowDown') {
        // Save current without rerender, then move focus to next row
        e.preventDefault();
        const rowIdx = +inp.dataset.row;
        const dir = e.shiftKey ? -1 : 1;
        const nextRow = rowIdx + dir;
        if (inp.value.trim()) {
            saveSingleTrackInline(inp, false).then(() => {
                const next = document.querySelector(`.track-time-input[data-row="${nextRow}"]`);
                if (next) { next.disabled = false; next.focus(); next.select(); }
            });
        } else {
            const next = document.querySelector(`.track-time-input[data-row="${nextRow}"]`);
            if (next) { next.disabled = false; next.focus(); next.select(); }
        }
    } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const rowIdx = +inp.dataset.row;
        const prev = document.querySelector(`.track-time-input[data-row="${rowIdx - 1}"]`);
        if (prev) prev.focus();
    }
}

async function saveSingleTrackInline(inp, doRerender = true) {
    if (!confirmCompletedEdit()) return;
    const eid = +inp.dataset.eid;
    const hid = getSaveHeatId(eid); // [JOINT] entry 의 원래 대회 heat 로 저장
    const v = parseTimeInput(inp.value);
    // If input is empty and there was a saved result, DELETE the result
    if (v == null || v <= 0) {
        if (!inp.value.trim()) {
            // Check if there's an existing result to delete
            const existingResult = state.results.find(r => r.event_entry_id === eid);
            if (existingResult) {
                inp.classList.add('saving'); inp.disabled = true;
                try {
                    await API.deleteResult({ heat_id: hid, event_entry_id: eid });
                    showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 기록 삭제됨');
                    if (doRerender) await loadTrackHeatData();
                    if (state.selectedEvent && state.selectedEvent.parent_event_id) await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
                    renderAuditLog();
                } catch (err) { showToast(err.error || '삭제 실패', 'error'); }
                inp.classList.remove('saving'); inp.disabled = false;
            }
            return;
        }
        inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1000);
        return;
    }
    inp.classList.add('saving'); inp.disabled = true;
    try {
        // ─── 옵티미스틱: 화면 state 에 먼저 반영 (오프라인에서도 보이게)
        _optimisticUpsertResult(eid, null, { heat_id: hid, time_seconds: v, status_code: '' });

        const resp = await API.upsertResult({ heat_id: hid, event_entry_id: eid, time_seconds: v, expected_updated_at: _expUpd(eid, null) });
        if (_isStale(resp)) { inp.classList.remove('saving'); inp.disabled = false; delete state._pendingInlineTrack[eid]; return _onStale(); }
        delete state._pendingInlineTrack[eid];
        if (Object.keys(state._pendingInlineTrack).length === 0) clearUnsaved();
        inp.classList.remove('saving'); inp.classList.add('has-value');
        inp.disabled = false;
        if (isOfflineResp(resp)) {
            showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 로컬 저장 (오프라인)');
        } else {
            showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 저장 완료');
            if (doRerender) {
                await loadTrackHeatData();
                const allInputs = document.querySelectorAll('.track-time-input');
                for (const ni of allInputs) { if (!ni.value.trim()) { ni.focus(); break; } }
            }
        }
        if (state.selectedEvent && state.selectedEvent.parent_event_id) await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
        renderAuditLog();
    } catch (err) { if (err && err.error === 'CONFLICT_STALE') { inp.classList.remove('saving'); inp.disabled = false; delete state._pendingInlineTrack[eid]; return _onStale(); } inp.classList.remove('saving'); inp.disabled = false; inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1500); showToast(err.error || '저장 실패', 'error'); }
}

async function saveAllTrackInline() {
    let _failCnt = 0;
    if (!confirmCompletedEdit()) return;
    const inputs = document.querySelectorAll('.track-time-input');
    for (const inp of inputs) {
        const v = parseTimeInput(inp.value);
        if (v == null || v <= 0) continue;
        const eid = +inp.dataset.eid;
        const hid = getSaveHeatId(eid); // [JOINT] entry 의 원래 대회 heat 로 저장
        inp.classList.add('saving'); inp.disabled = true;
        try {
            await API.upsertResult({ heat_id: hid, event_entry_id: eid, time_seconds: v });
            delete state._pendingInlineTrack[eid];
        } catch (err) { _failCnt++; inp.classList.remove('saving'); inp.disabled = false; inp.classList.add('error'); showToast(err.error || '저장 실패', 'error'); }
    }
    if (Object.keys(state._pendingInlineTrack).length === 0) clearUnsaved();
    // 실패가 있었는데 '전체 저장 완료'라고 알리면 안 된다 — 실패한 칸(빨간 테두리)은 그대로 두고 건수를 알린다
    if (_failCnt > 0) { showToast(`${_failCnt}건이 저장되지 않았습니다 — 빨간 칸을 확인하고 다시 저장하세요`, 'error', 7000); return; }
    showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 전체 저장 완료');
    await loadTrackHeatData();
    if (state.selectedEvent && state.selectedEvent.parent_event_id) await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
    renderAuditLog();
}

// Status code (DQ/DNS/DNF/NM) and remark save helpers
// ============================================================
// HEAT WIND — save/load per heat wind for track ≤200m
// ============================================================
async function saveHeatWind() {
    const inp = document.getElementById('heat-wind-input');
    if (!inp || !state.heatId) return;
    let rawVal = inp.value.trim();
    // If user typed plain positive number without sign, treat as positive
    if (rawVal === '') { inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1000); return; }
    const v = parseFloat(rawVal);
    if (isNaN(v)) { inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1000); return; }
    try {
        await API.setHeatWind(state.heatId, v);
        // Display with + sign for positive values
        if (v > 0) inp.value = '+' + v.toFixed(1);
        else if (v === 0) inp.value = '';
        else inp.value = v.toFixed(1);
        const statusEl = document.getElementById('wind-status');
        if (statusEl) { statusEl.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 저장됨'; statusEl.style.color = 'var(--green)'; setTimeout(() => statusEl.textContent = '', 2000); }
        updateWindRecordBadge(v);
        // Show/hide + button
        const plusBtn = document.getElementById('wind-plus-btn');
        if (plusBtn) plusBtn.style.display = (v === 0) ? 'inline-block' : 'none';
        // Hide inline warning
        const warnEl = document.getElementById('wind-warning-inline');
        if (warnEl) warnEl.style.display = 'none';
    } catch (e) { _recSaveFailed('풍속', e); }
}
async function loadHeatWind() {
    const inp = document.getElementById('heat-wind-input');
    if (!inp || !state.heatId) return;
    try {
        const data = await API.getHeatWind(state.heatId);
        // DB stores "N.N m/s" format — extract numeric value for input field
        const rawWind = data.wind;
        const numericWind = rawWind != null ? parseFloat(rawWind) : NaN;
        const plusBtn = document.getElementById('wind-plus-btn');
        if (!isNaN(numericWind)) {
            if (numericWind === 0) {
                // 0.0 → show empty input + show + button
                inp.value = '';
                if (plusBtn) plusBtn.style.display = 'inline-block';
            } else if (numericWind > 0) {
                inp.value = '+' + numericWind.toFixed(1);
                if (plusBtn) plusBtn.style.display = 'none';
            } else {
                inp.value = numericWind.toFixed(1);
                if (plusBtn) plusBtn.style.display = 'none';
            }
        } else {
            inp.value = '';
            if (plusBtn) plusBtn.style.display = 'inline-block';
        }
        // Always allow re-entry - never disable the input
        inp.disabled = false;
        updateWindRecordBadge(rawWind);
        // Check if results exist but no wind - show warning
        checkWindWarning(rawWind);
    } catch (e) { inp.value = ''; }
}
function checkWindWarning(wind) {
    const warnEl = document.getElementById('wind-warning-inline');
    if (!warnEl) return;
    // Check if any results exist in current heat
    const hasResults = state.results && state.results.some(r => r.time_seconds != null && r.time_seconds > 0);
    if (hasResults && (wind == null || wind === '')) {
        warnEl.style.display = 'inline';
    } else {
        warnEl.style.display = 'none';
    }
}
function updateWindRecordBadge(wind) {
    const badge = document.getElementById('wind-record-badge');
    if (!badge) return;
    if (wind == null || wind === '') { badge.textContent = ''; return; }
    const w = parseFloat(wind);
    if (isNaN(w)) { badge.textContent = ''; return; }
    if (w <= 2.0) {
        badge.innerHTML = `<span style="color:var(--green);font-weight:700;">기록 유효 (${formatWind(w)})</span>`;
    } else {
        badge.innerHTML = `<span style="color:var(--accent);font-weight:700;">참조기록 (${formatWind(w)} > +2.0)</span>`;
    }
}

// ============================================================
async function setStatusCode(sel) {
    if (!confirmCompletedEdit()) { sel.value = ''; return; }
    const eid = +sel.dataset.eid;
    const sc = sel.value;
    const hid = getSaveHeatId(eid); // [JOINT] entry 의 원래 대회 heat 로 저장
    try {
        const _saved = await API.upsertResult({ heat_id: hid, event_entry_id: eid, status_code: sc, time_seconds: sc ? null : undefined });
        // 오프라인이라 기기에 임시 저장된 경우: 서버에서 다시 읽으면 '예전에 받아둔 값'이 와서 방금 바꾼 상태가 되돌아간 것처럼 보인다 → 화면 값만 반영하고 끝낸다
        if (_saved && _saved.queued) { _optimisticUpsertResult(eid, null, { heat_id: hid, status_code: sc, ...(sc ? { time_seconds: null } : {}) }); renderTrackTable(); return; }
        // [JOINT] 합동모드면 현재 heat + joint extras 모두 재로딩, 아니면 기존 heat 만
        let allResults = await API.getResults(state.heatId);
        if (isJointMode()) {
            const extraR = await fetchJointExtraResults();
            allResults = allResults.concat(extraR);
        }
        state.results = allResults;
        renderTrackTable();
        // Sync combined scores when changing status in a sub-event (10종/7종)
        if (state.selectedEvent && state.selectedEvent.parent_event_id) {
            await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
        }
    } catch (e) { _recSaveFailed('선수 상태', e, true); }
}
// 저장 실패 알림 — 예전엔 console.error 만 하고 넘어가(또는 인자가 틀린 showBanner 호출이 catch 안에서 다시 터져) 화면에는 값이 남아 있는데
//   서버에는 없는 상태가 조용히 생겼다. 실패를 크게 알리고, 화면에 먼저 그려둔 값이 있으면 서버 값으로 되돌린다.
async function _recSaveFailed(what, err, reload) {
    console.error('[record] save failed:', what, err);
    const reason = (err && (err.error || err.message)) || '네트워크 오류';
    showToast(`${what} 저장 실패 — ${reason}`, 'error', 7000);
    if (!reload || !state.heatId) return;
    try {
        state.results = await API.getResults(state.heatId);
        if (typeof renderFieldDistanceContent === 'function' && state.selectedEvent && state.selectedEvent.category === 'field_distance') renderFieldDistanceContent();
        else if (typeof renderTrackTable === 'function' && state.selectedEvent && (state.selectedEvent.category === 'track' || state.selectedEvent.category === 'relay' || state.selectedEvent.category === 'road')) renderTrackTable();
    } catch (e) { /* 서버에 닿지 않으면 되돌릴 값도 없다 — 알림만 남긴다 */ }
}
async function saveRemark(inp) {
    if (!confirmCompletedEdit()) return;
    const eid = +inp.dataset.eid;
    const hid = getSaveHeatId(eid); // [JOINT] entry 의 원래 대회 heat 로 저장
    try {
        await API.upsertResult({ heat_id: hid, event_entry_id: eid, remark: inp.value.trim() });
    } catch (e) { _recSaveFailed('비고', e); }
}

// Status code for standalone field distance events (DNS/DNF/DQ/NM)
async function setFieldDistStatusCode(sel) {
    if (!confirmCompletedEdit()) { sel.value = ''; return; }
    const eid = +sel.dataset.eid;
    const sc = sel.value;
    const hid = getSaveHeatId(eid); // [JOINT]
    try {
        // ─── 옵티미스틱: status_code 는 attempt 없는 세션으로 동작 → attempt_number null 으로 저장
        _optimisticUpsertResult(eid, null, { heat_id: hid, status_code: sc, distance_meters: sc ? null : 0 });
        renderFieldDistanceContent();

        const resp = await API.upsertResult({ heat_id: hid, event_entry_id: eid, status_code: sc, distance_meters: sc ? null : undefined });
        if (!isOfflineResp(resp)) {
            let allResults = await API.getResults(state.heatId);
            if (isJointMode()) {
                const extraR = await fetchJointExtraResults();
                allResults = allResults.concat(extraR);
            }
            state.results = allResults;
            renderFieldDistanceContent();
        }
        if (state.selectedEvent && state.selectedEvent.parent_event_id) {
            await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
        }
    } catch (e) { _recSaveFailed('선수 상태', e, true); }
}

// Status code for standalone field height events (DNS/DNF/DQ)
async function setFieldHeightStatusCode(sel) {
    if (!confirmCompletedEdit()) { sel.value = ''; return; }
    const eid = +sel.dataset.eid;
    const sc = sel.value;
    const hid = getSaveHeatId(eid); // [JOINT]
    try {
        // ─── 옵티미스틱
        _optimisticUpsertResult(eid, null, { heat_id: hid, status_code: sc });
        renderHeightContent();

        const resp = await API.upsertResult({ heat_id: hid, event_entry_id: eid, status_code: sc });
        if (!isOfflineResp(resp)) {
            let allResults = await API.getResults(state.heatId);
            let allHeightAttempts = await API.getHeightAttempts(state.heatId);
            if (isJointMode()) {
                const extraR = await fetchJointExtraResults();
                const extraH = await fetchJointExtraHeightAttempts();
                allResults = allResults.concat(extraR);
                allHeightAttempts = allHeightAttempts.concat(extraH);
            }
            state.results = allResults;
            state.heightAttempts = allHeightAttempts;
            renderHeightContent();
        }
        if (state.selectedEvent && state.selectedEvent.parent_event_id) {
            await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
        }
    } catch (e) { _recSaveFailed('선수 상태', e, true); }
}

// Status code for combined sub-event field height (DNS/DNF/DQ)
async function _cSubHeightSetStatus(sel) {
    const eid = +sel.dataset.eid, hid = +sel.dataset.hid, pid = +sel.dataset.pid;
    const sc = sel.value;
    try {
        // ─── 옵티미스틱: status_code 는 height_attempts 가 아닌 result 에 저장되지만
        //                  화면은 height 영역이므로 그냥 reload 만 옵티미스틱하게 skip
        const resp = await API.upsertResult({ heat_id: hid, event_entry_id: eid, status_code: sc });
        if (!isOfflineResp(resp)) {
            _cSubHeightData.attempts = await API.getHeightAttempts(hid);
            _cSubHeightRender();
        }
        await syncCombinedFromSubEvent(pid);
    } catch(e) { console.error('_cSubHeightSetStatus error:', e); }
}


// ============================================================
// FIELD DISTANCE DETAIL
// ============================================================
async function renderFieldDistanceDetail(evt) {
    let parentLink = '';
    if (evt.parent_event_id) {
        const pe = state.events.find(e => e.id === evt.parent_event_id);
        parentLink = `<div class="parent-link-bar"><span class="sub-event-tag">혼성 세부종목</span>
            <a href="/record.html?event_id=${evt.parent_event_id}" class="btn btn-sm btn-outline">${uiChevron('left', 12)} ${pe ? pe.name : '종합경기'} 현황</a></div>`;
    }

    let heatTabs = state.heats.map((h, i) =>
        `<button class="heat-tab ${i === 0 ? 'active' : ''}" data-heat-id="${h.id}" onclick="switchFieldHeat(${h.id}, this)">${heatLabel(h)}</button>`
    ).join('');

    document.getElementById('record-detail').innerHTML = `
        <div class="cr-detail-header">
            <h3>${evt.name} <span class="page-sub">${fmtRound(evt.round_type)}</span></h3>
            <div style="display:flex;gap:6px;align-items:center;">
                <span class="context-badge">${evt.gender === 'M' ? '남자' : evt.gender === 'F' ? '여자' : '혼성'}</span>
                <div class="mode-toggle">
                    <button id="mode-input-btn" class="mode-btn active" onclick="setFieldMode('input')" title="기록 입력 모드">입력</button>
                    <button id="mode-view-btn" class="mode-btn" onclick="setFieldMode('view')" title="전체 조망 모드">조망</button>
                    <button id="mode-rank-btn" class="mode-btn" onclick="setFieldMode('rank')" title="순위별 정렬 (3차시기 후 상위 8명 표시)">순위</button>
                </div>
                <button class="btn btn-sm btn-outline" onclick="openFieldZoomModal()" title="확대 보기 (PC/태블릿)" style="font-size:12px;padding:4px 10px;">확대</button>
            </div>
        </div>
        ${buildVideoLinkHTML(evt)}
        ${parentLink}
        ${buildJointInfoHTML()}
        <div class="heat-tabs">${heatTabs}</div>
        <div id="field-content"></div>
        <div class="track-actions" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px;">
            <button class="btn btn-outline btn-sm" onclick="resetSubEventResults(${evt.id}, '${evt.name}')" title="이 종목의 모든 기록을 초기화합니다" style="color:#B4232C;">기록 초기화</button>
            ${_buildCompleteUI(evt)}
        </div>`;

    if (state.heats.length > 0) {
        state.heatId = state.heats[0].id;
        await loadFieldDistanceData();
    }
    loadEventVideoButtons();
}

async function switchFieldHeat(heatId, btn) {
    state.heatId = heatId;
    document.querySelectorAll('.heat-tab').forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    if (state.selectedEvent.category === 'field_height') await loadFieldHeightData();
    else await loadFieldDistanceData();
}

function setFieldMode(mode) {
    state.fieldMode = mode;
    document.getElementById('mode-input-btn')?.classList.toggle('active', mode === 'input');
    document.getElementById('mode-view-btn')?.classList.toggle('active', mode === 'view');
    document.getElementById('mode-rank-btn')?.classList.toggle('active', mode === 'rank');
    renderFieldDistanceContent();
}

async function loadFieldDistanceData() {
    const _hid = state.heatId, _evId = state.selectedEventId;      // 읽는 사이에 조·종목을 바꿨으면 버린다 (loadTrackHeatData 와 같은 이유)
    if (!_hid) return;
    let allEntries = await API.getHeatEntries(_hid);
    let allResults = await API.getResults(_hid);
    if (isJointMode()) {
        _attachCurrentEventBadge(allEntries);
        const extra = await fetchJointExtraEntries();
        allEntries = allEntries.concat(extra);
        const extraR = await fetchJointExtraResults();
        allResults = allResults.concat(extraR);
    }
    if (state.heatId !== _hid || state.selectedEventId !== _evId) return;
    state.heatEntries = allEntries.filter(e => e.status === 'checked_in' || e.status === 'no_show');
    state.results = allResults;
    renderFieldDistanceContent();
}

function renderFieldDistanceContent() {
    const entries = state.heatEntries, results = state.results;
    const isView = state.fieldMode === 'view';
    const isRank = state.fieldMode === 'rank';
    const needsWind = requiresWindMeasurement(state.selectedEvent?.name, 'field_distance');
    // 10종/7종 sub-event → 3차시기까지만
    const isCombinedSub = !!(state.selectedEvent && state.selectedEvent.parent_event_id);
    const maxAttempts = isCombinedSub ? 3 : 6;

    if (entries.length === 0) {
        document.getElementById('field-content').innerHTML = `
            <div class="empty-state" style="padding:30px 0;">
                <div style="font-size:24px;margin-bottom:8px;">∅</div>
                <p style="font-weight:600;">소집이 완료된 선수가 없습니다</p>
                <p style="font-size:12px;color:var(--text-muted);margin-top:4px;">소집실에서 선수 출석 처리를 먼저 진행하세요</p>
                <a href="/callroom.html?event_id=${state.selectedEventId}" class="btn btn-sm btn-primary" style="margin-top:12px;">소집실로 이동</a>
            </div>`;
        return;
    }

    const rows = entries.map(e => {
        const er = results.filter(r => r.event_entry_id === e.event_entry_id);
        const att = {};
        const attWind = {};
        let status_code = null;
        er.forEach(r => { if (r.attempt_number != null) { att[r.attempt_number] = r.distance_meters; attWind[r.attempt_number] = r.wind; } if (r.status_code) status_code = r.status_code; });
        // Auto-detect no_show as DNS
        const isDNS = e.status === 'no_show';
        if (isDNS && !status_code) status_code = 'DNS';
        const valid = Object.values(att).filter(d => d != null && d > 0);
        const best = valid.length > 0 ? Math.max(...valid) : null;
        // WA: if same athlete has same distance in multiple attempts, the LATER attempt is the official record
        let bestWind = null;
        if (best != null) {
            for (let i = maxAttempts; i >= 1; i--) { if (att[i] === best) { bestWind = attWind[i]; break; } }
        }
        // Build sorted valid distances (descending) for WA tie-breaking
        const sortedValid = [];
        for (let i = 1; i <= maxAttempts; i++) { if (att[i] != null && att[i] > 0) sortedValid.push(att[i]); }
        sortedValid.sort((a, b) => b - a);
        // Check NM: WA Rule 25.6 — depends on number of athletes
        // 8명 이하: 전원 6차시기 가능 → maxAttempts 전부 파울/패스여야 NM
        // 8명 초과: 3차시기까지 파울이면 Top8 탈락 → NM
        // 10종/7종 서브이벤트: maxAttempts=3 이므로 3회 파울 = NM (기존과 동일)
        let isNM = false;
        const attemptedCount = Object.keys(att).length;
        const totalAthletes = entries.filter(x => !x._isNoShow && x.status !== 'no_show').length;
        const nmThreshold = (totalAthletes <= 8 && !isCombinedSub) ? maxAttempts : 3;
        if (attemptedCount >= nmThreshold && best == null) {
            const allFoul = Object.values(att).every(d => d === 0 || d === -1);
            if (allFoul) isNM = true;
        }
        if (isNM && !status_code) status_code = 'NM';
        return { ...e, attempts: att, attWind, best, bestWind, isNM, status_code, _isNoShow: isDNS, sortedValid };
    });

    // WA Ranking: best distance DESC, then tie-break by 2nd best, 3rd best, etc.
    // Wind does NOT affect ranking per WA Technical Rules.
    const ranked = rows.filter(r => r.best != null && !r.status_code).sort((a, b) => {
        if (b.best !== a.best) return b.best - a.best;
        // Tie-break: compare 2nd best, then 3rd, then 4th, etc.
        const maxLen = Math.max(a.sortedValid.length, b.sortedValid.length);
        for (let k = 1; k < maxLen; k++) {
            const aVal = a.sortedValid[k] ?? -1;
            const bVal = b.sortedValid[k] ?? -1;
            if (bVal !== aVal) return bVal - aVal;
        }
        return 0; // truly tied
    });
    let cr = 1;
    ranked.forEach((r, i) => {
        if (i > 0) {
            const prev = ranked[i - 1];
            // Check if all sorted valid marks are identical
            let isTied = prev.best === r.best;
            if (isTied) {
                const maxLen = Math.max(prev.sortedValid.length, r.sortedValid.length);
                for (let k = 1; k < maxLen; k++) {
                    if ((prev.sortedValid[k] ?? -1) !== (r.sortedValid[k] ?? -1)) { isTied = false; break; }
                }
            }
            r.rank = isTied ? prev.rank : cr;
        } else {
            r.rank = cr;
        }
        cr = i + 2;
    });
    rows.forEach(r => {
        if (r.best == null) r.rank = null;
        else { const f = ranked.find(x => x.event_entry_id === r.event_entry_id); if (f) r.rank = f.rank; }
    });

    const top8 = getTop8Ids(rows);
    let sorted;
    if (isRank) {
        const hasRound3 = rows.some(r => r.attempts[3] !== undefined);
        sorted = [...rows].sort((a, b) => {
            if (a.rank != null && b.rank != null) return a.rank - b.rank;
            if (a.rank != null) return -1;
            if (b.rank != null) return 1;
            return 0;
        });
        if (hasRound3 && sorted.length > 8) {
            const top = sorted.filter(r => top8.has(r.event_entry_id));
            const rest = sorted.filter(r => !top8.has(r.event_entry_id));
            sorted = [...top, ...rest];
        }
    } else if (isView) {
        sorted = [...rows].sort((a, b) => { if (a.rank != null && b.rank != null) return a.rank - b.rank; if (a.rank != null) return -1; return 1; });
    } else {
        sorted = [...rows].sort((a, b) => (a.lane_number || 999) - (b.lane_number || 999));
    }

    const content = document.getElementById('field-content');
    content.className = (isView || isRank) ? 'view-mode' : '';
    const hasRound3ForUI = rows.some(r => r.attempts[3] !== undefined);
    const activeAthletes = entries.filter(x => x.status !== 'no_show').length;
    const round3Note = (isRank && hasRound3ForUI && !isCombinedSub && activeAthletes > 8) ? `<div style="padding:6px 10px;background:#F6E4DF;border-radius:var(--radius);font-size:12px;margin-bottom:8px;border-left:3px solid #f9a825;">3차시기 완료 \u2014 상위 8명이 상단에 표시됩니다. (4\u20136차시기 진출)</div>` : '';

    const sortBtns = `<div class="sort-toggle-bar" style="display:flex;gap:4px;margin-bottom:8px;align-items:center;">
        <span style="font-size:12px;font-weight:700;color:var(--text-muted);">정렬:</span>
        <button class="btn btn-xs ${!isRank && !isView ? 'btn-primary' : 'btn-outline'}" onclick="setFieldMode('input')" title="스몰넘버 순서">No.순</button>
        <button class="btn btn-xs ${isRank ? 'btn-primary' : 'btn-outline'}" onclick="setFieldMode('rank')" title="기록순">기록순</button>
        <button class="btn btn-xs ${isView ? 'btn-primary' : 'btn-outline'}" onclick="setFieldMode('view')" title="조망 모드">조망</button>
        <button class="btn btn-xs btn-outline" style="margin-left:auto;" onclick="openFieldCardUpload()" title="수기 기록카드 사진을 올려 AI 로 전사하고 표에서 확인·수정 후 저장">${PaceIcons.svg('camera', { style: 'margin-right:4px' })}기록카드</button>
    </div>`;

    content.innerHTML = `
        ${sortBtns}
        ${round3Note}
        <div class="field-two-panel">
            <div class="field-input-panel">
                <table class="data-table field-table ${needsWind ? 'field-2row-table' : ''}" id="field-distance-table">
                    <thead>
                        ${(() => {
                            const attHeaders = Array.from({length: maxAttempts}, (_, i) => {
                                const n = i + 1;
                                const cls = (n === 1 ? 'att-col-first ' : '') + (n % 2 === 1 ? 'att-col-odd' : 'att-col-even');
                                return `<th class="${cls}">${n}차시기</th>`;
                            }).join('');
                            const windHeaders = Array.from({length: maxAttempts}, (_, i) => {
                                const n = i + 1;
                                const cls = 'wind-header ' + (n === 1 ? 'att-col-first ' : '') + (n % 2 === 1 ? 'att-col-odd' : 'att-col-even');
                                return `<th class="${cls}">풍속</th>`;
                            }).join('');
                            if (needsWind) {
                                return `<tr><th rowspan="2">순위</th><th rowspan="2">순번</th><th style="text-align:left;">성명</th>${attHeaders}<th class="att-col-best" rowspan="2">기록</th><th rowspan="2" style="width:65px;" title="DNS/DNF/DQ/NM">상태</th></tr><tr><th style="text-align:left;">소속</th>${windHeaders}</tr>`;
                            } else {
                                return `<tr><th>순위</th><th>순번</th><th style="text-align:left;">성명</th><th style="text-align:left;">소속</th>${attHeaders}<th class="att-col-best">기록</th><th style="width:65px;" title="DNS/DNF/DQ/NM">상태</th></tr>`;
                            }
                        })()}
                    </thead>
                    <tbody>${sorted.map((r, rowIdx) => {
                        const cls = top8.has(r.event_entry_id) ? 'top8-highlight' : '';
                        const zebraCls = needsWind ? '' : (rowIdx % 2 === 1 ? 'field-row-odd' : '');
                        // === ROW 1: Name + Distance records ===
                        // DNS/DNF/DQ 는 시도 입력이 의미 없어 잠그지만, NM(파울/패스로 유효기록 없음)은
                        // 선수가 시기를 치른 상태라 수정 가능해야 함 → NM 은 입력칸을 잠그지 않는다.
                        // (NM 자동판정이 입력칸을 잠가 패스를 실제 기록으로 못 고치던 deadlock 해결)
                        const isStatusDisabled = !!r.status_code && r.status_code !== 'NM';
                        let distCells = '';
                        for (let i = 1; i <= maxAttempts; i++) {
                            const v = r.attempts[i];
                            const hasVal = v !== undefined && v !== null;
                            const isFoul = hasVal && v === 0;
                            const isPass = hasVal && v === -1;
                            const isActive = state._activeFieldCell
                                && state._activeFieldCell.entryId === r.event_entry_id
                                && state._activeFieldCell.attempt === i;
                            const attColCls = (i === 1 ? 'att-col-first ' : '') + (i % 2 === 1 ? 'att-col-odd' : 'att-col-even');
                            if (isStatusDisabled) {
                                distCells += `<td class="attempt-cell ${attColCls}" style="opacity:0.3;text-align:center;">—</td>`;
                            } else if (isActive && !isView) {
                                distCells += `<td class="attempt-cell attempt-cell-editing ${attColCls}" data-entry="${r.event_entry_id}" data-attempt="${i}">
                                    <input class="field-dist-input" type="text" inputmode="decimal" data-eid="${r.event_entry_id}" data-att="${i}" data-row="${rowIdx}"
                                        value="${hasVal && !isFoul && !isPass ? v.toFixed(2) : (isPass ? '-' : '')}" placeholder="0.00 / X / -"
                                        onkeydown="fieldInlineKeydown(event,this)" oninput="fieldInlineChange(this)" onblur="fieldInlineBlur(this)" onfocus="this.select()" autofocus>
                                    <button class="btn btn-xs btn-danger foul-inline-btn" onclick="fieldInlineFoul(${r.event_entry_id},${i})" title="파울 (X)">X</button>
                                    <button class="btn btn-xs btn-ghost foul-inline-btn" onclick="fieldInlinePass(${r.event_entry_id},${i})" title="패스 (‑)">‑</button>
                                </td>`;
                            } else {
                                let display = '';
                                if (hasVal) {
                                    if (isFoul) display = '<span class="foul-mark">X</span>';
                                    else if (isPass) display = '<span class="pass-mark">‑</span>';
                                    else display = formatHeight(v);
                                }
                                const clickAttr = isView ? '' : `onclick="activateFieldCell(${r.event_entry_id},${i})"`;
                                const dblClickAttr = isView ? '' : `ondblclick="fieldDblClickFoul(${r.event_entry_id},${i})"`;
                                distCells += `<td class="attempt-cell ${attColCls}" data-entry="${r.event_entry_id}" data-attempt="${i}" ${clickAttr} ${dblClickAttr}>${display}</td>`;
                            }
                        }
                        // Best display with status badge
                        let bestDisp;
                        if (r.status_code) {
                            bestDisp = `<span class="sc-badge sc-${r.status_code}">${r.status_code}</span>`;
                        } else if (r.isNM) {
                            bestDisp = '<span class="nm-mark">NM</span>';
                        } else {
                            bestDisp = r.best != null ? `<span class="best-mark">${r.best.toFixed(2)}</span>` : '<span class="no-rank">—</span>';
                        }
                        // Rank display
                        const rankDisp = r.status_code ? `<span class="sc-badge sc-${r.status_code}">${r.status_code}</span>` :
                            (r.isNM ? '<span class="nm-mark">NM</span>' : (r.rank != null ? r.rank : '<span class="no-rank">—</span>'));
                        // Status dropdown
                        const scCell = `<td><select class="sc-select" data-eid="${r.event_entry_id}" onchange="setFieldDistStatusCode(this)" title="DNS=불출전, DNF=미완주, DQ=실격, NM=기록없음" ${r._isNoShow ? 'disabled' : ''}>
                            <option value="">—</option><option value="DNS" ${r.status_code==='DNS'?'selected':''}>DNS</option>
                            <option value="DNF" ${r.status_code==='DNF'?'selected':''}>DNF</option>
                            <option value="DQ" ${r.status_code==='DQ'?'selected':''}>DQ</option>
                            <option value="NM" ${r.status_code==='NM'?'selected':''}>NM</option>
                        </select></td>`;

                        // === ROW 2: Team + Wind values ===
                        let windCells = '';
                        for (let i = 1; i <= maxAttempts; i++) {
                            const wAttColCls = (i === 1 ? 'att-col-first ' : '') + (i % 2 === 1 ? 'att-col-odd' : 'att-col-even');
                            if (isStatusDisabled) {
                                windCells += `<td class="wind-cell ${wAttColCls}" style="opacity:0.3;">—</td>`;
                                continue;
                            }
                            const v = r.attempts[i];
                            const hasVal = v !== undefined && v !== null;
                            const isFoul = hasVal && v === 0;
                            const isPass = hasVal && v === -1;
                            const isActiveWind = state._activeWindCell
                                && state._activeWindCell.entryId === r.event_entry_id
                                && state._activeWindCell.attempt === i;
                            if (needsWind) {
                                if (isActiveWind && !isView) {
                                    windCells += `<td class="wind-cell wind-cell-editing ${wAttColCls}">
                                        <input class="field-wind-input-2row" type="number" step="0.1" data-eid="${r.event_entry_id}" data-att="${i}"
                                            value="${r.attWind && r.attWind[i] != null ? r.attWind[i] : ''}" placeholder="±0.0"
                                            onkeydown="fieldWindKeydown2(event,this)" onblur="windCellBlur(this)" onfocus="this.select()" autofocus>
                                    </td>`;
                                } else {
                                    // 기록(거리) 입력 전에도 풍속 먼저 입력 가능 — 풍속계가 먼저 나오는 현장 순서
                                    let wDisp = '';
                                    if (!isFoul && !isPass && r.attWind && r.attWind[i] != null) {
                                        wDisp = formatWind(r.attWind[i]);
                                    }
                                    const wClickAttr = (isView || isFoul || isPass) ? '' : `onclick="activateWindCell(${r.event_entry_id},${i})"`;
                                    windCells += `<td class="wind-cell ${wAttColCls}" ${wClickAttr}>${wDisp}</td>`;
                                }
                            } else {
                                windCells += `<td class="wind-cell ${wAttColCls}"></td>`;
                            }
                        }
                        const bestWindDisp = (!r.status_code && r.bestWind != null && needsWind) ? formatWind(r.bestWind) : '';

                        if (needsWind) {
                            const windZebraCls = rowIdx % 2 === 1 ? 'field-row-odd' : '';
                            const windScCell = `<td rowspan="2"><select class="sc-select" data-eid="${r.event_entry_id}" onchange="setFieldDistStatusCode(this)" title="DNS=불출전, DNF=미완주, DQ=실격, NM=기록없음" ${r._isNoShow ? 'disabled' : ''}>
                                <option value="">—</option><option value="DNS" ${r.status_code==='DNS'?'selected':''}>DNS</option>
                                <option value="DNF" ${r.status_code==='DNF'?'selected':''}>DNF</option>
                                <option value="DQ" ${r.status_code==='DQ'?'selected':''}>DQ</option>
                                <option value="NM" ${r.status_code==='NM'?'selected':''}>NM</option>
                            </select></td>`;
                            return `<tr class="field-row1 ${cls} ${windZebraCls} ${r.status_code ? 'row-status-code' : ''}">
                                <td rowspan="2">${rankDisp}</td>
                                <td rowspan="2">${r.lane_number || '—'}</td>
                                <td class="name-cell">${jointBadgeHTML(r)}<strong>${r.name}</strong> <span class="bib-tag">#${bib(r.bib_number)}</span></td>
                                ${distCells}
                                <td rowspan="2" class="best-cell att-col-best">${bestDisp}<div class="best-wind">${bestWindDisp}</div></td>
                                ${windScCell}
                            </tr>
                            <tr class="field-row2 ${cls} ${windZebraCls} ${r.status_code ? 'row-status-code' : ''}">
                                <td class="team-cell">${r.team || ''}</td>
                                ${windCells}
                            </tr>`;
                        } else {
                            return `<tr class="${cls} ${zebraCls} ${r.status_code ? 'row-status-code' : ''}">
                                <td>${rankDisp}</td>
                                <td>${r.lane_number || '—'}</td>
                                <td class="name-cell">${jointBadgeHTML(r)}<strong>${r.name}</strong> <span class="bib-tag">#${bib(r.bib_number)}</span></td>
                                <td class="team-cell">${r.team || ''}</td>
                                ${distCells}
                                <td class="best-cell att-col-best">${bestDisp}</td>
                                ${scCell}
                            </tr>`;
                        }
                    }).join('')}</tbody>
                </table>
            </div>
            <div class="field-ranking-panel">
                <h3>실시간 순위</h3>
                ${ranked.length === 0 ? '<div class="empty-state">기록 없음</div>' :
                    ranked.map(r => `<div class="ranking-item ${top8.has(r.event_entry_id) ? 'top8' : ''}">
                        <span class="ranking-rank">${r.rank}</span>
                        <span class="ranking-name">${r.name} #${bib(r.bib_number)}</span>
                        <span class="ranking-best">${r.best.toFixed(2)}m${r.bestWind != null && needsWind ? ' (' + formatWind(r.bestWind) + ')' : ''}</span>
                    </div>`).join('')}
            </div>
        </div>`;

    // Auto-focus the active input if it exists
    const activeInput = content.querySelector('.field-dist-input');
    if (activeInput) setTimeout(() => activeInput.focus(), 30);
}

// ============================================================
// 필드 기록카드 업로드 (사진/xlsx → AI 전사 → 표에서 수정 → 저장) — public/field-card-upload.js
// 종목·조는 현재 화면으로 고정, 선수는 배번으로 매칭. 관리자 키 또는 운영키 필요.
// ============================================================
function openFieldCardUpload() {
    const evt = state.selectedEvent, hid = state.heatId;
    if (!evt || !hid) { uiAlert('종목과 조를 먼저 선택하세요.'); return; }
    if (typeof FieldCardUpload === 'undefined') { uiAlert('업로드 모듈이 로드되지 않았습니다. 페이지를 새로고침해 주세요.'); return; }
    let key = localStorage.getItem('pace_admin_key') || sessionStorage.getItem('admin_key') || localStorage.getItem('admin_key')
        || localStorage.getItem('op_key') || localStorage.getItem('accessKey') || '';
    if (!key) { key = prompt('운영키 또는 관리자 키를 입력하세요'); if (!key) return; localStorage.setItem('op_key', key); }
    const heat = (state.heats || []).find(h => h.id === hid);
    FieldCardUpload.open({
        competitionId: evt.competition_id, heatId: hid, key,
        eventName: evt.name, gender: evt.gender, division: evt.division || '', roundType: evt.round_type,
        heatNumber: heat ? heat.heat_number : '', category: evt.category,
        needsWind: requiresWindMeasurement(evt.name, 'field_distance'),
        onSaved: async () => {
            if (evt.category === 'field_height') await loadFieldHeightData();
            else await loadFieldDistanceData();
        },
    });
}

function getTop8Ids(rows) {
    // WA TR 25.6 — 8위 동률은 두 번째·세 번째 기록으로 가리고, 끝까지 같으면 모두 진출 (공용 모듈)
    //   예전엔 최고 기록만 같으면 전부 포함시켜, 규정상 탈락인 선수에게도 4~6차 시기를 열어 줬다.
    return PaceRanking.topNIds(rows.map(r => ({ event_entry_id: r.event_entry_id, best: r.best, sortedValid: r.sortedValid || (r.best != null ? [r.best] : []) })), 8);
}

// ============================================================
// Field Distance — Inline Cell Editing
// ============================================================

function activateFieldCell(entryId, attempt) {
    if (state.fieldMode === 'view') return;
    state._activeFieldCell = { entryId, attempt };
    state._activeWindCell = null;
    renderFieldDistanceContent();
}

function deactivateFieldCell() {
    if (!state._activeFieldCell) return;
    state._activeFieldCell = null;
    renderFieldDistanceContent();
}

function activateWindCell(entryId, attempt) {
    if (state.fieldMode === 'view') return;
    state._activeWindCell = { entryId, attempt };
    state._activeFieldCell = null;
    renderFieldDistanceContent();
}

function deactivateWindCell() {
    if (!state._activeWindCell) return;
    state._activeWindCell = null;
    renderFieldDistanceContent();
}

// Wind cell Enter/Escape handler for 2-row layout
function fieldWindKeydown2(e, windInp) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const eid = +windInp.dataset.eid;
        const att = +windInp.dataset.att;
        const windVal = windInp.value.trim();
        if (windVal) {
            const wind = parseFloat(windVal);
            if (!isNaN(wind)) {
                saveFieldWind(eid, att, wind);
                return;
            }
        }
        deactivateWindCell();
    } else if (e.key === 'Escape') {
        e.preventDefault();
        deactivateWindCell();
    } else if (e.key === 'Tab') {
        e.preventDefault();
        const eid = +windInp.dataset.eid;
        const att = +windInp.dataset.att;
        const windVal = windInp.value.trim();
        if (windVal) {
            const wind = parseFloat(windVal);
            if (!isNaN(wind)) saveFieldWind(eid, att, wind);
        }
        // Move to next wind cell
        advanceWindCell(eid, att, e.shiftKey);
    }
}

function windCellBlur(windInp) {
    setTimeout(() => {
        const active = document.activeElement;
        if (active && active.classList.contains('field-wind-input-2row')) return;
        const windVal = windInp.value.trim();
        if (windVal) {
            const eid = +windInp.dataset.eid;
            const att = +windInp.dataset.att;
            const wind = parseFloat(windVal);
            if (!isNaN(wind)) { saveFieldWind(eid, att, wind); return; }
        }
        deactivateWindCell();
    }, 100);
}

function advanceWindCell(currentEntryId, currentAttempt, reverse) {
    const sorted = getSortedFieldEntries();
    const cells = [];
    sorted.forEach(r => {
        for (let a = 1; a <= 6; a++) {
            if (r.attempts[a] != null && r.attempts[a] > 0) cells.push({ entryId: r.event_entry_id, attempt: a });
        }
    });
    const idx = cells.findIndex(c => c.entryId === currentEntryId && c.attempt === currentAttempt);
    const next = reverse ? idx - 1 : idx + 1;
    if (next >= 0 && next < cells.length) {
        activateWindCell(cells[next].entryId, cells[next].attempt);
    } else {
        deactivateWindCell();
    }
}

function setupFieldClickOutside() {
    document.addEventListener('click', (e) => {
        // Independent field distance
        if (state._activeFieldCell) {
            if (!e.target.closest('.field-dist-input') && !e.target.closest('.attempt-cell')) deactivateFieldCell();
        }
        // Wind cell
        if (state._activeWindCell) {
            if (!e.target.closest('.field-wind-input-2row') && !e.target.closest('.wind-cell')) deactivateWindCell();
        }
        // Combined sub-field distance
        if (_cSubFieldActive) {
            if (!e.target.closest('.field-dist-input') && !e.target.closest('.attempt-cell')) _cSubFieldDeactivate();
        }
        // Combined sub-field wind
        if (_cSubFieldWindActive) {
            if (!e.target.closest('.field-wind-input-2row') && !e.target.closest('.wind-cell')) _cSubFieldWindDeactivate();
        }
    });
}

function fieldInlineKeydown(e, inp) {
    const eid = +inp.dataset.eid;
    const att = +inp.dataset.att;

    if (e.key === 'Enter') {
        e.preventDefault();
        const val = inp.value.trim();
        // Empty input = clear/delete existing result for this attempt
        if (!val) {
            fieldInlineClear(eid, att);
            return;
        }
        // Check for foul input: 'f', 'F', 'x', 'X'
        if (/^[fFxX]$/.test(val)) {
            fieldInlineFoul(eid, att);
            return;
        }
        // Check for pass input: '-'
        if (val === '-') {
            fieldInlinePass(eid, att);
            return;
        }
        const dist = parseFloat(val);
        if (isNaN(dist) || dist < 0) {
            inp.classList.add('error');
            setTimeout(() => inp.classList.remove('error'), 1000);
            return;
        }
        saveFieldInline(eid, att, dist);
    } else if (e.key === 'Escape') {
        e.preventDefault();
        deactivateFieldCell();
    } else if (e.key === 'Tab') {
        e.preventDefault();
        const val = inp.value.trim();
        if (val) {
            if (/^[fFxX]$/.test(val)) { fieldInlineFoul(eid, att); return; }
            if (val === '-') { fieldInlinePass(eid, att); return; }
            const dist = parseFloat(val);
            if (!isNaN(dist) && dist >= 0) { saveFieldInline(eid, att, dist); return; }
        }
        advanceFieldCell(eid, att, e.shiftKey);
    }
}

function advanceFieldCell(currentEntryId, currentAttempt, reverse) {
    const sorted = getSortedFieldEntries();
    const cells = [];
    sorted.forEach(r => {
        for (let a = 1; a <= 6; a++) cells.push({ entryId: r.event_entry_id, attempt: a });
    });
    const idx = cells.findIndex(c => c.entryId === currentEntryId && c.attempt === currentAttempt);
    const next = reverse ? idx - 1 : idx + 1;
    if (next >= 0 && next < cells.length) {
        state._activeFieldCell = cells[next];
        renderFieldDistanceContent();
    } else {
        deactivateFieldCell();
    }
}

function getSortedFieldEntries() {
    const entries = state.heatEntries;
    const results = state.results;
    const rows = entries.map(e => {
        const er = results.filter(r => r.event_entry_id === e.event_entry_id);
        const att = {};
        er.forEach(r => { if (r.attempt_number != null) att[r.attempt_number] = r.distance_meters; });
        const valid = Object.values(att).filter(d => d != null && d > 0);
        const best = valid.length > 0 ? Math.max(...valid) : null;
        return { ...e, attempts: att, best };
    });
    return state.fieldMode === 'view'
        ? [...rows].sort((a, b) => {
            const ra = rows.find(x => x.event_entry_id === a.event_entry_id);
            const rb = rows.find(x => x.event_entry_id === b.event_entry_id);
            if (ra?.best != null && rb?.best != null) return rb.best - ra.best;
            if (ra?.best != null) return -1;
            return 1;
        })
        : [...rows].sort((a, b) => +(a.bib_number||0) - +(b.bib_number||0));
}

// Wind input keydown for field distance — Enter saves distance+wind together
function fieldWindKeydown(e, windInp) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const eid = +windInp.dataset.eid;
        const att = +windInp.dataset.att;
        // Find the distance input in the same cell
        const distInp = windInp.closest('td').querySelector('.field-dist-input');
        if (distInp) {
            const val = distInp.value.trim();
            if (val && !/^[fFxX-]$/.test(val)) {
                const dist = parseFloat(val);
                if (!isNaN(dist) && dist >= 0) {
                    saveFieldInline(eid, att, dist);
                    return;
                }
            }
        }
        // If no valid distance, just save wind on existing result
        const windVal = windInp.value.trim();
        if (windVal) {
            const wind = parseFloat(windVal);
            if (!isNaN(wind)) {
                saveFieldWind(eid, att, wind);
            }
        }
    } else if (e.key === 'Escape') {
        e.preventDefault();
        deactivateFieldCell();
    }
}

// Save only wind for an existing field distance result
async function saveFieldWind(entryId, attempt, wind) {
    if (!confirmCompletedEdit()) return;
    try {
        // 기록이 아직 없어도 풍속만 먼저 저장 가능 (distance_meters 미전송 → 기존값 유지 / 신규는 NULL)
        const hid = getSaveHeatId(entryId); // [JOINT]
        await API.upsertResult({ heat_id: hid, event_entry_id: entryId, attempt_number: attempt, wind });
        let allResults = await API.getResults(state.heatId);
        if (isJointMode()) {
            const extraR = await fetchJointExtraResults();
            allResults = allResults.concat(extraR);
        }
        state.results = allResults;
        state._activeWindCell = null;
        state._activeFieldCell = null;
        showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 풍속 저장');
        renderFieldDistanceContent();
    } catch (err) { _recSaveFailed('풍속', err, true); }
}

async function saveFieldInline(entryId, attempt, distance) {
    if (!confirmCompletedEdit()) return;
    // In 2-row layout, wind is entered separately in the wind row
    // Check if there's an existing wind value for this attempt
    const existingResult = state.results.find(r => r.event_entry_id === entryId && r.attempt_number === attempt);
    const wind = existingResult ? (existingResult.wind ?? null) : null;

    try {
        const hid = getSaveHeatId(entryId); // [JOINT]
        // ─── 옵티미스틱: 서버 호출 전에 화면에 먼저 반영 (오프라인에서도 즉시 보이게)
        _optimisticUpsertResult(entryId, attempt, { heat_id: hid, distance_meters: distance, wind, status_code: '' });
        state._activeFieldCell = null;
        state._activeWindCell = null;
        renderFieldDistanceContent();

        const resp = await API.upsertResult({ heat_id: hid, event_entry_id: entryId, attempt_number: attempt, distance_meters: distance, wind, expected_updated_at: _expUpd(entryId, attempt) });
        if (_isStale(resp)) { await _onStale(); try { renderFieldDistanceContent(); } catch (e) {} return; }
        if (isOfflineResp(resp)) {
            showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 로컬 저장 (오프라인)');
        } else {
            // 온라인: 서버에서 fresh 데이터로 reconcile
            let allResults = await API.getResults(state.heatId);
            if (isJointMode()) {
                const extraR = await fetchJointExtraResults();
                allResults = allResults.concat(extraR);
            }
            state.results = allResults;
            renderFieldDistanceContent();
            showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 기록 저장');
        }
        // If wind measurement needed and distance valid but no wind, auto-activate wind cell
        const needsWind = requiresWindMeasurement(state.selectedEvent?.name, 'field_distance');
        if (needsWind && distance > 0 && wind == null) {
            setTimeout(() => activateWindCell(entryId, attempt), 50);
        }
        if (state.selectedEvent && state.selectedEvent.parent_event_id) await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
        renderAuditLog();
    } catch (err) {
        if (err && err.error === 'CONFLICT_STALE') { await _onStale(); try { renderFieldDistanceContent(); } catch (e) {} return; }
        _recSaveFailed('기록', err, true);
    }
}

// Show wind warning when valid distance is entered without wind
function showWindWarning(entryId, attempt) {
    let notice = document.getElementById('wind-warning-notice');
    if (!notice) {
        notice = document.createElement('div');
        notice.id = 'wind-warning-notice';
        document.body.appendChild(notice);
    }
    notice.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#d97706;" class="ui-emoji"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> 풍속을 입력하세요!';
    notice.style.display = 'block';
    notice.style.opacity = '1';
    setTimeout(() => { notice.style.opacity = '0'; setTimeout(() => { notice.style.display = 'none'; }, 300); }, 1500);
}

async function fieldInlineFoul(entryId, attempt) {
    if (!confirmCompletedEdit()) return;
    try {
        const hid = getSaveHeatId(entryId); // [JOINT]
        // ─── 옵티미스틱: 0 = 파울
        _optimisticUpsertResult(entryId, attempt, { heat_id: hid, distance_meters: 0, status_code: '' });
        state._activeFieldCell = null;
        renderFieldDistanceContent();

        const resp = await API.upsertResult({ heat_id: hid, event_entry_id: entryId, attempt_number: attempt, distance_meters: 0 });
        if (!isOfflineResp(resp)) {
            let allResults = await API.getResults(state.heatId);
            if (isJointMode()) {
                const extraR = await fetchJointExtraResults();
                allResults = allResults.concat(extraR);
            }
            state.results = allResults;
            renderFieldDistanceContent();
        }
        showFoulNotice();
        if (state.selectedEvent && state.selectedEvent.parent_event_id) await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
        renderAuditLog();
    } catch (err) {
        console.error('fieldInlineFoul error:', err);
    }
}

// Double-click on a cell to mark as foul (X)
async function fieldDblClickFoul(entryId, attempt) {
    if (state.fieldMode === 'view') return;
    try {
        const hid = getSaveHeatId(entryId); // [JOINT]
        // ─── 옵티미스틱
        _optimisticUpsertResult(entryId, attempt, { heat_id: hid, distance_meters: 0, status_code: '' });
        state._activeFieldCell = null;
        renderFieldDistanceContent();

        const resp = await API.upsertResult({ heat_id: hid, event_entry_id: entryId, attempt_number: attempt, distance_meters: 0 });
        if (!isOfflineResp(resp)) {
            let allResults = await API.getResults(state.heatId);
            if (isJointMode()) {
                const extraR = await fetchJointExtraResults();
                allResults = allResults.concat(extraR);
            }
            state.results = allResults;
            renderFieldDistanceContent();
        }
        showFoulNotice();
        if (state.selectedEvent && state.selectedEvent.parent_event_id) await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
        renderAuditLog();
    } catch (err) { _recSaveFailed('파울', err, true); }
}

// Show foul notice banner
function showFoulNotice() {
    showToast('파울 (X) 처리됨', 'warning');
}

// Show foul notice when x or - is typed in field input
function fieldInlineChange(inp) {
    const val = inp.value.trim().toLowerCase();
    if (val === 'x' || val === 'f') {
        inp.style.borderColor = 'var(--danger)';
        inp.style.background = 'var(--danger-light)';
    } else if (val === '-') {
        inp.style.borderColor = 'var(--text-muted)';
        inp.style.background = '#F1EFEA';
    } else {
        inp.style.borderColor = '';
        inp.style.background = '';
    }
}

// Auto-save on blur (Method A) — save field distance when input loses focus
function fieldInlineBlur(inp) {
    setTimeout(() => {
        const activeEl = document.activeElement;
        // If focus moved to a button in the same cell (foul/pass), don't save yet
        if (activeEl && activeEl.closest && activeEl.closest('td') === inp.closest('td')) return;
        const val = inp.value.trim();
        if (!val) return; // empty = ignore
        const eid = +inp.dataset.eid;
        const att = +inp.dataset.att;
        // Check for foul input
        if (/^[fFxX]$/.test(val)) {
            fieldInlineFoul(eid, att);
            return;
        }
        // Check for pass input
        if (val === '-') {
            fieldInlinePass(eid, att);
            return;
        }
        const dist = parseFloat(val);
        if (isNaN(dist) || dist < 0) return; // invalid = ignore
        saveFieldInline(eid, att, dist);
    }, 100);
}

// Clear/delete result for a specific attempt (empty input + Enter)
async function fieldInlineClear(entryId, attempt) {
    if (!confirmCompletedEdit()) return;
    try {
        const hid = getSaveHeatId(entryId); // [JOINT]
        // ─── 옵티미스틱: state 에서 해당 result 제거
        const idx = state.results.findIndex(r => r.event_entry_id === entryId && r.attempt_number === attempt);
        if (idx >= 0) state.results.splice(idx, 1);
        state._activeFieldCell = null;
        renderFieldDistanceContent();

        const resp = await API.deleteResult({ heat_id: hid, event_entry_id: entryId, attempt_number: attempt });
        if (!isOfflineResp(resp)) {
            let allResults = await API.getResults(state.heatId);
            if (isJointMode()) {
                const extraR = await fetchJointExtraResults();
                allResults = allResults.concat(extraR);
            }
            state.results = allResults;
            renderFieldDistanceContent();
        }
        showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 기록 삭제');
        if (state.selectedEvent && state.selectedEvent.parent_event_id) await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
        renderAuditLog();
    } catch (err) {
        // If 404 (no result to delete), just deactivate
        state._activeFieldCell = null;
        renderFieldDistanceContent();
    }
}

// Pass entry for field distance events (record as -1 to distinguish from foul=0)
async function fieldInlinePass(entryId, attempt) {
    if (!confirmCompletedEdit()) return;
    try {
        const hid = getSaveHeatId(entryId); // [JOINT]
        // ─── 옵티미스틱: -1 = 패스
        _optimisticUpsertResult(entryId, attempt, { heat_id: hid, distance_meters: -1, status_code: '' });
        state._activeFieldCell = null;
        renderFieldDistanceContent();

        const resp = await API.upsertResult({ heat_id: hid, event_entry_id: entryId, attempt_number: attempt, distance_meters: -1 });
        if (!isOfflineResp(resp)) {
            let allResults = await API.getResults(state.heatId);
            if (isJointMode()) {
                const extraR = await fetchJointExtraResults();
                allResults = allResults.concat(extraR);
            }
            state.results = allResults;
            renderFieldDistanceContent();
        }
        showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 패스 처리');
        if (state.selectedEvent && state.selectedEvent.parent_event_id) await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
        renderAuditLog();
    } catch (err) {
        console.error('fieldInlinePass error:', err);
    }
}

// Keep modal setup for backward compat but it's no longer the primary input
let modalState = { eventEntryId: null, entry: null, attempts: {} };
function setupFieldModal() { /* No longer used — inline editing replaces modal */ }

// ============================================================
// FIELD HEIGHT DETAIL — redesigned: empty start, add-height button, O/X/- toggle
// ============================================================
// 수직도약 순위결정전(동기록) — RANK 칸에 직접 입력한 순위 저장
async function saveHeightManualRank(inp) {
    if (!confirmCompletedEdit()) return;
    const eid = +inp.dataset.eid;
    const raw = (inp.value || '').trim();
    const val = raw === '' ? null : parseInt(raw);
    if (raw !== '' && (isNaN(val) || val < 1)) { showToast('순위는 1 이상의 숫자로 입력하세요.', 'error'); return; }
    try {
        await API.setManualRank(eid, val);
        // 새 순위로 정렬 반영
        if (state.selectedEvent) await renderFieldHeightDetail(state.selectedEvent);
    } catch (e) {
        showToast((e && (e.error || e.message)) || '순위 저장 실패', 'error');
    }
}

async function renderFieldHeightDetail(evt) {
    let parentLink = '';
    if (evt.parent_event_id) {
        const pe = state.events.find(e => e.id === evt.parent_event_id);
        parentLink = `<div class="parent-link-bar"><span class="sub-event-tag">혼성 세부종목</span>
            <a href="/record.html?event_id=${evt.parent_event_id}" class="btn btn-sm btn-outline">${uiChevron('left', 12)} ${pe ? pe.name : '종합경기'} 현황</a></div>`;
    }

    let heatTabs = state.heats.map((h, i) =>
        `<button class="heat-tab ${i === 0 ? 'active' : ''}" data-heat-id="${h.id}" onclick="switchFieldHeat(${h.id}, this)">${heatLabel(h)}</button>`
    ).join('');

    // Reset bar height state — start empty, heights come from data
    state._heightBarList = [];

    document.getElementById('record-detail').innerHTML = `
        <div class="cr-detail-header">
            <h3>${evt.name} <span class="page-sub">${fmtRound(evt.round_type)}</span></h3>
            <div style="display:flex;gap:6px;align-items:center;">
                <span class="context-badge">${evt.gender === 'M' ? '남자' : evt.gender === 'F' ? '여자' : '혼성'}</span>
                <button class="btn btn-sm btn-outline" onclick="openFieldZoomModal()" title="확대 보기 (PC/태블릿)" style="font-size:12px;padding:4px 10px;">확대</button>
            </div>
        </div>
        ${buildVideoLinkHTML(evt)}
        ${parentLink}
        ${buildJointInfoHTML()}
        <div class="heat-tabs">${heatTabs}</div>
        <div class="height-controls">
            <label>높이 추가:</label>
            <input type="number" id="height-bar-input" step="0.01" min="0" placeholder="예: 2.10" value="">
            <button class="btn btn-primary btn-sm" onclick="addBarHeight()">추가</button>
            <button class="btn btn-outline btn-sm" onclick="addBarHeightPlus5()">+5cm</button>
        </div>
        <div id="height-content"></div>
        <div class="track-actions" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px;">
            <button class="btn btn-primary btn-sm" onclick="saveHeightAndReload()" title="현재 기록 상태를 확인하고 새로고침합니다">기록 저장</button>
            <button class="btn btn-outline btn-sm" onclick="resetSubEventResults(${evt.id}, '${evt.name}')" title="이 종목의 모든 기록을 초기화합니다" style="color:#B4232C;">기록 초기화</button>
            ${_buildCompleteUI(evt)}
        </div>`;

    if (state.heats.length > 0) {
        state.heatId = state.heats[0].id;
        await loadFieldHeightData();
    }
    loadEventVideoButtons();
}

function addBarHeight() {
    const inp = document.getElementById('height-bar-input');
    const val = parseFloat(inp.value);
    if (isNaN(val) || val <= 0) { inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1000); return; }
    const rounded = Math.round(val * 100) / 100;
    if (!state._heightBarList.includes(rounded)) {
        state._heightBarList.push(rounded);
        state._heightBarList.sort((a, b) => a - b);
    }
    state.currentBarHeight = rounded;
    inp.value = '';
    renderHeightContent();
}

function addBarHeightPlus5() {
    const last = state._heightBarList.length > 0 ? state._heightBarList[state._heightBarList.length - 1] : (state.currentBarHeight || 2.05);
    const next = Math.round((last + 0.05) * 100) / 100;
    if (!state._heightBarList.includes(next)) {
        state._heightBarList.push(next);
        state._heightBarList.sort((a, b) => a - b);
    }
    state.currentBarHeight = next;
    document.getElementById('height-bar-input').value = '';
    renderHeightContent();
}

async function deleteBarHeight(barHeight) {
    const h = parseFloat(barHeight);
    // Check if any attempts recorded at this height
    const attemptsAtHeight = (state.heightAttempts || []).filter(a => a.bar_height === h);
    if (attemptsAtHeight.length > 0) {
        if (!await uiConfirm(`${formatHeight(h)}에 ${attemptsAtHeight.length}개의 시기 기록이 있습니다.\n이 높이와 모든 기록을 삭제하시겠습니까?`)) return;
        // Delete from server
        try {
            const key = localStorage.getItem('op_key') || await uiPrompt('운영키를 입력하세요');
            if (!key) return;
            // [JOINT] 합동 모드면 모든 멤버 대회 heat 에서 동시에 삭제
            await api('POST', '/api/height-attempts/delete-bar', { heat_id: state.heatId, bar_height: h, admin_key: key });
            if (isJointMode()) {
                const currentHeat = state.heats?.find(hh => hh.id === state.heatId);
                const curHeatNum = currentHeat ? currentHeat.heat_number : null;
                for (const m of _jointOtherMembers()) {
                    try {
                        const mHeatId = await _getMemberHeatId(m.event_id, curHeatNum);
                        if (mHeatId) await api('POST', '/api/height-attempts/delete-bar', { heat_id: mHeatId, bar_height: h, admin_key: key });
                    } catch (err) { console.warn('[joint] delete-bar failed for', m.event_id, err); }
                }
            }
        } catch (err) { uiAlert('삭제 실패: ' + (err.error || '')); return; }
    }
    // Remove from local bar list
    state._heightBarList = state._heightBarList.filter(x => x !== h);
    let allHeightAttempts = await API.getHeightAttempts(state.heatId);
    if (isJointMode()) {
        const extraH = await fetchJointExtraHeightAttempts();
        allHeightAttempts = allHeightAttempts.concat(extraH);
    }
    state.heightAttempts = allHeightAttempts;
    renderHeightContent();
}

async function saveHeightAndReload() {
    // ─── 단순 reload (2026-05 리빌드): 옵티미스틱 머지 없이 서버에서 통째 가져온다.
    //     클릭마다 동기 저장이므로 진행 중인 요청이 끝났다는 가정 하에 호출.
    //     셀별 직렬화 락에 의해 진행 중 요청은 이미 큐잉되어 차례로 끝나가는 중.
    try {
        let fresh = await API.getHeightAttempts(state.heatId);
        if (isJointMode()) {
            const extraH = await fetchJointExtraHeightAttempts();
            fresh = fresh.concat(extraH);
        }
        state.heightAttempts = fresh;
        renderHeightContent();
    } catch (e) {
        console.error('saveHeightAndReload error:', e);
    }
    const btn = document.querySelector('.track-actions .btn-primary');
    if (btn) { const orig = btn.textContent; btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 저장됨'; btn.disabled = true; setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 1200); }
}

// Legacy compat
function setBarHeight() {
    state.currentBarHeight = parseFloat(document.getElementById('height-bar-input').value) || 2.10;
}
function raiseBar() {
    state.currentBarHeight = Math.round((state.currentBarHeight + 0.05) * 100) / 100;
    const inp = document.getElementById('height-bar-input');
    if (inp) inp.value = state.currentBarHeight.toFixed(2);
}

async function loadFieldHeightData() {
    // ─── 단순 reload (2026-05 리빌드):
    //     옵티미스틱 머지를 완전히 제거. 서버 응답을 그대로 신뢰.
    //     toggleHeightMark 가 셀별 직렬화 + 동기 reload 패턴으로 동작하므로,
    //     이 함수가 호출되는 시점에는 직전 저장이 이미 끝나 있어 race 가 발생할 수 없음.
    const _hid = state.heatId, _evId = state.selectedEventId;      // 읽는 사이에 조·종목을 바꿨으면 버린다 (loadTrackHeatData 와 같은 이유)
    if (!_hid) return;
    let allEntries = await API.getHeatEntries(_hid);
    let allResults = await API.getResults(_hid);
    let allHeightAttempts = await API.getHeightAttempts(_hid);
    if (isJointMode()) {
        _attachCurrentEventBadge(allEntries);
        const extra = await fetchJointExtraEntries();
        allEntries = allEntries.concat(extra);
        const extraR = await fetchJointExtraResults();
        allResults = allResults.concat(extraR);
        const extraH = await fetchJointExtraHeightAttempts();
        allHeightAttempts = allHeightAttempts.concat(extraH);
    }
    if (state.heatId !== _hid || state.selectedEventId !== _evId) return;
    state.heatEntries = allEntries.filter(e => e.status === 'checked_in' || e.status === 'no_show');
    state.heightAttempts = allHeightAttempts;
    state.results = allResults;

    const existingHeights = [...new Set(state.heightAttempts.map(a => a.bar_height))].sort((a, b) => a - b);
    const _plan = _progressionOf(state.selectedEvent);   // 관리자가 적은 승상 높이표 (C6)
    state._heightBarList = [...new Set([...(state._heightBarList || []), ...existingHeights, ...(state._heightBarList && state._heightBarList.length ? [] : _plan)])].sort((a, b) => a - b);
    renderHeightContent();
}

function renderHeightContent() {
    const entries = state.heatEntries, attempts = state.heightAttempts;
    const isRank = state.heightMode === 'rank';

    if (entries.length === 0) {
        document.getElementById('height-content').innerHTML = `
            <div class="empty-state" style="padding:30px 0;">
                <div style="font-size:24px;margin-bottom:8px;">∅</div>
                <p style="font-weight:600;">소집이 완료된 선수가 없습니다</p>
                <p style="font-size:12px;color:var(--text-muted);margin-top:4px;">소집실에서 선수 출석 처리를 먼저 진행하세요</p>
                <a href="/callroom.html?event_id=${state.selectedEventId}" class="btn btn-sm btn-primary" style="margin-top:12px;">소집실로 이동</a>
            </div>`;
        return;
    }

    const heights = state._heightBarList && state._heightBarList.length > 0 ? [...state._heightBarList] : [];

    if (heights.length === 0) {
        document.getElementById('height-content').innerHTML = `
            <div class="empty-state" style="padding:20px 0;">
                <p style="font-weight:600;">바 높이를 추가하세요</p>
                <p style="font-size:12px;color:var(--text-muted);margin-top:4px;">위의 '높이 추가' 버튼으로 시작 높이를 입력하세요</p>
            </div>`;
        return;
    }

    const rows = entries.map(e => {
        const ea = attempts.filter(a => a.event_entry_id === e.event_entry_id);
        const hd = {};
        ea.forEach(a => { if (!hd[a.bar_height]) hd[a.bar_height] = {}; hd[a.bar_height][a.attempt_number] = a.result_mark; });
        let best = null, elim = false;
        const isDNS = e.status === 'no_show';
        if (isDNS) elim = true;
        // Check status_code from results table
        let status_code = null;
        if (state.results) {
            const sr = state.results.find(r => r.event_entry_id === e.event_entry_id && r.status_code);
            if (sr) status_code = sr.status_code;
        }
        if (isDNS && !status_code) status_code = 'DNS';
        if (status_code) elim = true;
        // 순위 규칙은 공용 모듈(public/lib/ranking.js, WA TR 26.2·26.8) — 3회 '연속' 실패 탈락, 마지막으로 넘은 높이까지의 실패 수로 카운트백
        const _hs = PaceRanking.heightStats(hd, heights);
        best = _hs.best;
        const totalFails = _hs.totalFails, failsAtBest = _hs.failsAtBest;
        if (_hs.eliminated) elim = true;
        // Auto-detect NM
        const isNM = elim && best == null && !isDNS && !status_code;
        if (isNM && !status_code) status_code = 'NM';
        return { ...e, heightData: hd, bestHeight: best, eliminated: elim, _isNoShow: isDNS, status_code, totalFails, failsAtBest };
    });

    // Ranking logic (always compute for rank column)
    const rankedH = rows.filter(r => r.bestHeight != null).sort((a, b) => {
        if (b.bestHeight !== a.bestHeight) return b.bestHeight - a.bestHeight;
        // Tiebreak: fewer fails at best height first
        if (a.failsAtBest !== b.failsAtBest) return a.failsAtBest - b.failsAtBest;
        // Tiebreak: fewer total fails first
        return a.totalFails - b.totalFails;
    });
    let rk = 1;
    rankedH.forEach((r, i) => {
        r.rank = (i > 0 && rankedH[i - 1].bestHeight === r.bestHeight
            && rankedH[i - 1].failsAtBest === r.failsAtBest
            && rankedH[i - 1].totalFails === r.totalFails)
            ? rankedH[i - 1].rank : rk;
        rk = i + 2;
    });
    rows.forEach(r => {
        if (r.bestHeight == null) r.rank = null;
        else { const f = rankedH.find(x => x.event_entry_id === r.event_entry_id); if (f) r.rank = f.rank; }
    });
    // 수동 순위(순위결정전/동기록 시 직접 입력) override — 계산 순위를 덮어씀
    rows.forEach(r => { if (r.manual_rank != null && r.manual_rank !== '') r.rank = Number(r.manual_rank); });

    // Sort: rank mode puts ranked athletes first by rank, then unranked
    const sorted = isRank
        ? [...rows].sort((a, b) => {
            if (a.rank != null && b.rank != null) return a.rank - b.rank;
            if (a.rank != null) return -1;
            if (b.rank != null) return 1;
            // Both unranked: DNS last, then by lane
            if (a._isNoShow && !b._isNoShow) return 1;
            if (!a._isNoShow && b._isNoShow) return -1;
            return (a.lane_number || 999) - (b.lane_number || 999);
        })
        : rows;

    const sortBtns = `<div class="sort-toggle-bar" style="display:flex;gap:4px;margin-bottom:8px;align-items:center;">
        <span style="font-size:12px;font-weight:700;color:var(--text-muted);">정렬:</span>
        <button class="btn btn-xs ${!isRank ? 'btn-primary' : 'btn-outline'}" onclick="setHeightMode('input')" title="레인 순서">No.순</button>
        <button class="btn btn-xs ${isRank ? 'btn-primary' : 'btn-outline'}" onclick="setHeightMode('rank')" title="순위별 정렬">순위순</button>
        <button class="btn btn-xs btn-outline" style="margin-left:auto;" onclick="openFieldCardUpload()" title="수기 기록카드 사진을 올려 AI 로 전사하고 표에서 확인·수정 후 저장">${PaceIcons.svg('camera', { style: 'margin-right:4px' })}기록카드</button>
    </div>`;

    let hdr = '<th>RANK</th><th>No.</th><th>NAME / BIB</th>';
    heights.forEach(h => { hdr += `<th class="height-col-header" style="font-size:12px;">${formatHeight(h)}<br><button class="btn-bar-delete" onclick="deleteBarHeight(${h})" title="${formatHeight(h)} 삭제">&times;</button></th>`; });
    hdr += '<th>최고</th><th>상태</th>';

    // 높이 열이 늘어나면 표가 화면보다 넓어진다 → 가로 스크롤 래퍼로 감싼다 (없으면 상위 overflow-x:hidden 에 잘려 드래그 불가)
    document.getElementById('height-content').innerHTML = `
        ${sortBtns}
        <div class="matrix-scroll-wrap height-scroll-wrap">
        <table class="data-table field-table height-toggle-table">
            <thead><tr>${hdr}</tr></thead>
            <tbody>${sorted.map(r => {
                let cells = '';
                const hasManualStatus = r.status_code && !r._isNoShow && r.status_code !== 'NM';
                if (r._isNoShow || hasManualStatus) {
                    // DNS/DNF/DQ athlete — show empty disabled cells
                    heights.forEach(() => { cells += '<td class="height-toggle-cell" style="opacity:0.3;text-align:center;">—</td>'; });
                } else {
                    heights.forEach(h => {
                        const hd = r.heightData[h] || {};
                        // WA Rule 30 (단순화):
                        //   · 같은 높이에 O 가 한 번이라도 있으면 → 남은 시도(빈칸)는 불필요 → 자동 비활성화
                        //   · 3 X 이면 탈락(r.eliminated 로 별도 처리)
                        //   · PASS('-') 는 그 차수만 포기 (다음 차수는 계속 활성화)
                        //   · 이미 마크된 셀은 항상 활성화(되돌리기 위해)
                        const hasO = Object.values(hd).includes('O');
                        let cellContent = '<div class="height-attempt-row">';
                        for (let i = 1; i <= 3; i++) {
                            const mark = hd[i] || '';
                            const _normMark = mark === 'PASS' ? '-' : mark;
                            const markCls = _normMark === '-' ? 'mark-pass' : _normMark ? `mark-${_normMark}` : 'mark-empty';
                            // 비활성화: (a) 탈락자의 빈 셀, (b) 같은 높이에 이미 O 있는데 비어있는 셀
                            const isEmpty = !mark;
                            const shouldDisable = (r.eliminated && isEmpty) || (hasO && isEmpty);
                            // busy 표시 (진행 중 클릭)
                            const _busy = _heightCellIsBusy(_heightCellKey(r.event_entry_id, h, i));
                            const busyAttr = _busy ? 'disabled data-busy="1"' : '';
                            const busyCls = _busy ? ' is-busy' : '';
                            const displayMark = _busy ? '…' : (_normMark === '-' ? '-' : (_normMark || '\u00b7'));
                            cellContent += `<button class="height-toggle-btn ${markCls}${busyCls}" onclick="toggleHeightMark(${r.event_entry_id},${h},${i})" ${shouldDisable ? 'disabled' : ''} ${busyAttr} title="${i}차 시도">${displayMark}</button>`;
                        }
                        cellContent += '</div>';
                        cells += `<td class="height-toggle-cell">${cellContent}</td>`;
                    });
                }
                // Rank display — 순위결정전(동기록) 대비 직접 타이핑 가능한 입력칸.
                //   비우면 자동순위로 복귀, 숫자 입력 시 수동 순위로 고정.
                const rankDisp = r.status_code ? `<span class="sc-badge sc-${r.status_code}">${r.status_code}</span>` :
                    `<input class="height-rank-input" type="text" inputmode="numeric" value="${r.rank != null ? r.rank : ''}"
                        data-eid="${r.event_entry_id}" placeholder="—" title="순위결정전 시 직접 입력 (비우면 자동)"
                        onchange="saveHeightManualRank(this)" onfocus="this.select()"
                        style="width:40px;text-align:center;padding:3px 2px;border:1px solid #D6D3CB;border-radius:5px;font-weight:700;font-size:13px;background:${r.manual_rank != null ? '#FEF6DC' : '#fff'};">`;
                // Status dropdown
                const scDropdown = `<select class="sc-select" data-eid="${r.event_entry_id}" onchange="setFieldHeightStatusCode(this)" title="DNS=불출전, DNF=미완주, DQ=실격, NM=기록없음" ${r._isNoShow ? 'disabled' : ''}>
                    <option value="">—</option><option value="DNS" ${r.status_code==='DNS'?'selected':''}>DNS</option>
                    <option value="DNF" ${r.status_code==='DNF'?'selected':''}>DNF</option>
                    <option value="DQ" ${r.status_code==='DQ'?'selected':''}>DQ</option>
                    <option value="NM" ${r.status_code==='NM'?'selected':''}>NM</option>
                </select>`;
                const statusCell = r.status_code ? scDropdown
                    : r._isNoShow ? '<span class="sc-badge sc-DNS">DNS</span>'
                    : r.eliminated && r.bestHeight == null ? scDropdown
                    : r.eliminated ? `${scDropdown}`
                    : `${scDropdown}`;
                return `<tr class="${r.eliminated ? 'row-eliminated' : ''} ${r.status_code ? 'row-status-code' : ''} ${r._isNoShow ? 'row-dns' : ''}">
                    <td>${rankDisp}</td>
                    <td>${r.lane_number || '—'}</td>
                    <td style="text-align:left;">${jointBadgeHTML(r)}<strong>${r.name}</strong> <span style="color:var(--text-muted);font-size:12px;">#${bib(r.bib_number)}</span></td>
                    ${cells}
                    <td>${r.bestHeight != null ? `<strong>${formatHeight(r.bestHeight)}</strong>` : '—'}</td>
                    <td>${statusCell}</td>
                </tr>`;
            }).join('')}</tbody>
        </table>
        </div>`;
}

// Toggle height sort mode
function setHeightMode(mode) {
    state.heightMode = mode;
    renderHeightContent();
}

// ─── toggleHeightMark (2026-05 리빌드 / WA Rule 30) ────────────────────
//     · 셀별 직렬화 (같은 셀의 빠른 연속 클릭은 큐로 처리)
//     · 옵티미스틱 머지 제거 → 서버 응답으로만 state 갱신 (race 의 근원 차단)
//     · 클릭 시 즉시 버튼 disabled (busy 표시) → 서버 호출 → reload → 렌더
//     · cycle: empty → X → O → '-' (pass) → empty
// forceMark: 'O' | 'X' | '-' | '' 를 주면 순환 대신 그 값으로 지정 (터치 키패드 패널 record-fieldpad.js 에서 사용)
async function toggleHeightMark(entryId, barHeight, attemptNumber, forceMark) {
    const cellKey = _heightCellKey(entryId, barHeight, attemptNumber);
    return _heightCellRunSerial(cellKey, async () => {
        // 직렬화 락 안에 들어왔으므로 직전 작업은 이미 완료 → state 최신.
        const current = state.heightAttempts.find(a =>
            a.event_entry_id === entryId && a.bar_height === barHeight && a.attempt_number === attemptNumber
        );
        const currentMark = current ? current.result_mark : '';
        const newMark = (forceMark !== undefined && forceMark !== null) ? forceMark : _heightNextMark(currentMark);

        _heightCellMarkBusy(cellKey, true);
        renderHeightContent(); // busy 표시 즉시 반영
        try {
            const hid = getSaveHeatId(entryId); // [JOINT]
            const resp = await API.saveHeightAttempt({
                heat_id: hid,
                event_entry_id: entryId,
                bar_height: barHeight,
                attempt_number: attemptNumber,
                result_mark: newMark
            });
            // 오프라인 응답이 아니면 서버에서 통째 재조회 → SSOT.
            //   offline 인 경우는 sw.js / API 가 알아서 큐잉하므로 그냥 다음 reload 까지 기다림.
            if (!isOfflineResp(resp)) {
                let fresh = await API.getHeightAttempts(state.heatId);
                if (isJointMode()) {
                    const extraH = await fetchJointExtraHeightAttempts();
                    fresh = fresh.concat(extraH);
                }
                state.heightAttempts = fresh;
            } else {
                // 오프라인: 응답이 큐잉된 상태. 최소한 화면이라도 newMark 반영.
                const idx = state.heightAttempts.findIndex(a =>
                    a.event_entry_id === entryId && a.bar_height === barHeight && a.attempt_number === attemptNumber
                );
                if (!newMark) {
                    if (idx >= 0) state.heightAttempts.splice(idx, 1);
                } else {
                    const norm = newMark === '-' ? 'PASS' : newMark;
                    const base = idx >= 0 ? { ...state.heightAttempts[idx] } : {
                        event_entry_id: entryId, bar_height: barHeight,
                        attempt_number: attemptNumber, heat_id: state.heatId
                    };
                    base.result_mark = norm;
                    if (idx >= 0) state.heightAttempts[idx] = base;
                    else state.heightAttempts.push(base);
                }
            }
            if (state.selectedEvent && state.selectedEvent.parent_event_id) {
                // 부모 종합 점수 갱신 (실패해도 무시)
                syncCombinedFromSubEvent(state.selectedEvent.parent_event_id).catch(()=>{});
            }
            renderAuditLog();
        } catch (err) {
            console.error('toggleHeightMark error:', err);
            // 에러 시에는 상태가 어디까지 갔는지 모르므로 서버에서 재조회
            try {
                let fresh = await API.getHeightAttempts(state.heatId);
                if (isJointMode()) {
                    const extraH = await fetchJointExtraHeightAttempts();
                    fresh = fresh.concat(extraH);
                }
                state.heightAttempts = fresh;
            } catch(_) {}
        } finally {
            _heightCellMarkBusy(cellKey, false);
            renderHeightContent();
        }
    });
}

// ============================================================
// Height Modal
// ============================================================
let heightModalState = { eventEntryId: null };

function setupHeightModal() {
    const ov = document.getElementById('height-modal-overlay');
    if (!ov) return;
    document.getElementById('hmodal-cancel-btn').addEventListener('click', () => { ov.style.display = 'none'; });
    ov.addEventListener('click', e => { if (e.target === ov) ov.style.display = 'none'; });
    document.querySelectorAll('.height-mark-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
            try {
                const _hmEid = heightModalState.eventEntryId;
                const _hmHid = getSaveHeatId(_hmEid); // [JOINT]
                await API.saveHeightAttempt({
                    heat_id: _hmHid, event_entry_id: _hmEid,
                    bar_height: state.currentBarHeight,
                    attempt_number: +document.getElementById('hmodal-attempt-select').value,
                    result_mark: btn.dataset.mark
                });
                ov.style.display = 'none';
                let allHeightAttempts = await API.getHeightAttempts(state.heatId);
                if (isJointMode()) {
                    const extraH = await fetchJointExtraHeightAttempts();
                    allHeightAttempts = allHeightAttempts.concat(extraH);
                }
                state.heightAttempts = allHeightAttempts;
                renderHeightContent();
                if (state.selectedEvent && state.selectedEvent.parent_event_id) await syncCombinedFromSubEvent(state.selectedEvent.parent_event_id);
                renderAuditLog();
            } catch (err) { document.getElementById('hmodal-error').textContent = '저장 실패'; document.getElementById('hmodal-error').style.display = 'block'; }
        });
    });
}

function openHeightModal(eid) {
    heightModalState.eventEntryId = eid;
    const entry = state.heatEntries.find(e => e.event_entry_id === eid);
    if (!entry) return;
    document.getElementById('hmodal-athlete-info').textContent = `${entry.name}  #${bib(entry.bib_number)}`;
    document.getElementById('hmodal-event-info').textContent = `${state.selectedEvent.name} | ${formatHeight(state.currentBarHeight)}`;
    document.getElementById('hmodal-height-input').value = state.currentBarHeight.toFixed(2);
    const ha = state.heightAttempts.filter(a => a.event_entry_id === eid && a.bar_height === state.currentBarHeight);
    let rH = '';
    if (ha.length === 0) rH = '<div style="color:var(--text-muted);">시도 없음</div>';
    else ha.forEach(a => { rH += `<div>${a.attempt_number}차: <span class="height-mark mark-${a.result_mark}">${a.result_mark}</span></div>`; });
    document.getElementById('hmodal-records').innerHTML = rH;
    document.getElementById('hmodal-attempt-select').value = String(ha.length > 0 ? Math.min(ha.length + 1, 3) : 1);
    document.getElementById('hmodal-error').style.display = 'none';
    document.getElementById('height-modal-overlay').style.display = 'flex';
}


// ============================================================
// COMBINED EVENT DETAIL (10종경기 / 7종경기) — Full Rewrite v3
// Design: simple tabs, reuse existing track/field/height input,
//         no separate _subState — uses main state with parent backup
// ============================================================
let _combinedActiveTab = 0; // 0=scoreboard, 1..N=sub-event order
let _combinedParentEvt = null; // backup of parent event while editing sub-event

async function renderCombinedDetail(evt) {
    const detail = document.getElementById('record-detail');
    detail.innerHTML = '<div class="loading-overlay"><div class="loading-spinner"></div><p>데이터 로드 중...</p></div>';
    try {
        // Sync check-in from parent to sub-events
        try { await API.syncCombinedCheckin(evt.id); } catch(e) {}
        // Load core data
        const allEntries = await API.getEventEntries(evt.id);
        state.combinedSubEvents = await API.getCombinedSubEvents(evt.id);
        
        // Filter entries: only show athletes that are in heat_entry of any sub-event
        // This prevents showing athletes who are in event_entry but not in any heat (조편성 안 된 선수)
        if (state.combinedSubEvents.length > 0) {
            const firstSub = state.combinedSubEvents[0];
            const subHeats = await API.getHeats(firstSub.id);
            if (subHeats.length > 0) {
                const heatEntries = await API.getHeatEntries(subHeats[0].id);
                const heatAthleteIds = new Set(heatEntries.map(he => he.athlete_id));
                state.combinedEntries = allEntries.filter(e => heatAthleteIds.has(e.athlete_id));
            } else {
                state.combinedEntries = allEntries;
            }
        } else {
            state.combinedEntries = allEntries;
        }
        state.combinedSubEvents = await API.getCombinedSubEvents(evt.id);
        try { await API.syncCombinedScores(evt.id); } catch(e) {}
        state.combinedScores = await API.getCombinedScores(evt.id);
        _combinedParentEvt = evt;

        const subDefs = evt.gender === 'M' ? DECATHLON_EVENTS : HEPTATHLON_EVENTS;
        const day1Max = evt.gender === 'M' ? 5 : 4;

        // Build Day1/Day2 tab buttons
        let day1Html = '', day2Html = '';
        subDefs.forEach(se => {
            const has = state.combinedScores.some(s => s.sub_event_order === se.order && s.raw_record > 0);
            const cls = (_combinedActiveTab === se.order ? ' active' : '') + (has ? ' tab-completed' : '');
            const btn = `<button class="combined-tab-btn${cls}" data-order="${se.order}" onclick="switchCombinedTab(${se.order})">${se.order}. ${se.name}${has ? ' <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg>' : ''}</button>`;
            if (se.order <= day1Max) day1Html += btn; else day2Html += btn;
        });

        detail.innerHTML = `
            <div class="cr-detail-header">
                <h3>${evt.name} <span class="page-sub">${fmtRound(evt.round_type)}</span></h3>
                <span class="context-badge">${evt.gender === 'M' ? '남자' : evt.gender === 'F' ? '여자' : '혼성'}</span>
            </div>
            ${buildVideoLinkHTML(evt)}
            ${buildJointInfoHTML()}
            <div style="margin:8px 0;">
                <button class="combined-tab-btn combined-tab-overview${_combinedActiveTab === 0 ? ' active' : ''}" data-order="0" onclick="switchCombinedTab(0)">종합 순위</button>
            </div>
            <div style="margin-bottom:4px;">
                <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:4px;">
                    <span style="font-weight:700;font-size:12px;color:var(--primary);min-width:42px;">DAY 1</span>${day1Html}
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">
                    <span style="font-weight:700;font-size:12px;color:var(--danger);min-width:42px;">DAY 2</span>${day2Html}
                </div>
            </div>
            <div id="combined-content"></div>`;

        await _renderCombinedContent();
        loadEventVideoButtons();
    } catch (err) {
        console.error('[Combined]', err);
        detail.innerHTML = `<div style="padding:20px;color:var(--danger);">
            <h3>로드 오류</h3><p>${err.message || JSON.stringify(err)}</p>
            <button class="btn btn-primary" style="margin-top:12px;" onclick="selectEvent(${evt.id})">다시 시도</button></div>`;
    }
}

function switchCombinedTab(order) {
    _combinedActiveTab = order;
    document.querySelectorAll('.combined-tab-btn').forEach(b => {
        const o = b.dataset.order;
        b.classList.toggle('active', o !== undefined && +o === order);
    });
    _renderCombinedContent();
}

async function _renderCombinedContent() {
    const c = document.getElementById('combined-content');
    if (!c) return;
    c.innerHTML = '<div class="loading-inline"><div class="loading-spinner"></div> 불러오는 중...</div>';
    try {
        if (_combinedActiveTab === 0) await _renderScoreboard(c);
        else await _renderSubEvent(c, _combinedActiveTab);
    } catch (err) {
        console.error('[Combined content]', err);
        c.innerHTML = `<div class="empty-state" style="color:var(--danger);">오류: ${err.message || err}<br>
            <button class="btn btn-sm btn-outline" style="margin-top:8px;" onclick="_renderCombinedContent()">다시 시도</button></div>`;
    }
}

// ── Scoreboard ──────────────────────────────────────────────
async function _renderScoreboard(container) {
    const evt = _combinedParentEvt || state.selectedEvent;
    try { await API.syncCombinedScores(evt.id); } catch(e) {}
    state.combinedScores = await API.getCombinedScores(evt.id);
    const subDefs = evt.gender === 'M' ? DECATHLON_EVENTS : HEPTATHLON_EVENTS;

    const hdrCols = subDefs.map(se => {
        const has = state.combinedScores.some(s => s.sub_event_order === se.order && s.raw_record > 0);
        return `<th style="cursor:pointer;font-size:12px;min-width:55px;${has ? 'background:var(--primary-lightest);' : ''}" title="클릭하여 기록 입력" onclick="switchCombinedTab(${se.order})">${se.name}</th>`;
    }).join('');

    const rows = state.combinedEntries.map(e => {
        let total = 0; const pts = {};
        subDefs.forEach(se => {
            const sc = state.combinedScores.find(s => s.event_entry_id === e.event_entry_id && s.sub_event_order === se.order);
            const p = sc ? (sc.wa_points || 0) : 0;
            pts[se.order] = {
                points: p,
                raw: sc ? sc.raw_record : null,
                // ─── 세부종목의 상태코드 (DNS/DNF/DQ/NM). 트랙 NM 은 서버에서 DNF 로 폴백되어 옴.
                status_code: sc ? (sc.status_code || '') : ''
            };
            total += p;
        });
        return { ...e, pts, total };
    }).sort((a, b) => b.total - a.total);
    let rk = 1;
    rows.forEach((r, i) => { r.rank = (i > 0 && rows[i-1].total === r.total) ? rows[i-1].rank : rk; rk = i + 2; });

    container.innerHTML = `
        <div style="overflow-x:auto;margin-top:4px;">
            <table class="data-table" style="font-size:12px;">
                <thead><tr>
                    <th style="width:40px;">순위</th><th style="width:50px;">BIB</th>
                    <th style="width:80px;text-align:left;">선수명</th><th style="width:70px;text-align:left;">소속</th>
                    ${hdrCols}
                    <th style="width:65px;">총점</th>
                </tr></thead>
                <tbody>${rows.map(r => {
                    const cells = subDefs.map(se => {
                        const p = r.pts[se.order];
                        const _validSc = p && p.status_code && ['DNS','DNF','DQ','NM'].includes(p.status_code);
                        if (!p || (p.raw == null && !_validSc))
                            return `<td style="cursor:pointer;color:var(--text-muted);" onclick="switchCombinedTab(${se.order})">—</td>`;
                        // ─── 우선순위 1: 상태코드 (DNS/DNF/DQ/NM) 가 있으면 그것을 표시. 점수는 그대로(보통 0pt).
                        //     <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#d97706;" class="ui-emoji"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> 'X'/'PASS'/'-' 등 시도 마크는 status_code 가 아니므로 무시 (화이트리스트만 채택).
                        if (_validSc) {
                            const scLabel = p.status_code;
                            return `<td style="cursor:pointer;" onclick="switchCombinedTab(${se.order})"><div style="font-weight:600;font-size:12px;color:var(--danger);">${scLabel}</div><div style="font-size:12px;color:var(--text-muted);">${p.points}pt</div></td>`;
                        }
                        // 우선순위 2: 기존 fallback (raw=0 & points=0 인데 status_code 도 없는 옛 데이터) → NM 으로 표시
                        if (p.raw === 0 && p.points === 0)
                            return `<td style="cursor:pointer;" onclick="switchCombinedTab(${se.order})"><div style="font-weight:600;font-size:12px;color:var(--danger);">NM</div><div style="font-size:12px;color:var(--text-muted);">0pt</div></td>`;
                        if (p.raw == null || p.raw <= 0)
                            return `<td style="cursor:pointer;color:var(--text-muted);" onclick="switchCombinedTab(${se.order})">—</td>`;
                        const isHt = se.key && (se.key.includes('high_jump') || se.key.includes('pole_vault'));
                        const rec = se.unit === 's' ? formatTime(p.raw) : (isHt ? formatHeight(p.raw) : p.raw.toFixed(2) + 'm');
                        return `<td style="cursor:pointer;" onclick="switchCombinedTab(${se.order})"><div style="font-weight:600;font-size:12px;">${rec}</div><div style="font-size:12px;color:var(--primary);">${p.points}pt</div></td>`;
                    }).join('');
                    return `<tr><td><strong>${r.rank}</strong></td><td><strong>${bib(r.bib_number)}</strong></td>
                        <td style="text-align:left;">${r.name}</td><td style="text-align:left;font-size:12px;">${r.team || ''}</td>
                        ${cells}
                        <td><strong style="color:var(--primary);font-size:14px;">${r.total > 0 ? r.total : '—'}</strong></td></tr>`;
                }).join('')}</tbody>
            </table>
        </div>
        <p style="margin-top:6px;font-size:12px;color:var(--text-muted);">종목명을 클릭하면 해당 종목 기록 입력으로 이동합니다.</p>
        <div class="track-actions" style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            ${evt.round_status === 'completed'
                ? `<div style="display:inline-flex;align-items:center;gap:8px;padding:8px 14px;background:#F6E4DF;border-radius:var(--radius);color:#A63E26;font-weight:600;font-size:13px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 경기 완료됨</div>
                   <button class="btn btn-warning btn-sm" onclick="revertCombinedComplete()" title="경기 완료를 취소하고 다시 진행 중 상태로 되돌립니다">완료 취소</button>`
                : `<button class="btn btn-success" onclick="completeCombinedEvent()" title="모든 세부종목 기록을 최종 확정하고 경기를 완료합니다"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="ui-emoji"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg> 모든 경기 완료</button>`}
            <button class="btn btn-sm btn-outline" onclick="repairCombinedScoresAction()" title="점수가 이상하게 표시될 때 모든 세부기록을 재계산합니다 (이전 잘못된 매핑 자동 정리)" style="margin-left:auto;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="ui-emoji"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg> 점수 재계산</button>
        </div>`;
}

// <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="ui-emoji"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg> Force-repair combined scores when scoreboard shows wrong values
async function repairCombinedScoresAction() {
    const evt = _combinedParentEvt || state.selectedEvent;
    if (!evt) return;
    if (!await uiConfirm(`${evt.name} 종합 점수를 모두 지우고 세부기록에서 다시 계산합니다.\n\n(점수가 잘못 표시될 때만 사용)\n계속하시겠습니까?`)) return;
    let adminKey = '';
    try {
        const stored = sessionStorage.getItem('admin_key') || localStorage.getItem('admin_key') || '';
        adminKey = stored || await uiPrompt('운영 키를 입력하세요:') || '';
    } catch(e) {
        adminKey = await uiPrompt('운영 키를 입력하세요:') || '';
    }
    if (!adminKey) return;
    try {
        const result = await API.repairCombinedScores(evt.id, adminKey);
        showToast(`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 재계산 완료 (삭제 ${result.wiped}건, 재구축 ${result.rebuilt}건)`, 'success', 3000);
        // Reload scoreboard
        _renderCombinedContent();
    } catch (err) {
        showToast('재계산 실패: ' + (err.message || err.error || err), 'error', 4000);
    }
}

// ── Complete combined event (10종/7종 모든 경기 완료) ──────
async function completeCombinedEvent() {
    const evt = _combinedParentEvt || state.selectedEvent;
    if (!evt) return;
    const subDefs = evt.gender === 'M' ? DECATHLON_EVENTS : HEPTATHLON_EVENTS;
    
    // Check if all sub-events have scores
    const missingOrders = [];
    subDefs.forEach(se => {
        const hasAny = state.combinedScores.some(s => s.sub_event_order === se.order && s.raw_record > 0);
        if (!hasAny) missingOrders.push(`${se.order}. ${se.name}`);
    });
    
    if (missingOrders.length > 0) {
        const proceed = await uiConfirm(`다음 종목에 기록이 없습니다:\n${missingOrders.join('\n')}\n\n그래도 경기를 완료하시겠습니까?`);
        if (!proceed) return;
    } else {
        if (!await uiConfirm('모든 세부종목의 기록을 확인했습니까?\n경기를 최종 완료 처리합니다.')) return;
    }
    
    // Show judge/admin key modal (identical to completeRound)
    let judgeOptions = '<option value="">-- 심판 선택 --</option>';
    try {
        const judges = await api('GET', '/api/registered-judges');
        judges.forEach(name => { judgeOptions += `<option value="${name}">${name}</option>`; });
        judgeOptions += `<option value="관리자">관리자</option>`;
    } catch(e) {}

    const modal = document.createElement('div');
    modal.id = 'complete-modal-overlay';
    modal.className = 'modal-overlay';
    modal.innerHTML = `
        <div class="modal modal-sm">
            <div class="modal-header"><div class="modal-title">${evt.name} 경기 완료 확인</div></div>
            <div class="modal-form">
                <div class="form-row"><label>심판</label>
                    <select id="cm-judge-select" style="flex:1;padding:7px 12px;border:1.5px solid var(--gray);border-radius:var(--radius);font-size:13px;">
                        ${judgeOptions}
                    </select>
                </div>
                <div class="form-row"><label>운영 키</label><input type="password" id="cm-admin-key" placeholder="운영키 입력" style="flex:1;padding:7px 12px;border:1.5px solid var(--gray);border-radius:var(--radius);font-size:13px;"></div>
                <div id="cm-error" style="display:none;color:var(--danger);font-size:12px;margin-top:4px;font-weight:600;"></div>
            </div>
            <div class="modal-footer">
                <button class="btn btn-ghost" onclick="document.getElementById('complete-modal-overlay').remove()">취소</button>
                <button class="btn btn-success" onclick="doCompleteCombined()">경기 완료</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    setTimeout(() => document.getElementById('cm-judge-select').focus(), 100);
}

async function doCompleteCombined() {
    const evt = _combinedParentEvt || state.selectedEvent;
    const judgeName = document.getElementById('cm-judge-select').value;
    const adminKey = document.getElementById('cm-admin-key').value.trim();
    const errEl = document.getElementById('cm-error');
    
    if (!judgeName) { errEl.textContent = '심판을 선택하세요.'; errEl.style.display = 'block'; return; }
    if (!adminKey) { errEl.textContent = '운영키를 입력하세요.'; errEl.style.display = 'block'; return; }
    
    try {
        // Complete the parent combined event
        await API.completeEvent(evt.id, judgeName, adminKey);
        
        // Also complete all sub-events (some may be heats_generated — that's OK, ignore errors)
        if (state.combinedSubEvents && state.combinedSubEvents.length > 0) {
            for (const sub of state.combinedSubEvents) {
                if (sub.round_status === 'in_progress') {
                    try { await API.completeEvent(sub.id, judgeName, adminKey); } catch(e) {}
                }
            }
        }
        
        document.getElementById('complete-modal-overlay').remove();
        showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> ' + evt.name + ' 경기 완료', 'success', 3000);
        
        // <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#eab308;" class="ui-emoji"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor"/></svg> Re-fetch fresh data from server (same pattern as doCompleteRound)
        state.events = await API.getAllEvents(getCompetitionId());
        const freshEvt = await API.getEvent(evt.id);
        state.selectedEvent = freshEvt;
        _combinedParentEvt = freshEvt;
        
        renderMatrix();
        await renderCombinedDetail(freshEvt);
    } catch(err) {
        console.error('[doCompleteCombined Error]', err);
        errEl.textContent = err.error || err.message || '완료 처리 실패';
        errEl.style.display = 'block';
    }
}

// ── Revert combined event completion (완료 취소) ──────
async function revertCombinedComplete() {
    const evt = _combinedParentEvt || state.selectedEvent;
    if (!evt) return;
    // Guard: check if already not completed
    if (evt.round_status !== 'completed') {
        showToast('이미 진행 중 상태입니다.', 'info', 2000);
        return;
    }
    if (!await uiConfirm(`${evt.name} 경기 완료를 취소하시겠습니까?\n다시 진행 중 상태로 되돌립니다.`)) return;

    // Need admin key
    showAdminKeyModal(async (key) => {
        if (!key) return;
        try {
            // Revert parent
            await API.revertComplete(evt.id, key);
            // Revert sub-events that are completed
            if (state.combinedSubEvents) {
                for (const sub of state.combinedSubEvents) {
                    if (sub.round_status === 'completed') {
                        try { await API.revertComplete(sub.id, key); } catch(e) {}
                    }
                }
            }
            showToast('↩ ' + evt.name + ' 경기 완료가 취소되었습니다.', 'success', 3000);
            _adminUnlocked = true;
            // Re-fetch fresh data
            state.events = await API.getAllEvents(getCompetitionId());
            const freshEvt = await API.getEvent(evt.id);
            state.selectedEvent = freshEvt;
            _combinedParentEvt = freshEvt;
            renderMatrix();
            await renderCombinedDetail(freshEvt);
        } catch(e) {
            if (e.status === 400 || (e.error && e.error.includes('완료 상태'))) {
                state.events = await API.getAllEvents(getCompetitionId());
                const freshEvt = await API.getEvent(evt.id);
                state.selectedEvent = freshEvt;
                _combinedParentEvt = freshEvt;
                _adminUnlocked = true;
                renderMatrix();
                await renderCombinedDetail(freshEvt);
                showToast('이미 되돌려진 상태입니다.', 'info', 2000);
            } else {
                uiAlert(e.error || '완료 취소 실패: 관리자 키를 확인하세요.');
            }
        }
    });
}

// ── Sub-event detail ────────────────────────────────────────
async function _renderSubEvent(container, subOrder) {
    const parentEvt = _combinedParentEvt || state.selectedEvent;
    const subDefs = parentEvt.gender === 'M' ? DECATHLON_EVENTS : HEPTATHLON_EVENTS;
    const seDef = subDefs.find(se => se.order === subOrder);
    if (!seDef) { container.innerHTML = '<div class="empty-state">종목 정의 없음</div>'; return; }

    // Ensure sub-events loaded
    if (!state.combinedSubEvents || state.combinedSubEvents.length === 0)
        state.combinedSubEvents = await API.getCombinedSubEvents(parentEvt.id);

    // Find DB sub-event
    let dbSub = state.combinedSubEvents.find(s => s.sort_order === subOrder);
    if (!dbSub) dbSub = state.combinedSubEvents[subOrder - 1];
    if (!dbSub) {
        container.innerHTML = `<div class="empty-state">세부 종목을 찾을 수 없습니다 (${subOrder}/${state.combinedSubEvents.length})
            <br><button class="btn btn-sm btn-outline" style="margin-top:8px;" onclick="switchCombinedTab(0)">${uiChevron('left', 12)} 종합 순위</button></div>`;
        return;
    }

    // Nav
    const prev = subOrder > 1 ? subOrder - 1 : null;
    const next = subOrder < subDefs.length ? subOrder + 1 : null;

    // WA summary
    const waHtml = _buildWASummary(subOrder);

    container.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border);margin-bottom:8px;">
            ${prev ? `<button class="btn btn-sm btn-outline" onclick="switchCombinedTab(${prev})">${uiChevron('left', 12)} ${subDefs[prev-1].name}</button>` : '<span></span>'}
            <h3 style="margin:0;">${subOrder}. ${seDef.name} <span class="context-badge" style="font-size:12px;">${dbSub.category}</span></h3>
            ${next ? `<button class="btn btn-sm btn-outline" onclick="switchCombinedTab(${next})">${subDefs[next-1].name} ${uiChevron('right', 12)}</button>` : '<span></span>'}
        </div>
        <div id="combined-sub-area"><div class="loading-inline"><div class="loading-spinner"></div></div></div>
        <details style="margin-top:8px;"><summary style="font-weight:600;font-size:13px;cursor:pointer;">WA 점수 현황</summary>${waHtml}</details>
        <div style="margin-top:10px;display:flex;gap:6px;">
            <button class="btn btn-outline" onclick="switchCombinedTab(0)">${uiChevron('left', 12)} 종합 순위</button>
            ${next ? `<button class="btn btn-outline" onclick="switchCombinedTab(${next})">${subDefs[next-1].name} ${uiChevron('right', 12)}</button>` : ''}
        </div>`;

    // Load sub-event data and render into #combined-sub-area
    const subEvt = await API.getEvent(dbSub.id);
    const subHeats = await API.getHeats(dbSub.id);
    const area = document.getElementById('combined-sub-area');

    if (subHeats.length === 0) { area.innerHTML = '<div class="empty-state">히트가 없습니다.</div>'; return; }

    const heatId = subHeats[0].id;
    const allEntries = await API.getHeatEntries(heatId);
    // 소집된 선수만 표시 (checked_in + no_show as DNS)
    const entries = allEntries.filter(e => e.status === 'checked_in' || e.status === 'no_show');

    if (entries.length === 0) {
        area.innerHTML = `<div class="empty-state" style="padding:20px 0;">
            <div style="font-size:24px;margin-bottom:8px;">∅</div>
            <p style="font-weight:600;">소집이 완료된 선수가 없습니다</p>
            <p style="font-size:12px;color:var(--text-muted);margin-top:4px;">소집실에서 선수 출석 처리를 먼저 진행하세요</p>
            <div style="margin-top:12px;display:flex;gap:6px;justify-content:center;">
                <a href="/callroom.html?event_id=${parentEvt.id}" class="btn btn-sm btn-primary">소집실로 이동</a>
                <button class="btn btn-outline btn-sm" onclick="resetSubEventResults(${dbSub.id}, '${dbSub.name.replace(/'/g, "\\\\'")}')" style="color:#B4232C;">기록 초기화</button>
            </div>
        </div>`;
        return;
    }

    const cat = dbSub.category;
    if (cat === 'track') {
        const results = await API.getResults(heatId);
        _renderSubTrack(area, subEvt, entries, results, heatId, parentEvt.id);
    } else if (cat === 'field_distance') {
        const results = await API.getResults(heatId);
        _renderSubFieldDist(area, subEvt, entries, results, heatId, parentEvt.id);
    } else if (cat === 'field_height') {
        const attempts = await API.getHeightAttempts(heatId);
        _renderSubFieldHeight(area, subEvt, entries, attempts, heatId, parentEvt.id);
    } else {
        area.innerHTML = `<div class="empty-state">지원하지 않는 카테고리: ${cat}</div>`;
    }
}

// ── Sub Track ───────────────────────────────────────────────
function _renderSubTrack(area, evt, entries, results, heatId, parentId) {
    const isLong = isLongTimeEvent(evt.name);
    const ph = isLong ? '0:00.00' : '00.00';
    const hint = isLong ? 'M:SS.xx (예: 3:52.45). Enter=저장' : 'SS.xx (예: 10.23). Enter=저장';
    const windNeeded = requiresWindMeasurement(evt.name, 'track');
    const rows = entries.map(e => {
        const r = results.find(r => r.event_entry_id === e.event_entry_id);
        return { ...e, time_seconds: r ? r.time_seconds : null, status_code: r ? r.status_code : null, remark: r ? r.remark : null };
    });
    rows.sort((a,b) => {
        // 상태코드는 뒤로 (NM → DNF → DQ → DNS, 공용 규칙)
        { const st = PaceRanking.compareStatus(a, b); if (st != null) return st; }
        if (a.time_seconds == null && b.time_seconds == null) return (a.lane_number||99)-(b.lane_number||99);
        if (a.time_seconds == null) return 1; if (b.time_seconds == null) return -1;
        return a.time_seconds - b.time_seconds;
    });
    let rk = 1;
    rows.forEach((r,i) => { if (r.status_code || r.time_seconds == null) r.rank = ''; else { r.rank = (i>0 && rows[i-1].time_seconds === r.time_seconds) ? rows[i-1].rank : rk; rk = i+2; } });

    const windBar = windNeeded ? `
        <div class="wind-input-bar wind-input-bar-large" id="csub-wind-bar" style="margin:8px 0;">
            <label><strong><span class="ico ico-wind">WIND</span> 풍속 (Wind):</strong></label>
            <button id="csub-wind-plus-btn" class="btn btn-sm btn-outline" onclick="document.getElementById('csub-heat-wind-input').value='+';document.getElementById('csub-heat-wind-input').focus();this.style.display='none';" style="padding:4px 10px;font-size:14px;font-weight:700;display:inline-block;" title="양수 풍속 입력">+</button>
            <input type="text" inputmode="decimal" step="0.1" id="csub-heat-wind-input" placeholder="예: +1.8"
                style="width:100px;padding:6px 10px;border:2px solid var(--primary);border-radius:var(--radius);font-size:14px;font-weight:700;text-align:center;"
                onkeydown="if(event.key==='Enter'){event.preventDefault();_cSubTrackSaveWind(${heatId});}">
            <span style="font-size:13px;font-weight:600;color:var(--text-muted);">m/s</span>
            <button class="btn btn-sm btn-primary" onclick="_cSubTrackSaveWind(${heatId})" style="padding:6px 12px;font-size:12px;">저장</button>
            <span id="csub-wind-status" style="font-size:12px;margin-left:6px;"></span>
            <span id="csub-wind-record-badge" style="font-size:12px;margin-left:6px;"></span>
        </div>` : '';

    area.innerHTML = `
        <div class="track-hint">${hint}</div>
        ${windBar}
        <table class="data-table"><thead><tr>
            <th style="width:50px;">RANK</th><th style="width:60px;">BIB</th><th style="text-align:left;">선수명</th><th style="text-align:left;">소속</th><th style="width:140px;">기록</th><th style="width:75px;" title="DQ/DNS/DNF">상태</th>
        </tr></thead><tbody>${rows.map((r,idx) => {
            const cv = r.time_seconds != null ? formatTime(r.time_seconds) : '';
            const scBadge = r.status_code ? `<span class="sc-badge sc-${r.status_code}">${r.status_code}</span>` : '';
            return `<tr class="${r.status_code ? 'row-status-code' : ''}">
                <td>${r.status_code ? scBadge : (r.rank || '—')}</td><td><strong>${bib(r.bib_number)}</strong></td>
                <td style="text-align:left;">${r.name}</td><td style="font-size:12px;text-align:left;">${r.team||''}</td>
                <td><input class="track-time-input" type="text" inputmode="decimal" data-eid="${r.event_entry_id}" data-hid="${heatId}" data-pid="${parentId}" data-row="${idx}"
                    value="${cv}" placeholder="${ph}" ${cv ? 'class="track-time-input has-value"' : ''} ${r.status_code ? 'disabled' : ''}
                    onkeydown="_cSubTrackKey(event,this)" onfocus="this.select()"></td>
                <td><select class="sc-select" data-eid="${r.event_entry_id}" data-hid="${heatId}" data-pid="${parentId}" onchange="_cSubTrackSetStatus(this)" title="DQ=실격, DNS=불출발, DNF=미완주">
                    <option value="">—</option><option value="DQ" ${r.status_code==='DQ'?'selected':''}>DQ</option>
                    <option value="DNS" ${r.status_code==='DNS'?'selected':''}>DNS</option>
                    <option value="DNF" ${r.status_code==='DNF'?'selected':''}>DNF</option>
                </select></td></tr>`;
        }).join('')}</tbody></table>
        <div class="track-actions" style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" onclick="_cSubTrackSaveAll(${heatId},${parentId})">기록 저장</button>
            <button class="btn btn-outline btn-sm" onclick="resetSubEventResults(${evt.id}, '${evt.name.replace(/'/g, "\\'")}')"
                title="이 세부종목의 모든 기록과 WA 점수를 초기화합니다" style="color:#B4232C;">기록 초기화</button>
        </div>`;

    // Load existing wind for this heat
    if (windNeeded) _cSubTrackLoadWind(heatId);
}

async function _cSubTrackLoadWind(heatId) {
    try {
        const data = await API.getHeatWind(heatId);
        const inp = document.getElementById('csub-heat-wind-input');
        const plusBtn = document.getElementById('csub-wind-plus-btn');
        if (inp) {
            const numV = data.wind != null ? parseFloat(data.wind) : NaN;
            if (!isNaN(numV)) {
                if (numV === 0) { inp.value = ''; if (plusBtn) plusBtn.style.display = 'inline-block'; }
                else if (numV > 0) { inp.value = '+' + numV.toFixed(1); if (plusBtn) plusBtn.style.display = 'none'; }
                else { inp.value = numV.toFixed(1); if (plusBtn) plusBtn.style.display = 'none'; }
            } else {
                inp.value = '';
                if (plusBtn) plusBtn.style.display = 'inline-block';
            }
        }
        _cSubTrackUpdateWindBadge(data.wind);
    } catch(e) {}
}

async function _cSubTrackSaveWind(heatId) {
    const inp = document.getElementById('csub-heat-wind-input');
    if (!inp) return;
    const rawVal = inp.value.trim();
    if (rawVal === '') { inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1000); return; }
    const v = parseFloat(rawVal);
    if (isNaN(v)) { inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1000); return; }
    try {
        await API.setHeatWind(heatId, v);
        if (v > 0) inp.value = '+' + v.toFixed(1);
        else if (v === 0) inp.value = '';
        else inp.value = v.toFixed(1);
        const plusBtn = document.getElementById('csub-wind-plus-btn');
        if (plusBtn) plusBtn.style.display = (v === 0) ? 'inline-block' : 'none';
        const st = document.getElementById('csub-wind-status');
        if (st) { st.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 저장됨'; st.style.color = 'var(--green)'; setTimeout(() => st.textContent = '', 2000); }
        _cSubTrackUpdateWindBadge(v);
    } catch(e) { console.error('_cSubTrackSaveWind:', e); }
}

function _cSubTrackUpdateWindBadge(wind) {
    const badge = document.getElementById('csub-wind-record-badge');
    if (!badge) return;
    if (wind == null || wind === '') { badge.textContent = ''; return; }
    const w = parseFloat(wind);
    if (isNaN(w)) { badge.textContent = ''; return; }
    if (w <= 2.0) {
        badge.innerHTML = `<span style="color:var(--green);font-weight:700;">기록 유효 (${formatWind(w)})</span>`;
    } else {
        badge.innerHTML = `<span style="color:var(--accent);font-weight:700;">참조기록 (${formatWind(w)} > +2.0)</span>`;
    }
}

async function _cSubTrackKey(e, inp) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const eid = +inp.dataset.eid, hid = +inp.dataset.hid, pid = +inp.dataset.pid;
        const v = parseTimeInput(inp.value);
        if (v == null || v <= 0) { inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 800); return; }
        inp.disabled = true;
        try {
            await API.upsertResult({ heat_id: hid, event_entry_id: eid, time_seconds: v });
            inp.classList.add('has-value'); inp.disabled = false;
            await syncCombinedFromSubEvent(pid);
            // Move focus to next row
            const next = document.querySelector(`.track-time-input[data-row="${+inp.dataset.row + 1}"]`);
            if (next) next.focus();
        } catch(err) { inp.disabled = false; inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1000); }
    } else if (e.key === 'Tab' || e.key === 'ArrowDown') {
        e.preventDefault();
        const eid = +inp.dataset.eid, hid = +inp.dataset.hid, pid = +inp.dataset.pid;
        const v = parseTimeInput(inp.value);
        if (v && v > 0) {
            inp.disabled = true;
            try {
                await API.upsertResult({ heat_id: hid, event_entry_id: eid, time_seconds: v });
                inp.classList.add('has-value'); inp.disabled = false;
                await syncCombinedFromSubEvent(pid);
            } catch(err) { inp.disabled = false; }
        }
        const next = document.querySelector(`.track-time-input[data-row="${+inp.dataset.row + 1}"]`);
        if (next) next.focus();
    } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = document.querySelector(`.track-time-input[data-row="${+inp.dataset.row - 1}"]`);
        if (prev) prev.focus();
    }
}

async function _cSubTrackSaveAll(heatId, parentId) {
    const inputs = document.querySelectorAll('.track-time-input');
    let saveCount = 0;
    for (const inp of inputs) {
        const v = parseTimeInput(inp.value);
        if (v == null || v <= 0) continue;
        inp.disabled = true;
        try {
            await API.upsertResult({ heat_id: heatId, event_entry_id: +inp.dataset.eid, time_seconds: v });
            inp.classList.add('has-value');
            saveCount++;
        } catch(e) { inp.classList.add('error'); }
        inp.disabled = false;
    }
    await syncCombinedFromSubEvent(parentId);
    // Also save status codes from dropdowns
    const selects = document.querySelectorAll('.sc-select');
    for (const sel of selects) {
        const sc = sel.value;
        if (sc) {
            try {
                await API.upsertResult({ heat_id: heatId, event_entry_id: +sel.dataset.eid, status_code: sc, time_seconds: null });
            } catch(e) {}
        }
    }
    const btn = document.querySelector('.track-actions .btn-outline');
    if (btn) {
        const orig = btn.textContent;
        btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 저장됨 (${saveCount}건)`; btn.disabled = true;
        setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 1500);
    }
}

async function _cSubTrackSetStatus(sel) {
    const eid = +sel.dataset.eid, hid = +sel.dataset.hid, pid = +sel.dataset.pid;
    const sc = sel.value;
    try {
        await API.upsertResult({ heat_id: hid, event_entry_id: eid, status_code: sc, time_seconds: sc ? null : undefined });
        await syncCombinedFromSubEvent(pid);
        // Re-fetch and re-render
        const entries = await API.getHeatEntries(hid);
        const results = await API.getResults(hid);
        const area = document.getElementById('combined-sub-area');
        if (area && _cSubHeightData.evt) {
            _renderSubTrack(area, _cSubHeightData.evt, entries.filter(e => e.status === 'checked_in' || e.status === 'no_show'), results, hid, pid);
        }
    } catch(e) { console.error('_cSubTrackSetStatus error:', e); }
}

// ── Sub Field Distance — inline editing (matches independent field events) ──
let _cSubFieldActive = null; // { entryId, attempt, heatId, parentId }
let _cSubFieldWindActive = null; // { entryId, attempt }
let _cSubFieldData = { entries: [], results: [], heatId: null, parentId: null, needsWind: false, evt: null };

function _renderSubFieldDist(area, evt, entries, results, heatId, parentId) {
    const needsWind = requiresWindMeasurement(evt?.name, 'field_distance');
    _cSubFieldData = { entries, results, heatId, parentId, needsWind, evt };
    _cSubFieldRender(area);
}

function _cSubFieldRender(area) {
    if (!area) area = document.getElementById('combined-sub-area');
    if (!area) return;
    const { entries, results, heatId, parentId, needsWind } = _cSubFieldData;
    // WA Rules: Combined events (10종/7종) field sub-events have only 3 attempts (no 4th-6th, no finals).
    // This function is invoked ONLY for combined sub-events (see _renderSubEvent caller).
    const MAX_ATTEMPTS = 3;

    const rows = entries.map(e => {
        const er = results.filter(r => r.event_entry_id === e.event_entry_id);
        const att = {};
        const attWind = {};
        // Extract status_code from result without attempt_number, or from any result with status_code
        let status_code = null;
        er.forEach(r => {
            if (r.attempt_number != null) { att[r.attempt_number] = r.distance_meters; attWind[r.attempt_number] = r.wind; }
            if (r.status_code) status_code = r.status_code;
        });
        // Auto-detect no_show as DNS
        const isDNS = e.status === 'no_show';
        if (isDNS && !status_code) status_code = 'DNS';
        const valid = Object.values(att).filter(d => d != null && d > 0);
        const best = valid.length > 0 ? Math.max(...valid) : null;
        // WA: later attempt is the official record for same distance
        let bestWind = null;
        if (best != null) {
            for (let i = MAX_ATTEMPTS; i >= 1; i--) { if (att[i] === best) { bestWind = attWind[i]; break; } }
        }
        // Build sorted valid distances (descending) for WA tie-breaking
        const sortedValid = [];
        for (let i = 1; i <= MAX_ATTEMPTS; i++) { if (att[i] != null && att[i] > 0) sortedValid.push(att[i]); }
        sortedValid.sort((a, b) => b - a);
        return { ...e, attempts: att, attWind, best, bestWind, status_code, _isNoShow: isDNS, sortedValid };
    });
    const ranked = rows.filter(r => r.best != null && !r.status_code).sort((a, b) => {
        if (b.best !== a.best) return b.best - a.best;
        // WA tie-break: 2nd best, 3rd best, etc.
        const maxLen = Math.max(a.sortedValid.length, b.sortedValid.length);
        for (let k = 1; k < maxLen; k++) {
            const aV = a.sortedValid[k] ?? -1, bV = b.sortedValid[k] ?? -1;
            if (bV !== aV) return bV - aV;
        }
        return 0;
    });
    let cr = 1;
    ranked.forEach((r, i) => {
        if (i > 0) {
            const prev = ranked[i - 1];
            let isTied = prev.best === r.best;
            if (isTied) {
                const maxLen = Math.max(prev.sortedValid.length, r.sortedValid.length);
                for (let k = 1; k < maxLen; k++) {
                    if ((prev.sortedValid[k] ?? -1) !== (r.sortedValid[k] ?? -1)) { isTied = false; break; }
                }
            }
            r.rank = isTied ? prev.rank : cr;
        } else {
            r.rank = cr;
        }
        cr = i + 2;
    });
    rows.forEach(r => { if (r.best == null) r.rank = null; else { const f = ranked.find(x => x.event_entry_id === r.event_entry_id); if (f) r.rank = f.rank; } });

    const sorted = [...rows].sort((a, b) => +(a.bib_number||0) - +(b.bib_number||0));

    // Separate status-code entries for ranking panel
    const scRows = rows.filter(r => r.status_code);

    area.innerHTML = `
        <div class="field-two-panel">
            <div class="field-input-panel">
                <table class="data-table field-table ${needsWind ? 'field-2row-table' : ''}" id="c-field-distance-table">
                    <thead>
                        ${needsWind ? `<tr><th rowspan="2">RANK</th><th style="text-align:left;">NAME / BIB</th>
                            <th class="att-col-first att-col-odd" colspan="1">1</th><th class="att-col-even" colspan="1">2</th><th class="att-col-odd" colspan="1">3</th>
                            <th class="att-col-best" rowspan="2">BEST</th><th rowspan="2" style="width:65px;" title="DNS/NM">상태</th>
                        </tr>
                        <tr><th style="text-align:left;">소속</th>
                            <th class="wind-header att-col-first att-col-odd">풍속</th><th class="wind-header att-col-even">풍속</th><th class="wind-header att-col-odd">풍속</th>
                        </tr>` : `<tr><th>RANK</th><th>NAME / BIB</th>
                            <th class="att-col-first att-col-odd">1</th><th class="att-col-even">2</th><th class="att-col-odd">3</th>
                            <th class="att-col-best">BEST</th><th style="width:65px;" title="DNS/NM">상태</th>
                        </tr>`}
                    </thead>
                    <tbody>${sorted.map((r, rowIdx) => {
                        const isDisabled = !!r.status_code;
                        let distCells = '';
                        for (let i = 1; i <= MAX_ATTEMPTS; i++) {
                            const attCls = (i === 1 ? 'att-col-first ' : '') + (i % 2 === 1 ? 'att-col-odd' : 'att-col-even');
                            const v = r.attempts[i];
                            const hasVal = v !== undefined && v !== null;
                            const isFoul = hasVal && v === 0;
                            const isActive = _cSubFieldActive
                                && _cSubFieldActive.entryId === r.event_entry_id
                                && _cSubFieldActive.attempt === i;
                            if (isDisabled) {
                                distCells += `<td class="attempt-cell ${attCls}" style="opacity:0.3;text-align:center;">—</td>`;
                            } else if (isActive) {
                                distCells += `<td class="attempt-cell attempt-cell-editing ${attCls}" data-entry="${r.event_entry_id}" data-attempt="${i}">
                                    <input class="field-dist-input" type="text" inputmode="decimal" data-eid="${r.event_entry_id}" data-att="${i}" data-hid="${heatId}" data-pid="${parentId}" data-row="${rowIdx}"
                                        value="${hasVal && !isFoul ? v.toFixed(2) : ''}" placeholder="0.00"
                                        onkeydown="_cSubFieldKeydown(event,this)" oninput="_cSubFieldChange(this)" onblur="_cSubFieldBlur(this)" onfocus="this.select()" autofocus>
                                    <button class="btn btn-xs btn-danger foul-inline-btn" onclick="_cSubFieldFoul(${r.event_entry_id},${i},${heatId},${parentId})" title="파울 (X)">X</button>
                                </td>`;
                            } else {
                                let display = '';
                                if (hasVal) display = isFoul ? '<span class="foul-mark">X</span>' : v.toFixed(2);
                                distCells += `<td class="attempt-cell ${attCls}" data-entry="${r.event_entry_id}" data-attempt="${i}" 
                                    onclick="_cSubFieldActivate(${r.event_entry_id},${i},${heatId},${parentId})"
                                    ondblclick="_cSubFieldDblFoul(${r.event_entry_id},${i},${heatId},${parentId})">${display}</td>`;
                            }
                        }

                        // Wind row cells (if needed)
                        let windCells = '';
                        if (needsWind) {
                            for (let i = 1; i <= MAX_ATTEMPTS; i++) {
                                const wAttCls = (i === 1 ? 'att-col-first ' : '') + (i % 2 === 1 ? 'att-col-odd' : 'att-col-even');
                                if (isDisabled) {
                                    windCells += `<td class="wind-cell ${wAttCls}" style="opacity:0.3;">—</td>`;
                                    continue;
                                }
                                const v = r.attempts[i];
                                const hasVal = v !== undefined && v !== null;
                                const isFoul = hasVal && v === 0;
                                const isActiveWind = _cSubFieldWindActive
                                    && _cSubFieldWindActive.entryId === r.event_entry_id
                                    && _cSubFieldWindActive.attempt === i;
                                if (isActiveWind) {
                                    windCells += `<td class="wind-cell wind-cell-editing ${wAttCls}">
                                        <input class="field-wind-input-2row" type="number" step="0.1" data-eid="${r.event_entry_id}" data-att="${i}" data-hid="${heatId}" data-pid="${parentId}"
                                            value="${r.attWind && r.attWind[i] != null ? r.attWind[i] : ''}" placeholder="±0.0"
                                            onkeydown="_cSubFieldWindKeydown(event,this)" onblur="_cSubFieldWindBlur(this)" onfocus="this.select()" autofocus>
                                    </td>`;
                                } else {
                                    let wDisp = '';
                                    if (!isFoul && r.attWind && r.attWind[i] != null) {
                                        wDisp = formatWind(r.attWind[i]);
                                    }
                                    const wClickAttr = isFoul ? '' : `onclick="_cSubFieldWindActivate(${r.event_entry_id},${i})"`;
                                    windCells += `<td class="wind-cell ${wAttCls}" ${wClickAttr}>${wDisp}</td>`;
                                }
                            }
                        }

                        const bestDisp = r.status_code ? `<span class="sc-badge sc-${r.status_code}">${r.status_code}</span>` :
                            (r.best != null ? `<span class="best-mark">${r.best.toFixed(2)}</span>` : '<span class="no-rank">—</span>');
                        const bestWindDisp = (!r.status_code && r.bestWind != null && needsWind) ? `<div style="font-size:12px;color:var(--text-muted);">${formatWind(r.bestWind)}</div>` : '';
                        const rankDisp = r.status_code ? `<span class="sc-badge sc-${r.status_code}">${r.status_code}</span>` :
                            (r.rank != null ? r.rank : '<span class="no-rank">—</span>');

                        // Status dropdown cell
                        const scCell = `<td><select class="sc-select" data-eid="${r.event_entry_id}" data-hid="${heatId}" data-pid="${parentId}" onchange="_cSubFieldSetStatus(this)" title="DNS=불출전, DNF=미완주, DQ=실격, NM=기록없음" ${r._isNoShow ? 'disabled' : ''}>
                            <option value="">—</option><option value="DNS" ${r.status_code==='DNS'?'selected':''}>DNS</option>
                            <option value="DNF" ${r.status_code==='DNF'?'selected':''}>DNF</option>
                            <option value="DQ" ${r.status_code==='DQ'?'selected':''}>DQ</option>
                            <option value="NM" ${r.status_code==='NM'?'selected':''}>NM</option>
                        </select></td>`;

                        if (needsWind) {
                            const windScCell = `<td rowspan="2"><select class="sc-select" data-eid="${r.event_entry_id}" data-hid="${heatId}" data-pid="${parentId}" onchange="_cSubFieldSetStatus(this)" title="DNS=불출전, DNF=미완주, DQ=실격, NM=기록없음" ${r._isNoShow ? 'disabled' : ''}>
                                <option value="">—</option><option value="DNS" ${r.status_code==='DNS'?'selected':''}>DNS</option>
                                <option value="DNF" ${r.status_code==='DNF'?'selected':''}>DNF</option>
                                <option value="DQ" ${r.status_code==='DQ'?'selected':''}>DQ</option>
                                <option value="NM" ${r.status_code==='NM'?'selected':''}>NM</option>
                            </select></td>`;
                            return `<tr class="field-row1 ${r.status_code ? 'row-status-code' : ''}">
                                <td rowspan="2">${rankDisp}</td>
                                <td style="text-align:left;"><strong>${r.name}</strong> <span style="color:var(--text-muted);font-size:12px;">#${bib(r.bib_number)}</span></td>
                                ${distCells}
                                <td class="att-col-best" rowspan="2">${bestDisp}${bestWindDisp}</td>
                                ${windScCell}
                            </tr>
                            <tr class="field-row2 ${r.status_code ? 'row-status-code' : ''}">
                                <td style="text-align:left;font-size:12px;color:var(--text-muted);">${r.team || ''}</td>
                                ${windCells}
                            </tr>`;
                        } else {
                            return `<tr class="${r.status_code ? 'row-status-code' : ''}">
                                <td>${rankDisp}</td>
                                <td style="text-align:left;"><strong>${r.name}</strong> <span style="color:var(--text-muted);font-size:12px;">#${bib(r.bib_number)}</span></td>
                                ${distCells}<td class="att-col-best">${bestDisp}</td>${scCell}
                            </tr>`;
                        }
                    }).join('')}</tbody>
                </table>
            </div>
            <div class="field-ranking-panel">
                <h3>실시간 순위</h3>
                ${ranked.length === 0 && scRows.length === 0 ? '<div class="empty-state">기록 없음</div>' :
                    ranked.map(r => `<div class="ranking-item">
                        <span class="ranking-rank">${r.rank}</span>
                        <span class="ranking-name">${r.name} #${bib(r.bib_number)}</span>
                        <span class="ranking-best">${r.best.toFixed(2)}m${r.bestWind != null && needsWind ? ' (' + formatWind(r.bestWind) + ')' : ''}</span>
                    </div>`).join('') +
                    (scRows.length > 0 ? '<hr style="margin:6px 0;border-color:var(--border);">' + scRows.map(r => `<div class="ranking-item" style="opacity:0.6;">
                        <span class="sc-badge sc-${r.status_code}">${r.status_code}</span>
                        <span class="ranking-name">${r.name} #${bib(r.bib_number)}</span>
                    </div>`).join('') : '')}
            </div>
        </div>
        <div class="track-actions" style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" onclick="_cSubFieldSaveAll()" title="기록 확인 및 저장">기록 저장</button>
            <button class="btn btn-outline btn-sm" onclick="resetSubEventResults(${_cSubFieldData.evt.id}, '${(_cSubFieldData.evt.name||'').replace(/'/g, "\\'")}')"
                title="이 세부종목의 모든 기록과 WA 점수를 초기화합니다" style="color:#B4232C;">기록 초기화</button>
        </div>`;

    // Auto-focus the active input if it exists
    const activeInput = area.querySelector('.field-dist-input');
    if (activeInput) setTimeout(() => activeInput.focus(), 30);
}

function _cSubFieldActivate(entryId, attempt, heatId, parentId) {
    _cSubFieldActive = { entryId, attempt, heatId, parentId };
    _cSubFieldRender();
}

function _cSubFieldDeactivate() {
    if (!_cSubFieldActive) return;
    _cSubFieldActive = null;
    _cSubFieldRender();
}

function _cSubFieldKeydown(e, inp) {
    const eid = +inp.dataset.eid, att = +inp.dataset.att;
    const hid = +inp.dataset.hid, pid = +inp.dataset.pid;

    if (e.key === 'Enter') {
        e.preventDefault();
        const val = inp.value.trim();
        if (!val) return;
        if (/^[fFxX]$/.test(val)) { _cSubFieldFoul(eid, att, hid, pid); return; }
        const dist = parseFloat(val);
        if (isNaN(dist) || dist < 0) { inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1000); return; }
        _cSubFieldSave(eid, att, dist, hid, pid);
    } else if (e.key === 'Escape') {
        e.preventDefault();
        _cSubFieldDeactivate();
    } else if (e.key === 'Tab') {
        e.preventDefault();
        const val = inp.value.trim();
        if (val) {
            if (/^[fFxX]$/.test(val)) { _cSubFieldFoul(eid, att, hid, pid); return; }
            const dist = parseFloat(val);
            if (!isNaN(dist) && dist >= 0) { _cSubFieldSave(eid, att, dist, hid, pid); return; }
        }
        _cSubFieldAdvance(eid, att, e.shiftKey);
    }
}

function _cSubFieldAdvance(currentEntryId, currentAttempt, reverse) {
    const { entries } = _cSubFieldData;
    const sorted = [...entries].sort((a, b) => +(a.bib_number||0) - +(b.bib_number||0));
    const cells = [];
    sorted.forEach(r => { for (let a = 1; a <= 6; a++) cells.push({ entryId: r.event_entry_id, attempt: a }); });
    const idx = cells.findIndex(c => c.entryId === currentEntryId && c.attempt === currentAttempt);
    const next = reverse ? idx - 1 : idx + 1;
    if (next >= 0 && next < cells.length) {
        _cSubFieldActive = { ...cells[next], heatId: _cSubFieldData.heatId, parentId: _cSubFieldData.parentId };
        _cSubFieldRender();
    } else { _cSubFieldDeactivate(); }
}

async function _cSubFieldSave(entryId, attempt, distance, heatId, parentId) {
    try {
        // Preserve existing wind value when saving distance
        const existingResult = _cSubFieldData.results.find(r => r.event_entry_id === entryId && r.attempt_number === attempt);
        const wind = existingResult ? (existingResult.wind ?? null) : null;
        // ─── 옵티미스틱: _cSubFieldData.results 에 먼저 반영
        _cSubOptimisticUpsert(entryId, attempt, { heat_id: heatId, distance_meters: distance, wind, status_code: '' });
        _cSubFieldActive = null;
        _cSubFieldRender();

        const resp = await API.upsertResult({ heat_id: heatId, event_entry_id: entryId, attempt_number: attempt, distance_meters: distance, wind });
        if (!isOfflineResp(resp)) {
            _cSubFieldData.results = await API.getResults(heatId);
            _cSubFieldRender();
        }
        await syncCombinedFromSubEvent(parentId);
    } catch (err) { _recSaveFailed('기록', err, true); }
}

async function _cSubFieldFoul(entryId, attempt, heatId, parentId) {
    try {
        // ─── 옵티미스틱
        _cSubOptimisticUpsert(entryId, attempt, { heat_id: heatId, distance_meters: 0, status_code: '' });
        _cSubFieldActive = null;
        _cSubFieldRender();

        const resp = await API.upsertResult({ heat_id: heatId, event_entry_id: entryId, attempt_number: attempt, distance_meters: 0 });
        if (!isOfflineResp(resp)) {
            _cSubFieldData.results = await API.getResults(heatId);
            _cSubFieldRender();
        }
        showFoulNotice();
        await syncCombinedFromSubEvent(parentId);
    } catch (err) { _recSaveFailed('파울', err, true); }
}

async function _cSubFieldDblFoul(entryId, attempt, heatId, parentId) {
    await _cSubFieldFoul(entryId, attempt, heatId, parentId);
}

function _cSubFieldChange(inp) {
    const val = inp.value.trim().toLowerCase();
    if (val === 'x' || val === '-' || val === 'f') {
        inp.style.borderColor = 'var(--danger)';
        inp.style.background = 'var(--danger-light)';
    } else { inp.style.borderColor = ''; inp.style.background = ''; }
}

// Auto-save on blur for combined sub-field-distance
function _cSubFieldBlur(inp) {
    const val = inp.value.trim();
    if (!val) return;
    const eid = +inp.dataset.eid, att = +inp.dataset.att;
    const hid = +inp.dataset.hid, pid = +inp.dataset.pid;
    if (/^[fFxX]$/.test(val)) { _cSubFieldFoul(eid, att, hid, pid); return; }
    const dist = parseFloat(val);
    if (isNaN(dist) || dist < 0) return;
    _cSubFieldSave(eid, att, dist, hid, pid);
}

// Set status code for combined sub-field-distance entry
async function _cSubFieldSetStatus(sel) {
    const eid = +sel.dataset.eid, hid = +sel.dataset.hid, pid = +sel.dataset.pid;
    const sc = sel.value;
    try {
        // ─── 옵티미스틱: attempt null 에 저장 (status_code 는 세션 전체)
        _cSubOptimisticUpsert(eid, null, { heat_id: hid, status_code: sc, distance_meters: sc ? null : 0 });
        _cSubFieldRender();

        const resp = await API.upsertResult({ heat_id: hid, event_entry_id: eid, status_code: sc, distance_meters: sc ? null : undefined });
        if (!isOfflineResp(resp)) {
            _cSubFieldData.results = await API.getResults(hid);
            _cSubFieldRender();
        }
        await syncCombinedFromSubEvent(pid);
    } catch(e) { console.error('_cSubFieldSetStatus error:', e); }
}

// Save all + auto-NM detection for combined sub-field-distance
async function _cSubFieldSaveAll() {
    const { entries, results, heatId, parentId } = _cSubFieldData;
    let nmCount = 0;
    // Check each entry: if all recorded attempts are fouls (distance=0), auto-set NM
    for (const e of entries) {
        if (e.status === 'no_show') continue; // already DNS
        const er = results.filter(r => r.event_entry_id === e.event_entry_id);
        const hasStatusCode = er.some(r => r.status_code);
        if (hasStatusCode) continue; // already has status
        const attemptResults = er.filter(r => r.attempt_number != null);
        if (attemptResults.length === 0) continue; // no attempts yet
        // distance NULL 은 '풍속만 먼저 입력된 빈 시기' 이므로 파울로 세지 않는다
        const allFoul = attemptResults.every(r => r.distance_meters === 0);
        const hasValidDist = attemptResults.some(r => r.distance_meters != null && r.distance_meters > 0);
        // If all attempts are fouls (distance=0) and there are enough attempts, auto-NM
        // 10종/7종 필드종목은 3회 시기 (예: 원반, 포환, 창던지기, 멀리뛰기)
        if (allFoul && !hasValidDist && attemptResults.length >= 3) {
            try {
                await API.upsertResult({ heat_id: heatId, event_entry_id: e.event_entry_id, status_code: 'NM', distance_meters: null });
                nmCount++;
            } catch(err) { console.error('Auto-NM error:', err); }
        }
    }
    // Refresh data
    _cSubFieldData.results = await API.getResults(heatId);
    _cSubFieldRender();
    await syncCombinedFromSubEvent(parentId);
    const btn = document.querySelector('.track-actions .btn-primary');
    if (btn) {
        const msg = nmCount > 0 ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 저장됨 (NM ${nmCount}건 자동처리)` : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 저장됨';
        const orig = btn.textContent;
        btn.textContent = msg; btn.disabled = true;
        setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 2000);
    }
}
function _cSubFieldWindActivate(entryId, attempt) {
    _cSubFieldWindActive = { entryId, attempt };
    _cSubFieldActive = null;
    _cSubFieldRender();
}

function _cSubFieldWindDeactivate() {
    if (!_cSubFieldWindActive) return;
    _cSubFieldWindActive = null;
    _cSubFieldRender();
}

function _cSubFieldWindKeydown(e, inp) {
    const eid = +inp.dataset.eid, att = +inp.dataset.att;
    const hid = +inp.dataset.hid, pid = +inp.dataset.pid;
    if (e.key === 'Enter') {
        e.preventDefault();
        const wv = inp.value.trim();
        if (wv) {
            const wind = parseFloat(wv);
            if (!isNaN(wind)) { _cSubFieldWindSave(eid, att, wind, hid, pid); return; }
        }
        _cSubFieldWindDeactivate();
    } else if (e.key === 'Escape') {
        e.preventDefault();
        _cSubFieldWindDeactivate();
    } else if (e.key === 'Tab') {
        e.preventDefault();
        const wv = inp.value.trim();
        if (wv) {
            const wind = parseFloat(wv);
            if (!isNaN(wind)) _cSubFieldWindSave(eid, att, wind, hid, pid);
        }
        _cSubFieldWindAdvance(eid, att, e.shiftKey);
    }
}

function _cSubFieldWindBlur(inp) {
    setTimeout(() => {
        const active = document.activeElement;
        if (active && active.classList.contains('field-wind-input-2row')) return;
        const wv = inp.value.trim();
        if (wv) {
            const eid = +inp.dataset.eid, att = +inp.dataset.att;
            const hid = +inp.dataset.hid, pid = +inp.dataset.pid;
            const wind = parseFloat(wv);
            if (!isNaN(wind)) { _cSubFieldWindSave(eid, att, wind, hid, pid); return; }
        }
        _cSubFieldWindDeactivate();
    }, 100);
}

async function _cSubFieldWindSave(entryId, attempt, wind, heatId, parentId) {
    try {
        // 기록 입력 전에도 풍속만 먼저 저장 가능
        await API.upsertResult({ heat_id: heatId, event_entry_id: entryId, attempt_number: attempt, wind });
        _cSubFieldData.results = await API.getResults(heatId);
        _cSubFieldWindActive = null;
        _cSubFieldRender();
    } catch(err) { console.error('_cSubFieldWindSave error:', err); }
}

function _cSubFieldWindAdvance(currentEntryId, currentAttempt, reverse) {
    const { entries, results } = _cSubFieldData;
    const sorted = [...entries].sort((a, b) => +(a.bib_number||0) - +(b.bib_number||0));
    const cells = [];
    sorted.forEach(r => {
        const er = results.filter(res => res.event_entry_id === r.event_entry_id);
        for (let a = 1; a <= 6; a++) {
            const res = er.find(res => res.attempt_number === a);
            if (res && res.distance_meters != null && res.distance_meters > 0) cells.push({ entryId: r.event_entry_id, attempt: a });
        }
    });
    const idx = cells.findIndex(c => c.entryId === currentEntryId && c.attempt === currentAttempt);
    const next = reverse ? idx - 1 : idx + 1;
    if (next >= 0 && next < cells.length) {
        _cSubFieldWindActivate(cells[next].entryId, cells[next].attempt);
    } else { _cSubFieldWindDeactivate(); }
}

// ── Sub Field Height — toggle buttons (matches independent height events) ──
let _cSubHeightBarList = [];
let _cSubHeightData = { entries: [], attempts: [], heatId: null, parentId: null, evt: null };

function _renderSubFieldHeight(area, evt, entries, attempts, heatId, parentId) {
    // Build bar list from existing data
    const existingHeights = [...new Set(attempts.map(a => a.bar_height))].sort((a, b) => a - b);
    _cSubHeightBarList = [...new Set([..._cSubHeightBarList, ...existingHeights])].sort((a, b) => a - b);
    _cSubHeightData = { entries, attempts, heatId, parentId, evt };
    _cSubHeightRender(area);
}

function _cSubHeightAddBar() {
    const inp = document.getElementById('c-sub-height-bar-input');
    if (!inp) return;
    const val = parseFloat(inp.value);
    if (isNaN(val) || val <= 0) { inp.classList.add('error'); setTimeout(() => inp.classList.remove('error'), 1000); return; }
    const rounded = Math.round(val * 100) / 100;
    if (!_cSubHeightBarList.includes(rounded)) {
        _cSubHeightBarList.push(rounded);
        _cSubHeightBarList.sort((a, b) => a - b);
    }
    inp.value = '';
    _cSubHeightRender();
}

function _cSubHeightAddPlus5() {
    const last = _cSubHeightBarList.length > 0 ? _cSubHeightBarList[_cSubHeightBarList.length - 1] : 1.50;
    const next = Math.round((last + 0.05) * 100) / 100;
    if (!_cSubHeightBarList.includes(next)) {
        _cSubHeightBarList.push(next);
        _cSubHeightBarList.sort((a, b) => a - b);
    }
    document.getElementById('c-sub-height-bar-input').value = '';
    _cSubHeightRender();
}

function _cSubHeightRender(area) {
    if (!area) area = document.getElementById('combined-sub-area');
    if (!area) return;
    const { entries, attempts, heatId, parentId } = _cSubHeightData;
    const heights = _cSubHeightBarList.length > 0 ? [..._cSubHeightBarList] : [];

    let contentHtml = '';
    if (heights.length === 0) {
        contentHtml = `<div class="empty-state" style="padding:20px 0;">
            <p style="font-weight:600;">바 높이를 추가하세요</p>
            <p style="font-size:12px;color:var(--text-muted);margin-top:4px;">위의 '높이 추가' 버튼으로 시작 높이를 입력하세요</p>
        </div>`;
    } else {
        const rows = entries.map(e => {
            const ea = attempts.filter(a => a.event_entry_id === e.event_entry_id);
            const hd = {};
            ea.forEach(a => { if (!hd[a.bar_height]) hd[a.bar_height] = {}; hd[a.bar_height][a.attempt_number] = a.result_mark; });
            let best = null, elim = false;
            const isDNS = e.status === 'no_show';
            if (isDNS) elim = true;
            // Check for manual status_code from results
            let status_code = null;
            const subResults = _cSubHeightData.attempts; // height attempts don't have status_code, check via API if needed
            if (isDNS && !status_code) status_code = 'DNS';
            if (status_code) elim = true;
            // 순위 규칙은 공용 모듈 (WA TR 26.2·26.8) — 예전엔 이 화면만 카운트백 없이 최고 높이로만 순위를 매겼다
            const _hs = PaceRanking.heightStats(hd, heights);
            best = _hs.best; if (_hs.eliminated) elim = true;
            const isNM = elim && best == null && !isDNS && !status_code;
            if (isNM) status_code = 'NM';
            return { ...e, heightData: hd, bestHeight: best, best, failsAtBest: _hs.failsAtBest, totalFails: _hs.totalFails, eliminated: elim, _isNoShow: isDNS, status_code };
        });

        const rankedH = rows.filter(r => r.bestHeight != null).sort(PaceRanking.compareHeight);
        let rk = 1;
        rankedH.forEach((r, i) => { r.rank = (i > 0 && PaceRanking.compareHeight(rankedH[i - 1], r) === 0) ? rankedH[i - 1].rank : rk; rk = i + 2; });
        rows.forEach(r => {
            if (r.bestHeight == null) r.rank = null;
            else { const f = rankedH.find(x => x.event_entry_id === r.event_entry_id); if (f) r.rank = f.rank; }
        });

        let hdr = '<th>RANK</th><th>NAME / BIB</th>';
        heights.forEach(h => { hdr += `<th class="height-col-header" style="font-size:12px;">${formatHeight(h)}<br><button class="btn-bar-delete" onclick="_cSubHeightDeleteBar(${h})" title="${formatHeight(h)} 삭제">&times;</button></th>`; });
        hdr += '<th>최고</th><th>상태</th>';

        contentHtml = `
            <table class="data-table field-table height-toggle-table">
                <thead><tr>${hdr}</tr></thead>
                <tbody>${rows.map(r => {
                    let cells = '';
                    const hasManualStatus = r.status_code && !r._isNoShow && r.status_code !== 'NM';
                    if (r._isNoShow || hasManualStatus) {
                        heights.forEach(() => { cells += '<td class="height-toggle-cell" style="opacity:0.3;text-align:center;">—</td>'; });
                    } else {
                    heights.forEach(h => {
                        const hd = r.heightData[h] || {};
                        // WA Rule 30 (혼성, 단순화):
                        //   · 같은 높이에 O 가 있으면 → 남은 빈 시도 자동 비활성화
                        //   · 탈락(eliminated) 자의 빈 셀은 비활성화
                        //   · PASS('-') 는 그 차수만 포기 — 다음 차수 활성화 유지
                        const hasO = Object.values(hd).includes('O');
                        let cellContent = '<div class="height-attempt-row">';
                        for (let i = 1; i <= 3; i++) {
                            const mark = hd[i] || '';
                            const _normMark = mark === 'PASS' ? '-' : mark;
                            const markCls = _normMark === '-' ? 'mark-pass' : _normMark ? `mark-${_normMark}` : 'mark-empty';
                            const isEmpty = !mark;
                            const shouldDisable = (r.eliminated && isEmpty) || (hasO && isEmpty);
                            const _busy = _heightCellIsBusy(_heightCellKey(r.event_entry_id, h, i));
                            const busyAttr = _busy ? 'disabled data-busy="1"' : '';
                            const busyCls = _busy ? ' is-busy' : '';
                            const displayMark2 = _busy ? '…' : (_normMark === '-' ? '-' : (_normMark || '·'));
                            cellContent += `<button class="height-toggle-btn ${markCls}${busyCls}" onclick="_cSubHeightToggle(${r.event_entry_id},${h},${i})" ${shouldDisable ? 'disabled' : ''} ${busyAttr} title="${i}차 시도">${displayMark2}</button>`;
                        }
                        cellContent += '</div>';
                        cells += `<td class="height-toggle-cell">${cellContent}</td>`;
                    });
                    }
                    // Rank display
                    const rankDisp = r.status_code ? `<span class="sc-badge sc-${r.status_code}">${r.status_code}</span>` :
                        (r.rank || '—');
                    // Status dropdown
                    const scDropdown = `<select class="sc-select" data-eid="${r.event_entry_id}" data-hid="${heatId}" data-pid="${parentId}" onchange="_cSubHeightSetStatus(this)" title="DNS=불출전, DNF=미완주, DQ=실격, NM=기록없음" ${r._isNoShow ? 'disabled' : ''}>
                        <option value="">—</option><option value="DNS" ${r.status_code==='DNS'?'selected':''}>DNS</option>
                        <option value="DNF" ${r.status_code==='DNF'?'selected':''}>DNF</option>
                        <option value="DQ" ${r.status_code==='DQ'?'selected':''}>DQ</option>
                        <option value="NM" ${r.status_code==='NM'?'selected':''}>NM</option>
                    </select>`;
                    return `<tr class="${r.eliminated ? 'row-eliminated' : ''} ${r.status_code ? 'row-status-code' : ''} ${r._isNoShow ? 'row-dns' : ''}">
                        <td>${rankDisp}</td>
                        <td style="text-align:left;"><strong>${r.name}</strong> <span style="color:var(--text-muted);font-size:12px;">#${bib(r.bib_number)}</span></td>
                        ${cells}
                        <td>${r.bestHeight != null ? `<strong>${formatHeight(r.bestHeight)}</strong>` : '—'}</td>
                        <td>${scDropdown}</td>
                    </tr>`;
                }).join('')}</tbody>
            </table>`;
    }

    area.innerHTML = `
        <div class="height-controls">
            <label>높이 추가:</label>
            <input type="number" id="c-sub-height-bar-input" step="0.01" min="0" placeholder="예: 1.80" value="">
            <button class="btn btn-primary btn-sm" onclick="_cSubHeightAddBar()">추가</button>
            <button class="btn btn-outline btn-sm" onclick="_cSubHeightAddPlus5()">+5cm</button>
        </div>
        ${contentHtml}
        <div class="track-actions" style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" onclick="_cSubHeightSave()" title="현재 기록 상태를 확인하고 새로고침합니다">기록 저장</button>
            <button class="btn btn-outline btn-sm" onclick="resetSubEventResults(${_cSubHeightData.evt.id}, '${(_cSubHeightData.evt.name||'').replace(/'/g, "\\'")}')"
                title="이 세부종목의 모든 기록과 WA 점수를 초기화합니다" style="color:#B4232C;">기록 초기화</button>
        </div>`;
}

async function _cSubHeightDeleteBar(barHeight) {
    const h = parseFloat(barHeight);
    const attemptsAtHeight = (_cSubHeightData.attempts || []).filter(a => a.bar_height === h);
    if (attemptsAtHeight.length > 0) {
        if (!await uiConfirm(`${formatHeight(h)}에 ${attemptsAtHeight.length}개의 시기 기록이 있습니다.\n이 높이와 모든 기록을 삭제하시겠습니까?`)) return;
        try {
            const key = localStorage.getItem('op_key') || await uiPrompt('운영키를 입력하세요');
            if (!key) return;
            await api('POST', '/api/height-attempts/delete-bar', { heat_id: _cSubHeightData.heatId, bar_height: h, admin_key: key });
        } catch (err) { uiAlert('삭제 실패: ' + (err.error || '')); return; }
    }
    _cSubHeightBarList = _cSubHeightBarList.filter(x => x !== h);
    _cSubHeightData.attempts = await API.getHeightAttempts(_cSubHeightData.heatId);
    _cSubHeightRender();
}

async function _cSubHeightSave() {
    // ─── 단순 reload (2026-05 리빌드): 옵티미스틱 머지 제거.
    //     toggleHeightMark 와 동일하게, 셀별 직렬화 + 동기 reload 패턴이 끝난 시점에 호출되므로
    //     서버 응답만 신뢰하면 race 없음.
    try {
        const fresh = await API.getHeightAttempts(_cSubHeightData.heatId);
        _cSubHeightData.attempts = fresh;
        _cSubHeightRender();
    } catch (e) {
        console.error('_cSubHeightSave error:', e);
    }
    const btn = document.querySelector('.track-actions .btn-primary');
    if (btn) { const orig = btn.textContent; btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 저장됨'; btn.disabled = true; setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 1200); }
}

async function _cSubHeightToggle(entryId, barHeight, attemptNumber) {
    const { heatId, parentId } = _cSubHeightData;
    // ─── 2026-05 리빌드: toggleHeightMark 와 동일 패턴.
    //     · 셀별 직렬화 (이중 클릭 차단)
    //     · 옵티미스틱 머지 제거 (race 의 근원)
    //     · 클릭 즉시 busy 표시 → 서버 호출 → 통째 reload → 렌더
    //     · cycle: empty → X → O → '-' (pass) → empty (WA Rule 30)
    const cellKey = _heightCellKey(entryId, barHeight, attemptNumber);
    return _heightCellRunSerial(cellKey, async () => {
        const attempts = _cSubHeightData.attempts || [];
        const current = attempts.find(a =>
            a.event_entry_id === entryId && a.bar_height === barHeight && a.attempt_number === attemptNumber
        );
        const currentMark = current ? current.result_mark : '';
        const newMark = _heightNextMark(currentMark);

        _heightCellMarkBusy(cellKey, true);
        _cSubHeightRender();
        try {
            const resp = await API.saveHeightAttempt({
                heat_id: heatId,
                event_entry_id: entryId,
                bar_height: barHeight,
                attempt_number: attemptNumber,
                result_mark: newMark
            });
            if (!isOfflineResp(resp)) {
                // 서버에서 통째 재조회
                _cSubHeightData.attempts = await API.getHeightAttempts(heatId);
            } else {
                // 오프라인: 화면 업데이트만 로컬에서 반영
                if (!Array.isArray(_cSubHeightData.attempts)) _cSubHeightData.attempts = [];
                const idx = _cSubHeightData.attempts.findIndex(a =>
                    a.event_entry_id === entryId && a.bar_height === barHeight && a.attempt_number === attemptNumber
                );
                if (!newMark) {
                    if (idx >= 0) _cSubHeightData.attempts.splice(idx, 1);
                } else {
                    const norm = newMark === '-' ? 'PASS' : newMark;
                    const base = idx >= 0 ? { ..._cSubHeightData.attempts[idx] } : {
                        event_entry_id: entryId, bar_height: barHeight,
                        attempt_number: attemptNumber, heat_id: heatId
                    };
                    base.result_mark = norm;
                    if (idx >= 0) _cSubHeightData.attempts[idx] = base;
                    else _cSubHeightData.attempts.push(base);
                }
            }
            // 부모 종합 점수 갱신 (실패해도 무시)
            syncCombinedFromSubEvent(parentId).catch(()=>{});
        } catch (err) {
            console.error('_cSubHeightToggle error:', err);
            try { _cSubHeightData.attempts = await API.getHeightAttempts(heatId); } catch(_) {}
        } finally {
            _heightCellMarkBusy(cellKey, false);
            _cSubHeightRender();
        }
    });
}

// ── WA Summary ──────────────────────────────────────────────
function _buildWASummary(subOrder) {
    const evt = _combinedParentEvt || state.selectedEvent;
    if (!evt) return '';
    const subDefs = evt.gender === 'M' ? DECATHLON_EVENTS : HEPTATHLON_EVENTS;
    const seDef = subDefs.find(se => se.order === subOrder);
    if (!seDef) return '';
    const rows = state.combinedEntries.map(e => {
        let cum = 0;
        subDefs.forEach(se => { if (se.order < subOrder) { const sc = state.combinedScores.find(s => s.event_entry_id === e.event_entry_id && s.sub_event_order === se.order); cum += sc ? (sc.wa_points||0) : 0; } });
        const sc = state.combinedScores.find(s => s.event_entry_id === e.event_entry_id && s.sub_event_order === subOrder);
        const wa = sc ? sc.wa_points : 0, raw = sc ? sc.raw_record : null;
        return { ...e, cum, wa, raw, total: cum + wa };
    }).sort((a,b) => b.total - a.total);
    return `<table class="data-table" style="font-size:12px;margin-top:4px;">
        <thead><tr><th>순위</th><th>BIB</th><th style="text-align:left;">선수명</th><th>기록</th><th>WA점수</th><th>이전누적</th><th>현재누적</th></tr></thead>
        <tbody>${rows.map((r,i) => {
            const isHt = seDef.key && (seDef.key.includes('high_jump') || seDef.key.includes('pole_vault'));
            const rec = r.raw && r.raw > 0 ? (seDef.unit === 's' ? formatTime(r.raw) : (isHt ? formatHeight(r.raw) : r.raw.toFixed(2) + 'm')) : '—';
            return `<tr><td>${i+1}</td><td>${bib(r.bib_number)}</td><td style="text-align:left;">${r.name}</td>
                <td><strong>${rec}</strong></td><td>${r.wa || '—'}</td><td>${r.cum || '—'}</td><td><strong>${r.total || '—'}</strong></td></tr>`;
        }).join('')}</tbody></table>`;
}

// ── Sync combined scores ────────────────────────────────────
async function syncCombinedFromSubEvent(parentEventId) {
    try {
        await API.syncCombinedScores(parentEventId);
        state.combinedScores = await API.getCombinedScores(parentEventId);
        // Update WA summary if visible
        const waEl = document.querySelector('details > table.data-table');
        if (waEl && _combinedActiveTab > 0) {
            const details = waEl.closest('details');
            if (details) { const sum = details.querySelector('summary'); details.innerHTML = ''; if (sum) details.appendChild(sum); details.insertAdjacentHTML('beforeend', _buildWASummary(_combinedActiveTab)); }
        }
    } catch(e) { console.error('[syncCombined]', e); }
}

// ADMIN KEY — edit lock for completed events (custom modal)
// ============================================================
let _adminUnlocked = false;

async function checkAdminBeforeEdit(callback) {
    // If event is completed, require admin key
    if (state.selectedEvent && state.selectedEvent.round_status === 'completed' && !_adminUnlocked) {
        showAdminKeyModal(async (key) => {
            if (!key) return;
            try {
                await API.verifyAdmin(key);
                _adminUnlocked = true;
                callback();
            } catch (e) {
                showBanner(document.querySelector('.barcode-banner') || document.body, 'error', '관리자 키가 올바르지 않습니다.');
            }
        });
        return;
    }
    callback();
}

function showAdminKeyModal(onSubmit) {
    // Remove old overlay to prevent stale event listeners
    let overlay = document.getElementById('admin-key-overlay');
    if (overlay) overlay.remove();
    
    overlay = document.createElement('div');
    overlay.id = 'admin-key-overlay';
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `<div class="modal modal-sm">
        <div class="modal-header"><div class="modal-title">관리자 인증 필요</div></div>
        <div class="modal-form">
            <p style="padding:8px 0;font-size:13px;">경기가 완료된 상태입니다. 수정하려면 관리자 키를 입력하세요.</p>
            <input type="password" id="admin-key-modal-input" class="form-input"
                   placeholder="관리자 키 (영문/숫자)"
                   autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
                   lang="en" inputmode="text"
                   style="width:100%;padding:8px 12px;margin-top:4px;ime-mode:disabled;">
            <div id="admin-key-ime-warn" style="display:none;color:#8A5A00;font-size:12px;margin-top:6px;font-weight:600;">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#d97706;" class="ui-emoji"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> 한글이 입력되었습니다. 키보드 <b>한/영 키</b>를 눌러 영문 모드로 전환 후 다시 입력해 주세요.
            </div>
            <div id="admin-key-modal-error" style="display:none;color:var(--danger);font-size:12px;margin-top:6px;"></div>
        </div>
        <div class="modal-footer">
            <button id="admin-key-cancel-btn" class="btn btn-ghost">취소</button>
            <button id="admin-key-submit-btn" class="btn btn-primary">인증</button>
        </div>
    </div>`;
    document.body.appendChild(overlay);
    overlay.style.display = 'flex';
    const inp = document.getElementById('admin-key-modal-input');
    const imeWarn = document.getElementById('admin-key-ime-warn');
    inp.value = '';
    // 한글(가-힣) 또는 한글 자모(ㄱ-ㅣ) 감지 함수
    const _hasHangul = (s) => /[\u3131-\u318E\uAC00-\uD7A3]/.test(s || '');
    const _checkIme = () => {
        if (_hasHangul(inp.value)) {
            imeWarn.style.display = 'block';
        } else {
            imeWarn.style.display = 'none';
        }
    };
    inp.addEventListener('input', _checkIme);
    inp.addEventListener('compositionend', _checkIme);
    let submitted = false;
    const closeOverlay = () => { overlay.remove(); };
    const submit = () => {
        if (submitted) return;
        // 한글 감지 시 제출 차단 + 경고 + 자동 클리어
        if (_hasHangul(inp.value)) {
            imeWarn.style.display = 'block';
            inp.value = '';
            setTimeout(() => inp.focus(), 50);
            return;
        }
        submitted = true;
        closeOverlay();
        onSubmit(inp.value);
    };
    document.getElementById('admin-key-submit-btn').onclick = submit;
    document.getElementById('admin-key-cancel-btn').onclick = closeOverlay;
    inp.onkeydown = (e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') closeOverlay(); };
    // Close on overlay background click
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeOverlay(); });
    setTimeout(() => inp.focus(), 50);
}

// ============================================================
// QUALIFICATION WORKFLOW — Q/q per-athlete, combined ranking
// ============================================================
let _qualMode = 'final'; // or 'semifinal'
let _qualAllRows = []; // all heats combined data

async function loadAllHeatsForQual() {
    // Load entries and results from ALL heats
    const allRows = [];
    for (const heat of state.heats) {
        const entries = await API.getHeatEntries(heat.id);
        const results = await API.getResults(heat.id);
        entries.forEach(e => {
            const r = results.find(r => r.event_entry_id === e.event_entry_id);
            allRows.push({
                ...e,
                heat_id: heat.id,
                heat_number: heat.heat_number,
                // 상태코드(DQ/DNF/DNS)가 있으면 기록이 남아 있어도 진출 대상이 아니다 — 예전엔 status_code 를 안 실어 DQ 선수도 자동 선정됐다
                time_seconds: (r && !r.status_code) ? r.time_seconds : null,
                status_code: r ? (r.status_code || '') : '',
                qual: null // Q, q, or null
            });
        });
    }
    // Sort by time
    allRows.sort((a, b) => {
        if (a.time_seconds == null && b.time_seconds == null) return 0;
        if (a.time_seconds == null) return 1;
        if (b.time_seconds == null) return -1;
        return a.time_seconds - b.time_seconds;
    });
    // Assign rank
    let rk = 1;
    allRows.forEach((r, i) => {
        if (r.time_seconds == null) { r.rank = ''; return; }
        if (i > 0 && allRows[i - 1].time_seconds === r.time_seconds) r.rank = allRows[i - 1].rank;
        else r.rank = rk;
        rk = i + 2;
    });
    _qualAllRows = allRows;
    return allRows;
}

async function openSemifinalQualification() {
    _qualMode = 'semifinal';
    await loadAllHeatsForQual();
    renderQualPanel('준결승 진출자 선택', true);
    document.getElementById('track-qual-section').style.display = 'block';
}

async function openTrackQualification() {
    _qualMode = 'final';
    await loadAllHeatsForQual();
    renderQualPanel('결승 진출자 선택', false);
    document.getElementById('track-qual-section').style.display = 'block';
}

function renderQualPanel(title, isSemifinal) {
    const section = document.getElementById('track-qual-section');
    const rows = _qualAllRows;
    const withTime = rows.filter(r => r.time_seconds != null);
    const noTime = rows.filter(r => r.time_seconds == null);

    // View mode tabs: combined vs per-heat
    const heatNums = [...new Set(rows.map(r => r.heat_number))].sort((a,b) => a - b);

    // Auto Q/q assignment controls
    const totalWithTime = withTime.length;
    const defaultQPerHeat = Math.min(3, Math.ceil(totalWithTime / (heatNums.length || 1)));
    const defaultQ = Math.min(defaultQPerHeat * heatNums.length, totalWithTime);

    // 중·고연맹 요강: 예선이 5조 이상이면 준결승을 둔다 — 예선에서 바로 결승을 뽑으려 할 때 안내
    const kjafSemiNote = (!isSemifinal && state.selectedEvent && state.selectedEvent.round_type === 'preliminary' && heatNums.length >= 5
        && String((state.competition || {}).federation || '').toUpperCase() === 'KJAF')
        ? `<div style="margin:0 0 8px;padding:8px 12px;border:1px solid #C24A2E;background:#F6E4DF;border-radius:6px;font-size:12px;color:#0E0E10;">예선이 ${heatNums.length}조입니다 — 중·고연맹 요강은 예선 5조 이상이면 <b>준결승</b>을 둡니다. 결승 대신 '준결승 진출자 선택'을 쓰세요.</div>` : '';
    section.innerHTML = `
        <div class="qual-panel-header">
            <h3>${title}</h3>
            <button class="btn btn-sm btn-ghost" onclick="document.getElementById('track-qual-section').style.display='none'" title="진출자 선택 패널을 닫습니다">닫기</button>
        </div>
        ${kjafSemiNote}
        <div style="margin-bottom:8px;display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-sm ${true ? 'btn-primary' : 'btn-outline'}" id="qual-view-all" onclick="switchQualView('all')" title="모든 조의 결과를 기록 순으로 정렬합니다">전체 통합</button>
            ${heatNums.map(n => `<button class="btn btn-sm btn-outline" id="qual-view-h${n}" onclick="switchQualView(${n})" title="${n}조 선수만 표시합니다">${n}조</button>`).join('')}
        </div>
        <div style="margin-bottom:8px;padding:8px 12px;background:#f0f4ff;border-radius:var(--radius);border-left:3px solid var(--primary);display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <span style="font-size:12px;font-weight:700;">자동 배분:</span>
            <label style="font-size:12px;">Q(순위진출/조):</label>
            <input type="number" id="qual-auto-Q-per-heat" value="${defaultQPerHeat}" min="0" max="20" style="width:50px;padding:2px 6px;border:1px solid var(--gray);border-radius:4px;font-size:12px;" title="각 조에서 순위로 자동 진출하는 인원">
            <label style="font-size:12px;">q(기록진출):</label>
            <input type="number" id="qual-auto-q-total" value="${Math.max(0, 8 - defaultQ)}" min="0" max="20" style="width:50px;padding:2px 6px;border:1px solid var(--gray);border-radius:4px;font-size:12px;" title="순위 진출 후 나머지 기록순으로 추가 진출하는 인원">
            <button class="btn btn-sm btn-primary" onclick="autoAssignQualification()" title="입력한 인원수에 따라 자동으로 Q/q를 배정합니다">자동 배분</button>
            <button class="btn btn-sm btn-outline" onclick="clearAllQualification()" title="모든 Q/q 선택을 초기화합니다">초기화</button>
        </div>
        <p class="qual-desc" style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">
            <strong>Q</strong> = 순위 자동진출 (대형큐: 조별 상위) &nbsp; <strong>q</strong> = 기록 진출 (소형큐: 나머지 기록순) &nbsp; 클릭으로 Q → q → 해제 전환
        </p>
        <div id="qual-table-container"></div>
        ${isSemifinal ? `
            <div style="margin:10px 0;display:flex;align-items:center;gap:8px;padding:8px 12px;background:#F6E4DF;border-radius:var(--radius);border-left:3px solid #C24A2E;">
                <label style="font-size:12px;font-weight:700;">준결승 조 수:</label>
                <input type="number" id="semi-group-count" value="2" min="1" max="8" style="width:60px;padding:6px 10px;border:2px solid #C24A2E;border-radius:4px;font-size:14px;font-weight:700;text-align:center;" title="생성할 준결승 조의 수를 입력하세요">
                <span style="font-size:12px;color:var(--text-muted);">WA 규정: ≤800m 종목 조당 최대 8명, 서펜타인 시딩</span>
            </div>
        ` : `
            <div style="margin:10px 0;display:flex;align-items:center;gap:8px;padding:8px 12px;background:#F6E4DF;border-radius:var(--radius);border-left:3px solid var(--green);">
                <label style="font-size:12px;font-weight:700;">결승 조 수:</label>
                <input type="number" id="final-group-count" value="1" min="1" max="4" style="width:60px;padding:6px 10px;border:2px solid var(--green);border-radius:4px;font-size:14px;font-weight:700;text-align:center;" title="결승 조 수 (기본 1조)">
                <span style="font-size:12px;color:var(--text-muted);">WA 규정: 자동 레인 배정 (중앙→외곽)</span>
            </div>
        `}
        <div class="qual-actions" style="margin-top:10px;">
            ${isSemifinal
                ? `<button class="btn btn-primary" onclick="approveSemifinalQualification()" title="q 선택 선수를 준결승으로 이동합니다">준결승 확정 및 생성</button>`
                : `<button class="btn btn-primary" onclick="approveQualification()" title="q 선택 선수를 결승으로 이동합니다">결승 확정 및 생성</button>`
            }
            <button class="btn btn-outline" onclick="openManualHeatEditUI()" style="margin-left:8px;" title="생성 후 수동으로 조 편성/레인 수정">생성 후 수동 편집</button>
        </div>`;

    renderQualTable('all');
}

// Auto-assign Q (large-queue: per-heat top N) and q (small-queue: remaining best times)
function autoAssignQualification() {
    const qPerHeat = parseInt(document.getElementById('qual-auto-Q-per-heat')?.value) || 0;
    const qTotal = parseInt(document.getElementById('qual-auto-q-total')?.value) || 0;

    // 선정 규칙은 공용 모듈(public/lib/ranking.js · WA TR 20.3/21):
    //   상태코드(DQ/DNF…) 선수 제외, 마지막 자리 동기록(1/1000초)은 자동으로 가르지 않고 경고로 알린다.
    _qualAllRows.forEach(r => { r.qual = null; r.tieWarn = false; });
    const _aq = PaceRanking.autoQualify(_qualAllRows, qPerHeat, qTotal);
    _qualAllRows.forEach(r => { if (_aq.Q.has(r.event_entry_id)) r.qual = 'Q'; else if (_aq.q.has(r.event_entry_id)) r.qual = 'q'; });
    const _sec = document.getElementById('track-qual-section');
    if (_sec) {
        let warn = document.getElementById('qual-tie-warning');
        if (!warn) { warn = document.createElement('div'); warn.id = 'qual-tie-warning'; warn.style.cssText = 'margin:8px 0;padding:10px 12px;border-radius:8px;background:#F9E3E5;border:1.5px solid #d32f2f;color:#B4232C;font-size:13px;font-weight:600;line-height:1.6;'; _sec.insertBefore(warn, _sec.firstChild); }
        if (_aq.ties.length) {
            const nameOf = id => { const r = _qualAllRows.find(x => x.event_entry_id === id); return r ? `${r.name}(${r.heat_number}조 ${formatTime(r.time_seconds)})` : id; };
            _aq.ties.forEach(t => t.ids.forEach(id => { const r = _qualAllRows.find(x => x.event_entry_id === id); if (r) r.tieWarn = true; }));
            warn.innerHTML = PaceIcons.svg('warn', { style: 'margin-right:4px;color:#B4232C' }) + '진출 마지막 자리에 동기록이 있습니다 — 자동 선정은 앞 순서대로만 넣었으니 심판장 결정(레인 여유 시 모두 진출 / 추첨)에 따라 직접 조정하세요.<br>' +
                _aq.ties.map(t => `· ${t.type === 'Q' ? t.heat_number + '조 순위 진출(Q)' : '기록 진출(q)'}: ${t.ids.map(nameOf).join(' = ')}`).join('<br>');
            warn.style.display = 'block';
        } else warn.style.display = 'none';
    }

    // Re-render
    const activeBtn = document.querySelector('#track-qual-section .btn-primary[id^="qual-view-"]');
    const viewFilter = activeBtn?.id === 'qual-view-all' ? 'all' : parseInt(activeBtn?.id?.replace('qual-view-h', ''));
    renderQualTable(viewFilter || 'all');
}

function clearAllQualification() {
    _qualAllRows.forEach(r => r.qual = null);
    const activeBtn = document.querySelector('#track-qual-section .btn-primary[id^="qual-view-"]');
    const viewFilter = activeBtn?.id === 'qual-view-all' ? 'all' : parseInt(activeBtn?.id?.replace('qual-view-h', ''));
    renderQualTable(viewFilter || 'all');
}

function switchQualView(heatNum) {
    // Toggle button styles
    document.querySelectorAll('#track-qual-section .btn-sm').forEach(b => {
        if (b.id?.startsWith('qual-view-')) {
            b.classList.remove('btn-primary');
            b.classList.add('btn-outline');
        }
    });
    const targetId = heatNum === 'all' ? 'qual-view-all' : `qual-view-h${heatNum}`;
    const btn = document.getElementById(targetId);
    if (btn) { btn.classList.remove('btn-outline'); btn.classList.add('btn-primary'); }

    renderQualTable(heatNum);
}

function renderQualTable(heatFilter) {
    let rows = [..._qualAllRows];
    if (heatFilter !== 'all') rows = rows.filter(r => r.heat_number === heatFilter);
    // Recompute rank for filtered view
    const withTime = rows.filter(r => r.time_seconds != null);
    withTime.sort((a, b) => a.time_seconds - b.time_seconds);
    let rk = 1;
    withTime.forEach((r, i) => {
        if (i > 0 && withTime[i - 1].time_seconds === r.time_seconds) r.displayRank = withTime[i - 1].displayRank;
        else r.displayRank = rk;
        rk = i + 2;
    });
    const noTime = rows.filter(r => r.time_seconds == null);
    noTime.forEach(r => r.displayRank = '');
    const sorted = [...withTime, ...noTime];

    document.getElementById('qual-table-container').innerHTML = `
        <table class="data-table" style="font-size:12px;">
            <thead><tr>
                <th style="width:40px;">순위</th>
                <th style="width:40px;">Q/q</th>
                <th style="width:40px;">조</th>
                <th style="width:50px;">BIB</th>
                <th style="text-align:left;">선수명</th><th style="text-align:left;">소속</th>
                <th style="width:80px;">기록</th>
            </tr></thead>
            <tbody>${sorted.map(r => {
                const qualBadge = r.qual === 'Q' ? '<span class="qual-badge qual-Q" title="순위 자동진출 (Q)">Q</span>'
                    : r.qual === 'q' ? '<span class="qual-badge qual-q" title="기록 진출 (q)">q</span>'
                    : '<span class="qual-badge qual-none" title="클릭하여 진출 설정">—</span>';
                return `<tr class="${r.qual ? 'row-qual-selected' : ''}">
                    <td>${r.displayRank || '—'}</td>
                    <td style="cursor:pointer;" onclick="toggleQual(${r.event_entry_id})" title="클릭: Q(순위진출)→q(기록진출)→해제">${qualBadge}</td>
                    <td>${r.heat_number}조</td>
                    <td><strong>${bib(r.bib_number)}</strong></td>
                    <td style="text-align:left;">${r.name}</td>
                    <td style="font-size:12px;text-align:left;">${r.team || ''}</td>
                    <td>${r.time_seconds != null ? formatTime(r.time_seconds) : '—'}</td>
                </tr>`;
            }).join('')}</tbody>
        </table>
        <div style="margin-top:6px;font-size:12px;color:var(--text-muted);">
            총 ${sorted.length}명 / Q(순위): ${_qualAllRows.filter(r => r.qual === 'Q').length}명, q(기록): ${_qualAllRows.filter(r => r.qual === 'q').length}명
        </div>`;
}

function toggleQual(entryId) {
    const r = _qualAllRows.find(r => r.event_entry_id === entryId);
    if (!r) return;
    // Cycle: null → Q → q → null
    if (r.qual == null) r.qual = 'Q';
    else if (r.qual === 'Q') r.qual = 'q';
    else r.qual = null;
    // Re-render current view
    const activeBtn = document.querySelector('#track-qual-section .btn-primary[id^="qual-view-"]');
    const viewFilter = activeBtn?.id === 'qual-view-all' ? 'all' : parseInt(activeBtn?.id?.replace('qual-view-h', ''));
    renderQualTable(viewFilter || 'all');
}

async function approveQualification() {
    const qualified = _qualAllRows.filter(r => r.qual === 'Q' || r.qual === 'q');
    if (qualified.length === 0) { uiAlert('진출자가 선택되지 않았습니다. Q 또는 q를 지정하세요.'); return; }
    const groupCount = parseInt(document.getElementById('final-group-count')?.value) || 1;
    if (!await uiConfirm(`결승 ${groupCount}개 조로 ${qualified.length}명을 확정하고 결승 라운드를 생성합니다.\nWA 규정에 따라 서펜타인 시딩 및 레인 배정이 적용됩니다.\n계속하시겠습니까?`)) return;

    const selections = _qualAllRows.map(r => ({
        event_entry_id: r.event_entry_id,
        selected: r.qual === 'Q' || r.qual === 'q' ? 1 : 0,
        qualification_type: r.qual || ''
    }));
    try {
        await API.saveQualifications(state.selectedEventId, selections);
        await API.approveQualifications(state.selectedEventId);
        const res = await API.createFinalWithGroups(state.selectedEventId, groupCount);
        state.events = await API.getAllEvents(getCompetitionId());
        renderMatrix();
        document.getElementById('track-qual-section').style.display = 'none';

        // Show lane assignment review panel instead of simple alert
        if (res.final_event_id) {
            await showLaneAssignmentReview(res.final_event_id, res.count);
        } else {
            uiAlert(`결승 생성 완료 (${res.count}명 진출, ${groupCount}개 조)`);
        }
    } catch (e) { uiAlert('결승 생성 실패: ' + (e.error || '')); }
    renderAuditLog();
}

// Lane Assignment Review — shows WA lane assignment reasons and allows editing
async function showLaneAssignmentReview(finalEventId, athleteCount) {
    try {
        const data = await fetch(`/api/events/${finalEventId}/lane-assignments`).then(r => r.json());
        if (!data.heats || data.heats.length === 0) {
            uiAlert(`결승 생성 완료 (${athleteCount}명 진출)`);
            return;
        }

        // Build review modal
        let html = `
        <div class="lane-review-overlay" id="lane-review-overlay" style="position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;">
            <div style="background:white;border-radius:12px;max-width:800px;width:100%;max-height:90vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.3);">
                <div style="padding:20px 24px;border-bottom:1px solid #E4E1DA;background:linear-gradient(135deg,#E3F1E8,#E3F1E8);border-radius:12px 12px 0 0;">
                    <h3 style="margin:0;font-size:16px;color:#17723F;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 결승 라운드 생성 완료</h3>
                    <p style="margin:4px 0 0;font-size:13px;color:#17723F;">${data.event_name} — ${athleteCount}명 진출 / WA ${data.pattern_label || '기본'} 레인 배정</p>
                </div>
                <div style="padding:16px 24px;">
                    <p style="font-size:12px;color:#5F5C56;margin-bottom:12px;">
                        WA 규정에 따라 자동 레인 배정이 완료되었습니다. 각 선수의 배정 사유를 확인하고, 필요 시 레인을 수정할 수 있습니다.
                    </p>`;

        for (const heat of data.heats) {
            html += `<div style="margin-bottom:16px;">`;
            if (data.heats.length > 1) {
                html += `<h4 style="font-size:13px;color:#4A4743;margin-bottom:8px;padding:4px 0;border-bottom:1px solid #E4E1DA;">${heat.heat_name}</h4>`;
            }
            html += `<table style="width:100%;border-collapse:collapse;font-size:12px;">
                <thead>
                    <tr style="background:#FAF9F6;">
                        <th style="padding:6px 8px;text-align:center;border:1px solid #E4E1DA;width:60px;">레인</th>
                        <th style="padding:6px 8px;text-align:left;border:1px solid #E4E1DA;width:50px;">배번</th>
                        <th style="padding:6px 8px;text-align:left;border:1px solid #E4E1DA;">이름</th>
                        <th style="padding:6px 8px;text-align:left;border:1px solid #E4E1DA;">소속</th>
                        <th style="padding:6px 8px;text-align:left;border:1px solid #E4E1DA;">배정 사유</th>
                    </tr>
                </thead>
                <tbody>`;
            for (const e of heat.entries) {
                const maxLane = Math.max(8, heat.entries.length);
                let laneOptions = '';
                for (let l = 1; l <= maxLane; l++) {
                    laneOptions += `<option value="${l}"${l === e.lane_number ? ' selected' : ''}>${l}</option>`;
                }
                html += `<tr>
                    <td style="padding:6px 8px;text-align:center;border:1px solid #E4E1DA;">
                        <select data-heat-entry-id="${e.heat_entry_id}" class="lane-review-select" style="width:48px;text-align:center;padding:2px 4px;border:1px solid #D6D3CB;border-radius:4px;font-size:12px;">
                            ${laneOptions}
                        </select>
                    </td>
                    <td style="padding:6px 8px;border:1px solid #E4E1DA;font-weight:600;">${e.bib_number || '—'}</td>
                    <td style="padding:6px 8px;border:1px solid #E4E1DA;">${e.name || '—'}</td>
                    <td style="padding:6px 8px;border:1px solid #E4E1DA;color:#5F5C56;">${e.team || '—'}</td>
                    <td style="padding:6px 8px;border:1px solid #E4E1DA;font-size:12px;color:#6366f1;">${e.reason}</td>
                </tr>`;
            }
            html += `</tbody></table></div>`;
        }

        html += `</div>
                <div style="padding:16px 24px;border-top:1px solid #E4E1DA;display:flex;gap:8px;justify-content:flex-end;">
                    <button class="btn btn-outline btn-sm" onclick="closeLaneReview(${finalEventId})" style="padding:8px 16px;">변경 없이 닫기</button>
                    <button class="btn btn-primary btn-sm" onclick="saveLaneReview(${finalEventId})" style="padding:8px 16px;">레인 저장 및 확인</button>
                </div>
            </div>
        </div>`;

        // Insert into DOM
        const existing = document.getElementById('lane-review-overlay');
        if (existing) existing.remove();
        document.body.insertAdjacentHTML('beforeend', html);

    } catch (err) {
        console.error('Lane assignment review error:', err);
        uiAlert(`결승 생성 완료 (${athleteCount}명 진출)\n레인 배정 확인 중 오류 발생`);
    }
}

function closeLaneReview(finalEventId) {
    const overlay = document.getElementById('lane-review-overlay');
    if (overlay) overlay.remove();
    selectEvent(finalEventId);
}

async function saveLaneReview(finalEventId) {
    const selects = document.querySelectorAll('.lane-review-select');
    const assignments = [];
    selects.forEach(sel => {
        assignments.push({
            heat_entry_id: parseInt(sel.dataset.heatEntryId),
            lane_number: parseInt(sel.value)
        });
    });

    // Check for duplicates within each heat
    const byHeat = {};
    for (const a of assignments) {
        // We need heat_id from heat_entry — group by parent heat
        if (!byHeat[a.heat_entry_id]) byHeat[a.heat_entry_id] = a.lane_number;
    }

    try {
        // Save all lane assignments
        const resp = await fetch('/api/lanes/bulk-update', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-admin-key': localStorage.getItem('pace_admin_key') || ''
            },
            body: JSON.stringify({ assignments })
        });
        if (!resp.ok) {
            const err = await resp.json();
            throw new Error(err.error || 'Lane update failed');
        }
        showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 레인 배정 저장 완료', 'success', 2000);
    } catch (e) {
        showToast('레인 저장 실패: ' + e.message, 'error', 3000);
    }

    closeLaneReview(finalEventId);
}

async function approveSemifinalQualification() {
    const qualified = _qualAllRows.filter(r => r.qual === 'Q' || r.qual === 'q');
    if (qualified.length === 0) { uiAlert('진출자가 선택되지 않았습니다. Q 또는 q를 지정하세요.'); return; }
    const groupCount = parseInt(document.getElementById('semi-group-count')?.value) || 2;
    if (!await uiConfirm(`준결승 ${groupCount}개 조로 ${qualified.length}명을 확정하고 준결승 라운드를 생성합니다.\n계속하시겠습니까?`)) return;

    const selections = _qualAllRows.map(r => ({
        event_entry_id: r.event_entry_id,
        selected: r.qual === 'Q' || r.qual === 'q',
        qualification_type: r.qual || ''
    }));

    try {
        const res = await API.createSemifinal(state.selectedEventId, groupCount, selections);
        state.events = await API.getAllEvents(getCompetitionId());
        renderMatrix();
        document.getElementById('track-qual-section').style.display = 'none';

        // Show lane assignment review panel
        if (res.semi_event_id) {
            await showLaneAssignmentReview(res.semi_event_id, res.count);
        } else {
            uiAlert(`준결승 생성 완료 (${res.count}명, ${groupCount}개 조)`);
        }
    } catch (e) { uiAlert('준결승 생성 실패: ' + (e.error || '')); }
    renderAuditLog();
}

// ============================================================
// COMPLETE UI BUILDER — unified for all event types
// ============================================================
function _buildCompleteUI(evt) {
    // NOTE: 한글 깨짐 이슈로 "결과 이미지" 다운로드 버튼은 제거함 (PDF 결과지로 대체)
    if (evt.round_status === 'completed') {
        return `<div style="display:inline-flex;align-items:center;gap:8px;padding:6px 12px;background:#F6E4DF;border-radius:var(--radius);color:#A63E26;font-weight:600;font-size:12px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 경기 완료됨</div>
                <button class="btn btn-warning btn-sm" onclick="revertRoundComplete()" title="경기 완료를 취소하고 다시 진행 중 상태로 되돌립니다">완료 취소</button>
                ${(evt.round_type === 'final' && !evt.parent_event_id) ? `<button class="btn btn-primary btn-sm" onclick="downloadAwardDocx()" title="1~3위 상장을 워드 파일(.docx)로 받습니다. 워드·한글에서 열어 내용을 고칠 수 있고, 문구는 관리자 → 상장관리에서 바꿉니다">상장 출력</button>` : ''}`;
    }
    return `<button class="btn btn-success btn-sm" onclick="completeRound()" title="모든 기록이 저장된 후 경기를 최종 완료 처리합니다">경기 완료</button>`;
}

// ============================================================
// REVERT ROUND COMPLETION — for general/relay events
// ============================================================
async function revertRoundComplete() {
    const evt = state.selectedEvent;
    if (!evt) return;
    // Guard: check if already not completed (SSE may have updated state)
    if (evt.round_status !== 'completed') {
        showToast('이미 진행 중 상태입니다.', 'info', 2000);
        return;
    }
    if (!await uiConfirm(`${evt.name} 경기 완료를 취소하시겠습니까?\n다시 진행 중 상태로 되돌립니다.`)) return;

    showAdminKeyModal(async (key) => {
        if (!key) return;
        try {
            await API.revertComplete(evt.id, key);
            _adminUnlocked = true;
            showToast('↩ ' + evt.name + ' 경기 완료가 취소되었습니다.', 'success', 3000);
            state.events = await API.getAllEvents(getCompetitionId());
            state.selectedEvent = await API.getEvent(evt.id);
            renderMatrix();
            await renderDetail();
            renderAuditLog();
        } catch(e) {
            // If already reverted (400), just refresh state
            if (e.status === 400 || (e.error && e.error.includes('완료 상태'))) {
                state.events = await API.getAllEvents(getCompetitionId());
                state.selectedEvent = await API.getEvent(evt.id);
                _adminUnlocked = true;
                renderMatrix();
                await renderDetail();
                showToast('이미 되돌려진 상태입니다.', 'info', 2000);
            } else {
                uiAlert(e.error || '완료 취소 실패: 관리자 키를 확인하세요.');
            }
        }
    });
}

// ============================================================
// ROUND COMPLETION — with registered judge dropdown
// ============================================================
async function completeRound() {
    // ─── height_attempt 옵티미스틱이 아직 서버에 commit 안 된 게 있으면 대기.
    //     이걸 안 하면 검증/완료 직후 loadFieldHeightData 가 stale 한 fresh 로 옵티미스틱을 덮어
    //     "전부 X 처리" 가 됨.
    const isHeightEvt = state.selectedEvent && state.selectedEvent.category === 'field_height';
    if (isHeightEvt) {
        const ok = await waitForOptimisticHeightFlush(2500);
        if (!ok) {
            const proceed = await uiConfirm('일부 시기 기록 저장이 아직 완료되지 않았습니다.\n그래도 경기를 완료하시겠습니까? (불완전한 데이터로 완료될 수 있음)');
            if (!proceed) return;
        }
    }
    // Validate: all entries in all heats must have a result or status code
    try {
        const allHeats = await API.getHeats(state.selectedEventId);
        const isHeight = state.selectedEvent && state.selectedEvent.category === 'field_height';
        let missingCount = 0;
        for (const h of allHeats) {
            const entries = await API.getHeatEntries(h.id);
            if (isHeight) {
                // Height events: check height_attempts — need at least one attempt OR status code
                const attempts = await API.getHeightAttempts(h.id);
                for (const e of entries) {
                    if (e.status === 'no_show') continue; // no_show = DNS, skip
                    const ea = attempts.filter(a => a.event_entry_id === e.event_entry_id);
                    if (ea.length === 0) missingCount++;
                }
            } else {
                const results = await API.getResults(h.id);
                for (const e of entries) {
                    if (e.status === 'no_show') continue; // no_show = DNS, skip
                    const r = results.find(r => r.event_entry_id === e.event_entry_id);
                    if (!r || (r.time_seconds == null && r.distance_meters == null && !r.status_code)) missingCount++;
                }
            }
        }
        if (missingCount > 0) {
            const isFieldDist = state.selectedEvent && state.selectedEvent.category === 'field_distance';
            const msg = isHeight
                ? `높이 시기가 입력되지 않은 선수가 ${missingCount}명 있습니다.\n(패스/탈락 선수도 최소 한 번의 시기 기록이 필요합니다)\n계속 완료하시겠습니까?`
                : isFieldDist
                ? `기록이 입력되지 않은 선수가 ${missingCount}명 있습니다.\n(예선탈락 등으로 일부 시기만 진행한 선수가 있을 수 있습니다)\n그래도 경기를 완료하시겠습니까?`
                : `기록이 입력되지 않은 선수가 ${missingCount}명 있습니다.\n(기록/상태코드 없이도 완료할 수 있으며, 완료 후 관리자가 되돌릴 수 있습니다)\n그래도 경기를 완료하시겠습니까?`;
            // 기록이 없어도 강제 완료 허용 (현장 요청) — 확인만 받는다
            if (!await uiConfirm(msg)) return;
        }
    } catch(e) { console.error(e); }

    // Fetch registered judges
    let judgeOptions = '<option value="">-- 심판 선택 --</option>';
    try {
        const judges = await api('GET', '/api/registered-judges');
        judges.forEach(name => { judgeOptions += `<option value="${name}">${name}</option>`; });
        judgeOptions += `<option value="관리자">관리자</option>`;
    } catch(e) {}

    const modal = document.createElement('div');
    modal.id = 'complete-modal-overlay';
    modal.className = 'modal-overlay';
    modal.innerHTML = `
        <div class="modal modal-sm">
            <div class="modal-header"><div class="modal-title">경기 완료 확인</div></div>
            <div class="modal-form">
                <div class="form-row"><label>심판</label>
                    <select id="complete-judge-name" style="flex:1;padding:7px 12px;border:1.5px solid var(--gray);border-radius:var(--radius);font-size:13px;">
                        ${judgeOptions}
                    </select>
                </div>
                <div class="form-row"><label>운영 키</label><input type="password" id="complete-admin-key" placeholder="운영키 입력" style="flex:1;padding:7px 12px;border:1.5px solid var(--gray);border-radius:var(--radius);font-size:13px;"></div>
                <div id="complete-error" style="display:none;color:var(--danger);font-size:12px;margin-top:4px;font-weight:600;"></div>
            </div>
            <div class="modal-footer">
                <button class="btn btn-ghost" onclick="document.getElementById('complete-modal-overlay').remove()">취소</button>
                <button class="btn btn-success" onclick="doCompleteRound()" title="이 경기를 완료 처리합니다">경기 완료</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    setTimeout(() => document.getElementById('complete-judge-name').focus(), 100);
}

async function doCompleteRound() {
    const judgeName = document.getElementById('complete-judge-name').value;
    const adminKey = document.getElementById('complete-admin-key').value;
    const errEl = document.getElementById('complete-error');

    if (!judgeName) { errEl.textContent = '심판을 선택하세요.'; errEl.style.display = 'block'; return; }
    if (!adminKey) { errEl.textContent = '운영키를 입력하세요.'; errEl.style.display = 'block'; return; }

    try {
        // [JOINT] 본 대회 종목 완료
        await API.completeEvent(state.selectedEventId, judgeName, adminKey);
        // [JOINT] 합동 모드: 같은 그룹의 다른 대회 종목들도 함께 완료처리 시도
        // (각 대회별 운영키가 다를 수 있어 실패 가능 — 실패해도 본 대회는 이미 완료됨)
        let jointMsgs = [];
        if (isJointMode()) {
            for (const m of _jointOtherMembers()) {
                try {
                    await API.completeEvent(m.event_id, judgeName, adminKey);
                    jointMsgs.push(`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> ${m.comp_name || m.federation || '연합대회'} 동시 완료`);
                } catch (err) {
                    jointMsgs.push(`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#d97706;" class="ui-emoji"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> ${m.comp_name || m.federation || '연합대회'} 완료 실패 (운영키 다를 수 있음)`);
                    console.warn('[joint] completeEvent failed for', m.event_id, err);
                }
            }
        }
        document.getElementById('complete-modal-overlay').remove();
        showToast('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> ' + (state.selectedEvent?.name || '') + ' 경기 완료', 'success', 3000);
        if (jointMsgs.length > 0) {
            setTimeout(() => showToast(jointMsgs.join(' | '), 'info', 4000), 500);
        }
        state.events = await API.getAllEvents(getCompetitionId());
        state.selectedEvent = await API.getEvent(state.selectedEventId);
        renderMatrix();
        await renderDetail();
        renderAuditLog();
    } catch (e) {
        errEl.textContent = e.error || '완료 처리 실패';
        errEl.style.display = 'block';
    }
}

// ============================================================
// 혼성경기 날짜별 분리 (Day 1 / Day 2) — 참고용 메모
// ============================================================
// Decathlon (10종): Day 1 = events 1-5, Day 2 = events 6-10
// Heptathlon (7종): Day 1 = events 1-4, Day 2 = events 5-7
// Pentathlon (5종, 중학교): Day 1 = events 1-3 (100m,포환,허들), Day 2 = events 4-5 (높이뛰기,800m)
//   ※ KAAF 규정: 1일 또는 연속 2일간 위 순서로 실시

// ============================================================
// MANUAL HEAT / LANE EDIT UI
// ============================================================
async function openManualHeatEditUI() {
    // This opens for the MOST RECENTLY created round (semifinal or final)
    // First, find the latest created event
    const events = await API.getAllEvents(getCompetitionId());
    const parentEvt = state.selectedEvent;
    if (!parentEvt) { uiAlert('종목을 먼저 선택하세요.'); return; }
    
    // Find the latest semifinal or final for this event
    const related = events.filter(e => 
        e.name === parentEvt.name && e.gender === parentEvt.gender && e.category === parentEvt.category &&
        (e.round_type === 'semifinal' || e.round_type === 'final') && e.id !== parentEvt.id
    ).sort((a, b) => b.id - a.id);
    
    const targetEvt = related[0];
    if (!targetEvt) { uiAlert('생성된 준결승/결승이 없습니다.'); return; }
    
    await showHeatEditModal(targetEvt);
}

async function showHeatEditModal(evt) {
    if (!evt) evt = state.selectedEvent;
    if (!evt) { uiAlert('종목을 먼저 선택하세요.'); return; }
    try {
        const allocData = await API.getHeatAllocations(evt.id);
        const heats = allocData.heats;
        const isShort = isShortTrackEvent(evt.name);
        
        let modal = document.getElementById('heat-edit-overlay');
        if (modal) modal.remove();
        
        modal = document.createElement('div');
        modal.id = 'heat-edit-overlay';
        modal.className = 'modal-overlay';
        modal.style.display = 'flex';
        
        let heatsHtml = '';
        heats.forEach(h => {
            let rowsHtml = h.entries.map((e, idx) => `
                <tr data-entry-id="${e.event_entry_id}" data-heat-id="${h.id}">
                    <td style="font-size:12px;"><strong>${bib(e.bib_number)}</strong></td>
                    <td style="text-align:left;font-size:12px;">${e.name}</td>
                    <td style="font-size:12px;">${e.team || ''}</td>
                    <td><input type="number" class="lane-edit-input" value="${e.lane_number || ''}" min="1" ${isShort ? 'max="8"' : ''} 
                        style="width:50px;padding:4px;border:1px solid var(--gray);border-radius:4px;text-align:center;font-size:13px;font-weight:700;"
                        data-entry-id="${e.event_entry_id}" data-heat-id="${h.id}"></td>
                    <td>
                        <select class="heat-move-select" data-entry-id="${e.event_entry_id}" data-current-heat="${h.id}" style="padding:2px 4px;font-size:12px;border:1px solid var(--gray);border-radius:4px;">
                            ${heats.map(h2 => `<option value="${h2.id}" ${h2.id === h.id ? 'selected' : ''}>${h2.heat_name || ('Heat ' + h2.heat_number)}</option>`).join('')}
                        </select>
                    </td>
                </tr>
            `).join('');
            
            heatsHtml += `
                <div class="heat-edit-group" style="margin-bottom:16px;">
                    <h4 style="margin:0 0 6px;padding:4px 8px;background:var(--gray-light);border-radius:4px;">
                        ${h.heat_name || ('Heat ' + h.heat_number)} <span style="font-size:12px;color:var(--text-muted);">(${h.entries.length}명${isShort ? ', 최대 8명' : ''})</span>
                    </h4>
                    <table class="data-table" style="font-size:12px;">
                        <thead><tr><th>BIB</th><th style="text-align:left;">선수명</th><th style="text-align:left;">소속</th><th>레인</th><th>조 이동</th></tr></thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>`;
        });
        
        modal.innerHTML = `
            <div class="modal" style="max-width:750px;max-height:85vh;overflow-y:auto;">
                <div class="modal-header">
                    <div class="modal-title">${evt.name} ${fmtRound(evt.round_type)} — 조 편성 / 레인 수정</div>
                    <div style="font-size:12px;color:var(--text-muted);">WA 규정: 상위 시드 → 중앙 레인 3~6, 하위 시드 → 외곽 1,2,7,8</div>
                </div>
                <div class="modal-form" style="padding:0 16px;">
                    ${heatsHtml}
                </div>
                <div class="modal-footer" style="padding:12px 16px;display:flex;gap:8px;">
                    <button class="btn btn-outline" onclick="autoCorrectWAFromModal(${evt.id})" title="WA 규정에 맞게 자동 수정">WA 자동 수정</button>
                    <div style="flex:1;"></div>
                    <button class="btn btn-ghost" onclick="document.getElementById('heat-edit-overlay').remove()">닫기</button>
                    <button class="btn btn-primary" onclick="saveManualHeatEdit(${evt.id})">저장</button>
                </div>
            </div>`;
        
        document.body.appendChild(modal);
    } catch (e) {
        console.error(e);
        uiAlert('조 편성 데이터를 불러올 수 없습니다: ' + (e.error || e.message));
    }
}

async function autoCorrectWAFromModal(eventId) {
    try {
        const result = await api('POST', `/api/wa-correct/${eventId}`);
        if (result.corrections > 0) {
            showToast(`WA 규정 자동 수정: ${result.corrections}개 레인 수정됨`);
            document.getElementById('heat-edit-overlay')?.remove();
            await showHeatEditModal(state.selectedEvent || { id: eventId });
            if (state.selectedEventId) await selectEvent(state.selectedEventId);
        } else {
            showToast('WA 규정 위반 없음', 'success');
        }
    } catch(e) { uiAlert('자동 수정 실패: ' + (e.error || e.message)); }
}

async function validateWARegulations() {
    if (!state.selectedEvent) return;
    try {
        const result = await api('GET', `/api/wa-validate/${state.selectedEvent.id}`);
        if (result.valid && result.issues.length === 0) {
            showToast('WA 규정 검증 통과', 'success');
        } else {
            const msgs = result.issues.map(i => `• ${i.message}`).join('\n');
            const action = await uiConfirm(`WA 규정 검증 결과:\n\n${msgs}\n\n자동 수정하시겠습니까?`);
            if (action) {
                await autoCorrectWAFromModal(state.selectedEvent.id);
            }
        }
    } catch(e) { uiAlert('검증 실패: ' + (e.error || e.message)); }
}

async function saveManualHeatEdit(eventId) {
    const adminKey = localStorage.getItem('pace_admin_key') || localStorage.getItem('accessKey') || '';
    const inputs = document.querySelectorAll('#heat-edit-overlay .lane-edit-input');
    const moveSelects = document.querySelectorAll('#heat-edit-overlay .heat-move-select');
    
    // First handle heat moves
    const moves = [];
    moveSelects.forEach(sel => {
        const entryId = parseInt(sel.dataset.entryId);
        const currentHeat = parseInt(sel.dataset.currentHeat);
        const targetHeat = parseInt(sel.value);
        if (targetHeat !== currentHeat) {
            moves.push({ event_entry_id: entryId, source_heat_id: currentHeat, target_heat_id: targetHeat });
        }
    });
    
    // Then handle lane updates
    const heatUpdates = {};
    inputs.forEach(inp => {
        const heatId = inp.dataset.heatId;
        const entryId = inp.dataset.entryId;
        const lane = parseInt(inp.value) || 0;
        // Check if this entry was moved to a different heat
        const move = moves.find(m => m.event_entry_id === parseInt(entryId));
        const effectiveHeatId = move ? String(move.target_heat_id) : heatId;
        if (!heatUpdates[effectiveHeatId]) heatUpdates[effectiveHeatId] = [];
        heatUpdates[effectiveHeatId].push({ event_entry_id: parseInt(entryId), lane_number: lane });
    });
    
    try {
        // Execute moves first
        for (const move of moves) {
            await API.moveHeatEntry(move.source_heat_id, move.event_entry_id, move.target_heat_id, null, adminKey);
        }
        // Then update lanes
        for (const [heatId, entries] of Object.entries(heatUpdates)) {
            await API.assignLanes(parseInt(heatId), entries);
        }
        showToast('조/레인 배정이 저장되었습니다.');
        document.getElementById('heat-edit-overlay').remove();
        // Refresh the current view
        if (state.selectedEventId) await selectEvent(state.selectedEventId);
    } catch (e) {
        uiAlert('저장 실패: ' + (e.error || e.message));
    }
}

// ============================================================
// FIELD ZOOM MODAL — fullscreen popup for PC/tablet viewing
// ============================================================
function openFieldZoomModal() {
    // Determine content source: field-content or height table
    const fieldContent = document.getElementById('field-content');
    if (!fieldContent) { showToast('확대할 내용이 없습니다.', 'info'); return; }

    // Remove old overlay
    let overlay = document.getElementById('field-zoom-overlay');
    if (overlay) overlay.remove();

    const evt = state.selectedEvent;
    const heat = state.heats.find(h => h.id === state.currentHeatId);
    const title = evt ? `${evt.name} ${fmtRound(evt.round_type)} — ${heat ? heatLabel(heat) : ''}` : '확대 보기';

    overlay = document.createElement('div');
    overlay.id = 'field-zoom-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:9999;display:flex;flex-direction:column;overflow:hidden;';
    overlay.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 20px;background:#1a1f2b;color:#fff;flex-shrink:0;">
            <h3 style="margin:0;font-size:18px;font-family:var(--font-brand);letter-spacing:1px;">${title}</h3>
            <button onclick="closeFieldZoomModal()" style="background:none;border:2px solid rgba(255,255,255,.3);color:#fff;font-size:16px;padding:6px 16px;border-radius:6px;cursor:pointer;font-weight:700;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#dc2626;" class="ui-emoji"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg> 닫기</button>
        </div>
        <div id="field-zoom-body" style="flex:1;overflow:auto;padding:16px;background:#fff;"></div>`;

    document.body.appendChild(overlay);

    // Clone the field content into zoom body
    const zoomBody = document.getElementById('field-zoom-body');
    const clone = fieldContent.cloneNode(true);
    clone.id = 'field-zoom-clone';

    // Make the zoomed view bigger and read-only: scale up fonts and table
    clone.style.cssText = 'font-size:16px;';
    // Scale up tables
    clone.querySelectorAll('table').forEach(t => {
        t.style.fontSize = '15px';
        t.style.width = '100%';
    });
    clone.querySelectorAll('th, td').forEach(cell => {
        cell.style.padding = '10px 12px';
    });
    clone.querySelectorAll('input, button, select').forEach(el => {
        el.style.fontSize = '15px';
        el.style.padding = '8px 12px';
    });
    // Make BIB and name cells larger
    clone.querySelectorAll('.bib-cell, .name-cell').forEach(cell => {
        cell.style.fontSize = '16px';
        cell.style.fontWeight = '700';
    });
    // Scale up attempt cells
    clone.querySelectorAll('.attempt-cell, .best-cell').forEach(cell => {
        cell.style.fontSize = '16px';
    });

    zoomBody.appendChild(clone);

    if (window.pushModalState) pushModalState(() => closeFieldZoomModal());
}

function closeFieldZoomModal() {
    const overlay = document.getElementById('field-zoom-overlay');
    if (overlay) overlay.remove();
    if (window.popModalState) popModalState();
}

// (renameHeatPrompt removed — heat renaming is now in admin.html event management tab)

// ============================================================
// RESET EVENT RESULTS — 종목 기록 전체 초기화 (10종/7종 + 일반 종목)
// ============================================================
async function resetSubEventResults(eventId, eventName) {
    // 합동 종목이면 다른 대회 멤버의 기록도 같이 지운다 (화면에 함께 보이므로 이것만 지우면 "안 지워진 것"처럼 보임)
    const joint = (typeof isJointMode === 'function' && eventId === state.selectedEventId && isJointMode());
    const jointNote = joint ? `\n\n※ 합동 종목: 함께 표시되는 다른 대회(${_jointOtherMembers().map(m => m.federation || m.comp_name || '').filter(Boolean).join(', ') || '멤버'})의 기록도 함께 초기화됩니다.` : '';
    if (!await uiConfirm(`[경고] ${eventName} 기록 초기화\n\n이 종목의 모든 기록과 WA 점수가 삭제됩니다.${jointNote}\n정말 초기화하시겠습니까?`)) return;
    if (!await uiConfirm(`최종 확인: "${eventName}" 기록을 완전히 초기화합니다.\n초기화 직후 '되돌리기'로 24시간 안에 되살릴 수 있습니다.`)) return;

    try {
        showToast('기록 초기화 중...', 'info', 2000);
        const result = await API.resetSubEvent(eventId, joint);
        // 화면 상태도 즉시 비움 (되돌아오는 재조회가 늦어도 옛 기록이 남아 보이지 않게)
        state.results = []; state.heightAttempts = [];
        if (window._fe) { _fe.sel = null; _fe.undo = null; _fe.lastAttemptInit = false; }
        if (window._he) { _he.undo = null; }
        showToast(`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> ${eventName} 기록 초기화 완료 (결과 ${result.deletedResults}건, 시기 ${result.deletedAttempts}건 삭제${result.jointEvents ? `, 합동 ${result.jointEvents}종목 포함` : ''})`, 'success', 4000);
        // Reload the event list and current event data
        state.events = await API.getAllEvents(getCompetitionId());
        renderMatrix();
        if (state.selectedEventId) {
            await selectEvent(state.selectedEventId);
        }
        // 되돌리기 (서버 스냅샷, 24시간)
        if (result && result.undo_id) showUndoToast(`${eventName} 기록을 초기화했습니다`, result.undo_id, async () => {
            state.events = await API.getAllEvents(getCompetitionId()); renderMatrix();
            if (state.selectedEventId) await selectEvent(state.selectedEventId);
        });
    } catch (err) {
        console.error('Reset error:', err);
        showToast('기록 초기화 실패: ' + (err.error || err.message || '서버 오류'), 'error', 4000);
    }
}

// ============================================================
// PREFETCH ALL EVENTS — 오프라인 대비 사전 로딩
// 대회의 모든 종목/히트/엔트리/결과/높이시기 데이터를 GET 으로 fetch 해서
// Service Worker 의 IndexedDB 캐시에 채워둔다. 오프라인 상태에서도
// 임의 종목 간 이동이 가능하도록 보장.
// ============================================================
let _prefetchCancelled = false;

async function runPrefetchAllEvents() {
    const compId = getCompetitionId();
    if (!compId) { showToast('대회가 선택되지 않았습니다.', 'error', 3000); return; }
    if (!navigator.onLine) {
        showToast('현재 오프라인 상태입니다. 온라인 상태에서 실행해주세요.', 'error', 3500);
        return;
    }
    const btn = document.getElementById('btn-prefetch-offline');
    const box = document.getElementById('prefetch-progress');
    const bar = document.getElementById('prefetch-progress-bar');
    const txt = document.getElementById('prefetch-status-text');
    if (!box || !bar || !txt) return;
    _prefetchCancelled = false;
    box.style.display = 'block';
    bar.style.width = '0%';
    txt.textContent = '대회 정보 로딩…';
    if (btn) { btn.disabled = true; btn.style.opacity = '0.5'; }

    try {
        // 1) 공용 컨텍스트
        await Promise.allSettled([
            API.getCompetition(compId),
            API.getCompetitionInfo(compId),
            API.getAllEvents(compId)
        ]);

        // 2) 모든 종목 목록
        const events = await API.getAllEvents(compId);
        if (!events || events.length === 0) {
            txt.textContent = '캐시할 종목이 없습니다.';
            setTimeout(() => { box.style.display = 'none'; }, 2000);
            return;
        }

        // 3) 각 종목별로 heats / entries / results / heightAttempts(높이뛰기만) fetch
        let done = 0;
        const total = events.length;
        const errors = [];
        // 동시 4개씩 처리 (서버 부하 방지)
        const concurrency = 4;
        const queue = [...events];
        const workers = Array.from({ length: concurrency }, async () => {
            while (queue.length > 0 && !_prefetchCancelled) {
                const evt = queue.shift();
                if (!evt) break;
                try {
                    // heats
                    const heats = await API.getHeats(evt.id).catch(() => []);
                    // 각 heat 별 entries / results / heightAttempts
                    for (const h of (heats || [])) {
                        if (_prefetchCancelled) break;
                        await Promise.allSettled([
                            API.getHeatEntries(h.id),
                            API.getResults(h.id),
                            (evt.category === 'field_height')
                                ? API.getHeightAttempts(h.id)
                                : Promise.resolve(null)
                        ]);
                    }
                } catch (e) {
                    errors.push({ event: evt.name, error: e.message || String(e) });
                } finally {
                    done++;
                    const pct = Math.round((done / total) * 100);
                    bar.style.width = pct + '%';
                    txt.textContent = `${done}/${total} 종목 (${pct}%) — ${evt.name}`;
                }
            }
        });
        await Promise.all(workers);

        if (_prefetchCancelled) {
            txt.textContent = `취소됨 (${done}/${total})`;
            showToast(`사전로딩이 취소되었습니다 (${done}/${total} 완료).`, 'info', 3500);
        } else {
            txt.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 완료 ${done}/${total}${errors.length ? ` (실패 ${errors.length}건)` : ''}`;
            const msg = errors.length === 0
                ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#16a34a;" class="ui-emoji"><polyline points="20 6 9 17 4 12"/></svg> 사전로딩 완료! ${total}개 종목의 데이터가 캐시되었습니다. 이제 오프라인에서도 종목 간 이동이 가능합니다.`
                : `사전로딩 완료 — 성공 ${total - errors.length}/${total}, 실패 ${errors.length}건. 실패한 종목은 오프라인 이동이 안 될 수 있습니다.`;
            showToast(msg, errors.length === 0 ? 'success' : 'info', 5000);
            if (errors.length > 0) console.warn('[prefetch] errors:', errors);
        }
        // 3초 후 진행률 박스 숨김
        setTimeout(() => { box.style.display = 'none'; }, 3000);
    } catch (err) {
        console.error('[prefetch] fatal:', err);
        txt.textContent = '오류 발생: ' + (err.message || '알 수 없는 오류');
        showToast('사전로딩 실패: ' + (err.message || '알 수 없는 오류'), 'error', 4000);
    } finally {
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
    }
}

function cancelPrefetchAllEvents() {
    _prefetchCancelled = true;
    const txt = document.getElementById('prefetch-status-text');
    if (txt) txt.textContent = '취소 중…';
}

// ============================================================
// 종목 목록(왼쪽 패널) 접기/펼치기
//   필드 종목은 입력 목록+키패드가 넓은 폭을 쓰므로 목록을 접어 화면을 넓힌다. 상태는 기기에 저장.
// ============================================================
function _applyRecordSidebar(collapsed) {
    const dash = document.querySelector('.record-dashboard');
    const btn = document.getElementById('sb-toggle');
    if (!dash) return;
    dash.classList.toggle('sb-collapsed', !!collapsed);
    if (btn) {
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        const lbl = btn.querySelector('.sb-toggle-label');
        if (lbl) lbl.textContent = collapsed ? '종목 목록 펼치기' : '종목 목록 접기';
    }
}
function toggleRecordSidebar(force) {
    const dash = document.querySelector('.record-dashboard');
    if (!dash) return;
    const next = typeof force === 'boolean' ? force : !dash.classList.contains('sb-collapsed');
    try { localStorage.setItem('rec_sidebar_collapsed', next ? '1' : '0'); } catch (e) {}
    _applyRecordSidebar(next);
}
document.addEventListener('DOMContentLoaded', () => {
    let saved = false; try { saved = localStorage.getItem('rec_sidebar_collapsed') === '1'; } catch (e) {}
    _applyRecordSidebar(saved);
});

// ============================================================
// 상장 출력 — 경기 완료된 결승 종목의 입상자 상장을 워드(.docx)로 받는다
//   편집 가능한 파일이라 현장에서 문구·직인 자리를 고쳐 인쇄할 수 있다. 양식 문구는 관리자 → 상장관리.
// ============================================================
async function downloadAwardDocx() {
    const evt = state.selectedEvent;
    if (!evt) return;
    const ans = await uiPrompt('몇 위까지 상장을 출력할까요? (예: 3 → 1~3위, 동순위는 모두 포함)', '3');
    if (ans === null) return;
    const to = Math.max(1, parseInt(ans, 10) || 3);
    try {
        showToast('상장 파일을 만드는 중…', 'info', 2000);
        const res = await fetch('/api/certificates/event-award', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event_id: evt.id, rank_from: 1, rank_to: to, format: 'docx', admin_key: localStorage.getItem('pace_admin_key') || '' })
        });
        if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || '생성 실패'); }
        const blob = await res.blob();
        const gl = evt.gender === 'M' ? '남자' : evt.gender === 'F' ? '여자' : '혼성';
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `상장_${gl}_${evt.name}.docx`;
        document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
        showToast('상장 파일을 내려받았습니다 (워드·한글에서 열립니다)', 'success', 3500);
    } catch (e) {
        showToast('상장 출력 실패: ' + (e.message || e), 'error', 4500);
    }
}
