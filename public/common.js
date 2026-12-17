/**
 * PACE RISE : Node — common.js v11.0
 * Multi-competition, 3-tier auth, shared utilities
 * v11: Offline sync awareness, document download links, WebSocket scoreboard client, security headers
 */

// ── 메달 원 (금·은·동, 안에 순위 또는 개수) — 대시보드 카드·결과 창·대표팀 명단이 같은 모양 (2026-09-23) ──
function medalHtml(place, size, text) {
    const p = Number(place); if (!(p >= 1 && p <= 3)) return '';
    const s = size || 20;
    return `<span class="medal m${p}" style="width:${s}px;height:${s}px;font-size:${Math.round(s * 0.55)}px" title="${['금', '은', '동'][p - 1]}메달">${text == null ? p : text}</span>`;
}
function medalTallyHtml(m, size) {
    if (!m) return '';
    return `<span class="medal-tally">${medalHtml(1, size, m.gold || 0)}${medalHtml(2, size, m.silver || 0)}${medalHtml(3, size, m.bronze || 0)}</span>`;
}

// ============================================================
// 폰 글자 크기 (2026-09-22)
//   폰(720px 미만)에서는 페이지를 기본 1.125배로 보여주고, 여기에 폰의 텍스트 크기 설정(iOS 동적 글꼴)을 곱한다.
//   방법: CSS zoom 대신 viewport 를 (device-width ÷ 배율, initial-scale=배율) 로 바꾼다 — vh·fixed 요소가 그대로 맞고, 핀치 줌도 살아 있다.
//   iOS: -apple-system-body 의 글꼴 크기(기본 17px)로 사용자의 텍스트 크기 단계를 읽는다. 안드로이드 크롬은 시스템 글꼴 배율을 스스로 적용하므로 기본 배율만.
//   전광판·모니터(고정 viewport 페이지)는 건드리지 않는다. 상한 1.4 · 하한 1.0.
// ============================================================
(function applyPhoneTextScale() {
    try {
        const meta = document.querySelector('meta[name="viewport"]');
        if (!meta || /user-scalable\s*=\s*no/i.test(meta.content || '')) return;
        if ((Math.min(window.screen.width || 0, window.screen.height || 0) || window.innerWidth) >= 720) return;   // 폰만 (짧은 변 기준)
        const BASE = 1.125;
        let sys = 1;
        if (/iPhone|iPad|iPod/.test(navigator.userAgent)) {
            const probe = document.createElement('div');
            // 부모 글꼴을 13px 로 두고 시스템 글꼴을 적용 — 지원하지 않는 브라우저(안드로이드·데스크톱)는 13px 그대로라 배율을 곱하지 않는다
            probe.style.cssText = 'position:absolute;left:-9999px;visibility:hidden;font-size:13px;';
            const inner = document.createElement('span'); inner.style.font = '-apple-system-body'; inner.textContent = 'A'; probe.appendChild(inner);
            (document.body || document.documentElement).appendChild(probe);
            const px = parseFloat(getComputedStyle(inner).fontSize); probe.remove();
            if (px >= 14 && px <= 60 && Math.abs(px - 13) > 0.5) sys = px / 17;   // 17px = iOS 기본(Large)
        }
        const scale = Math.round(Math.min(1.4, Math.max(1.0, BASE * sys)) * 1000) / 1000;
        window.__textScale = scale;
        // 가로/세로가 바뀌면 그 방향의 화면 폭으로 다시 계산
        const apply = () => { const w = window.screen.width || window.innerWidth; meta.content = `width=${Math.round(w / scale)}, initial-scale=${scale}, viewport-fit=cover`; };
        apply();
        window.addEventListener('orientationchange', () => setTimeout(apply, 250));
    } catch (e) { /* 실패해도 페이지는 그대로 */ }
})();

// ============================================================
// Shared formatting helpers
// (deduplicated from record.js / dashboard.js / results.js / callroom.js)
// ============================================================
function bib(val) { return val != null && val !== '' ? val : '—'; }

// ============================================================
// WA Scoring Tables
// ============================================================
const WA_TABLES = {
    M_100m:{A:25.4347,B:18,C:1.81,type:'track'},M_long_jump:{A:0.14354,B:220,C:1.40,type:'field_cm'},
    M_shot_put:{A:51.39,B:1.5,C:1.05,type:'field_m'},M_high_jump:{A:0.8465,B:75,C:1.42,type:'field_cm'},
    M_400m:{A:1.53775,B:82,C:1.81,type:'track'},M_110m_hurdles:{A:5.74352,B:28.5,C:1.92,type:'track'},
    M_discus:{A:12.91,B:4,C:1.1,type:'field_m'},M_pole_vault:{A:0.2797,B:100,C:1.35,type:'field_cm'},
    M_javelin:{A:10.14,B:7,C:1.08,type:'field_m'},M_1500m:{A:0.03768,B:480,C:1.85,type:'track'},
    F_200m:{A:4.99087,B:42.5,C:1.81,type:'track'},F_100m_hurdles:{A:9.23076,B:26.7,C:1.835,type:'track'},
    F_high_jump:{A:1.84523,B:75,C:1.348,type:'field_cm'},F_shot_put:{A:56.0211,B:1.5,C:1.05,type:'field_m'},
    F_long_jump:{A:0.188807,B:210,C:1.41,type:'field_cm'},F_javelin:{A:15.9803,B:3.8,C:1.04,type:'field_m'},
    F_800m:{A:0.11193,B:254,C:1.88,type:'track'},
};
const DECATHLON_EVENTS = [
    {order:1,key:'M_100m',name:'100m',unit:'s'},{order:2,key:'M_long_jump',name:'멀리뛰기',unit:'m'},
    {order:3,key:'M_shot_put',name:'포환던지기',unit:'m'},{order:4,key:'M_high_jump',name:'높이뛰기',unit:'m'},
    {order:5,key:'M_400m',name:'400m',unit:'s'},{order:6,key:'M_110m_hurdles',name:'110m 허들',unit:'s'},
    {order:7,key:'M_discus',name:'원반던지기',unit:'m'},{order:8,key:'M_pole_vault',name:'장대높이뛰기',unit:'m'},
    {order:9,key:'M_javelin',name:'창던지기',unit:'m'},{order:10,key:'M_1500m',name:'1500m',unit:'s'},
];
const HEPTATHLON_EVENTS = [
    {order:1,key:'F_100m_hurdles',name:'100m 허들',unit:'s'},{order:2,key:'F_high_jump',name:'높이뛰기',unit:'m'},
    {order:3,key:'F_shot_put',name:'포환던지기',unit:'m'},{order:4,key:'F_200m',name:'200m',unit:'s'},
    {order:5,key:'F_long_jump',name:'멀리뛰기',unit:'m'},{order:6,key:'F_javelin',name:'창던지기',unit:'m'},
    {order:7,key:'F_800m',name:'800m',unit:'s'},
];

function calcWAPoints(key, rawRecord) {
    const t = WA_TABLES[key]; if (!t || rawRecord == null || rawRecord <= 0) return 0;
    let val;
    if (t.type === 'track') { val = t.B - rawRecord; if (val <= 0) return 0; return Math.floor(t.A * Math.pow(val, t.C)); }
    else if (t.type === 'field_cm') { val = rawRecord * 100 - t.B; if (val <= 0) return 0; return Math.floor(t.A * Math.pow(val, t.C)); }
    else { val = rawRecord - t.B; if (val <= 0) return 0; return Math.floor(t.A * Math.pow(val, t.C)); }
}

// ============================================================
// Time Helpers
// ============================================================
function parseTimeInput(str) {
    if (!str || !str.trim()) return null;
    str = str.trim();
    // Detect user-intended decimal places from raw input
    let _inputDecPlaces = 2; // default
    const rawDecMatch = str.match(/\.(\d+)$/);
    if (rawDecMatch) _inputDecPlaces = rawDecMatch[1].length >= 3 ? 3 : 2;
    // Also check after colon part (e.g. 3:50.081)
    const colonParts = str.split(':');
    if (colonParts.length > 1) {
        const lastPart = colonParts[colonParts.length - 1];
        const lastDecMatch = lastPart.match(/\.(\d+)$/);
        if (lastDecMatch) _inputDecPlaces = lastDecMatch[1].length >= 3 ? 3 : 2;
    }
    let result;
    const hmsMatch = str.match(/^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
    if (hmsMatch) result = (parseInt(hmsMatch[1]) || 0) * 3600 + (parseInt(hmsMatch[2]) || 0) * 60 + (parseFloat(hmsMatch[3]) || 0);
    else if (str.includes(':')) { const p = str.split(':'); result = (parseInt(p[0]) || 0) * 60 + (parseFloat(p[1]) || 0); }
    else { const v = parseFloat(str); return isNaN(v) ? null : v; }
    // Round to intended precision to avoid floating-point artifacts
    // e.g. 3*60+50.08 = 230.07999999998 → round to 2dp → 230.08
    const factor = _inputDecPlaces === 3 ? 1000 : 100;
    return Math.round(result * factor) / factor;
}
function formatTime(s, options) {
    if (s == null) return '';
    const noDecimal = options && options.noDecimal;
    // Show as many decimals as stored (up to 3), or none if noDecimal
    const dp = noDecimal ? 0 : _decPlaces(s);
    if (s >= 3600) { const h = Math.floor(s / 3600); const m = Math.floor((s - h * 3600) / 60); const r = s - h * 3600 - m * 60; return `${h}:${m < 10 ? '0' : ''}${m}:${dp > 0 ? (r < 10 ? '0' : '') + r.toFixed(dp) : String(Math.floor(r)).padStart(2, '0')}`; }
    if (s >= 60) { const m = Math.floor(s / 60), r = s - m * 60; return `${m}:${dp > 0 ? (r < 10 ? '0' : '') + r.toFixed(dp) : String(Math.floor(r)).padStart(2, '0')}`; }
    return dp > 0 ? s.toFixed(dp) : String(Math.floor(s));
}
function _decPlaces(v) {
    // Determine decimal places: 2 unless 3rd decimal is genuinely non-zero (milliseconds)
    // Round to 3dp first to eliminate floating-point noise
    const rounded = Math.round(v * 1000) / 1000;
    // Check if 2dp rounding matches 3dp rounding — if so, only 2dp needed
    const rounded2 = Math.round(v * 100) / 100;
    if (Math.abs(rounded - rounded2) < 0.0001) return 2;
    return 3;
}
function isLongTimeEvent(n) {
    if (!n) return false;
    const l = n.toLowerCase();
    return l.includes('800m') || l.includes('1500m') || l.includes('3000m') || l.includes('5000m') || l.includes('10000m') || l.includes('경보') || l.includes('w') || l.includes('10k');
}
function isRoadEvent(n) { if (!n) return false; const l = n.toLowerCase(); return l.includes('마라톤') || l.includes('하프') || l.includes('kmw') || l.includes('단체') || l.includes('10k') || l.includes('5k') || l.includes('half'); }
function isFieldEvent(cat) { return cat === 'field_distance' || cat === 'field_height'; }

// WA Wind measurement rules
// Track ≤200m: wind per heat (one-decimal). No wind for 400m, 400mH, ≥3000m, 4×100m relay, HJ, PV, throws.
// Field: long jump (멀리뛰기) and triple jump (세단뛰기) require wind per attempt.
// Combined-event disciplines: inherit wind rule from their category.
// Record eligibility: wind ≤ +2.0 m/s. >+2.0 m/s → valid performance, append "w" (not record-eligible).
function requiresWindMeasurement(eventName, category) {
    if (!eventName) return false;
    const n = eventName.toLowerCase();
    // Track: only ≤200m individual events (100m, 200m, 100mH, 110mH)
    // Explicitly exclude 400m, 400mH, ≥800m, relays, road, walks
    if (category === 'track') {
        // Exclude events that do NOT need wind
        if (n.includes('400m') || n.includes('800m') || n.includes('1500m') ||
            n.includes('3000m') || n.includes('5000m') || n.includes('10000m') || n.includes('10,000m') ||
            n.includes('sc') || n.includes('장애물') || n.includes('경보') ||
            n.endsWith('w') || n.includes('mw') || n.includes('walk')) return false;
        // Include: 100m, 110m, 200m (covers 100m, 100mH, 110mH, 200m)
        if (n.includes('100m') || n.includes('110m') || n.includes('200m')) return true;
        return false;
    }
    // Relay: no wind measurement needed (4×100m relay included)
    if (category === 'relay') return false;
    // Field distance: long jump and triple jump require wind per attempt
    if (category === 'field_distance') {
        if (n.includes('멀리뛰기') || n.includes('세단뛰기') || n.includes('long') || n.includes('triple')) return true;
        return false;
    }
    // Field height (HJ, PV): no wind
    if (category === 'field_height') return false;
    // Road: no wind
    if (category === 'road') return false;
    return false;
}
function windRecordEligible(wind) {
    // WA rule: wind ≤ +2.0 m/s for record/ranking eligibility
    if (wind == null) return true; // no measurement = assume OK
    return wind <= 2.0;
}
function formatWind(w) {
    if (w == null || w === '') return '';
    const v = parseFloat(w);
    if (isNaN(v)) return '';
    return (v >= 0 ? '+' : '') + v.toFixed(1);
}
function getTimePlaceholder(eventName) { if (isRoadEvent(eventName)) return 'H:MM:SS.xx'; if (isLongTimeEvent(eventName)) return 'M:SS.xx'; return 'SS.xx'; }

/**
 * Format height in athletic notation: 1.70 → "1m70", 2.00 → "2m00"
 * @param {number} meters - height in meters (e.g. 1.70)
 * @returns {string} formatted string (e.g. "1m70")
 */
function formatHeight(meters) {
    if (meters == null || isNaN(meters)) return '—';
    const m = Math.floor(meters);
    const cm = Math.round((meters - m) * 100);
    return m + 'm' + String(cm).padStart(2, '0');
}

/**
 * Check if current KST time is within the Call Room window.
 * Window: callroom_time - 10min ~ callroom_time + 5min
 * @param {string} callroomTime  "HH:MM" format
 * @param {string} scheduledDate "YYYY-MM-DD" format (optional, defaults to today)
 * @returns {boolean}
 */
// ── 대회 시간대 (2026-09-30) ─────────────────────────────────────────
//   예전엔 KST(UTC+9) 고정이었다. 이제 API.getCompetition 이 competition.timezone 을 window.PACE_TZ 에 두고,
//   '오늘'·'지금 몇 분' 판정은 전부 paceNow() 로 — 폰이 어느 나라에 있든 대회 개최지 시각으로 본다.
const PACE_COMMON_TZ = ['Asia/Seoul', 'Asia/Tokyo', 'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Taipei', 'Asia/Manila', 'Asia/Singapore', 'Asia/Kuala_Lumpur', 'Asia/Jakarta', 'Asia/Bangkok', 'Asia/Ho_Chi_Minh', 'Asia/Kolkata', 'Asia/Dubai', 'Asia/Doha', 'Asia/Tashkent', 'Asia/Almaty', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Rome', 'Europe/Madrid', 'Europe/Warsaw', 'Europe/Istanbul', 'Africa/Nairobi', 'Africa/Johannesburg', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Sao_Paulo', 'America/Mexico_City', 'Australia/Sydney', 'Australia/Brisbane', 'Pacific/Auckland', 'UTC'];
function paceTz() { return window.PACE_TZ || 'Asia/Seoul'; }
const _paceFmtCache = {};
// { ymd:'YYYY-MM-DD', hm:'HH:MM', minutes: 0시부터 지난 분, hours, mins } — tz 를 모르는 브라우저면 기기 시각으로 폴백
function paceNow(tz, date) {
    tz = tz || paceTz(); const d = date || new Date();
    try {
        let f = _paceFmtCache[tz];
        if (!f) f = _paceFmtCache[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
        const p = {}; for (const x of f.formatToParts(d)) if (x.type !== 'literal') p[x.type] = x.value;
        const h = p.hour === '24' ? 0 : Number(p.hour), mi = Number(p.minute);
        return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${String(h).padStart(2, '0')}:${p.minute}`, minutes: h * 60 + mi, hours: h, mins: mi };
    } catch (e) {
        const pad = n => String(n).padStart(2, '0');
        return { ymd: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, hm: `${pad(d.getHours())}:${pad(d.getMinutes())}`, minutes: d.getHours() * 60 + d.getMinutes(), hours: d.getHours(), mins: d.getMinutes() };
    }
}
// 'YYYY-MM-DD' 두 날짜의 차이(일) — 기기 시간대와 무관
function paceDayDiff(a, b) { const t = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)); return Math.round((t(a) - t(b)) / 86400000); }

function isCallRoomWindow(callroomTime, scheduledDate) {
    if (!callroomTime) return false;
    const [h, m] = callroomTime.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return false;
    const now = paceNow();   // 대회 시간대 기준
    // If scheduledDate provided, check it's today (대회 시간대)
    if (scheduledDate && scheduledDate !== now.ymd) return false;
    const crMins = h * 60 + m;
    return now.minutes >= (crMins - 10) && now.minutes <= (crMins + 5);
}

// ============================================================
// Format helpers
// ============================================================
// Check if an event uses lane assignment (sprints up to 800m)
function isLaneEvent(eventName) {
    if (!eventName) return false;
    const n = eventName.toLowerCase();
    // 100m, 200m, 400m, 800m, 100mH, 110mH, 400mH, relays up to 4x400m
    if (n.includes('100m') || n.includes('200m') || n.includes('400m') || n.includes('800m')) return true;
    if (n.includes('릴레이') || n.includes('relay')) return true;
    return false;
}
// "Small number" concept: 
// Track ≤800m: lane_number = lane assignment
// Track >800m: lane_number = identifier (bib order number)
// Field events: lane_number = event-order number
// Display: always show small-number alongside BIB
function getSmallNumberLabel(eventName, category) {
    if (isFieldEvent(category)) return 'No.';
    return isLaneEvent(eventName) ? 'LANE' : 'No.';
}
// Is short track event (≤800m) — used for max 8 per heat rule
function isShortTrackEvent(eventName) {
    if (!eventName) return false;
    const n = eventName.toLowerCase();
    if (n.includes('100m') || n.includes('200m') || n.includes('400m') || n.includes('800m')) return true;
    if (n.includes('릴레이') || n.includes('relay')) return true;
    return false;
}

function fmtCat(c) { return { track: 'Track', field_distance: 'Field', field_height: 'Field', combined: '종합', relay: '릴레이', road: 'Road' }[c] || c; }
function fmtRound(r) { return { preliminary: '예선', semifinal: '준결승', final: '결승' }[r] || r; }
function fmtRoundShort(r) { return { preliminary: '예선', semifinal: '준결', final: '결승' }[r] || r; }
function fmtSt(s) { return { registered: '미확인', checked_in: '출석', no_show: '결석' }[s] || s; }

// ============================================================
// Phase C: 신기록 비교 헬퍼 (브라우저용)
// 서버 lib/recordCompare.js와 동일 로직을 클라이언트에 인라인
// ============================================================
function normalizeEventNameClient(name) {
    if (!name) return '';
    let s = String(name).trim();
    s = s.replace(/\s*(예선|준결승|결승|preliminary|semifinal|final)\s*/gi, ' ').trim();
    s = s.replace(/^(남자|여자|남|여|M|F)\s+/i, '').trim();
    // 천단위 콤마/공백 제거: "10,000m" / "10 000m" → "10000m"
    s = s.replace(/[,，]/g, '');
    s = s.replace(/(\d)\s+(\d)/g, '$1$2');
    s = s.replace(/미터\s*허들/g, 'mH')
         .replace(/미터\s*장애물/g, 'mSC')
         .replace(/미터\s*경보/g, 'mW')
         .replace(/미터/g, 'm');
    s = s.replace(/×/g, 'x').replace(/X/g, 'x');
    s = s.replace(/(\d+)\s*x\s*(\d+)\s*m(?:\s*릴레이|\s*계주|\s*R)?/gi, '$1x$2mR');
    // 숫자와 단위 사이 공백 제거
    s = s.replace(/(\d)\s+(m\b|mH\b|mSC\b|mW\b|mR\b)/gi, '$1$2');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
}
function parseRecordValueClient(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    const s = String(v).trim().replace(/m$/i, '').replace(/\s+/g, '');
    if (s.includes(':')) {
        const parts = s.split(':').map(parseFloat);
        if (parts.some(isNaN)) return null;
        if (parts.length === 2) return parts[0] * 60 + parts[1];
        if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
        return null;
    }
    const n = parseFloat(s);
    return isNaN(n) ? null : n;
}
// 결과 행이 NR/DR/CR을 동률/경신했는지 — direction = 'lower' or 'higher'
// 반환: ['NR','DR','CR'] 배열 (해당되는 것만)
function detectBrokenRecordsClient(newVal, records, direction) {
    const broken = [];
    if (newVal == null || !isFinite(newVal)) return broken;
    const keys = [['world','WR'], ['area','AR'], ['games','GR'], ['national','NR'], ['division','DR'], ['competition','CR']];
    for (const [k, label] of keys) {
        const rec = records ? records[k] : null;
        if (!rec) continue;
        const oldVal = parseRecordValueClient(rec.record_value);
        if (oldVal == null) continue;
        // 공식 기록은 1/100초로 올림(WA TR 19.24) — 10.213 은 10.22 와 동률이지 경신이 아니다 (서버 recordCompare.officialTime 과 동일)
        const cmpVal = direction === 'lower' ? Math.ceil(Math.round(newVal * 1000) / 10 - 1e-9) / 100 : newVal;
        if (direction === 'lower' && cmpVal < oldVal) broken.push(label);
        else if (direction === 'higher' && newVal > oldVal) broken.push(label);
    }
    return broken;
}
function recordDirectionForCategoryClient(category) {
    if (category === 'field_distance' || category === 'field_height') return 'higher';
    if (category === 'track' || category === 'road' || category === 'relay') return 'lower';
    return null;
}

// ============================================================
// Competition context (localStorage = 전역 동기화)
// ============================================================
function getCompetitionId() {
    const fromUrl = new URLSearchParams(window.location.search).get('comp');
    const fromLocal = localStorage.getItem('pace_competition_id');
    // URL param → localStorage → null
    const compId = fromUrl || fromLocal;
    // Sync: write to localStorage when URL has it
    if (compId && compId !== fromLocal) {
        localStorage.setItem('pace_competition_id', compId);
    }
    // Sync: put in URL if missing
    if (compId && !fromUrl) {
        try {
            const url = new URL(window.location);
            url.searchParams.set('comp', compId);
            window.history.replaceState({}, '', url);
        } catch(e) {}
    }
    return compId;
}
function setCompetitionId(id) {
    localStorage.setItem('pace_competition_id', id);
    // Also update URL param
    try {
        const url = new URL(window.location);
        url.searchParams.set('comp', id);
        window.history.replaceState({}, '', url);
    } catch(e) {}
    // 🐛 BUGFIX: 대회 변경 시 네비게이션 링크의 ?comp=N 도 즉시 갱신
    //   nav 링크는 페이지 로드 시점의 compId 가 박혀있어 다른 페이지로 이동 시
    //   예전 대회로 돌아가는 문제가 있었음. 같은 함수에서 한꺼번에 처리해
    //   모든 페이지에서 자동으로 동작하도록 함.
    try {
        const nav = document.getElementById('page-nav');
        if (nav) {
            nav.querySelectorAll('a[href]').forEach(a => {
                try {
                    const u = new URL(a.href, window.location.origin);
                    // 대회 컨텍스트가 필요한 페이지만 (홈은 제외)
                    if (u.pathname && u.pathname !== '/' && u.pathname !== '/index.html') {
                        u.searchParams.set('comp', id);
                        a.href = u.pathname + (u.search || '') + (u.hash || '');
                    }
                } catch(_) {}
            });
        }
        // 모바일 메뉴도 같이 갱신
        const mobileMenu = document.getElementById('mobile-menu');
        if (mobileMenu) {
            mobileMenu.querySelectorAll('a[href]').forEach(a => {
                try {
                    const u = new URL(a.href, window.location.origin);
                    if (u.pathname && u.pathname !== '/' && u.pathname !== '/index.html') {
                        u.searchParams.set('comp', id);
                        a.href = u.pathname + (u.search || '') + (u.hash || '');
                    }
                } catch(_) {}
            });
        }
    } catch(e) { console.warn('[setCompetitionId] nav sync failed:', e); }
}

// ============================================================
// URL Params
// ============================================================
function getParam(name) { return new URLSearchParams(window.location.search).get(name); }
function setParams(obj) {
    const url = new URL(window.location);
    for (const [k, v] of Object.entries(obj)) { if (v != null) url.searchParams.set(k, v); else url.searchParams.delete(k); }
    window.history.replaceState({}, '', url);
}

// ============================================================
// Offline Status Banner & Sync
// ============================================================
const _offlineState = { online: navigator.onLine, pendingCount: 0 };

function _createOfflineBanner() {
    if (document.getElementById('pr-offline-banner')) return;
    const banner = document.createElement('div');
    banner.id = 'pr-offline-banner';
    banner.style.cssText = 'display:none;position:fixed;top:0;left:0;right:0;z-index:99999;padding:8px 16px;font-size:13px;font-weight:600;text-align:center;transition:all .3s;';
    document.body.prepend(banner);
}

function _updateOfflineBanner() {
    const banner = document.getElementById('pr-offline-banner');
    if (!banner) return;
    if (!_offlineState.online) {
        banner.style.display = 'block';
        banner.style.background = '#e74c3c';
        banner.style.color = '#fff';
        banner.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#dc2626;" class="ui-emoji"><circle cx="12" cy="12" r="5" fill="currentColor"/></svg> 오프라인 — 기록은 로컬에 저장됩니다${_offlineState.pendingCount > 0 ? ` (대기 ${_offlineState.pendingCount}건)` : ''}`;
    } else if (_offlineState.pendingCount > 0) {
        banner.style.display = 'block';
        banner.style.background = '#f39c12';
        banner.style.color = '#fff';
        banner.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#eab308;" class="ui-emoji"><circle cx="12" cy="12" r="5" fill="currentColor"/></svg> 동기화 중... (${_offlineState.pendingCount}건 대기)`;
    } else {
        banner.style.display = 'none';
    }
}

// 온라인/오프라인 감지
window.addEventListener('online', () => {
    _offlineState.online = true;
    _updateOfflineBanner();
    _triggerOfflineSync();
});
// 대기 중인 오프라인 입력을 서버로 보낸다. 'online' 이벤트만 믿으면 안 된다 — 경기장 Wi-Fi 는 AP 에 붙은 채로 끊겨
// navigator.onLine 이 바뀌지 않는다. 그래서 페이지를 열 때, 대기 건이 있는 동안 15초마다, 그리고 저장이 한 번 성공할 때마다 시도한다.
function _triggerOfflineSync() {
    if (!navigator.serviceWorker?.controller) return;
    const ch = new MessageChannel();
    ch.port1.onmessage = () => _checkPendingQueue();      // 남은 건수를 실제 큐에서 다시 읽는다 (예전엔 2초 뒤 무조건 0 으로 표시했다)
    navigator.serviceWorker.controller.postMessage({ type: 'TRIGGER_SYNC' }, [ch.port2]);
}
setInterval(() => { if (_offlineState.pendingCount > 0) _triggerOfflineSync(); }, 15000);
window.addEventListener('offline', () => {
    _offlineState.online = false;
    _updateOfflineBanner();
});

// SW 메시지 수신
if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener('message', (e) => {
        if (e.data?.type === 'OFFLINE_QUEUED') {
            _offlineState.pendingCount++;
            _updateOfflineBanner();
        }
        if (e.data?.type === 'SYNC_COMPLETE') {
            _offlineState.pendingCount = e.data.remaining || 0;
            _updateOfflineBanner();
            if (e.data.synced > 0) {
                console.log(`[Sync] ${e.data.synced}건 동기화 완료`);
            }
        }
    });
}

function _checkPendingQueue() {
    if (navigator.serviceWorker?.controller) {
        const ch = new MessageChannel();
        ch.port1.onmessage = (e) => {
            _offlineState.pendingCount = e.data?.pending || 0;
            _updateOfflineBanner();
        };
        navigator.serviceWorker.controller.postMessage({ type: 'GET_QUEUE_STATUS' }, [ch.port2]);
    }
}

// 페이지 로드 시 배너 생성 + 대기큐 확인
document.addEventListener('DOMContentLoaded', () => {
    _createOfflineBanner();
    _updateOfflineBanner();
    _checkPendingQueue();
    setTimeout(() => { if (_offlineState.pendingCount > 0) _triggerOfflineSync(); }, 1500);
});

// ============================================================
// API + Response Cache (loading optimisation)
// ============================================================
// ── 쓰기 요청에 저장된 키 자동 첨부 (2026-09 서버 쓰기 가드 대응) ─────────────
//   서버는 /api 의 모든 POST/PUT/PATCH/DELETE 에 유효한 키를 요구한다. api() 는 원래 키를 실어 보내지만,
//   화면 곳곳의 직접 fetch(업로드 FormData 등)가 빠뜨려도 막히지 않도록 같은 출처의 쓰기 요청에 x-admin-key 를 붙인다.
(function _attachKeyToWrites() {
    if (typeof window === 'undefined' || !window.fetch || window.__paceFetchPatched) return;
    window.__paceFetchPatched = true;
    const _fetch = window.fetch;
    window.fetch = function (input, init) {
        try {
            const isReq = (typeof Request !== 'undefined') && (input instanceof Request);
            const method = String((init && init.method) || (isReq ? input.method : 'GET')).toUpperCase();
            if (method !== 'GET' && method !== 'HEAD') {
                const u = new URL(isReq ? input.url : String(input), location.href);
                if (u.origin === location.origin && u.pathname.startsWith('/api/') && !u.pathname.startsWith('/api/auth/')) {
                    const k = localStorage.getItem('pace_admin_key') || '';
                    if (k) {
                        const h = new Headers((init && init.headers) || (isReq ? input.headers : undefined));
                        if (!h.has('x-admin-key')) { h.set('x-admin-key', k); init = Object.assign({}, init, { headers: h }); }
                    }
                }
            }
        } catch (e) { /* 헤더에 못 넣는 문자(한글 키 등)면 본문 키에 맡긴다 */ }
        return _fetch.call(this, input, init);
    };
})();

// ── JWT 세션 유지 (관리자·매니저 로그인) ─────────────────────────────────
//   login.html 은 비밀번호 대신 표식 'jwt-session' 만 pace_admin_key 에 둔다. 실제 인증은 HttpOnly 쿠키(pr_access, 1시간)이고
//   서버의 JWT 브리지가 레거시 키 검사를 통과시킨다. 쿠키가 만료되기 전에 주기적으로 갱신한다.
function _isJwtSession() { try { return localStorage.getItem('pace_admin_key') === 'jwt-session'; } catch (e) { return false; } }
let _jwtRefreshing = null;
function _jwtRefresh() {
    if (_jwtRefreshing) return _jwtRefreshing;
    _jwtRefreshing = (async () => {
        try {
            let rt = null; try { rt = localStorage.getItem('pr_refresh_token'); } catch (e) {}
            const r = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: rt ? JSON.stringify({ refresh_token: rt }) : '{}' });
            if (!r.ok) return false;
            const d = await r.json().catch(() => ({}));
            try {
                if (d.access_token && localStorage.getItem('pr_access_token') != null) localStorage.setItem('pr_access_token', d.access_token);
                if (d.refresh_token && localStorage.getItem('pr_refresh_token') != null) localStorage.setItem('pr_refresh_token', d.refresh_token);
                localStorage.setItem('pr_refresh_at', String(Date.now()));
            } catch (e) {}
            return true;
        } catch (e) { return false; } finally { setTimeout(() => { _jwtRefreshing = null; }, 0); }
    })();
    return _jwtRefreshing;
}
(function _jwtKeepAlive() {
    if (typeof window === 'undefined') return;
    // 이전 버전은 JWT 로그인 때 관리자 비밀번호 평문을 pace_admin_key 에 저장했다 → JWT 세션이 있으면 표식으로 교체해 지운다
    try {
        const u = JSON.parse(localStorage.getItem('pr_auth_user') || 'null');
        const k = localStorage.getItem('pace_admin_key');
        if (u && u.role && u.role !== 'viewer' && k && k !== 'jwt-session' && localStorage.getItem('pr_refresh_token')) localStorage.setItem('pace_admin_key', 'jwt-session');
    } catch (e) {}
    if (!_isJwtSession()) return;
    // 관리자·매니저(JWT) 세션은 8시간 무활동이면 자동 로그아웃 (공용 PC·태블릿 방치 대비). 심판 운영키 세션은 대회 중 끊기면 안 되므로 제외.
    const IDLE_MS = 8 * 60 * 60 * 1000;
    const touch = () => { try { localStorage.setItem('pace_last_active', String(Date.now())); } catch (e) {} };
    const idleOut = async () => {
        try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch (e) {}
        try { ['pace_admin_key', 'pace_role', 'pace_judge_name', 'pr_auth_user', 'pr_access_token', 'pr_refresh_token', 'pr_refresh_at', 'pace_last_active'].forEach(k => localStorage.removeItem(k)); } catch (e) {}
        location.href = '/login.html?reason=idle';
    };
    let last = 0; try { last = +localStorage.getItem('pace_last_active') || 0; } catch (e) {}
    if (last && Date.now() - last > IDLE_MS) { idleOut(); return; }
    touch();
    let _t = 0; ['click', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, () => { const n = Date.now(); if (n - _t > 60000) { _t = n; touch(); } }, { passive: true }));
    setInterval(() => { let l = 0; try { l = +localStorage.getItem('pace_last_active') || 0; } catch (e) {} if (l && Date.now() - l > IDLE_MS) idleOut(); }, 5 * 60 * 1000);
    const due = () => { let at = 0; try { at = +localStorage.getItem('pr_refresh_at') || 0; } catch (e) {} return Date.now() - at > 40 * 60 * 1000; };
    if (due()) _jwtRefresh();
    setInterval(() => { if (_isJwtSession() && due()) _jwtRefresh(); }, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && _isJwtSession() && due()) _jwtRefresh(); });
})();

// 쓰기 요청이 진행 중인 수 — 기록 입력 화면이 "저장이 끝나기 전에는 표를 다시 그리지 않는다"를 지키는 데 쓴다(record.js _judgeBusy).
//   저장 중인 입력칸은 disabled 라 포커스가 없어 보이고, 그 틈에 실시간 신호로 표가 다시 정렬되면 다음 칸 이동이 다른 선수에게 간다(2026-12-17 검토).
let _apiWritesInFlight = 0;
function apiWritesInFlight() { return _apiWritesInFlight; }
async function api(method, path, body, explicitKey) {
    if (method === 'GET') return _apiCall(method, path, body, explicitKey);
    _apiWritesInFlight++;
    try { return await _apiCall(method, path, body, explicitKey); }
    finally { if (--_apiWritesInFlight <= 0) { _apiWritesInFlight = 0; try { document.dispatchEvent(new Event('pace:writes-idle')); } catch (e) {} } }
}
async function _apiCall(method, path, body, explicitKey) {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (explicitKey) opts.headers['x-admin-key'] = String(explicitKey);
    // Auto-inject admin_key for all write operations (body + x-admin-key header —
    // header covers body-less POSTs like /api/wa-correct/:id)
    {
        const storedKey = localStorage.getItem('pace_admin_key') || '';
        if (storedKey) {
            opts.headers['x-admin-key'] = storedKey;      // GET 도 헤더로 — 키를 URL 에 싣지 않는다 (서버가 헤더를 쿼리 대신 받는다)
            if (method !== 'GET' && body && !body.admin_key) body.admin_key = storedKey;
        }
    }
    if (body) opts.body = JSON.stringify(body);
    let res = await fetch(path, opts);
    // JWT 세션(관리자 로그인): 액세스 토큰(1시간) 만료로 401/403 이면 한 번 갱신 후 재시도
    //   (403 은 정당한 권한 거부일 수도 있으므로, 마지막 갱신이 5분 넘었을 때만 시도 → 토큰 회전 남발 방지)
    if ((res.status === 401 || res.status === 403) && _isJwtSession() && !path.startsWith('/api/auth/')) {
        let at = 0; try { at = +localStorage.getItem('pr_refresh_at') || 0; } catch (e) {}
        if (Date.now() - at > 5 * 60 * 1000 && await _jwtRefresh()) res = await fetch(path, opts);
    }
    // SW가 오프라인 큐잉한 응답 감지
    //   본문은 한 번만 읽는다 — 예전엔 캐시된 GET 응답(배열·객체 그대로, offline 표시 없음)을 여기서 읽고 아래에서 또 읽어
    //   "body stream already read" 로 실패했다: 끊긴 채 화면을 열면 캐시에 데이터가 있어도 전부 '불러오지 못했습니다'(2026-12-17 검토).
    let data;
    if (res.headers.get('X-Offline') === 'true') {
        data = await res.json();
        if (data && data.queued) {
            _offlineState.pendingCount++;
            _updateOfflineBanner();
            console.log(`[Offline] 큐잉됨: ${method} ${path}`);
            return data; // queued 응답을 성공으로 반환
        }
        if (res.ok) return data; // 캐시된 GET 응답 (서비스워커가 저장해 둔 마지막 응답 그대로)
    } else data = await res.json();
    if (!res.ok) throw { status: res.status, ...data };
    if (method !== 'GET' && _offlineState.pendingCount > 0) _triggerOfflineSync();   // 방금 서버에 닿았다 → 밀린 입력도 보낸다
    return data;
}

// ── Short-lived response cache (avoids duplicate fetches during page init) ──
const _apiCache = {};
function cachedApi(key, fetcher, ttlMs = 5000) {
    const now = Date.now();
    if (_apiCache[key] && now - _apiCache[key].ts < ttlMs) return _apiCache[key].promise;
    const promise = fetcher();
    _apiCache[key] = { promise, ts: now };
    // Clear on reject so next call retries
    promise.catch(() => { delete _apiCache[key]; });
    return promise;
}
function invalidateCache(key) { if (key) delete _apiCache[key]; else Object.keys(_apiCache).forEach(k => delete _apiCache[k]); }

const API = {
    // Competitions (cached — called by renderCompSelector, renderCompInfoBar, requireCompetition)
    getCompetitions: () => cachedApi('competitions', () => api('GET', '/api/competitions')),
    // 숨긴 대회·숨긴 연맹 대회까지 전부 (관리자 페이지, 이름 조회용)
    getAllCompetitionsAdmin: () => cachedApi('competitions_all', () => api('GET', '/api/competitions?include_hidden=1')),
    invalidateCompetitions: () => { invalidateCache('competitions'); invalidateCache('competitions_all'); },
    // 홈 노출 빠른 전환 (auto | pinned | hidden) — 관리자 키
    setCompetitionHomeVisibility: (id, home_visibility, key) => api('PUT', `/api/competitions/${id}/home-visibility`, { admin_key: key, home_visibility }),
    // 연맹 숨김 토글 — 관리자 키
    setFederationHidden: (id, hidden, key) => api('PUT', `/api/federations/${id}/hidden`, { admin_key: key, hidden: hidden ? 1 : 0 }),
    getCompetition: id => api('GET', `/api/competitions/${id}`).then(c => { if (c && c.timezone) window.PACE_TZ = c.timezone; return c; }),   // 대회 시간대를 기억 → paceNow() 가 쓴다
    createCompetition: (data, adminKey) => api('POST', '/api/competitions', { ...data, admin_key: adminKey }),
    updateCompetition: (id, data, adminKey) => api('PUT', `/api/competitions/${id}`, { ...data, admin_key: adminKey }),
    deleteCompetition: (id, adminKey) => api('DELETE', `/api/competitions/${id}`, { admin_key: adminKey }),
    getRecentCompetitions: (opts = {}) => api('GET', '/api/competitions/recent' + (opts.window ? `?window=${encodeURIComponent(opts.window)}` : '')),
    getCompetitionsByFederation: (code) => api('GET', `/api/competitions/by-federation/${encodeURIComponent(code)}`),

    // Federations (cached — called by renderCompInfoBar)
    getFederations: () => cachedApi('federations', () => api('GET', '/api/federations')),
    getOrg: () => cachedApi('org', () => api('GET', '/api/org')).then(o => { window.PACE_ORG = o; return o; }),   // 현재 호스트의 조직 (멀티테넌시 1단계)
    createFederation: (data, adminKey) => api('POST', '/api/federations', { ...data, admin_key: adminKey }),
    updateFederation: (id, data, adminKey) => api('PUT', `/api/federations/${id}`, { ...data, admin_key: adminKey }),
    deleteFederation: (id, adminKey) => api('DELETE', `/api/federations/${id}`, { admin_key: adminKey }),
    reorderFederations: (order, adminKey) => api('PUT', '/api/federations/reorder', { order, admin_key: adminKey }),

    // Home Popups (compId 지정 시 그 대회 전용, 'common' 이면 공통만, 없으면 전체)
    getHomePopups: (compId) => api('GET', '/api/home-popups' + (compId != null && compId !== '' ? '?competition_id=' + encodeURIComponent(compId) : '')),
    createHomePopup: (data, adminKey) => api('POST', '/api/home-popups', { ...data, admin_key: adminKey }),
    updateHomePopup: (id, data, adminKey) => api('PUT', `/api/home-popups/${id}`, { ...data, admin_key: adminKey }),
    deleteHomePopup: (id, adminKey) => api('DELETE', `/api/home-popups/${id}`, { admin_key: adminKey }),

    // Events
    getAllEvents: (compId) => compId ? api('GET', `/api/events?competition_id=${compId}`) : api('GET', '/api/events'),
    getEvent: id => api('GET', `/api/events/${id}`),
    getEventEntries: eid => api('GET', `/api/events/${eid}/entries`),
    getHeats: eid => api('GET', `/api/heats?event_id=${eid}`),
    getHeatEntries: hid => api('GET', `/api/heats/${hid}/entries`),
    getHeatEntriesCheckedIn: hid => api('GET', `/api/heats/${hid}/entries?status=checked_in`),
    getResults: hid => api('GET', `/api/results?heat_id=${hid}`),
    upsertResult: body => api('POST', '/api/results/upsert', body),
    // Phase C: 신기록 lookup (NR/DR/CR 정확 매칭, approved만)
    lookupEventRecords: (eventName, gender, divisionCode, seriesId, eventId) => {
        const p = new URLSearchParams({ event_name: eventName, gender });
        if (divisionCode) p.set('division_code', divisionCode);
        if (seriesId) p.set('series_id', String(seriesId));
        if (eventId) p.set('event_id', String(eventId));   // 종목별 WR/AR/GR (국제대회)
        return api('GET', '/api/event-records/lookup?' + p.toString());
    },
    setManualRank: (entryId, rank) => api('PATCH', `/api/event-entries/${entryId}/manual-rank`, { manual_rank: rank }),
    deleteResult: body => api('DELETE', '/api/results', body),
    resetSubEvent: (eventId, includeJoint) => api('POST', '/api/results/reset-sub-event', { event_id: eventId, include_joint: !!includeJoint }),
    updateEntryStatus: (id, st) => api('PATCH', `/api/event-entries/${id}/status`, { status: st }),
    checkinBarcode: (bc, eid) => api('POST', '/api/callroom/checkin', { barcode: bc, event_id: eid }),
    cancelCheckin: (id) => api('PATCH', `/api/event-entries/${id}/status`, { status: 'registered' }),
    saveMemo: (id, memo) => api('PATCH', `/api/event-entries/${id}/memo`, { memo }),
    getEventMemo: (eid) => api('GET', `/api/events/${eid}/callroom-memo`),
    saveEventMemo: (eid, memo) => api('PATCH', `/api/events/${eid}/callroom-memo`, { memo }),
    getHeightAttempts: hid => api('GET', `/api/height-attempts?heat_id=${hid}`),
    saveHeightAttempt: body => api('POST', '/api/height-attempts/save', body),
    getCombinedScores: eid => api('GET', `/api/combined-scores?event_id=${eid}`),
    saveCombinedScore: body => api('POST', '/api/combined-scores/save', body),
    getCombinedSubEvents: pid => api('GET', `/api/combined-sub-events?parent_event_id=${pid}`),
    syncCombinedScores: pid => api('POST', '/api/combined-scores/sync', { parent_event_id: pid }),
    repairCombinedScores: (pid, admin_key) => api('POST', '/api/combined-scores/repair', { parent_event_id: pid, admin_key }),
    syncCombinedCheckin: eid => api('POST', '/api/combined/sync-checkin', { event_id: eid }),
    saveQualifications: (eid, sel) => api('POST', '/api/qualifications/save', { event_id: eid, selections: sel }),
    approveQualifications: eid => api('POST', '/api/qualifications/approve', { event_id: eid }),
    createFinal: eid => api('POST', `/api/events/${eid}/create-final`, {}),
    getRoundStatus: (compId) => compId ? api('GET', `/api/round-status?competition_id=${compId}`) : api('GET', '/api/round-status'),
    getAuditLog: (compId) => compId ? api('GET', `/api/audit-log?competition_id=${compId}&limit=20`) : api('GET', '/api/audit-log?limit=20'),
    getOperationLog: (limit = 100, compId = null) => compId ? api('GET', `/api/operation-log?limit=${limit}&competition_id=${compId}`) : api('GET', `/api/operation-log?limit=${limit}`),
    // Auth
    verifyAuth: (key, judge_name) => api('POST', '/api/auth/verify', { key, judge_name }),
    verifyAdmin: key => api('POST', '/api/admin/verify', { admin_key: key }),
    // Timetable
    getTimetable: (compId) => api('GET', `/api/timetable/${compId}`),
    deleteTimetable: (compId, adminKey) => api('DELETE', `/api/timetable/${compId}`, { admin_key: adminKey }),
    deleteTimetableDay: (compId, day, adminKey) => api('DELETE', `/api/timetable/${compId}/${day}`, { admin_key: adminKey }),
    // Admin CRUD
    changeKeys: (admin_key, new_operation_key, new_admin_key) => api('POST', '/api/admin/change-keys', { admin_key, new_operation_key, new_admin_key }),
    getAthletes: (adminKey, compId) => api('GET', `/api/admin/athletes?${compId ? 'competition_id=' + compId : ''}`, null, adminKey),
    updateAthlete: (id, data, adminKey) => api('PUT', `/api/admin/athletes/${id}`, { ...data, admin_key: adminKey }),
    deleteAthlete: (id, adminKey) => api('DELETE', `/api/admin/athletes/${id}`, { admin_key: adminKey }),
    getAthleteEvents: (id, adminKey) => api('GET', `/api/admin/athletes/${id}/events`, null, adminKey),
    addAthleteEvent: (athleteId, eventId, adminKey) => api('POST', `/api/admin/athletes/${athleteId}/events`, { admin_key: adminKey, event_id: eventId }),
    removeAthleteEvent: (athleteId, entryId, adminKey) => api('DELETE', `/api/admin/athletes/${athleteId}/events/${entryId}`, { admin_key: adminKey }),
    createAthlete: (data, adminKey) => api('POST', '/api/admin/athletes', { ...data, admin_key: adminKey }),
    adminGetEvents: (adminKey, compId) => api('GET', `/api/admin/events?${compId ? 'competition_id=' + compId : ''}`, null, adminKey),
    adminUpdateEvent: (id, data, adminKey) => api('PUT', `/api/admin/events/${id}`, { ...data, admin_key: adminKey }),
    adminDeleteEvent: (id, adminKey) => api('DELETE', `/api/admin/events/${id}`, { admin_key: adminKey }),
    adminCreateEvent: (data, adminKey) => api('POST', '/api/admin/events', { ...data, admin_key: adminKey }),
    adminResetDB: (adminKey, compId) => api('POST', '/api/admin/reset-db', { admin_key: adminKey, competition_id: compId }),
    completeEvent: (eid, judge_name, admin_key) => api('POST', `/api/events/${eid}/complete`, { judge_name, admin_key }),
    revertComplete: (eid, admin_key) => api('POST', `/api/events/${eid}/revert-complete`, { admin_key }),
    completeCallroom: (eid, judge_name, heat_id) => api('POST', `/api/events/${eid}/callroom-complete`, { judge_name, heat_id }),
    createSemifinal: (eid, group_count, selections) => api('POST', `/api/events/${eid}/create-semifinal`, { group_count, selections }),
    deleteEvent: (eid, admin_key) => api('DELETE', `/api/events/${eid}`, { admin_key }),
    listUndo: (competitionId, key) => api('GET', `/api/undo?competition_id=${competitionId}`, null, key),
    restoreUndo: (id) => api('POST', `/api/undo/${id}/restore`, {}),
    getFullResults: eid => api('GET', `/api/events/${eid}/full-results`),
    // Video URL
    getEventVideoUrl: eid => api('GET', `/api/events/${eid}/video-url`),
    setEventVideoUrl: (eid, url, key) => api('PUT', `/api/events/${eid}/video-url`, { video_url: url, key }),
    getPublicEvents: (compId) => api('GET', `/api/public/events?competition_id=${compId || getCompetitionId()}`),
    getCallroomStatus: (compId) => api('GET', '/api/public/callroom-status' + (compId ? '?competition_id=' + encodeURIComponent(compId) : '')),
    getCompetitionInfo: (compId) => compId ? api('GET', `/api/competition-info?competition_id=${compId}`) : api('GET', '/api/competition-info'),
    // Multi-key management
    getOperationKeys: (adminKey) => api('GET', `/api/admin/operation-keys`, null, adminKey),
    createOperationKey: (adminKey, judge_name, key_value, can_manage) => api('POST', '/api/admin/operation-keys', { admin_key: adminKey, judge_name, key_value, can_manage: can_manage || false }),
    deleteOperationKey: (id, adminKey) => api('DELETE', `/api/admin/operation-keys/${id}`, { admin_key: adminKey }),
    toggleOperationKey: (id, active, adminKey) => api('PATCH', `/api/admin/operation-keys/${id}`, { admin_key: adminKey, active }),
    reissueOperationKey: (id, adminKey) => api('POST', `/api/admin/operation-keys/${id}/reissue`, { admin_key: adminKey }),
    toggleOperationKeyManage: (id, can_manage, adminKey) => api('PATCH', `/api/admin/operation-keys/${id}`, { admin_key: adminKey, can_manage }),
    // Heat management
    addHeat: (eventId, adminKey) => api('POST', `/api/admin/events/${eventId}/add-heat`, { admin_key: adminKey }),
    deleteHeat: (heatId, adminKey) => api('DELETE', `/api/admin/heats/${heatId}`, { admin_key: adminKey }),
    moveHeatEntry: (heatId, eventEntryId, targetHeatId, lane, adminKey) => api('POST', `/api/admin/heats/${heatId}/move-entry`, { admin_key: adminKey, event_entry_id: eventEntryId, target_heat_id: targetHeatId, lane_number: lane }),
    removeHeatEntry: (heatId, eventEntryId, deleteEventEntry, adminKey) => api('POST', `/api/admin/heats/${heatId}/remove-entry`, { admin_key: adminKey, event_entry_id: eventEntryId, delete_event_entry: deleteEventEntry }),
    renameHeat: (heatId, heatName, adminKey) => api('POST', `/api/heats/${heatId}/rename`, { heat_name: heatName, admin_key: adminKey }),
    forceEventStatus: (eventId, round_status, round_type, adminKey) => api('POST', `/api/admin/events/${eventId}/force-status`, { admin_key: adminKey, round_status, round_type }),
    autoSortEvents: (compId, adminKey) => api('POST', '/api/admin/events/auto-sort', { admin_key: adminKey, competition_id: compId }),
    assignLanes: (heat_id, assignments) => api('POST', '/api/lanes/assign', { heat_id, assignments }),
    // Heat edit API (manual edit after auto-allocation)
    updateHeatEntries: (heat_id, entries, adminKey) => api('POST', '/api/admin/heats/update-entries', { heat_id, entries, admin_key: adminKey }),
    getHeatAllocations: (eventId) => api('GET', `/api/events/${eventId}/heat-allocations`),
    // Create final with group count
    createFinalWithGroups: (eid, group_count) => api('POST', `/api/events/${eid}/create-final`, { group_count }),
    getRegisteredJudges: () => api('GET', '/api/registered-judges'),
    // Wind
    setHeatWind: (heatId, wind) => api('POST', `/api/heats/${heatId}/wind`, { wind }),
    getHeatWind: (heatId) => api('GET', `/api/heats/${heatId}/wind`),
    getQualifications: (eventId) => api('GET', `/api/qualifications?event_id=${eventId}`),
    // Live results
    getLiveResults: (eventId) => api('GET', `/api/events/${eventId}/live-results`),
    // Relay members
    getRelayMembers: (eventId, team) => api('GET', `/api/relay-members?event_id=${eventId}&team=${encodeURIComponent(team)}`),
    getRelayMembersByEntry: (eventEntryId) => api('GET', `/api/relay-members?event_entry_id=${eventEntryId}`),
    getRelayMembersBatch: (eventId) => api('GET', `/api/relay-members/batch?event_id=${eventId}`),
    addRelayMember: (eventEntryId, athleteId, legOrder) => api('POST', '/api/relay-members', { event_entry_id: eventEntryId, athlete_id: athleteId, leg_order: legOrder }),
    removeRelayMember: (eventEntryId, athleteId) => api('DELETE', '/api/relay-members', { event_entry_id: eventEntryId, athlete_id: athleteId }),
    updateRelayOrder: (eventEntryId, members) => api('PUT', '/api/relay-members/order', { event_entry_id: eventEntryId, members }),
    // WA validation
    validateWA: (eventId) => api('GET', `/api/wa-validate/${eventId}`),
    autoCorrectWA: (eventId) => api('POST', `/api/wa-correct/${eventId}`),
    // Pacing Light
    getPacingConfigs: (compId) => api('GET', `/api/pacing?competition_id=${compId}`),
    getPacingConfig: (id) => api('GET', `/api/pacing/${id}`),
    savePacingConfig: (data) => api('POST', '/api/pacing', data),
    deletePacingConfig: (id, adminKey) => api('DELETE', `/api/pacing/${id}`, { admin_key: adminKey }),
    getPublicPacing: (compId) => api('GET', `/api/public/pacing?competition_id=${compId}`),
};

// ============================================================
// Gender Color Helpers
// ============================================================
function getGenderColor(gender) {
    if (gender === 'M') return '#1a2a5e'; // navy
    if (gender === 'F') return '#8E2A6B'; // plum
    if (gender === 'X') return '#1F7A6D'; // teal
    return '#9E9E9E';
}
function getGenderBg(gender) {
    if (gender === 'M') return '#e8eaf0';
    if (gender === 'F') return '#F1E3EC';
    if (gender === 'X') return '#F6E4DF';
    return '#F1EFEA';
}
function getGenderLabel(gender) {
    return { M: '남자', F: '여자', X: '혼성' }[gender] || '';
}

// ============================================================
// SSE
// ============================================================
let _sseConnection = null;
let _sseListeners = {};
let _sseReconnectTimer = null;
let _sseReconnectCallbacks = [];

// 대회 구독 (2026-12-16): 화면이 자기 대회를 알리면 서버는 그 대회의 신호만 보내고, 화면도 다른 대회의 신호에는 반응하지 않는다.
//   알리지 않은 화면은 예전처럼 모든 신호를 받는다. 관중이 많은 화면(대시보드·결과)이 쓴다.
let _sseCompId = null;          // 구독한 대회
let _sseAlso = '';              // 함께 받을 대회들(합동 종목: 다른 대회 선수와 같은 조에서 뛴다) — 정렬한 쉼표 목록
let _sseConnComp = null;        // 지금 연결이 어느 구독으로 열렸는가 ('대회|함께 받을 대회')
const _sseSubKey = () => (_sseCompId || '') + '|' + _sseAlso;
/** 대회 구독. also(배열)를 주면 그 대회들의 신호도 받는다 — 생략하면 지금 값을 그대로 둔다(대회가 바뀌면 비운다) */
function sseSubscribeCompetition(id, also) {
    const cid = (id != null && /^\d+$/.test(String(id))) ? String(id) : null;
    let extra = (cid === _sseCompId) ? _sseAlso : '';
    if (Array.isArray(also)) extra = Array.from(new Set(also.map(String).filter(x => /^\d+$/.test(x) && x !== cid))).sort().join(',');
    if (!cid) extra = '';
    if (cid === _sseCompId && extra === _sseAlso) return;
    _sseCompId = cid; _sseAlso = extra;
    if (_sseConnection && _sseConnComp !== _sseSubKey()) {       // 다른 구독(또는 전체)으로 열린 연결 → 다시 연다
        try { _sseConnection.close(); } catch (e) {}
        _sseConnection = null;
        connectSSE();
    }
}
function connectSSE() {
    if (_sseConnection && _sseConnection.readyState !== 2) return;
    if (_sseReconnectTimer) { clearTimeout(_sseReconnectTimer); _sseReconnectTimer = null; }
    const wasReconnect = !!_sseConnection || _sseReconnectTimer !== null;
    try {
        _sseConnComp = _sseSubKey();
        const _also = _sseAlso ? _sseAlso.split(',') : [];
        _sseConnection = new EventSource('/api/sse' + (_sseCompId ? '?competition_id=' + _sseCompId + (_also.length ? '&also=' + _also.join(',') : '') : ''));
        _sseConnection.addEventListener('connected', () => {
            console.log('[SSE] Connected');
            // Fire reconnect callbacks (refresh stale data)
            _sseReconnectCallbacks.forEach(cb => { try { cb(); } catch(e) {} });
        });
        ['result_update','entry_status','event_completed','callroom_complete','height_update','combined_update','event_reverted','operation_log','event_status_changed','wind_update','pacing_update','record_break_detected','record_break_resolved','record_break_wind_skipped','competition_status','heat_update'].forEach(evt => {
            _sseConnection.addEventListener(evt, (e) => {
                const d = JSON.parse(e.data);
                if (_sseCompId && d && d.competition_id != null && String(d.competition_id) !== _sseCompId && !(_sseAlso && _sseAlso.split(',').includes(String(d.competition_id)))) return;   // 다른 대회의 신호
                notifySSE(evt, d);
            });
        });
        _sseConnection.onerror = () => {
            console.log('[SSE] Error, reconnecting in 3s...');
            try { _sseConnection.close(); } catch(e) {}
            _sseConnection = null;
            _sseReconnectTimer = setTimeout(connectSSE, 3000);
        };
    } catch (e) { console.log('[SSE] Failed to connect'); }
}

function onSSE(eventType, callback) {
    if (!_sseListeners[eventType]) _sseListeners[eventType] = [];
    _sseListeners[eventType].push(callback);
}

// Register a callback to fire when SSE reconnects (for refreshing stale data)
function onSSEReconnect(callback) {
    _sseReconnectCallbacks.push(callback);
}

// 연달아 오는 신호를 한 번의 새로고침으로 모은다 (2026-12-16).
//   계측 기록 가져오기는 한 조 8건을 한꺼번에 저장하고, 여러 심판이 동시에 입력한다 — 신호마다 화면 전체를 다시 읽으면
//   관중 수 × 신호 수만큼 요청이 몰린다. minMs 뒤(+ 0~jitterMs, 화면마다 달라 한 순간에 몰리지 않게)에 한 번만 돌고,
//   도는 중에 또 오면 끝난 뒤 한 번 더. 탭이 가려져 있으면 다시 보일 때까지 미룬다.
//   schedule({ minMs, jitterMs, flags }) 로 신호마다 급한 정도를 달리 줄 수 있다 — 가장 이른 예약이 이기고, flags 는 합쳐져 fn(flags) 로 간다.
function coalesceRefresh(fn, minMs, jitterMs) {
    let timer = null, due = 0, running = false, again = false, hiddenPending = false, flags = {};
    const run = async () => {
        timer = null;
        if (typeof document !== 'undefined' && document.hidden) { hiddenPending = true; return; }
        if (running) { again = true; return; }
        running = true;
        const f = flags; flags = {};
        try { await fn(f); } catch (e) { /* 다음 신호에 다시 시도 */ }
        finally { running = false; if (again) { again = false; schedule(); } }
    };
    function schedule(o) {
        if (o && o.flags) Object.assign(flags, o.flags);
        const min = (o && o.minMs != null) ? o.minMs : (minMs || 0), jit = (o && o.jitterMs != null) ? o.jitterMs : (jitterMs || 0);
        const at = Date.now() + min + Math.random() * jit;
        if (timer && at >= due) return;                 // 더 이른 예약이 이미 있다
        if (timer) clearTimeout(timer);
        due = at; timer = setTimeout(run, Math.max(0, at - Date.now()));
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden && hiddenPending) { hiddenPending = false; schedule(); } });
    return schedule;
}

function notifySSE(eventType, data) {
    (_sseListeners[eventType] || []).forEach(cb => { try { cb(data); } catch (e) { console.error('[SSE] error:', e); } });
}

// 첫 연결은 화면 스크립트가 자기 대회를 알린(requireCompetition) 뒤에 — 전체 구독으로 열었다가 곧바로 닫고 다시 여는 일을 줄인다
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(connectSSE, 0));
else setTimeout(connectSSE, 0);

// ─── 신기록 감지 글로벌 알림 (모든 페이지 자동 적용) ───────────
// 서버에서 record_break_detected SSE 가 broadcast 되면, 같은 대회 컨텍스트에 한해
// 상단 알림 + 콘솔 로그 + 옵션 음향 알림을 표시한다.
// admin / record / dashboard 등 어디서든 동작.
let _recBreakNotifSeen = new Set();  // 중복 알림 방지 (동일 event_id+athlete+record_type)
onSSE('record_break_detected', (data) => {
    try {
        // 현재 페이지의 대회 컨텍스트와 일치하는 경우에만 표시
        const curCid = (typeof getCompetitionId === 'function') ? getCompetitionId() : null;
        if (curCid && data.competition_id && Number(curCid) !== Number(data.competition_id)) return;
        // 중복 dedup: 같은 (event_id + athlete_name + record_type 조합) 으로 묶음
        const recTypes = (data.detected || []).map(d => d.record_type).join(',');
        const dedupKey = `${data.event_id}|${data.athlete_name}|${recTypes}`;
        if (_recBreakNotifSeen.has(dedupKey)) return;
        _recBreakNotifSeen.add(dedupKey);
        // 일정 시간 후 dedup 해제 (다른 시기에 다시 신기록 가능)
        setTimeout(() => _recBreakNotifSeen.delete(dedupKey), 30000);
        _showRecordBreakToast(data);
    } catch (e) { console.error('[record_break_detected] handler error:', e); }
});

function _showRecordBreakToast(data) {
    const labels = { national: 'NR · 한국기록', division: 'DR · 부별기록', competition: 'CR · 대회기록' };
    const tieLabels = { national: 'KT · 한국타이기록', division: 'DT · 부별타이기록', competition: 'CT · 대회타이기록' };
    const detected = (data.detected || []).map(d => (d.is_tie ? tieLabels : labels)[d.record_type] || d.record_type).join(' · ');
    const valStr = (typeof data.value === 'number')
        ? (data.value < 60 ? data.value.toFixed(2) : (() => {
            const m = Math.floor(data.value / 60), s = (data.value - m * 60).toFixed(2);
            return data.value < 3600 ? `${m}:${s.padStart(5, '0')}` : `${Math.floor(data.value/3600)}:${String(Math.floor((data.value%3600)/60)).padStart(2,'0')}:${(data.value%60).toFixed(2).padStart(5,'0')}`;
        })())
        : (data.value || '');
    // Inject inline overlay (auto-dismiss after 8s, click to close)
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;top:20px;right:20px;z-index:10000;max-width:420px;background:linear-gradient(135deg,#fff6dd,#FEF6DC);border:2px solid #d4a017;border-radius:12px;padding:14px 18px;box-shadow:0 8px 32px rgba(212,160,23,.35);cursor:pointer;animation:slideInRight .35s ease;font-family:var(--font-base,system-ui);';
    overlay.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
            <span style="font-size:24px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="ui-emoji"><path d="M7 4h10v4a5 5 0 0 1-10 0V4z"/><path d="M7 6H4a2 2 0 0 0-2 2v1a3 3 0 0 0 3 3h2"/><path d="M17 6h3a2 2 0 0 1 2 2v1a3 3 0 0 1-3 3h-2"/><path d="M10 17h4v4h-4z"/><path d="M8 21h8"/></svg></span>
            <strong style="color:#7a4f00;font-size:14px;letter-spacing:.3px;">${detected} 갱신 감지</strong>
        </div>
        <div style="color:#5a3a00;font-size:13px;line-height:1.45;">
            <strong>${data.event_name || ''}</strong> — ${data.athlete_name || ''}
            ${data.athlete_team ? `<span style="color:#8A5A00;">(${data.athlete_team})</span>` : ''}
            <div style="font-family:var(--font-mono,monospace);font-size:16px;font-weight:700;margin-top:4px;color:#b87400;">${valStr}</div>
            <div style="margin-top:8px;font-size:12px;color:#8A5A00;">관리자 화면에서 승인하시면 기록이 갱신됩니다. 클릭하여 닫기.</div>
        </div>`;
    overlay.onclick = () => overlay.remove();
    document.body.appendChild(overlay);
    // Inject keyframe once
    if (!document.getElementById('rec-break-anim-style')) {
        const st = document.createElement('style');
        st.id = 'rec-break-anim-style';
        st.textContent = '@keyframes slideInRight{from{transform:translateX(120%);opacity:0;}to{transform:translateX(0);opacity:1;}}';
        document.head.appendChild(st);
    }
    setTimeout(() => { try { overlay.remove(); } catch(e) {} }, 12000);
}

// ============================================================
// Common UI
// ============================================================
async function renderAuditLog() {
    const el = document.getElementById('audit-log-container');
    if (!el) return;
    try {
        // Use operation_log for human-readable messages (e.g. "10종경기 결승 소집완료 - 김로운")
        const logs = await API.getOperationLog(50, getCompetitionId());
        el.innerHTML = logs.map(l => {
            const time = l.created_at ? l.created_at.substring(5, 16).replace('T', ' ') : '';
            const catBadge = l.category === 'callroom' ? '소집' : l.category === 'completion' ? '완료' : l.category === 'round' ? '라운드' : l.category === 'import' ? '업로드' : l.category === 'admin' ? '관리' : l.category || '';
            return `<div class="audit-entry"><strong>[${catBadge}]</strong> ${l.message} — ${time}</div>`;
        }).join('') || '<div class="audit-entry">기록 없음</div>';
    } catch (e) {
        // 운영키 없는 관중에겐 로그가 열리지 않는다(403) → 접이식 자체를 숨긴다
        const d = el.closest('details'); if (d) d.hidden = true; else el.hidden = true;
    }
}

function showBanner(el, cls, text) {
    el.className = 'barcode-banner ' + cls;
    el.textContent = text;
    el.style.display = 'block';
    setTimeout(() => { el.style.display = 'none'; }, 2500);
}

// Render single-line competition info bar
async function renderCompInfoBar(containerId) {
    const el = document.getElementById(containerId || 'comp-info-bar');
    if (!el) return;
    try {
        // Parallel: fetch competition info + federations simultaneously
        const [info, feds] = await Promise.all([
            API.getCompetitionInfo(getCompetitionId()),
            API.getFederations().catch(() => [])
        ]);
        let fedBadge = '';
        if (info.federation) {
            const fed = feds.find(f => f.code === info.federation);
            if (fed) {
                fedBadge = `<span style="background:${fed.badge_bg};color:${fed.badge_color};padding:2px 8px;border-radius:99px;font-size:12px;font-weight:600;">${fed.code}</span>`;
            } else {
                fedBadge = `<span style="background:#F1EFEA;color:#5F5C56;padding:2px 8px;border-radius:99px;font-size:12px;font-weight:600;">${info.federation}</span>`;
            }
        }
        const role = localStorage.getItem('pace_role') || 'viewer';
        // Shared button style for comp-info-bar action buttons
        // (간격은 .comp-info-actions 의 gap 이 담당 — 버튼 자체엔 margin 없음)
        // 버튼은 아웃라인(Secondary) 한 종류 — 이 줄의 버튼은 화면 이동·보조 기능이라 채움(Primary)을 쓰지 않는다 (DESIGN_SYSTEM §5, 2026-12-17)
        const docBtnHtml = role !== 'viewer'
            ? `<button id="comp-doc-btn" type="button" class="btn btn-sm btn-outline cib-btn" onclick="openDocumentList()">&#44592;&#47197;&#51648;</button>`
            : '';
        // 대시보드 모드에서는 히어로 카드가 시간표 진입점을 대체하므로 상단 버튼 숨김
        const isDashboardMode = document.body.classList.contains('dashboard-mode');
        const ttBtnHtml = isDashboardMode ? '' : `<button id="comp-tt-btn" type="button" class="btn btn-sm btn-outline cib-btn" onclick="openTimetable()">&#49884;&#44036;&#54364;</button>`;
        // 정보(줄1) 와 액션 버튼(줄2) 을 분리 → 대회명이 길어도 버튼이 항상 한 줄에 나란히
        el.innerHTML = `<div class="comp-info-main">
                <span class="comp-info-name">${info.name || ''}</span>
                <span id="comp-switch-slot"></span>
                ${fedBadge}
                <span class="comp-info-sep" aria-hidden="true"></span>
                <span class="comp-info-dates">${info.dates || ''}</span>
                <span class="comp-info-sep" aria-hidden="true"></span>
                <span class="comp-info-venue">${info.venue || ''}</span>
            </div>
            <div class="comp-info-actions" id="comp-info-actions">${docBtnHtml}${ttBtnHtml}</div>`;
        // 대회 바꾸기 — 볼 만한 대회가 둘 이상이면 어느 페이지에서나 같은 자리(대회명 옆)에서 (규칙집 §13)
        try {
            const comps = await _relevantCompetitions();
            const slot = document.getElementById('comp-switch-slot');
            if (slot && comps.length > 1) {
                const cur = getCompetitionId(), page = _currentPageName();
                const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
                // 선택칸이 곧 대회명이다(2026-12-17) — 이름 옆에 같은 이름의 선택칸이 또 있었고, 폰에서는 선택칸이 잘려(…) 누를 수 없었다
                const nameEl = el.querySelector('.comp-info-name'); if (nameEl) nameEl.style.display = 'none';
                slot.innerHTML = `<select class="comp-switch" aria-label="대회 바꾸기" title="다른 대회 보기">
                    ${comps.map(c => `<option value="${c.id}" ${String(c.id) === String(cur) ? 'selected' : ''}>${esc(c.name)}${c.status === 'active' ? ' · LIVE' : ''}</option>`).join('')}</select>`;
                slot.querySelector('select').addEventListener('change', function () { setCompetitionId(this.value); location.href = '/' + page + '.html?comp=' + this.value; });
            }
        } catch (e) {}
    } catch (e) {}
}

// ============================================================
// Competition Notice Popup (대회별 공지 팝업)
//   - 대시보드 대회명 줄의 [공지] 버튼 + 진입 시 자동 노출("오늘 하루 보지 않음" 지원)
//   - 홈(index.html)의 공통 팝업과 분리: 여기선 competition_id 가 그 대회인 팝업만 다룸
// ============================================================
let _cnPopupQueue = [];
let _cnPopupIndex = 0;
let _cnAllPopups = [];

function _cnApplicable(p, ignoreDismiss) {
    const role = localStorage.getItem('pace_role') || 'viewer';
    const isAdmin = role === 'admin' || role === 'operation';
    const today = new Date().toISOString().slice(0, 10);
    const now = Date.now();
    if (!p.is_active) return false;
    if (p.popup_type === 'admin' && !isAdmin) return false;
    if (p.show_from && today < p.show_from) return false;
    if (p.show_until && today > p.show_until) return false;
    if (!ignoreDismiss) {
        const d = localStorage.getItem(`popup_dismiss_${p.id}`);
        if (d && (now - parseInt(d)) < 24 * 60 * 60 * 1000) return false;
    }
    return true;
}

function _cnBuildHtml(p, idx, total) {
    const hasNext = idx < total - 1;
    const counter = total > 1 ? `<span style="font-size:12px;color:var(--text-muted);margin-left:8px;">(${idx + 1}/${total})</span>` : '';
    let html = `<div style="text-align:center;margin-bottom:16px;">
        <div style="font-family:'Audiowide',sans-serif;font-size:18px;letter-spacing:2px;">${p.title || '공지'} ${counter}</div>
        ${p.subtitle ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${(p.subtitle || '').replace(/\n/g, '<br>')}</div>` : ''}
    </div>`;
    // 소개 문구: 줄바꿈(\n)을 <br>로 변환 (기존 홈 팝업 버그와 동일하게 여기서도 처리)
    if (p.intro_text) html += `<div style="font-size:13px;line-height:1.6;margin-bottom:16px;">${(p.intro_text || '').replace(/\n/g, '<br>')}</div>`;
    (p.sections || []).filter(s => s.is_active !== 0).forEach(s => {
        html += `<details style="margin-bottom:8px;border:1px solid var(--gray);border-radius:8px;overflow:hidden;">
            <summary style="padding:10px 14px;font-weight:600;font-size:13px;cursor:pointer;background:#FAF9F6;">${s.title || ''}</summary>
            <div style="padding:10px 14px;font-size:12px;line-height:1.7;">${(s.content || '').replace(/\n/g, '<br>')}</div>
            ${s.link_btn_text ? `<div style="padding:0 14px 10px;"><a href="${s.link_btn_url || '#'}" target="_blank" rel="noopener" onclick="event.stopPropagation();" style="font-size:12px;color:var(--primary);font-weight:600;text-decoration:none;">${s.link_btn_text} →</a></div>` : ''}
        </details>`;
    });
    if (p.bottom_btn_active && p.bottom_btn_text) {
        html += `<div style="margin-top:16px;padding:16px;background:#f0f9ff;border-radius:8px;text-align:center;border:1px solid #D6D3CB;">
            <div style="font-size:14px;font-weight:600;">${p.bottom_btn_text}</div>
            ${p.bottom_btn_desc ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${p.bottom_btn_desc}</div>` : ''}
            ${p.bottom_btn_link ? `<div style="margin-top:8px;"><a href="${p.bottom_btn_link}" onclick="event.stopPropagation();_cnClose();" style="display:inline-block;padding:8px 20px;background:var(--green);color:#fff;border-radius:6px;font-size:13px;font-weight:600;text-decoration:none;cursor:pointer;">이동 →</a></div>` : ''}
        </div>`;
    }
    html += `<div style="display:flex;gap:8px;justify-content:center;margin-top:16px;padding-top:12px;border-top:1px solid var(--gray);">
        <button class="btn btn-ghost" onclick="dismissCompNoticeToday(${p.id})" style="font-size:12px;">오늘 하루 보지 않음</button>
        ${hasNext
            ? `<button class="btn btn-primary" onclick="showCompNoticeNext()" style="font-size:12px;">다음 →</button>`
            : `<button class="btn btn-primary" onclick="_cnClose()" style="font-size:12px;">닫기</button>`}
    </div>`;
    return html;
}

function _cnClose() {
    const ov = document.getElementById('comp-notice-overlay');
    if (ov) ov.remove();
}

function _cnRender(p) {
    _cnClose();
    const overlay = document.createElement('div');
    overlay.id = 'comp-notice-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.5);z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;';
    overlay.onclick = (e) => { if (e.target === overlay) _cnClose(); };
    const box = document.createElement('div');
    box.style.cssText = 'background:#fff;border-radius:12px;max-width:480px;width:100%;max-height:85vh;overflow-y:auto;padding:24px;box-shadow:0 20px 60px rgba(0,0,0,0.3);';
    box.innerHTML = _cnBuildHtml(p, _cnPopupIndex, _cnPopupQueue.length);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
}

function showCompNoticeNext() {
    _cnPopupIndex++;
    if (_cnPopupIndex < _cnPopupQueue.length) _cnRender(_cnPopupQueue[_cnPopupIndex]);
    else _cnClose();
}

function dismissCompNoticeToday(id) {
    localStorage.setItem(`popup_dismiss_${id}`, Date.now().toString());
    showCompNoticeNext();
}

// 버튼 클릭 → dismiss 무시하고 이 대회의 모든(노출가능) 공지 표시
function openCompNoticePopup() {
    const list = _cnAllPopups.filter(p => _cnApplicable(p, true));
    if (!list.length) { if (typeof toast === 'function') toast('등록된 공지가 없습니다.'); return; }
    _cnPopupQueue = list; _cnPopupIndex = 0; _cnRender(list[0]);
}

function renderCompNoticeButton() {
    const bar = document.getElementById('comp-info-actions') || document.getElementById('comp-info-bar');
    if (!bar) return;
    let btn = document.getElementById('comp-notice-btn');
    if (!btn) {
        btn = document.createElement('button');
        btn.id = 'comp-notice-btn';
        btn.type = 'button'; btn.className = 'btn btn-sm btn-outline cib-btn cib-notice';   // 공지는 타탄 글자 아웃라인 — 채움·그라데이션 없이
        btn.textContent = '공지';
        btn.onclick = openCompNoticePopup;
        bar.appendChild(btn);
    }
}

// 대시보드 등에서 호출: 이 대회의 공지 로드 → 버튼 표시 + 진입 자동노출
async function initCompNoticePopup() {
    try {
        const compId = getCompetitionId();
        if (!compId) return;
        const popups = await API.getHomePopups(compId);
        if (!Array.isArray(popups)) return;
        _cnAllPopups = popups;
        // 노출 가능한 공지가 하나라도 있으면 버튼 표시
        if (popups.some(p => _cnApplicable(p, true))) renderCompNoticeButton();
        // 자동 노출 (오늘 하루 보지 않음 반영)
        const auto = popups.filter(p => _cnApplicable(p, false));
        if (auto.length) { _cnPopupQueue = auto; _cnPopupIndex = 0; _cnRender(auto[0]); }
    } catch (e) { /* noop */ }
}

// ============================================================
// Competition Selector (date-aware: active now or starting within 14 days)
// ============================================================
// 지금 볼 만한 대회 목록: 진행 중 + 14일 안에 시작하는 예정 + 보고 있는 대회 (사이드바 선택·대회 정보줄의 '대회 바꾸기' 공용)
let _relevantCompsCache = null;
async function _relevantCompetitions() {
    if (_relevantCompsCache) return _relevantCompsCache;
    const all = await API.getCompetitions();
    // 숨긴 대회를 직접 링크로 보고 있으면 목록에는 없으므로 이름 표시용으로만 보충
    const currentId = getCompetitionId();
    if (currentId && !all.some(c => String(c.id) === String(currentId))) {
        try { const cur = await API.getCompetition(currentId); if (cur && cur.id) all.push(cur); } catch (e) {}
    }
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const cutoff = new Date(today); cutoff.setDate(cutoff.getDate() + 14);
    _relevantCompsCache = all.filter(c => {
        if (String(c.id) === currentId) return true;
        if (c.status === 'active') return true;
        if (c.status === 'upcoming' && c.start_date) return new Date(c.start_date + 'T00:00:00') <= cutoff;
        return false;
    });
    return _relevantCompsCache;
}
function _currentPageName() { const m = location.pathname.match(/\/([a-z0-9_-]+)\.html$/i); return m ? m[1] : 'dashboard'; }

async function renderCompSelector(currentPage) {
    const container = document.getElementById('comp-selector');
    if (!container) return;
    // 대회 줄(comp-info-bar)에 '대회 바꾸기' 선택칸이 이미 있다 — 같은 선택칸을 왼쪽 패널에 한 번 더 두지 않는다 (틀 2, 2026-12-18: 대회는 대회 줄에서만 바꾼다)
    if (document.getElementById('comp-info-bar')) { container.style.display = 'none'; return; }
    try {
        const currentId = getCompetitionId();
        const comps = await _relevantCompetitions();
        if (comps.length <= 1) {
            container.style.display = 'none';
            return;
        }
        const opts = comps.map(c => {
            return `<option value="${c.id}" ${String(c.id) === currentId ? 'selected' : ''}>${c.name}${c.status === 'active' ? ' · LIVE' : ''}</option>`;
        }).join('');
        container.style.cssText = 'margin-bottom:8px;';
        container.innerHTML = `<select id="comp-dropdown" aria-label="대회 바꾸기" style="
            width:100%; min-height:40px; padding:0 28px 0 12px; border-radius:8px;
            border:1px solid var(--gray); font-size:13px; font-weight:700;
            background:var(--white); color:var(--text);
            cursor:pointer; appearance:auto;
            -webkit-appearance:auto;
        ">${opts}</select>`;
        const page = currentPage || 'dashboard';
        document.getElementById('comp-dropdown').addEventListener('change', function() {
            const newId = this.value;
            setCompetitionId(newId);
            location.href = '/' + page + '.html?comp=' + newId;
        });
    } catch(e) {
        container.style.display = 'none';
    }
}

function renderPageNav(currentPage) {
    const nav = document.getElementById('page-nav');
    if (!nav) return;
    const compId = getCompetitionId();
    const q = compId ? `?comp=${compId}` : '';
    const role = localStorage.getItem('pace_role') || 'viewer';

    // Inject login button + refresh button into header-inner if not already there (all pages)
    const headerInner = document.querySelector('.header-inner');
    if (headerInner && !document.getElementById('header-login-btn')) {
        // Create a button group wrapper
        const btnGroup = document.createElement('div');
        btnGroup.className = 'header-btn-group';

        // Back button (for PWA / standalone mode)
        const backBtn = document.createElement('button');
        backBtn.className = 'header-nav-btn';
        backBtn.id = 'header-back-btn';
        backBtn.title = '\ub4a4\ub85c';
        backBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';
        backBtn.onclick = function() { history.back(); };

        // Forward button (for PWA / standalone mode)
        const fwdBtn = document.createElement('button');
        fwdBtn.className = 'header-nav-btn';
        fwdBtn.id = 'header-fwd-btn';
        fwdBtn.title = '\uc55e\uc73c\ub85c';
        fwdBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';
        fwdBtn.onclick = function() { history.forward(); };

        // Refresh button
        const refreshBtn = document.createElement('button');
        refreshBtn.className = 'header-refresh-btn';
        refreshBtn.id = 'header-refresh-btn';
        refreshBtn.title = '\uc0c8\ub85c\uace0\uce68';
        refreshBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
        refreshBtn.onclick = function() {
            location.reload();
        };

        // Login button
        // ─────────────────────────────────────────────────────────────
        // [B-3 통합] 로그인 버튼 정책 (2026-05 개편)
        //   1) 미로그인:  /login.html?redirect=<현재URL> 로 이동 (모달 사용 안 함)
        //   2) JWT 로그인 상태(pr_auth_user 존재): PaceAuth.logout() 호출 후 리로드
        //   3) legacy 로그인 상태(pace_role !== 'viewer'): legacy 키/이름 삭제 후 리로드
        //   4) 두 상태가 동시에 있을 수 있으므로 둘 다 정리
        // ─────────────────────────────────────────────────────────────
        const jwtUser = (function() {
            try { return JSON.parse(localStorage.getItem('pr_auth_user') || 'null'); }
            catch(_) { return null; }
        })();
        const isLoggedIn = (role !== 'viewer') || !!jwtUser;
        const loginBtn = document.createElement('button');
        loginBtn.className = 'header-login-btn' + (isLoggedIn ? ' logged-in' : '');
        loginBtn.id = 'header-login-btn';
        loginBtn.innerHTML = `<span id="header-login-label">${isLoggedIn ? '\ub85c\uadf8\uc544\uc6c3' : '\ub85c\uadf8\uc778'}</span>`;
        loginBtn.onclick = async function() {
            const r = localStorage.getItem('pace_role') || 'viewer';
            const ju = (function() {
                try { return JSON.parse(localStorage.getItem('pr_auth_user') || 'null'); }
                catch(_) { return null; }
            })();
            if (r !== 'viewer' || ju) {
                // ── 통합 로그아웃 ──
                // (1) JWT 세션 정리
                if (ju && window.PaceAuth && typeof window.PaceAuth.logout === 'function') {
                    try { await window.PaceAuth.logout(); } catch(_) {}
                }
                // (2) legacy 키/역할 정리
                localStorage.removeItem('pace_admin_key');
                localStorage.removeItem('pace_role');
                localStorage.removeItem('pace_judge_name');
                // (3) JWT 캐시 흔적 정리 (PaceAuth.logout이 처리하지 못한 경우 대비)
                localStorage.removeItem('pr_auth_user');
                location.reload();
            } else {
                // ── 통합 로그인 진입 ──
                // 모든 페이지에서 동일하게 /login.html 로 이동.
                // redirect 파라미터에 현재 경로(쿼리 포함) 보존해서 로그인 후 복귀.
                const cur = window.location.pathname + window.location.search + window.location.hash;
                const redirect = encodeURIComponent(cur || '/');
                window.location.href = `/login.html?redirect=${redirect}`;
            }
        };

        btnGroup.appendChild(backBtn);
        btnGroup.appendChild(fwdBtn);
        btnGroup.appendChild(refreshBtn);
        // 단축키 도움말 (?) — 페이지가 registerShortcuts 로 표를 등록한 경우에만 (키보드가 있는 화면)
        if (_shortcutSections.length || currentPage === 'record' || currentPage === 'callroom') {
            const helpBtn = document.createElement('button');
            helpBtn.className = 'header-refresh-btn'; helpBtn.id = 'header-shortcut-btn'; helpBtn.title = '단축키 (?)'; helpBtn.setAttribute('aria-label', '단축키 도움말');
            helpBtn.textContent = '?'; helpBtn.style.fontWeight = '800';
            helpBtn.onclick = function () { showShortcutHelp(); };
            btnGroup.appendChild(helpBtn);
        }
        // ── i18n 언어 스위처를 헤더 버튼그룹에 끼워넣음 (PaceI18n 로드된 페이지만) ──
        try { if (window.PaceI18n) window.PaceI18n.mountSwitcher(btnGroup); } catch (e) {}
        btnGroup.appendChild(loginBtn);
        headerInner.appendChild(btnGroup);

        // ── 폰 머리글 오른쪽: 새로고침 + 메뉴 (선 아이콘, 같은 크기·같은 테두리) ──
        if (!document.getElementById('hamburger-btn')) {
            const acts = document.createElement('div'); acts.className = 'header-phone-actions';
            const refresh = document.createElement('button');
            refresh.className = 'hamburger-btn refresh-btn'; refresh.id = 'refresh-btn'; refresh.type = 'button';
            refresh.setAttribute('aria-label', '새로고침'); refresh.title = '새로고침';
            refresh.innerHTML = (window.PaceIcons ? PaceIcons.svg('refresh', { size: 20 }) : '↻');
            refresh.onclick = function () { refreshPage(refresh); };
            const hamburger = document.createElement('button');
            hamburger.className = 'hamburger-btn'; hamburger.id = 'hamburger-btn'; hamburger.type = 'button';
            hamburger.setAttribute('aria-label', '메뉴');
            hamburger.innerHTML = (window.PaceIcons ? PaceIcons.svg('menu', { size: 22 }) : '&#9776;');
            hamburger.onclick = function() { openMobileMenu(); };
            acts.appendChild(refresh); acts.appendChild(hamburger);
            headerInner.appendChild(acts);
        }
    }

    // Make header title clickable → home
    const headerTitle = document.querySelector('.header-title');
    if (headerTitle && !headerTitle.dataset.linked) {
        headerTitle.style.cursor = 'pointer';
        headerTitle.addEventListener('click', () => { window.location.href = '/'; });
        headerTitle.dataset.linked = '1';
    }

    // ── 행사(event) 모드: 화이트라벨 전용 최소 네비 ──
    //   일반 운영 메뉴(노출관리/모니터/소집실/관리)는 숨겨 전문 운영과 분리 유지.
    //   viewer = 대시보드만, 운영진(operation/admin) = 대시보드 + 기록입력.
    if (window.__EVENT_MODE) {
        const slug = encodeURIComponent(window.__EVENT_SLUG || '');
        const evPages = [{ key: 'dashboard', label: '대시보드', href: '/e/' + slug }];
        if (role === 'admin' || role === 'operation') {
            evPages.push({ key: 'record', label: '기록입력', href: '/e/' + slug + '/record' });
        }
        nav.innerHTML = evPages.map(p =>
            `<a href="${p.href}" class="nav-link ${p.key === currentPage ? 'active' : ''}" data-page-key="${p.key}">${p.label}</a>`
        ).join('');
        return;
    }

    let pages;
    if (currentPage === 'home' && role !== 'admin' && role !== 'operation') {
        // Home (viewer): only show home — no other nav links
        pages = [{ key: 'home', label: '\ud648', href: '/' }];
    } else if (role === 'admin' || role === 'operation') {
        // Admin/Operation: all pages including admin (results removed for display mode)
        pages = [
            { key: 'home', label: '\ud648', href: '/' },
            { key: 'dashboard', label: '\ub300\uc2dc\ubcf4\ub4dc', href: `/dashboard.html${q}` },
            { key: 'display-manage', label: '\ub178\ucd9c\uad00\ub9ac', href: `/display-manage.html${q}` },
            { key: 'monitor', label: '\ubaa8\ub2c8\ud130', href: `/monitor.html${q}` },
            { key: 'callroom', label: '\uc18c\uc9d1\uc2e4', href: `/callroom.html${q}` },
            { key: 'record', label: '\uae30\ub85d\uc785\ub825', href: `/record.html${q}` },
            { key: 'admin', label: '\uad00\ub9ac', href: `/admin.html${q}` },
        ];
    } else {
        // Viewer: dashboard only (results page removed)
        pages = [
            { key: 'home', label: '\ud648', href: '/' },
            { key: 'dashboard', label: '\ub300\uc2dc\ubcf4\ub4dc', href: `/dashboard.html${q}` },
        ];
    }
    nav.innerHTML = pages.map(p =>
        `<a href="${p.href}" class="nav-link ${p.key === currentPage ? 'active' : ''}" data-page-key="${p.key}" data-i18n="nav.${p.key}">${p.label}</a>`
    ).join('');

    // ── i18n: 동적 메뉴 번역 + 헤더 로그인 버튼 앞에 언어 스위처 마운트 ──
    // (index 처럼 로그인 버튼이 정적 HTML 이라 header 빌드 블록을 건너뛰는 페이지 대응)
    try {
        if (window.PaceI18n) {
            window.PaceI18n.apply();
            var _lb = document.getElementById('header-login-btn');
            if (_lb) window.PaceI18n.mountSwitcherBefore(_lb);
        }
    } catch (e) {}

    // ── Build mobile menu (once) ──
    _buildMobileMenu(pages, currentPage, role);

    // ── Conditional nav-link visibility (callroom 종료, 노출관리 mode별) ──
    _adjustNavLinkVisibility(nav);
}

// ============================================================
// Conditional nav-link visibility based on the currently selected competition
//   • callroom        : 대회 종료(status=completed 또는 end_date 경과) 시 숨김
//   • display-manage  : mode='display'(노출용) 대회일 때만 노출. operation 또는 미선택 시 숨김.
//
// 두 가지를 하나의 fetch 결과로 함께 처리해 추가 네트워크 비용 없음.
// 정책: 대회 미선택(viewer 진입 등) 시 callroom은 노출 유지(viewer 자체가 의미있을 수 있음),
//       display-manage는 안전하게 숨김(노출용 대회 컨텍스트가 없으면 의미 없음).
// ============================================================
async function _adjustNavLinkVisibility(nav) {
    const hideLink = (key) => {
        if (nav) {
            const a = nav.querySelector(`a[data-page-key="${key}"]`);
            if (a) a.style.display = 'none';
        }
        const mobileMenu = document.getElementById('mobile-menu');
        if (mobileMenu) {
            mobileMenu.querySelectorAll(`a[data-page-key="${key}"]`).forEach(l => l.style.display = 'none');
        }
    };

    const compId = getCompetitionId();
    if (!compId) {
        // 대회 미선택: display-manage는 의미 없으므로 숨김. callroom은 그대로.
        hideLink('display-manage');
        return;
    }
    try {
        const comp = await API.getCompetition(compId);
        if (!comp) {
            hideLink('display-manage');
            return;
        }
        // (1) callroom: 종료된 대회면 숨김
        const today = new Date().toISOString().slice(0, 10);
        const isEnded = comp.status === 'completed' || (comp.end_date && comp.end_date < today);
        if (isEnded) hideLink('callroom');

        // (2) display-manage: 노출용 대회에서만 노출
        if (comp.mode !== 'display') hideLink('display-manage');

        // ─────────────────────────────────────────────────────────────
        // (3) [정책 2026-05] 종료된 대회 + 운영진(operation, can_manage=0)
        //     → 홈/대시보드 외의 모든 메뉴 숨김
        //     사유: 종료 대회에서 운영진은 작업 권한 없음. 메뉴/UI 노출 자체를 차단해
        //           서버측 403 받기 전에 시각적으로도 분리.
        //     - admin (can_manage=1 또는 JWT admin) 은 그대로 노출 (수정 가능)
        // ─────────────────────────────────────────────────────────────
        const role = localStorage.getItem('pace_role') || 'viewer';
        if (isEnded && role === 'operation') {
            // 종료된 대회에서 운영진에게는 작업 메뉴 전부 숨김
            ['display-manage','monitor','callroom','record','admin'].forEach(hideLink);
        }
    } catch(e) { /* silently ignore */ }
}

// ============================================================
// guardEndedCompForOperation(currentPage)
//   - record/admin/monitor/callroom/display-manage 페이지 본문 진입 시 호출
//   - 종료 대회 + role='operation' 이면 → 안내 후 dashboard 로 리다이렉트
//   - admin (pace_role='admin') 또는 viewer 는 통과 (viewer 는 어차피 다른 가드가 처리)
//   - URL 직접 입력으로 들어와도 메뉴 숨김과 동일한 정책 강제
// ============================================================
async function guardEndedCompForOperation(currentPage) {
    try {
        const role = localStorage.getItem('pace_role') || 'viewer';
        if (role !== 'operation') return; // admin/viewer 는 별도 정책
        const compId = getCompetitionId();
        if (!compId) return;
        const comp = await API.getCompetition(compId);
        if (!comp) return;
        const today = paceNow(comp.timezone).ymd;   // 대회 시간대 기준
        const isEnded = comp.status === 'completed' || (comp.end_date && comp.end_date < today);
        if (!isEnded) return;
        // 종료된 대회 + 운영진 → 진입 차단
        const compName = comp.name || '대회';
        // 한 번만 안내
        if (!sessionStorage.getItem('_ended_alert_' + compId)) {
            sessionStorage.setItem('_ended_alert_' + compId, '1');
            alert(`종료된 대회입니다.\n\n[${compName}]\n운영진(심판) 권한으로는 종료된 대회의 작업 페이지에 접근할 수 없습니다.\n관리자만 수정 가능합니다.`);
        }
        const q = compId ? `?comp=${compId}` : '';
        window.location.replace(`/dashboard.html${q}`);
    } catch (e) { /* 가용성 우선: 가드 실패 시 통과 (서버측 가드가 backup) */ }
}
// 전역 노출 — 각 페이지 inline script 에서 호출 가능
if (typeof window !== 'undefined') { window.guardEndedCompForOperation = guardEndedCompForOperation; }

// ============================================================
// Mobile hamburger menu
// ============================================================
function _buildMobileMenu(pages, currentPage, role) {
    // Remove existing mobile menu to rebuild with updated nav links
    const existing = document.getElementById('mobile-menu');
    if (existing) existing.remove();
    const existingOverlay = document.getElementById('mobile-menu-overlay');
    if (existingOverlay) existingOverlay.remove();

    // Overlay
    const overlay = document.createElement('div');
    overlay.className = 'mobile-menu-overlay';
    overlay.id = 'mobile-menu-overlay';
    overlay.onclick = closeMobileMenu;

    // Menu panel
    const menu = document.createElement('div');
    menu.className = 'mobile-menu';
    menu.id = 'mobile-menu';

    let navLinks = pages.map(p =>
        `<a href="${p.href}" class="${p.key === currentPage ? 'mm-active' : ''}" data-page-key="${p.key}">${p.label}</a>`
    ).join('');

    // [B-3 통합] JWT 상태도 함께 고려
    const _ju = (function() {
        try { return JSON.parse(localStorage.getItem('pr_auth_user') || 'null'); }
        catch(_) { return null; }
    })();
    const _isLoggedIn = (role !== 'viewer') || !!_ju;
    const loginLabel = _isLoggedIn ? '\ub85c\uadf8\uc544\uc6c3' : '\ub85c\uadf8\uc778';
    const loginColor = _isLoggedIn ? 'color:#B4232C;' : '';

    menu.innerHTML = `
        <div class="mobile-menu-header">
            <span class="mm-brand">${(window.PACE_ORG && !window.PACE_ORG.is_default) ? (window.PACE_ORG.site_name || window.PACE_ORG.name) : '<img class="brand-symbol" src="/brand/symbol-tartan.svg" alt="PACE RISE"><span class="brand-node">Node</span>'}</span>
            ${prCloseBtn('closeMobileMenu()', { cls: 'mobile-menu-close' })}
        </div>
        <div class="mobile-menu-nav">${navLinks}</div>
        <div class="mobile-menu-footer">
            <div class="mobile-menu-divider"></div>
            <button class="mm-action" onclick="mobileMenuPush()">
                <span>${PaceIcons.svg('bell', { style: 'margin-right:6px' })}경기 알림 받기</span>
            </button>
            <button class="mm-action" style="${loginColor}" onclick="mobileMenuLogin()">
                <span>${loginLabel}</span>
            </button>
        </div>
    `;

    document.body.appendChild(overlay);
    document.body.appendChild(menu);
}

// 창(시트)이 떠 있는 동안 뒤 페이지가 스크롤되지 않게 — iOS 는 overflow:hidden 만으로는 스크롤이 새어 나가서 body 를 고정한다
//   창이 겹칠 때(명단 → 종목 창 → 이미지)를 위해 횟수를 센다 — 먼저 닫히는 창이 잠금을 풀어 버리지 않게 (2026-09-26)
let _bodyLockY = null, _bodyLockN = 0;
function lockBodyScroll() {
    _bodyLockN++;
    if (_bodyLockY != null) return;
    _bodyLockY = window.scrollY || document.documentElement.scrollTop || 0;
    document.body.style.top = `-${_bodyLockY}px`; document.body.style.position = 'fixed'; document.body.style.left = '0'; document.body.style.right = '0'; document.body.style.width = '100%'; document.body.style.overflow = 'hidden';
}
function unlockBodyScroll(force) {
    _bodyLockN = force ? 0 : Math.max(0, _bodyLockN - 1);
    if (_bodyLockN > 0 || _bodyLockY == null) return;
    const y = _bodyLockY; _bodyLockY = null;
    document.body.style.position = ''; document.body.style.top = ''; document.body.style.left = ''; document.body.style.right = ''; document.body.style.width = ''; document.body.style.overflow = '';
    window.scrollTo(0, y);
}

// remove() 로 닫는 창(시간표 등): 열 때 잠그고, DOM 에서 빠지면 자동으로 푼다
function lockBodyScrollUntilRemoved(el) {
    lockBodyScroll();
    const mo = new MutationObserver(() => { if (!el.isConnected) { mo.disconnect(); unlockBodyScroll(); } });
    mo.observe(document.body, { childList: true, subtree: false });
}
// 새로고침: 대시보드처럼 데이터 로더(loadData)가 있으면 페이지를 다시 그리지 않고 데이터만 다시 받고, 없으면 페이지 새로고침
async function refreshPage(btn) {
    if (btn) btn.classList.add('spinning');
    try {
        if (typeof window.loadData === 'function') await window.loadData();
        else { location.reload(); return; }
    } catch (e) { location.reload(); return; }
    // 글자 토스트 없이 버튼 안에서만: 돌던 아이콘이 잠깐 ✓ 로 바뀌었다가 돌아온다
    setTimeout(() => {
        if (!btn) return;
        btn.classList.remove('spinning');
        const orig = btn.innerHTML;
        btn.innerHTML = (window.PaceIcons ? PaceIcons.svg('check', { size: 20 }) : '✓'); btn.classList.add('done');
        setTimeout(() => { btn.innerHTML = orig; btn.classList.remove('done'); }, 800);
    }, 500);
}
// 닫기(X) 버튼 HTML — 모든 창이 같은 모양을 쓴다 (styles.css .pr-close)
function prCloseBtn(onclick, extra) { return `<button type="button" class="pr-close${extra && extra.dark ? ' pr-close-dark' : ''}${extra && extra.cls ? ' ' + extra.cls : ''}" aria-label="닫기" onclick="${onclick}"${extra && extra.style ? ` style="${extra.style}"` : ''}><svg class="ui-icon" viewBox="0 0 48 48" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" aria-hidden="true"><path d="M12 12l24 24M36 12L12 36"/></svg></button>`; }
window.prCloseBtn = prCloseBtn;
function openMobileMenu() {
    const overlay = document.getElementById('mobile-menu-overlay');
    const menu = document.getElementById('mobile-menu');
    if (overlay) overlay.classList.add('open');
    if (menu) { menu.classList.add('open'); }
    document.body.style.overflow = 'hidden';
}

function closeMobileMenu() {
    const overlay = document.getElementById('mobile-menu-overlay');
    const menu = document.getElementById('mobile-menu');
    if (menu) menu.classList.remove('open');
    if (overlay) { overlay.classList.remove('open'); setTimeout(() => { overlay.style.display = ''; }, 250); }
    document.body.style.overflow = '';
}

function mobileMenuPush() {
    closeMobileMenu();
    if (window.PaceRisePush && window.PaceRisePush.enable) {
        window.PaceRisePush.enable();
    } else {
        // 푸시 모듈이 없는 페이지 → 대시보드(홈)로 이동해서 알림 받기
        location.href = '/dashboard.html';
    }
}

async function mobileMenuLogin() {
    closeMobileMenu();
    const r = localStorage.getItem('pace_role') || 'viewer';
    const ju = (function() {
        try { return JSON.parse(localStorage.getItem('pr_auth_user') || 'null'); }
        catch(_) { return null; }
    })();
    if (r !== 'viewer' || ju) {
        // ── 통합 로그아웃 (header 정책과 동일) ──
        if (ju && window.PaceAuth && typeof window.PaceAuth.logout === 'function') {
            try { await window.PaceAuth.logout(); } catch(_) {}
        }
        localStorage.removeItem('pace_admin_key');
        localStorage.removeItem('pace_role');
        localStorage.removeItem('pace_judge_name');
        localStorage.removeItem('pr_auth_user');
        location.reload();
    } else {
        // ── 통합 로그인 진입 (모달 X, /login.html 단일 진입점) ──
        const cur = window.location.pathname + window.location.search + window.location.hash;
        const redirect = encodeURIComponent(cur || '/');
        window.location.href = `/login.html?redirect=${redirect}`;
    }
}

// ============================================================
// Unsaved changes guard
// ============================================================
let _unsavedChanges = false;
function markUnsaved() { _unsavedChanges = true; }
function clearUnsaved() { _unsavedChanges = false; }
function hasUnsaved() { return _unsavedChanges; }
window.addEventListener('beforeunload', e => { if (_unsavedChanges) { e.preventDefault(); e.returnValue = ''; } });

function checkUnsavedBeforeAction(cb) {
    if (!_unsavedChanges) { cb(); return; }
    if (confirm('저장되지 않은 변경사항이 있습니다. 이동하시겠습니까?')) { clearUnsaved(); cb(); }
}

function getConfirmModalHTML() {
    return `<div id="confirm-overlay" class="modal-overlay" style="display:none;">
        <div class="modal modal-sm">
            <div class="modal-header"><div class="modal-title">저장되지 않은 변경사항</div></div>
            <div class="modal-form"><p style="padding:8px 0;">현재 입력 중인 기록이 저장되지 않았습니다.<br>이동하시겠습니까?</p></div>
            <div class="modal-footer">
                <button id="confirm-stay-btn" class="btn btn-ghost">취소</button>
                <button id="confirm-leave-btn" class="btn btn-danger">이동</button>
            </div>
        </div>
    </div>`;
}

// Check competition context — try auto-detect, else redirect to home
async function requireCompetition() {
    let compId = getCompetitionId();
    if (!compId) {
        // Try to auto-detect: use cached competitions list
        try {
            const comps = await API.getCompetitions();
            if (comps && comps.length > 0) {
                // Prefer active, then upcoming, then first
                const active = comps.find(c => c.status === 'active');
                const upcoming = comps.find(c => c.status === 'upcoming');
                const pick = active || upcoming || comps[0];
                setCompetitionId(pick.id);
                sseSubscribeCompetition(pick.id);
                return true;
            }
        } catch(e) {}
        window.location.href = '/';
        return false;
    }
    sseSubscribeCompetition(compId);     // 대회 화면(대시보드·결과·소집·기록 입력)은 자기 대회의 실시간 신호만 받는다
    return true;
}

// ============================================================
// YouTube Video Modal Player
// ============================================================
function extractYouTubeId(url) {
    if (!url) return null;
    let m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|shorts\/|live\/))([a-zA-Z0-9_-]{11})/);
    return m ? m[1] : null;
}
function extractYouTubeStart(url) {
    if (!url) return 0;
    // t=1h2m30s or t=2m30s or t=45s format first
    let m = url.match(/[?&]t=(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)/);
    if (m) return (parseInt(m[1]||0)*3600) + (parseInt(m[2]||0)*60) + parseInt(m[3]||0);
    // ?t=120 or &t=120 or ?start=120 (pure seconds)
    m = url.match(/[?&](?:t|start)=(\d+)/);
    if (m) return parseInt(m[1]);
    return 0;
}
function openVideoModal(url, title) {
    if (!url) return;
    const ytId = extractYouTubeId(url);
    let existing = document.getElementById('video-modal-overlay');
    if (existing) existing.remove();
    const overlay = document.createElement('div');
    overlay.id = 'video-modal-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.75);z-index:100000;display:flex;align-items:center;justify-content:center;animation:fadeIn 0.2s ease;';
    overlay.onclick = (e) => { if (e.target === overlay) { overlay.remove(); } };
    const modal = document.createElement('div');
    modal.style.cssText = 'background:#000;border-radius:12px;overflow:hidden;width:90%;max-width:800px;position:relative;box-shadow:0 20px 60px rgba(0,0,0,0.5);';
    if (title) {
        const hdr = document.createElement('div');
        hdr.style.cssText = 'padding:10px 16px;background:#111;color:#fff;font-size:13px;font-weight:600;display:flex;justify-content:space-between;align-items:center;';
        hdr.innerHTML = `<span>${title}</span>${prCloseBtn("this.closest('#video-modal-overlay').remove()")}`;
        modal.appendChild(hdr);
    }
    const body = document.createElement('div');
    body.style.cssText = 'position:relative;padding-bottom:56.25%;height:0;';
    if (ytId) {
        const startSec = extractYouTubeStart(url);
        const startParam = startSec > 0 ? `&start=${startSec}` : '';
        const origin = encodeURIComponent(window.location.origin);
        body.innerHTML = `<iframe src="https://www.youtube.com/embed/${ytId}?autoplay=1&rel=0&enablejsapi=1&origin=${origin}${startParam}" style="position:absolute;top:0;left:0;width:100%;height:100%;border:none;" allow="autoplay;encrypted-media;fullscreen" allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe>`;
    } else {
        // Direct video URL fallback
        body.innerHTML = `<video src="${url}" controls autoplay style="position:absolute;top:0;left:0;width:100%;height:100%;" />`;
    }
    modal.appendChild(body);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    // ESC key close
    const escHandler = (e) => { if (e.key === 'Escape') { overlay.remove(); document.removeEventListener('keydown', escHandler); } };
    document.addEventListener('keydown', escHandler);
}

// ============================================================
// Branding Footer (injected dynamically)
// ============================================================
(function injectBrandingFooter() {
    if (document.getElementById('pacerise-footer')) return;
    // Dashboard has its own fixed footer — skip injection
    if (document.body.classList.contains('dashboard-mode')) return;
    const footer = document.createElement('footer');
    footer.id = 'pacerise-footer';
    footer.innerHTML = `
        <div class="pr-footer-inner">
            <div class="pr-footer-brand">Competition Operating System</div>
            <div class="pr-footer-powered">Powered by <img class="brand-wordmark pr-footer-logo" src="/brand/wordmark.svg" alt="PACE RISE" style="height:14px;width:auto;vertical-align:-2px;margin-left:2px;"></div>
            <div class="pr-footer-links">
                <a href="https://pace-rise.com" target="_blank" rel="noopener">pace-rise.com</a>
                <span class="pr-footer-sep">|</span>
                <a href="https://instagram.com/pace.rise" target="_blank" rel="noopener">@pace.rise</a>
                <span class="pr-footer-sep">|</span>
                <a href="mailto:info@pace-rise.com">info@pace-rise.com</a>
            </div>
            <div class="pr-footer-privacy">
                <details>
                    <summary>개인정보 처리 안내</summary>
                    <div class="pr-privacy-content">
                        <p><strong>1. 수집 주체</strong><br>PACE RISE (시스템 운영) 및 각 대회 주최·주관 단체</p>
                        <p><strong>2. 수집 항목</strong><br>선수 정보: 이름, 소속(팀), 배번, 성별, 바코드<br>대회 정보: 대회명, 일정, 장소, 종목, 경기 기록, 영상<br>운영 정보: 관리자 계정(이름, 접속키), 접속 로그, 운영 로그</p>
                        <p><strong>3. 수집 및 이용 목적</strong><br>대회 운영 및 실시간 경기 기록 관리<br>경기 결과 공개 및 기록 조회 서비스 제공<br>페이싱 라이트(Wave Light) 등 경기 보조 기능 제공<br>대회 통계 분석 및 시스템 개선</p>
                        <p><strong>4. 보관 기간</strong><br>수집된 정보는 <strong>영구 보관</strong>됩니다.<br>대회 기록의 역사적 가치 및 통계 활용을 위해 별도 삭제하지 않습니다.<br>삭제를 원하시는 경우 아래 연락처로 요청해 주세요.</p>
                        <p><strong>5. 제3자 제공</strong><br>대회 주최·주관 단체 및 소속 연맹에 대회 운영 목적으로 제공됩니다.<br>경기 결과는 누구나 열람 가능한 형태로 공개될 수 있습니다.</p>
                        <p><strong>6. 정보주체의 권리</strong><br>본인 정보의 열람, 정정, 삭제를 요청할 수 있습니다.<br>대회 주최측 또는 PACE RISE에 연락하여 요청해 주세요.</p>
                        <p><strong>7. 문의</strong><br>PACE RISE: info@pace-rise.com<br>각 대회별 주최·주관 단체 연락처는 해당 대회 정보를 참고해 주세요.</p>
                    </div>
                </details>
            </div>
        </div>
    `;
    footer.style.cssText = 'text-align:center;padding:24px 16px 18px;margin-top:40px;border-top:1px solid #E4E1DA;background:#FAF9F6;';
    const style = document.createElement('style');
    style.textContent = `
        @import url('https://fonts.googleapis.com/css2?family=Audiowide&display=swap');
        #pacerise-footer .pr-footer-inner { max-width:600px; margin:0 auto; }
        #pacerise-footer .pr-footer-brand { font-family:'Audiowide','Noto Sans KR',sans-serif; font-size:12px; color:#6B6862; letter-spacing:1.5px; text-transform:uppercase; margin-bottom:4px; }
        #pacerise-footer .pr-footer-powered { font-size:12px; color:#6B6862; margin-bottom:8px; }
        #pacerise-footer .pr-footer-logo { font-family:'Audiowide','Noto Sans KR',sans-serif; font-size:12px; color:#5F5C56; letter-spacing:2px; }
        #pacerise-footer .pr-footer-links { font-size:12px; color:#6B6862; }
        #pacerise-footer .pr-footer-links a { color:#5F5C56; text-decoration:none; transition:color 0.15s; }
        #pacerise-footer .pr-footer-links a:hover { color:#B8432A; }
        #pacerise-footer .pr-footer-sep { margin:0 8px; color:#B8B4AB; }
        #pacerise-footer .pr-footer-privacy { margin-top:12px; border-top:1px solid #E4E1DA; padding-top:10px; }
        #pacerise-footer .pr-footer-privacy summary { font-size:12px; color:#6B6862; cursor:pointer; }
        #pacerise-footer .pr-footer-privacy summary:hover { color:#5F5C56; }
        #pacerise-footer .pr-privacy-content { text-align:left; font-size:12px; color:#5F5C56; line-height:1.6; margin-top:8px; }
        #pacerise-footer .pr-privacy-content p { margin-bottom:6px; }
        #pacerise-footer .pr-privacy-content strong { color:#4A4743; }
    `;
    document.head.appendChild(style);
    document.body.appendChild(footer);
})();

// ============================================================
// Toast Notification
// ============================================================
// 작은 방향 아이콘 · 상태 점 — 글자 기호(▼ ▶ ← → ● ○) 대신 쓴다 (DESIGN_SYSTEM §2: 아이콘은 선 아이콘 한 세트, 트리 기호·기호만 있는 버튼 금지)
function uiChevron(dir, size) {
    const d = { down: 'M12 18l12 12 12-12', up: 'M12 30l12-12 12 12', left: 'M30 12L18 24l12 12', right: 'M18 12l12 12-12 12' }[dir] || 'M18 12l12 12-12 12';
    const s = size || 14;
    return `<svg class="ui-icon" width="${s}" height="${s}" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
}
function uiIcon(name, size) { return (typeof PaceIcons !== 'undefined' && PaceIcons.svg) ? PaceIcons.svg(name, { size: size || 14 }) : ''; }
function uiDot(color) { return color ? `<span class="st-dot" style="background:${color};"></span>` : '<span class="st-dot st-dot-off"></span>'; }

function showToast(message, type = 'success', duration = 2000) {
    let container = document.getElementById('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        container.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    const bg = type === 'success' ? 'var(--green)' : type === 'error' ? '#B4232C' : '#C24A2E';
    toast.style.cssText = `background:${bg};color:#fff;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.15);opacity:0;transform:translateY(10px);transition:all 0.25s ease;pointer-events:auto;`;
    // 코드에서 박아 넣는 아이콘(<svg …>) 으로 시작하는 메시지만 HTML 로 렌더 — 그 외(서버 에러 문자열 등)는 텍스트
    if (/^\s*<svg\b/i.test(String(message))) {
        toast.innerHTML = message;
        toast.style.display = 'flex'; toast.style.alignItems = 'center'; toast.style.gap = '6px';
    } else {
        toast.textContent = message;
    }
    container.appendChild(toast);
    requestAnimationFrame(() => { toast.style.opacity = '1'; toast.style.transform = 'translateY(0)'; });
    setTimeout(() => {
        toast.style.opacity = '0'; toast.style.transform = 'translateY(10px)';
        setTimeout(() => toast.remove(), 300);
    }, duration);
}

// 단축키 도움말 (2026-09 Phase 6, 규칙집 §11): 페이지가 registerShortcuts('제목', [['Enter','저장'], …]) 로 표를 등록하면
//   입력칸 밖에서 ? 를 누를 때 표가 뜬다(Esc 로 닫힘). 공통 키: ? 도움말 · Esc 창 닫기/취소
const _shortcutSections = [];
function registerShortcuts(title, rows) { _shortcutSections.push({ title, rows: rows || [] }); }
function showShortcutHelp() {
    if (document.getElementById('shortcut-help')) return;
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const kbd = k => k.split('/').map(x => `<kbd style="display:inline-block;min-width:22px;padding:2px 6px;border:1px solid #c9c4b8;border-bottom-width:2px;border-radius:5px;background:#faf8f3;font-family:ui-monospace,monospace;font-size:12px;color:#4A4743;text-align:center;">${esc(x.trim())}</kbd>`).join('<span style="color:#6B6862;margin:0 3px;">/</span>');
    const sections = [{ title: '공통', rows: [['?', '이 도움말'], ['Esc', '창 닫기 · 입력 취소']] }, ..._shortcutSections];
    const wrap = document.createElement('div');
    wrap.id = 'shortcut-help';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(20,18,15,.45);display:flex;align-items:center;justify-content:center;padding:16px;';
    wrap.innerHTML = `<div role="dialog" aria-modal="true" aria-label="단축키" style="background:#fff;color:#0E0E10;border-radius:12px;max-width:560px;width:100%;max-height:85vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.3);padding:18px 20px;">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;"><h3 style="margin:0;font-size:16px;">단축키</h3><span style="font-size:12px;color:#6B6862;">입력칸 밖에서 <kbd>?</kbd></span><button type="button" class="btn btn-sm btn-ghost" style="margin-left:auto;" onclick="document.getElementById('shortcut-help').remove()">닫기</button></div>
        ${sections.map(sec => `<div style="margin:10px 0 4px;font-size:12px;font-weight:800;color:#B8432A;letter-spacing:.04em;">${esc(sec.title)}</div>
            <table style="width:100%;border-collapse:collapse;font-size:13px;">${sec.rows.map(([k, d]) => `<tr><td style="padding:5px 8px 5px 0;white-space:nowrap;width:1%;">${kbd(k)}</td><td style="padding:5px 0;color:#4A4743;">${esc(d)}</td></tr>`).join('')}</table>`).join('')}
    </div>`;
    wrap.addEventListener('click', e => { if (e.target === wrap) wrap.remove(); });
    document.body.appendChild(wrap);
}
document.addEventListener('keydown', e => {
    const t = e.target;
    const inField = t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
    if (e.key === '?' && !inField && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); showShortcutHelp(); }
    else if (e.key === 'Escape') { const h = document.getElementById('shortcut-help'); if (h) { h.remove(); e.stopPropagation(); } }
}, true);

// 세 상태 화면 (2026-09 Phase 6, 규칙집 §10): 비어 있음 / 불러오는 중 / 실패 — 문구 + 다음 행동 버튼을 같은 모양으로.
//   uiStateHtml('empty'|'loading'|'error', { title, hint, action: { label, onclick } }) → HTML
//   uiState(el, kind, opts) → el.innerHTML 에 넣는다
function uiStateHtml(kind, opts = {}) {
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const defaults = { empty: { title: '아직 없습니다' }, loading: { title: '불러오는 중…' }, error: { title: '불러오지 못했습니다', hint: '네트워크나 서버 상태를 확인하고 다시 시도하세요.', action: { label: '다시 시도', onclick: 'location.reload()' } } };
    const o = { ...(defaults[kind] || {}), ...opts };
    const action = o.action ? `<div class="ui-state-action"><button type="button" class="btn btn-sm ${kind === 'error' ? 'btn-primary' : 'btn-outline'}" onclick="${esc(o.action.onclick || '')}">${esc(o.action.label)}</button></div>` : '';
    return `<div class="ui-state is-${kind}" role="${kind === 'error' ? 'alert' : 'status'}">${kind === 'loading' ? '<div class="ui-state-spinner" aria-hidden="true"></div>' : ''}<div class="ui-state-title">${esc(o.title)}</div>${o.hint ? `<div class="ui-state-hint">${esc(o.hint)}</div>` : ''}${action}</div>`;
}
function uiState(el, kind, opts) { if (typeof el === 'string') el = document.getElementById(el); if (el) el.innerHTML = uiStateHtml(kind, opts); }

// 되돌리기 토스트 (2026-09 Phase 6): 삭제·초기화 응답의 undo_id 로 10초 동안 '되돌리기' 버튼을 보여준다.
//   서버(lib/undo.js)가 지운 행을 24시간 보관하므로, 토스트가 사라진 뒤에도 관리자 → 대회 설정 → 최근 되돌리기에서 할 수 있다.
//   onRestored(result) 는 되살린 뒤 화면을 다시 읽는 콜백.
function showUndoToast(message, undoId, onRestored, duration = 10000) {
    if (!undoId) { showToast(message, 'success'); return; }
    let container = document.getElementById('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        container.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        document.body.appendChild(container);
    }
    const t = document.createElement('div');
    t.style.cssText = 'background:#0E0E10;color:#fff;padding:10px 12px 10px 16px;border-radius:8px;font-size:13px;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.25);display:flex;align-items:center;gap:12px;pointer-events:auto;opacity:0;transform:translateY(10px);transition:all .25s ease;';
    const msg = document.createElement('span'); msg.textContent = message;
    const btn = document.createElement('button');
    btn.type = 'button'; btn.textContent = '되돌리기';
    btn.style.cssText = 'background:#C24A2E;color:#fff;border:0;border-radius:6px;padding:6px 12px;font-weight:800;font-size:12px;cursor:pointer;min-height:32px;';
    t.appendChild(msg); t.appendChild(btn); container.appendChild(t);
    requestAnimationFrame(() => { t.style.opacity = '1'; t.style.transform = 'translateY(0)'; });
    const close = () => { t.style.opacity = '0'; t.style.transform = 'translateY(10px)'; setTimeout(() => t.remove(), 300); };
    const timer = setTimeout(close, duration);
    btn.onclick = async () => {
        clearTimeout(timer); btn.disabled = true; btn.textContent = '되돌리는 중…';
        try {
            const r = await api('POST', `/api/undo/${undoId}/restore`, {});
            close(); showToast('되돌렸습니다', 'success');
            if (typeof onRestored === 'function') { try { await onRestored(r); } catch (e) {} }
        } catch (e) { btn.disabled = false; btn.textContent = '되돌리기'; showToast('되돌리기 실패: ' + (e.error || e.message || e), 'error', 4000); }
    };
}

// ============================================================
// BACK BUTTON & SWIPE MODAL CLOSE
// Android hardware back / iPhone swipe-back should close modal, not exit app
// ============================================================
(function() {
    let _modalStack = [];
    // 🐛 BUGFIX (2026-06): popstate 와 popModalState 가 서로를 트리거하면서
    // history.back() 이 한 번 더 호출되어 페이지 자체를 떠나거나
    // iframe navigation 과 충돌해 about:blank 새 창이 뜨는 문제 발생.
    // → "프로그램에 의해 호출된 history.back()" 인지 "사용자의 뒤로가기" 인지 구분 필요.
    let _suppressNextPopstate = false;

    // Push a modal state: call this when opening any overlay/modal
    window.pushModalState = function(closeCallback) {
        _modalStack.push(closeCallback);
        try { history.pushState({ modal: true, depth: _modalStack.length }, ''); } catch(e) {}
    };
    // Pop a modal state: call this when closing a modal normally (X 버튼 등)
    window.popModalState = function() {
        if (_modalStack.length > 0) {
            _modalStack.pop();
            // 우리가 history.back() 을 호출하면 popstate 가 자동 발생.
            // 그 popstate 는 "닫기 콜백을 다시 호출하지 말아야" 한다 (이미 닫는 중).
            _suppressNextPopstate = true;
            try { history.back(); } catch(e) { _suppressNextPopstate = false; }
        }
    };

    window.addEventListener('popstate', function(e) {
        // 우리가 직접 history.back() 호출해서 발생한 popstate 는 무시
        // (modal 은 이미 닫혀 있음, 또 닫으면 한 단계 더 뒤로 가서 페이지 이탈)
        if (_suppressNextPopstate) {
            _suppressNextPopstate = false;
            return;
        }
        // 사용자가 직접 뒤로가기 (Android 하드웨어 / iOS 스와이프) — modal 닫기
        if (_modalStack.length > 0) {
            const closeFn = _modalStack.pop();
            if (closeFn) {
                // closeFn 안에서 또 popModalState 가 호출될 수 있으므로 가드
                _suppressNextPopstate = true;  // 이번 pop 으로 인한 추가 history.back 차단
                try { closeFn(); } catch(err) { console.error('[modal] close error:', err); }
                _suppressNextPopstate = false;
            }
        }
    });
})();

// ============================================================
// PWA Service Worker Registration + Offline Sync
// ============================================================
// (2026-09) 여기 있던 '_EXPECTED_SW_VERSION 과 다른 캐시 삭제' 블록은 상수가 v131 에 멈춰 있어, 페이지를 열 때마다
//   현재 캐시(sw.js 의 CACHE_NAME)를 지우고 있었다 → 오프라인에서 새로고침하면 화면이 뜨지 않는다. 오래된 캐시 정리는 sw.js 의 activate 가 한다.
// 첫 설치 때 이 화면이 이미 받은 파일을 서비스워커 캐시에 넣어 달라고 알린다 — 새로고침 없이도 오프라인에서 이 화면이 다시 뜨게
function _swCacheCurrentPage(sw) {
    try {
        const origin = location.origin;
        const urls = performance.getEntriesByType('resource').map(e => e.name)
            .filter(u => u.indexOf(origin + '/') === 0 && u.indexOf('/api/') < 0).map(u => u.slice(origin.length));
        urls.push(location.pathname);
        sw.postMessage({ type: 'CACHE_URLS', urls: Array.from(new Set(urls)).slice(0, 80) });
    } catch (e) {}
}
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        // 이 화면이 열릴 때 이미 서비스워커가 있었는가 — 없었다면 '첫 설치', 있었다면 '새 버전으로 교체'
        const hadController = !!navigator.serviceWorker.controller;
        navigator.serviceWorker.register('/sw.js').then(reg => {
            // Force SW update check
            reg.update().catch(() => {});
            // When a new SW is found, force it to activate immediately
            reg.addEventListener('updatefound', () => {
                const newSW = reg.installing;
                if (newSW) {
                    newSW.addEventListener('statechange', () => {
                        if (newSW.state === 'activated') {
                            // 첫 설치: 새로고침하지 않는다 (2026-12-16). 방금 네트워크에서 받은 화면이 최신이라 다시 읽을 이유가 없는데,
                            //   예전엔 첫 방문마다 1~3초 뒤 화면이 통째로 다시 열려(보던 화면이 깜빡이고 누르던 것이 사라짐) 모든 파일을 두 번 받았다.
                            if (!hadController) { _swCacheCurrentPage(newSW); return; }
                            console.log('[SW] New version activated, reloading for fresh content');
                            // 시작 스플래시(홈·대시보드, /brand/splash.js)가 도는 중이면 끝난 뒤에 새로고침 — 첫 방문엔 설치 직후 활성화돼 1초쯤에 새로고침되므로
                            const go = () => window.location.reload();
                            if (document.getElementById('pr-splash')) { const t = setInterval(() => { if (!document.getElementById('pr-splash')) { clearInterval(t); go(); } }, 100); setTimeout(() => { clearInterval(t); go(); }, 4500); }
                            else go();
                        }
                    });
                }
            });
            // Listen for offline queue messages from SW
            navigator.serviceWorker.addEventListener('message', (event) => {
                if (event.data.type === 'OFFLINE_QUEUED') {
                    showToast('연결이 끊겨 기기에 임시 저장했습니다 — 연결되면 자동 전송됩니다', 'warning', 3500);
                    _checkPendingQueue();
                    _updateOfflineBadge();
                }
                if (event.data.type === 'SYNC_COMPLETE') {
                    const { synced, failed, conflicts } = event.data;
                    if (synced > 0) showToast(`동기화 완료: ${synced}건`, 'success', 3000);
                    if (failed > 0 && !(event.data.dropped || []).length) showToast(`${failed}건은 아직 전송되지 않았습니다 — 자동으로 다시 시도합니다`, 'warning', 4000);
                    _checkPendingQueue();
                    // ─── 운영진 기록과 충돌해서 거부된 항목 알림 ───
                    if (Array.isArray(conflicts) && conflicts.length > 0) {
                        _showConflictModal(conflicts);
                    }
                    // ─── 서버가 거부해 반영되지 않은 오프라인 입력 (종료된 대회, 소집 미완료 등) — 조용히 사라지지 않게 목록으로 보여준다
                    if (Array.isArray(event.data.dropped) && event.data.dropped.length > 0) {
                        _showDroppedModal(event.data.dropped);
                    }
                    _updateOfflineBadge();
                    // 페이지에 있는 record/results 데이터 갱신 트리거 (있을 때만)
                    if (synced > 0 && typeof window.onSyncComplete === 'function') {
                        try { window.onSyncComplete({ synced, failed, conflicts }); } catch(e) {}
                    }
                }
            });
        }).catch(() => {});
    });
}

// ---- Offline awareness ----
let _isOffline = !navigator.onLine;
window.addEventListener('online', () => {
    _isOffline = false;
    _updateOfflineBadge();
    showToast('연결되었습니다', 'success', 2000);
    // Trigger manual sync via SW
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        const mc = new MessageChannel();
        navigator.serviceWorker.controller.postMessage({ type: 'TRIGGER_SYNC' }, [mc.port2]);
    }
    // Also try Background Sync API
    if ('serviceWorker' in navigator && 'SyncManager' in window) {
        navigator.serviceWorker.ready.then(reg => reg.sync.register('pacerise-sync'));
    }
});
window.addEventListener('offline', () => {
    _isOffline = true;
    _updateOfflineBadge();
    showToast('연결이 끊겼습니다 — 기록 입력은 기기에 임시 저장됩니다', 'warning', 3500);
});

function _updateOfflineBadge() {
    let badge = document.getElementById('offline-badge');
    if (_isOffline) {
        if (!badge) {
            badge = document.createElement('div');
            badge.id = 'offline-badge';
            badge.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99998;background:#f59e0b;color:#fff;text-align:center;font-size:12px;font-weight:700;padding:3px 0;letter-spacing:0.5px;';
            badge.textContent = 'OFFLINE MODE';
            document.body.appendChild(badge);
        }
    } else {
        if (badge) badge.remove();
    }
}

// ---- Pending sync count helper ----
async function getOfflineQueueCount() {
    if (!navigator.serviceWorker || !navigator.serviceWorker.controller) return 0;
    return new Promise((resolve) => {
        const mc = new MessageChannel();
        mc.port1.onmessage = (e) => resolve(e.data.pending || 0);
        navigator.serviceWorker.controller.postMessage({ type: 'GET_QUEUE_STATUS' }, [mc.port2]);
        setTimeout(() => resolve(0), 2000);
    });
}

// ============================================================
// DOCUMENT GENERATION HELPERS
// ============================================================
function openStartList(eventId) {
    window.open(`/api/documents/start-list/${eventId}`, '_blank');
}
function openResultSheet(eventId) {
    window.open(`/api/documents/result-sheet/${eventId}`, '_blank');
}
function openADCards(compId) {
    window.open(`/api/documents/ad-card/${compId || getCompetitionId()}`, '_blank');
}
// ============================================================
// TIMETABLE VIEWER (시간표)
// ============================================================
async function openTimetable(compId) {
    compId = compId || getCompetitionId();
    if (!compId) { showToast('대회를 먼저 선택하세요', 'error'); return; }
    try {
        const data = await API.getTimetable(compId);
        const dayKeys = Object.keys(data.days || {}).map(Number).sort((a, b) => a - b);
        if (dayKeys.length === 0) { showToast('등록된 시간표가 없습니다', 'error'); return; }

        let overlay = document.getElementById('timetable-overlay');
        if (overlay) overlay.remove();
        overlay = document.createElement('div');
        overlay.id = 'timetable-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:100000;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(2px);';
        overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
        lockBodyScrollUntilRemoved(overlay);   // 시간표가 떠 있는 동안 뒤 화면 스크롤 잠금 (X·배경 탭·날짜 이동 어디서 remove 되든 풀린다)

        const modal = document.createElement('div');
        // 높이를 고정(88vh)해서 경기 수가 적든 많든 머리글·닫기·날짜 이동이 늘 같은 자리에 있게 한다 (내용은 안에서 스크롤)
        modal.style.cssText = 'background:#fff;border-radius:16px;max-width:720px;width:94%;height:88vh;max-height:88vh;display:flex;flex-direction:column;box-shadow:0 24px 80px rgba(0,0,0,0.3);overflow:hidden;';

        // Count total items
        let totalItems = 0;
        dayKeys.forEach(d => {
            const dd = data.days[d];
            totalItems += (dd.track || []).length + (dd.field || []).length;
        });

        // Header (matching document list modal style)
        const headerHtml = `<div style="background:linear-gradient(135deg,#F1EFEA,#D6D3CB);padding:18px 22px;border-bottom:1px solid #D6D3CB;flex-shrink:0;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
                <div>
                    <h3 style="font-size:18px;font-weight:800;margin:0;color:#4a4a4a;">경기 시간표</h3>
                    <p style="font-size:12px;color:#8a8a8a;margin:3px 0 0;font-weight:500;">Competition Timetable · 총 ${totalItems}개 경기</p>
                </div>
                ${prCloseBtn("document.getElementById('timetable-overlay').remove()")}
            </div>
            <div id="tt-day-tabs" style="display:flex;gap:2px;margin-top:10px;align-items:center;justify-content:center;position:relative;"></div>
        </div>`;

        const contentHtml = `<div id="tt-content" style="overflow-y:auto;overscroll-behavior:contain;padding:16px 22px 22px;flex:1;"></div>`;
        // 시간표 행 반응형 레이아웃 — 데스크톱 1줄 정렬 / 모바일(≤600px) 2줄 스택(종목명 잘림 방지)
        const styleHtml = `<style>
            .tt-row{display:grid;align-items:center;gap:4px 8px;padding:9px 12px;
                grid-template-columns:44px 170px minmax(0,1fr) auto;
                grid-template-areas:"time front name tail";}
            .tt-time{grid-area:time;font-weight:700;color:#4A4743;font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap;}
            .tt-front{grid-area:front;display:flex;flex-wrap:wrap;gap:3px;align-items:center;overflow:hidden;}
            .tt-name{grid-area:name;font-weight:600;font-size:13px;color:#0E0E10;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
            .tt-tail{grid-area:tail;display:flex;gap:3px;align-items:center;justify-self:end;flex-shrink:0;}
            @media (max-width:600px){
                .tt-row{grid-template-columns:44px minmax(0,1fr) auto;row-gap:5px;
                    grid-template-areas:"time name tail" "gut front front";}
                .tt-name{font-size:14px;}
            }
        </style>`;
        modal.innerHTML = styleHtml + headerHtml + contentHtml;
        overlay.appendChild(modal);
        document.body.appendChild(overlay);

        // Day tabs
        const tabContainer = document.getElementById('tt-day-tabs');

        // 일차의 마지막 경기 시작시각(분) 계산 헬퍼
        function _ttModalLastEventMin(dayNum) {
            const dd = data.days[dayNum];
            if (!dd) return -1;
            let last = -1;
            ['track','field'].forEach(sec => {
                (dd[sec] || []).forEach(it => {
                    if (!it.time) return;
                    const m = String(it.time).match(/^(\d{1,2}):(\d{2})/);
                    if (!m) return;
                    const mins = parseInt(m[1],10)*60 + parseInt(m[2],10);
                    if (mins > last) last = mins;
                });
            });
            return last;
        }

        // Auto-detect current day with 30-minute transition rule
        // 규칙: 오늘이 N일차이고 (마지막 경기 시작 + 30분) 지나면 N+1일차 기본 활성.
        //       대회 마지막 N일차 + 30분 지나면 1일차로 폴백(대회 종료 후 기본 표시).
        const _TT_NEXT_DAY_OFFSET_MIN = 30;
        let activeDay = dayKeys[0]; // fallback: first day
        let _allEnded = false; // 대회 전부 종료 여부 (정보용)
        if (data.start_date) {
            const now = paceNow(); // 대회 시간대 기준
            const diffDays = paceDayDiff(now.ymd, String(data.start_date).slice(0, 10)) + 1;
            const nowMin = now.minutes;

            if (diffDays < dayKeys[0]) {
                // 대회 시작 전
                activeDay = dayKeys[0];
            } else if (dayKeys.includes(diffDays)) {
                // 오늘이 대회 일차 범위 안
                const lastMin = _ttModalLastEventMin(diffDays);
                if (lastMin >= 0 && nowMin >= lastMin + _TT_NEXT_DAY_OFFSET_MIN) {
                    // 오늘 + 30분 지남 → 다음 일차로
                    const nextDay = dayKeys.find(d => d > diffDays);
                    if (nextDay) {
                        activeDay = nextDay;
                    } else {
                        // 마지막 날이었음 → 대회 종료, 1일차 기본 표시
                        activeDay = dayKeys[0];
                        _allEnded = true;
                    }
                } else {
                    activeDay = diffDays;
                }
            } else if (diffDays > dayKeys[dayKeys.length - 1]) {
                // 대회 마지막 일차도 지남 → 1일차 기본 표시
                activeDay = dayKeys[0];
                _allEnded = true;
            } else {
                // 사이의 휴식일 등 → 가장 가까운 미래 일차
                const futureDay = dayKeys.find(d => d >= diffDays);
                activeDay = futureDay || dayKeys[0];
            }
        }
        // Store current HH:MM for highlighting
        const _nowForHighlight = new Date();
        const _currentHHMM = String(_nowForHighlight.getHours()).padStart(2,'0') + ':' + String(_nowForHighlight.getMinutes()).padStart(2,'0');

        // 날짜 탭 라벨: 관람객은 '2일차'보다 '9/24(목)'가 빠르다 — 날짜를 앞에, 일차는 작게 (날짜를 모르면 일차만)
        function _ttDayLabel(d, dd, data) {
            const first = [...(dd.track || []), ...(dd.field || [])].find(x => x.scheduled_date);
            let date = first ? first.scheduled_date : null;
            if (!date && data.start_date) { const b = new Date(data.start_date + 'T00:00:00'); b.setDate(b.getDate() + (Number(d) - 1)); date = isFinite(b) ? `${b.getFullYear()}-${String(b.getMonth() + 1).padStart(2, '0')}-${String(b.getDate()).padStart(2, '0')}` : null; }
            if (!date) return `${d}일차`;
            const dt = new Date(date + 'T00:00:00'); const wd = '일월화수목금토'[dt.getDay()];
            return `${dt.getMonth() + 1}/${dt.getDate()}(${wd})<span style="font-size:12px;opacity:.7;margin-left:3px;">${d}일차</span>`;
        }
        // 날짜 이동: ◀ [9/24(목) · 2일차 (13) ▾] ▶ — 날짜를 누르면 전체 날짜 목록이 아래로 펼쳐진다 (일주일짜리 대회도 한 줄)
        function renderDayTabs() {
            // PC(폭 720px 이상): 날짜 탭을 한 줄로 늘어놓고 눌러 이동. 모바일: 화살표 + 날짜 드롭다운 (사용자 결정 2026-09-22)
            if (window.innerWidth >= 720) {
                tabContainer.style.justifyContent = 'flex-start'; tabContainer.style.flexWrap = 'wrap'; tabContainer.style.gap = '6px';
                tabContainer.innerHTML = dayKeys.map(d => {
                    const dd = data.days[d] || {};
                    const cnt = (dd.track || []).length + (dd.field || []).length;
                    const isActive = d === activeDay;
                    return `<button type="button" onclick="window._ttShowDay(${d})" style="padding:6px 14px;border-radius:20px;border:1.5px solid ${isActive ? '#6b6b6b' : '#D6D3CB'};background:${isActive ? '#6b6b6b' : '#fff'};color:${isActive ? '#fff' : '#555'};font-size:12px;font-weight:${isActive ? '700' : '500'};cursor:pointer;display:inline-flex;align-items:center;gap:4px;">${_ttDayLabel(d, dd, data)} <span style="font-size:12px;opacity:.7;">(${cnt})</span></button>`;
                }).join('');
                return;
            }
            tabContainer.style.justifyContent = 'center'; tabContainer.style.flexWrap = 'nowrap'; tabContainer.style.gap = '2px';
            const idx = dayKeys.indexOf(activeDay);
            const cntOf = d => { const dd = data.days[d] || {}; return (dd.track || []).length + (dd.field || []).length; };
            // 애플식으로 담백하게: 테두리 없는 쉐브론(터치 영역 40px, 글리프 20px), 가운데는 글자만(날짜 굵게 · 일차 연하게), 아래로 작은 목록
            const chev = dir => `<svg class="ui-icon" width="20" height="20" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${dir < 0 ? 'M30 12L18 24l12 12' : 'M18 12l12 12-12 12'}"/></svg>`;   // 공통 아이콘 체계(48 viewBox, 선 ≈1.2px)
            const btn = (dis, dir) => `<button type="button" ${dis ? 'disabled' : ''} onclick="window._ttShowDay(${dis ? activeDay : dayKeys[idx + dir]})" aria-label="${dir < 0 ? '이전 날' : '다음 날'}" style="width:40px;height:40px;border-radius:50%;border:0;background:transparent;color:${dis ? '#D6D3CB' : '#333'};cursor:${dis ? 'default' : 'pointer'};display:inline-flex;align-items:center;justify-content:center;">${chev(dir)}</button>`;
            tabContainer.innerHTML = `${btn(idx <= 0, -1)}
                <button type="button" id="tt-day-current" onclick="window._ttToggleDayList()" aria-haspopup="listbox" aria-expanded="false" style="height:40px;padding:0 10px;border:0;background:transparent;color:#0E0E10;font-size:16px;font-weight:700;letter-spacing:-.01em;cursor:pointer;display:inline-flex;align-items:center;gap:6px;">${_ttDayLabel(activeDay, data.days[activeDay] || {}, data)}<span style="font-size:12px;font-weight:500;color:#6B6862;">${cntOf(activeDay)}경기</span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#888" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg></button>
                ${btn(idx >= dayKeys.length - 1, 1)}
                <div id="tt-day-list" role="listbox" hidden style="position:absolute;top:44px;left:50%;transform:translateX(-50%);z-index:5;background:#fff;border:1px solid #E4E1DA;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.14);min-width:230px;padding:4px;">
                    ${dayKeys.map(d => `<button type="button" role="option" aria-selected="${d === activeDay}" onclick="window._ttShowDay(${d})" style="display:flex;width:100%;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;border:0;border-radius:8px;background:${d === activeDay ? '#F6E4DF' : 'transparent'};color:#4A4743;font-size:13px;font-weight:${d === activeDay ? 700 : 500};cursor:pointer;text-align:left;">${_ttDayLabel(d, data.days[d] || {}, data)}<span style="font-size:12px;color:#6B6862;">${cntOf(d)}경기</span></button>`).join('')}
                </div>`;
        }
        window._ttToggleDayList = function () {
            const list = document.getElementById('tt-day-list'), cur = document.getElementById('tt-day-current');
            if (!list) return; list.hidden = !list.hidden; if (cur) cur.setAttribute('aria-expanded', String(!list.hidden));
        };

        function renderDay(dayNum) {
            activeDay = dayNum;
            renderDayTabs();
            const dayData = data.days[dayNum];
            if (!dayData) { document.getElementById('tt-content').innerHTML = '<p style="color:#6B6862;text-align:center;padding:40px 0;">데이터 없음</p>'; return; }

            // Determine if this is today's schedule
            let isTodayDay = false;
            if (data.start_date) {
                const nowD = new Date();
                const todayS = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,'0')}-${String(nowD.getDate()).padStart(2,'0')}`;
                const startD = new Date(data.start_date + 'T00:00:00');
                const todayD = new Date(todayS + 'T00:00:00');
                const diff = Math.floor((todayD - startD) / (1000 * 60 * 60 * 24)) + 1;
                if (diff === dayNum) isTodayDay = true;
            }

            // Find closest event to current time (TRACK only for better UX)
            let closestEventId = null;
            if (isTodayDay) {
                let minDiff = Infinity;
                const nowMins = _nowForHighlight.getHours() * 60 + _nowForHighlight.getMinutes();
                (dayData['track'] || []).forEach(item => {
                    if (!item.time) return;
                    const [h, m] = item.time.split(':').map(Number);
                    if (isNaN(h)) return;
                    const itemMins = h * 60 + (m || 0);
                    const d = Math.abs(itemMins - nowMins);
                    if (d < minDiff) { minDiff = d; closestEventId = 'tt-item-' + item.id; }
                });
            }

            // ── 타임테이블 뱃지 헬퍼: 부별/성별/라운드를 앞쪽 뱃지로 분해 ──
            const _ttBadge = (txt, fg, bg) => txt ? `<span style="display:inline-block;font-size:12px;font-weight:700;color:${fg};background:${bg};padding:1px 6px;border-radius:8px;white-space:nowrap;line-height:1.6;">${txt}</span>` : '';
            // 부별/성별 분리: "실업(남)"→{div:'실업',gender:'남'}, "남고"→{고등부,남}, "남자 일반부"→{일반부,남}
            const _ttSplitCategory = (cat) => {
                const s = (cat || '').trim();
                if (!s) return { div: '', gender: '' };
                const G = t => /^남/.test(t) ? '남' : /^여/.test(t) ? '여' : '혼';
                let m = s.match(/^(.*?)\s*\(\s*(남자?|여자?|혼성?)\s*\)\s*$/);   // "실업(남)" / "선수권(남)"
                if (m) return { div: m[1].trim(), gender: G(m[2]) };
                m = s.match(/^([남여])\s*([초중고대일])$/);                       // "남고" "여중"
                if (m) { const mp = { '초':'초등부','중':'중등부','고':'고등부','대':'대학부','일':'일반부' }; return { div: mp[m[2]], gender: m[1] }; }
                m = s.match(/(남자|여자|혼성|남|여|혼)/);                          // "남자 일반부"
                if (m) { const div = s.replace(/(남자|여자|혼성|남|여|혼)/g, '').replace(/\s+/g, ' ').trim(); return { div: div || s, gender: G(m[1]) }; }
                return { div: s, gender: '' };
            };
            // 라운드 정규화(앞쪽 뱃지): 5-1+3→예선, 결승(+조), 7/10/5종은 예선결승 없음 → 그대로 앞에
            const _ttRoundFront = (round) => {
                const r = (round || '').trim();
                const cb = r.match(/(10종|7종|5종)/);
                if (cb) return { label: cb[1], fg: '#4a148c', bg: '#f3e5f5' };
                if (/종경기|기록경기/.test(r)) return { label: '기록경기', fg: '#4a148c', bg: '#f3e5f5' };
                if (/준결승|^준/.test(r)) return { label: '준결승', fg: '#6B3FA0', bg: '#EEE6F7' };      // '준결승'이 /결승/ 에도 걸리므로 먼저
                if (/결승/.test(r)) { const j = r.match(/(\d+)\s*조/); return { label: j ? `결승 ${j[1]}조` : '결승', fg: '#0E0E10', bg: '#E9E8E4' }; }
                if (/예선/.test(r) || /^\d+-\d+\+\d+$/.test(r)) return { label: '예선', fg: '#1A5FB4', bg: '#E3ECF8' };
                return { label: r, fg: '#555', bg: '#F1EFEA' };
            };
            // 부(division)→색: admin.html divBadgeColor 와 동일 팔레트(앱 전체 색 일관)
            const _ttDivColor = (d) => {
                const exact = {
                    '중등부':{fg:'#1565c0',bg:'#e3f2fd'}, '고등부':{fg:'#e65100',bg:'#fff3e0'},
                    '대학부':{fg:'#6a1b9a',bg:'#f3e5f5'}, '일반부':{fg:'#2e7d32',bg:'#E3F1E8'},
                    '18세이하부':{fg:'#e65100',bg:'#fff3e0'},   // 전국체전(고등부 급) — 고등부와 같은 색 (2026-10-17)
                    '국제':{fg:'#00695c',bg:'#e0f7fa'},
                };
                const raw = (d||'').trim();
                if (exact[raw]) return exact[raw];
                const s = raw.replace(/\s/g,'');
                if (!s) return { fg:'#555', bg:'#eef0f3' };
                if (/초/.test(s))             return { fg:'#00695c', bg:'#e0f2f1' };
                if (/중/.test(s))             return { fg:'#1565c0', bg:'#e3f2fd' };
                if (/고/.test(s))             return { fg:'#e65100', bg:'#fff3e0' };
                if (/대학|대$/.test(s))       return { fg:'#4a148c', bg:'#f3e5f5' };
                if (/일반|실업/.test(s))      return { fg:'#1b5e20', bg:'#E3F1E8' };
                if (/선수권/.test(s))         return { fg:'#5d4037', bg:'#efebe9' };
                if (/마스터|master/i.test(s)) return { fg:'#37474f', bg:'#eceff1' };
                if (/국제|inter/i.test(s))    return { fg:'#006064', bg:'#e0f7fa' };
                return { fg:'#6a1b9a', bg:'#f3e5f5' };
            };
            let html = '';
            const sections = [
                { key: 'track', label: '트랙 경기', badgeCls: 'ico ico-track', badgeText: 'TRACK', color: '#6b6b6b', bg: '#F1EFEA', border: '#D6D3CB' },
                { key: 'field', label: '필드 경기', badgeCls: 'ico ico-field', badgeText: 'FIELD', color: '#C24A2E', bg: '#F6E4DF', border: '#EFC9BF' }
            ];

            for (const sec of sections) {
                const items = dayData[sec.key] || [];
                if (items.length === 0) continue;

                html += `<div style="margin-bottom:16px;">
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;padding-bottom:6px;border-bottom:2px solid ${sec.bg};">
                        <span class="${sec.badgeCls}">${sec.badgeText}</span>
                        <span style="font-size:14px;font-weight:800;color:${sec.color};">${sec.label}</span>
                        <span style="font-size:12px;color:#6B6862;margin-left:auto;">${items.length}개</span>
                    </div>
                    <div style="background:#fff;border:1px solid ${sec.border};border-radius:10px;overflow:hidden;">`;

                items.forEach((item, idx) => {
                    const borderBottom = idx < items.length - 1 ? 'border-bottom:1px solid #F1EFEA;' : '';
                    const isHighlighted = closestEventId === ('tt-item-' + item.id);
                    const nowBadge = isHighlighted ? '<span style="background:#C24A2E;color:#fff;font-size:12px;font-weight:700;padding:1px 6px;border-radius:8px;margin-left:4px;">NOW</span>' : '';
                    // Call Room badge: show only within callroom_time -10min ~ +5min (KST)
                    const crBadge = isCallRoomWindow(item.callroom_time, item.scheduled_date) ? '<span class="ico-callroom" style="margin-left:4px;">Call Room</span>' : '';
                    const hasLink = !!item.event_id;
                    // 앞쪽 3뱃지: [부별][성별][라운드/복합] — 부는 부별 색, 성별/라운드도 색 구분
                    const _cat = _ttSplitCategory(item.category);
                    const _dcol = _ttDivColor(_cat.div);
                    const _gst = _cat.gender === '남' ? { fg: '#1a2a5e', bg: '#e8eaf0' } : _cat.gender === '여' ? { fg: '#8E2A6B', bg: '#F1E3EC' } : { fg: '#1F7A6D', bg: '#E0F0ED' };
                    const _rd = _ttRoundFront(item.round);
                    const _frontBadges = _ttBadge(_cat.div, _dcol.fg, _dcol.bg) + _ttBadge(_cat.gender, _gst.fg, _gst.bg) + _ttBadge(_rd.label, _rd.fg, _rd.bg);
                    // 성별 → 행 배경 은은한 틴트(남=남색 / 여=버건디 / 혼=보라) + 좌측 보더. NOW 하이라이트가 최우선.
                    const _grow = _cat.gender === '남' ? { bg:'#f3f6fc', bar:'#1a2a5e' } : _cat.gender === '여' ? { bg:'#F8F1F6', bar:'#8E2A6B' } : { bg:'#EEF6F4', bar:'#1F7A6D' };
                    const rowBg = isHighlighted ? '#F6E4DF' : _grow.bg;
                    const rowBar = isHighlighted ? '#C24A2E' : _grow.bar;
                    const hoverBg = hasLink ? '#f1ead7' : rowBg;
                    // 뒤쪽 가변 뱃지: 상태(명단/LIVE/결과보기) + 괄호(A,B) + 결과링크
                    const _roundFull = (item.round || '').trim();
                    const _bracketMatch = _roundFull.match(/\(([^)]+)\)/);
                    const _resultTag = item.result_url ? `<span style="color:#fff;font-size:12px;font-weight:700;background:#2e7d32;padding:2px 6px;border-radius:8px;white-space:nowrap;cursor:pointer;" onclick="event.stopPropagation();window.open('${(item.result_url||'').replace(/'/g,"\\'")}','_blank')">결과</span>` : '';
                    const _bracketTag = _bracketMatch ? `<span style="color:#A63E26;font-size:12px;font-weight:600;background:#F6E4DF;padding:1px 6px;border-radius:8px;white-space:nowrap;">(${_bracketMatch[1]})</span>` : '';
                    // Status badge based on round_status (so operators can see at a glance whether records are entered)
                    let _statusTag = '';
                    if (item.event_id && item.round_status) {
                        if (item.round_status === 'completed') {
                            // 결과보기 — 진한 녹색, 클릭 시 결과 패널 또는 결과지 PDF
                            _statusTag = `<span style="color:#fff;font-size:12px;font-weight:700;background:#2e7d32;padding:2px 6px;border-radius:8px;white-space:nowrap;cursor:pointer;" onclick="event.stopPropagation();window._ttOpenResult(${item.event_id})" title="결과 보기">결과보기</span>`;
                        } else if (item.round_status === 'in_progress') {
                            // 진행중 — 골드 LIVE
                            _statusTag = `<span style="color:#A63E26;font-size:12px;font-weight:700;background:#F6E4DF;border:1px solid #EFC9BF;padding:1px 6px;border-radius:8px;white-space:nowrap;cursor:pointer;" onclick="event.stopPropagation();window._ttOpenResult(${item.event_id})" title="실시간 기록">LIVE</span>`;
                        } else if (item.round_status === 'heats_generated' || (item.round_status === 'created' && item.lane_count > 0)) {
                            // 스타트 리스트 — 조·레인 확정 (초록 채움; 엔트리 점선과 구분). 국제대회는 상태가 created 여도 레인이 들어오면 스타트 리스트
                            _statusTag = `<span style="color:#fff;font-size:12px;font-weight:700;background:#1b7f4d;border:1px solid #1b7f4d;padding:1px 7px;border-radius:8px;white-space:nowrap;">스타트 리스트</span>`;
                        }
                        // 'created' (대기) → no badge (시간표가 너무 복잡해지지 않도록)
                        // 조편성 전이지만 출전 명단은 있는 종목(국제대회) → 엔트리 (클릭하면 출전 선수 창)
                        if (!_statusTag && (item.round_status === 'created' || item.round_status === 'heats_generated') && item.entry_count > 0 && !(item.lane_count > 0)) {
                            _statusTag = `<span style="color:#1a2a5e;font-size:12px;font-weight:600;background:#eef2f9;border:1px dashed #9fb0d8;padding:1px 6px;border-radius:8px;white-space:nowrap;">엔트리 ${item.entry_count}</span>`;
                        }
                    }
                    // Click behavior: display mode → open result_url if exists, else do nothing
                    // Non-display mode → navigate to event
                    let clickAction = '';
                    if (hasLink) {
                        if (typeof _isDisplayMode !== 'undefined' && _isDisplayMode) {
                            clickAction = `onclick="window._ttOpenResultUrl(${item.event_id})"`;
                        } else {
                            clickAction = `onclick="window._ttGoToEvent(${item.event_id})"`;
                        }
                    }
                    html += `<div id="tt-item-${item.id}" class="tt-row" ${clickAction} style="background:${rowBg};border-left:3px solid ${rowBar};${borderBottom}${hasLink ? 'cursor:pointer;transition:background .1s;' : ''}" ${hasLink ? `onmouseover="this.style.background='${hoverBg}'" onmouseout="this.style.background='${rowBg}'"` : ''}>
                        <span class="tt-time">${item.time}</span>
                        <div class="tt-front">${_frontBadges}</div>
                        <span class="tt-name">${item.event_name}${item.spotlight === 'KOR' ? ' <span title="한국 선수 출전" style="display:inline-block;vertical-align:-3px;">' + PaceIcons.svg('flagKR', { size: 20 }) + '</span>' : item.spotlight ? ` <span style="font-size:12px;font-weight:700;">${item.spotlight}</span>` : ''}${crBadge}</span>
                        <div class="tt-tail">${nowBadge}${_statusTag}${_bracketTag}${_resultTag}</div>
                    </div>`;
                });

                html += '</div></div>';
            }

            document.getElementById('tt-content').innerHTML = html || '<p style="color:#6B6862;text-align:center;padding:40px 0;">데이터 없음</p>';

            // Auto-scroll to highlighted event
            if (closestEventId) {
                setTimeout(() => {
                    const el = document.getElementById(closestEventId);
                    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 100);
            }
        }

        window._ttShowDay = renderDay;
        // Display mode: open result_url in new tab (if exists)
        window._ttOpenResultUrl = async function(eventId) {
            try {
                const evt = await API.getEvent(eventId);
                if (evt && evt.result_url) {
                    window.open(evt.result_url, '_blank');
                }
                // No result_url → do nothing
            } catch(e) { /* silent */ }
        };
        // Open result for completed/in_progress events from timetable status badge
        // - dashboard: openResult / openLiveResult (in-page modal)
        // - results page: openResultDetail
        // - other pages: navigate to dashboard with event hash
        window._ttOpenResult = function(eventId) {
            // 시간표는 닫지 않는다 — 결과 창만 위에 띄우고, 닫으면 스크롤 위치 그대로인 시간표로 돌아온다.
            // 결과 오버레이(z-index 500)가 시간표 오버레이(100000) 아래 깔리지 않도록 위로 올린다.
            const lift = () => {
                const ro = document.getElementById('result-overlay') || document.querySelector('.result-detail-overlay');
                if (ro) ro.style.zIndex = '100001';
            };
            if (typeof openResult === 'function') {
                openResult(eventId); lift(); setTimeout(lift, 50);
            } else if (typeof openLiveResult === 'function') {
                openLiveResult(eventId); lift(); setTimeout(lift, 50);
            } else if (typeof openResultDetail === 'function') {
                openResultDetail(eventId); lift(); setTimeout(lift, 50);
            } else {
                const overlay = document.getElementById('timetable-overlay');
                if (overlay) overlay.remove();
                window.location.href = '/dashboard.html?event=' + eventId;
            }
        };
        window._ttGoToEvent = function(eventId) {
            // 대시보드/결과 페이지: 시간표는 그대로 두고 명단·결과 창만 위에 띄운다 (닫으면 시간표로 복귀, 스크롤 유지)
            // 소집실/기록입력: 페이지 안에서 종목을 바꾸는 것이므로 시간표를 닫는다
            const page = location.pathname;
            const lift = () => {
                const ro = document.getElementById('result-overlay') || document.querySelector('.result-detail-overlay');
                if (ro) ro.style.zIndex = '100001';
            };
            if (page.includes('dashboard') && typeof openLiveResult === 'function') {
                // 아직 경기 전이면 결과 대신 명단(레인) 또는 엔트리(출전 선수) 창 — 국제대회는 조편성 전이 길다
                const ev = (typeof allEvents !== 'undefined' && Array.isArray(allEvents)) ? allEvents.find(e => e.id === eventId) : null;
                const liftRoster = () => { const ro = document.getElementById('roster-modal-overlay'); if (ro) ro.style.zIndex = '100001'; };
                if (ev && ev.round_status !== 'in_progress' && ev.round_status !== 'completed') {
                    if (ev.heat_count > 0 && (ev.heat_entry_count == null || ev.heat_entry_count > 0) && typeof openRosterModal === 'function') { openRosterModal(eventId, ev.name); liftRoster(); setTimeout(liftRoster, 50); return; }
                    if (ev.entry_count > 0 && typeof openEntriesModal === 'function') { openEntriesModal(eventId, ev.name); liftRoster(); setTimeout(liftRoster, 50); return; }
                }
                openLiveResult(eventId); lift(); setTimeout(lift, 50); return;
            }
            if (page.includes('results') && typeof openResultDetail === 'function') {
                openResultDetail(eventId); lift(); setTimeout(lift, 50); return;
            }
            const overlay = document.getElementById('timetable-overlay');
            if (overlay) overlay.remove();
            if (page.includes('callroom') || page.includes('record')) {
                if (typeof selectEvent === 'function') selectEvent(eventId);
            } else {
                // Fallback: go to dashboard with event
                window.location.href = '/dashboard.html?event=' + eventId;
            }
        };
        renderDay(activeDay);
    } catch (e) {
        if (e && e.status === 404) { showToast('등록된 시간표가 없습니다', 'error'); }
        else { showToast('시간표를 불러오지 못했습니다', 'error'); console.error(e); }
    }
}

function _ttCategoryBadge(cat) {
    if (!cat) return '';
    const c = cat.trim();
    let bg = '#E4E1DA', color = '#333';
    if (c.includes('남') && !c.includes('여')) { bg = '#F1EFEA'; color = '#6b6b6b'; }
    else if (c.includes('여') && !c.includes('남')) { bg = '#F1E3EC'; color = '#8E2A6B'; }
    else if (c.includes('/') || c.includes('혼')) { bg = '#E0F0ED'; color = '#1F7A6D'; }
    return `<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;font-weight:600;background:${bg};color:${color};white-space:nowrap;">${c}</span>`;
}

function _ttRoundBadge(round) {
    if (!round) return '';
    const r = round.trim();
    let bg = '#F1EFEA', color = '#616161';
    if (r.includes('결승') || r.toLowerCase().includes('final')) { bg = '#E9E8E4'; color = '#0E0E10'; }
    else if (r.includes('준결')) { bg = '#EEE6F7'; color = '#6B3FA0'; }
    else if (r.includes('예선')) { bg = '#E3ECF8'; color = '#1A5FB4'; }
    else if (r.match(/\d+종/)) { bg = '#F6E4DF'; color = '#B8432A'; }
    return `<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;font-weight:600;background:${bg};color:${color};white-space:nowrap;">${r}</span>`;
}

async function openDocumentList() {
    const compId = getCompetitionId();
    if (!compId) { showToast('대회를 먼저 선택하세요', 'error'); return; }
    try {
        const docs = await api('GET', `/api/documents/${compId}`);
        let overlay = document.getElementById('doc-list-overlay');
        if (overlay) overlay.remove();
        overlay = document.createElement('div');
        overlay.id = 'doc-list-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:100000;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(2px);';
        overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

        const general = docs.filter(d => !d.event_id);
        const eventDocs = docs.filter(d => d.event_id);

        // Group by gender -> category -> events
        const genderOrder = { M: 0, F: 1, X: 2 };
        const genderLabel = { M: '남자', F: '여자', X: '혼성' };
        const genderEmoji = { M: '<span class="ico-dot ico-dot-m"></span>', F: '<span class="ico-dot ico-dot-f"></span>', X: '<span class="ico-dot ico-dot-x"></span>' };
        const genderGroups = {};
        for (const d of eventDocs) {
            const g = d.gender || 'X';
            if (!genderGroups[g]) genderGroups[g] = {};
            const evKey = `${d.event_name}__${d.round || ''}`;
            if (!genderGroups[g][evKey]) genderGroups[g][evKey] = { name: d.event_name, round: d.round, category: d.category || '', docs: [] };
            genderGroups[g][evKey].docs.push(d);
        }
        const sortedGenders = Object.keys(genderGroups).sort((a, b) => (genderOrder[a] ?? 9) - (genderOrder[b] ?? 9));

        const roundMap = { preliminary: '예선', semifinal: '준결승', final: '결승' };
        const catMap = { track: '트랙', field_distance: '필드(투척/도약)', field_height: '필드(높이)', combined: '종합경기', relay: '릴레이', road: '도로' };
        const filterId = 'doc-filter-' + Date.now();

        // Build general docs (comprehensive, ad-card)
        let generalHtml = general.map(d => {
            const isExcel = d.type.includes('excel');
            const icon = '';
            const badgeStyle = isExcel
                ? 'background:#F6E4DF;color:#B8432A;border:1px solid #EFC9BF;'
                : 'background:#F6E4DF;color:#B8432A;border:1px solid #EFC9BF;';
            const badgeLabel = isExcel ? 'EXCEL' : 'PDF';
            return `<a href="${d.url}" target="_blank" style="display:flex;align-items:center;gap:10px;padding:12px 16px;border-radius:10px;background:#FAF9F6;text-decoration:none;color:#4A4743;font-size:13px;font-weight:600;transition:all 0.15s;border:1px solid #E4E1DA;" onmouseover="this.style.background='#F6E4DF';this.style.borderColor='#c4b070'" onmouseout="this.style.background='#FAF9F6';this.style.borderColor='#E4E1DA'">
                <span style="font-size:20px;line-height:1;">${icon}</span>
                <span style="flex:1;">${d.label.replace(/^\s*/, '')}</span>
                <span style="display:inline-block;padding:3px 10px;border-radius:5px;font-size:12px;font-weight:800;letter-spacing:0.5px;${badgeStyle}">${badgeLabel}</span>
            </a>`;
        }).join('');

        // Build gender sections with category grouping
        let eventSectionsHtml = '';
        for (const g of sortedGenders) {
            const events = genderGroups[g];
            const eventKeys = Object.keys(events);

            // Sub-group by category
            const catGroups = {};
            for (const evKey of eventKeys) {
                const ev = events[evKey];
                const cat = ev.category || 'other';
                if (!catGroups[cat]) catGroups[cat] = [];
                catGroups[cat].push(ev);
            }
            const catOrder = ['track', 'field_distance', 'field_height', 'combined', 'relay', 'road', 'other'];
            const sortedCats = Object.keys(catGroups).sort((a, b) => catOrder.indexOf(a) - catOrder.indexOf(b));

            let catHtml = '';
            for (const cat of sortedCats) {
                const catEvents = catGroups[cat];
                const catLabel = catMap[cat] || '기타';
                let rowsHtml = catEvents.map(ev => {
                    const roundStr = roundMap[ev.round] || ev.round || '';
                    const sl = ev.docs.find(d => d.type === 'start-list');
                    const rs = ev.docs.find(d => d.type === 'result-sheet');
                    const evId = rs ? rs.event_id : (sl ? sl.event_id : null);
                    return `<div class="doc-event-row" style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid #F1EFEA;font-size:13px;" data-event-name="${(ev.name || '').toLowerCase()}">
                        <span style="flex:1;font-weight:600;color:#4A4743;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${ev.name}${roundStr ? ` <span style="font-weight:400;color:#6B6862;font-size:12px;">${roundStr}</span>` : ''}</span>
                        <div style="display:flex;gap:4px;flex-shrink:0;">
                            ${sl ? `<a href="${sl.url}" target="_blank" style="display:inline-flex;align-items:center;gap:3px;padding:5px 12px;border-radius:6px;background:#F1EFEA;color:#5F5C56;text-decoration:none;font-size:12px;font-weight:700;border:1px solid #D6D3CB;transition:all 0.15s;" onmouseover="this.style.background='#D6D3CB'" onmouseout="this.style.background='#F1EFEA'">출전</a>` : '<span style="display:inline-block;width:60px;"></span>'}
                            ${rs ? `<a href="${rs.url}" target="_blank" style="display:inline-flex;align-items:center;gap:3px;padding:5px 12px;border-radius:6px;background:#F6E4DF;color:#A63E26;text-decoration:none;font-size:12px;font-weight:700;border:1px solid #EFC9BF;transition:all 0.15s;" onmouseover="this.style.background='#EFC9BF'" onmouseout="this.style.background='#F6E4DF'">결과</a>` : '<span style="display:inline-block;width:60px;"></span>'}
                            ${evId ? `<button onclick="docDownloadResultPNG(${evId}, this)" style="display:inline-flex;align-items:center;gap:3px;padding:5px 12px;border-radius:6px;background:#F6E4DF;color:#A63E26;font-size:12px;font-weight:700;border:1px solid #EFC9BF;cursor:pointer;transition:all 0.15s;" onmouseover="this.style.background='#EFC9BF'" onmouseout="this.style.background='#F6E4DF'">PNG</button>` : ''}
                        </div>
                    </div>`;
                }).join('');
                catHtml += `<div class="doc-cat-group" style="margin-bottom:4px;">
                    <div style="padding:5px 10px;font-size:12px;font-weight:700;color:#6B6862;background:#FAF9F6;border-bottom:1px solid #E4E1DA;letter-spacing:0.5px;">${catLabel}</div>
                    ${rowsHtml}
                </div>`;
            }

            const gColor = g === 'M' ? '#1a2a5e' : g === 'F' ? '#8E2A6B' : '#1F7A6D';
            const gBg = g === 'M' ? '#e8eaf0' : g === 'F' ? '#F1E3EC' : '#F6E4DF';
            const gBorder = g === 'M' ? '#b0b4c8' : g === 'F' ? '#c89898' : '#EFC9BF';
            eventSectionsHtml += `
            <div class="doc-gender-section" style="margin-top:16px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
                    <span style="font-size:14px;">${genderEmoji[g] || ''}</span>
                    <span style="display:inline-block;padding:4px 14px;border-radius:99px;font-size:13px;font-weight:800;background:${gBg};color:${gColor};letter-spacing:1px;">${genderLabel[g] || g}</span>
                    <span style="font-size:12px;color:#B8B4AB;font-weight:500;">${eventKeys.length}개 종목</span>
                </div>
                <div style="background:#fff;border:1px solid ${gBorder};border-radius:10px;overflow:hidden;">
                    ${catHtml}
                </div>
            </div>`;
        }

        const totalDocs = docs.length;
        const modal = document.createElement('div');
        modal.style.cssText = 'background:#fff;border-radius:16px;max-width:720px;width:94%;max-height:88vh;display:flex;flex-direction:column;box-shadow:0 24px 80px rgba(0,0,0,0.3);overflow:hidden;';
        modal.innerHTML = `
            <div style="background:linear-gradient(135deg,#F6E4DF,#F6E4DF);padding:18px 22px;border-bottom:1px solid #EFC9BF;flex-shrink:0;">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                    <div>
                        <h3 style="font-size:18px;font-weight:800;margin:0;color:#B8432A;">기록지 / 문서</h3>
                        <p style="font-size:12px;color:#c4b070;margin:3px 0 0;font-weight:500;">총 ${totalDocs}개 문서</p>
                    </div>
                    ${prCloseBtn("this.closest('#doc-list-overlay').remove()")}
                </div>
            </div>
            <div style="padding:10px 22px;border-bottom:1px solid #F1EFEA;flex-shrink:0;background:#FAF9F6;">
                <div style="position:relative;">
                    <span style="position:absolute;left:10px;top:50%;transform:translateY(-50%);font-size:12px;opacity:0.4;color:#6B6862;">검색</span>
                    <input type="text" id="${filterId}" placeholder="종목명으로 검색..." style="width:100%;padding:9px 12px 9px 32px;border:1.5px solid #E4E1DA;border-radius:8px;font-size:13px;outline:none;transition:border 0.2s;box-sizing:border-box;background:#fff;" onfocus="this.style.borderColor='#C24A2E';this.style.boxShadow='0 0 0 3px rgba(194,74,46,0.1)'" onblur="this.style.borderColor='#E4E1DA';this.style.boxShadow='none'">
                </div>
            </div>
            <div style="overflow-y:auto;padding:16px 22px 22px;flex:1;">
                <div style="margin-bottom:16px;">
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;padding-bottom:6px;border-bottom:2px solid #F6E4DF;">
                        <span class="ico ico-track" style="font-size:12px;">DATA</span>
                        <span style="font-size:14px;font-weight:800;color:#B8432A;">종합 문서</span>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:8px;">
                        ${generalHtml}
                    </div>
                </div>
                <div style="margin-top:8px;padding-top:8px;border-top:2px solid #E4E1DA;">
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
                        <span class="ico ico-field" style="font-size:12px;">DOC</span>
                        <span style="font-size:14px;font-weight:800;color:#4A4743;">종목별 문서</span>
                        <span style="font-size:12px;color:#6B6862;margin-left:4px;">출전명단 & 경기결과</span>
                    </div>
                </div>
                <div id="doc-event-sections">
                    ${eventSectionsHtml}
                </div>
            </div>`;
        overlay.appendChild(modal);
        document.body.appendChild(overlay);

        // Search filter
        const filterInput = document.getElementById(filterId);
        if (filterInput) {
            filterInput.addEventListener('input', function() {
                const q = this.value.trim().toLowerCase();
                const rows = modal.querySelectorAll('.doc-event-row');
                const sections = modal.querySelectorAll('.doc-gender-section');
                const catSections = modal.querySelectorAll('.doc-cat-group');
                rows.forEach(r => {
                    const name = r.getAttribute('data-event-name') || '';
                    r.style.display = !q || name.includes(q) ? '' : 'none';
                });
                // Hide category groups if all events hidden
                catSections.forEach(c => {
                    const visible = c.querySelectorAll('.doc-event-row:not([style*="display: none"])');
                    c.style.display = visible.length ? '' : 'none';
                });
                // Hide gender sections if all categories hidden
                sections.forEach(s => {
                    const visible = s.querySelectorAll('.doc-event-row:not([style*="display: none"])');
                    s.style.display = visible.length ? '' : 'none';
                });
            });
        }
    } catch(e) {
        showToast('문서 목록을 불러오지 못했습니다', 'error');
    }
}

// Download result sheet as PNG from document list modal (PDF→PNG conversion)
async function docDownloadResultPNG(eventId, btn) {
    if (!eventId) return;
    const origText = btn.innerHTML;
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="ui-emoji"><path d="M6 2h12"/><path d="M6 22h12"/><path d="M6 2v4a6 6 0 0 0 12 0V2"/><path d="M6 22v-4a6 6 0 0 1 12 0v4"/></svg> 생성중...';
    btn.disabled = true;
    try {
        const resp = await fetch('/api/documents/result-sheet/' + eventId + '/png');
        if (!resp.ok) throw new Error('PNG 생성 실패');
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'result_' + eventId + '.png';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        btn.innerHTML = 'Done';
        setTimeout(() => { btn.innerHTML = origText; btn.disabled = false; }, 2000);
    } catch(e) {
        btn.innerHTML = 'Fail';
        setTimeout(() => { btn.innerHTML = origText; btn.disabled = false; }, 2000);
        if (typeof showToast === 'function') showToast('PNG 다운로드 실패: ' + e.message, 'error');
    }
}

// Inject loading spinner into page (auto on DOMContentLoaded)
document.addEventListener('DOMContentLoaded', function() {
    // --- Loading spinner overlay: inject if not present ---
    if (!document.getElementById('pr-loading')) {
        const overlay = document.createElement('div');
        overlay.className = 'pr-loading-overlay';
        overlay.id = 'pr-loading';
        overlay.innerHTML = '<div class="pr-loading-spinner"></div>';
        document.body.appendChild(overlay);
    }

    // --- Font size control (A+/A-): auto-inject for callroom & record pages ---
    const pageTitle = document.title.toLowerCase();
    const isCallroom = pageTitle.includes('\uc18c\uc9d1\uc2e4') || pageTitle.includes('callroom');
    const isRecord = pageTitle.includes('\uae30\ub85d\uc785\ub825') || pageTitle.includes('record');
    if ((isCallroom || isRecord) && !document.getElementById('pr-font-ctrl')) {
        const pageTitleBar = document.querySelector('.page-title-bar');
        if (pageTitleBar) {
            const ctrl = document.createElement('div');
            ctrl.className = 'font-size-ctrl';
            ctrl.id = 'pr-font-ctrl';
            ctrl.innerHTML = '<button onclick="prFontDown()" title="\uae00\uc528 \ucd95\uc18c">A\u2212</button>'
                + '<span class="font-size-label">100%</span>'
                + '<button onclick="prFontUp()" title="\uae00\uc528 \ud655\ub300">A+</button>';
            // 페이지 도구(.page-tools) 맨 끝 — 페이지 줄의 오른쪽은 늘 '도구들 · 글자 크기' 순서 (틀 2, §4 자리 규칙)
            let tools = pageTitleBar.querySelector('.page-tools');
            if (!tools) { tools = document.createElement('div'); tools.className = 'page-tools'; pageTitleBar.appendChild(tools); }
            tools.appendChild(ctrl);
            // Initialize font size on the main content area
            const targetSel = isCallroom ? '.callroom-dashboard' : '.record-dashboard';
            prInitFontSize(targetSel);
        }
    }
});

// ============================================================
// LOADING SPINNER (wrap global fetch — debounced to avoid flicker)
// ============================================================
window.prShowLoading = function() { const el = document.getElementById('pr-loading'); if (el) el.classList.add('show'); };
window.prHideLoading = function() { const el = document.getElementById('pr-loading'); if (el) el.classList.remove('show'); };
(function() {
    let activeReqs = 0;
    let showTimer = null;
    let safetyTimer = null;
    const DEBOUNCE_MS = 300;
    const SAFETY_MS = 8000; // force hide after 8s max
    const origFetch = window.fetch;
    function clearAll() {
        activeReqs = 0;
        if (showTimer) { clearTimeout(showTimer); showTimer = null; }
        if (safetyTimer) { clearTimeout(safetyTimer); safetyTimer = null; }
        prHideLoading();
    }
    window.fetch = function() {
        activeReqs++;
        if (activeReqs === 1 && !showTimer) {
            showTimer = setTimeout(() => { if (activeReqs > 0) prShowLoading(); showTimer = null; }, DEBOUNCE_MS);
            // Safety: force hide after SAFETY_MS no matter what
            if (safetyTimer) clearTimeout(safetyTimer);
            safetyTimer = setTimeout(clearAll, SAFETY_MS);
        }
        return origFetch.apply(this, arguments)
            .then(function(r) { return r; })
            .catch(function(e) { throw e; })
            .finally(function() {
                activeReqs--;
                if (activeReqs <= 0) clearAll();
            });
    };
})();

// ============================================================
// FONT SIZE CONTROL (A+/A-) — for callroom & record pages
// ============================================================
window.prInitFontSize = function(targetSelector) {
    const STEPS = [100, 110, 120, 130, 140, 150];
    const KEY = 'pr-font-zoom';
    let currentIdx = STEPS.indexOf(parseInt(localStorage.getItem(KEY)) || 100);
    if (currentIdx < 0) currentIdx = 0;

    function apply() {
        const pct = STEPS[currentIdx];
        localStorage.setItem(KEY, pct);
        const target = document.querySelector(targetSelector);
        if (target) target.style.zoom = (pct / 100);
        const label = document.querySelector('.font-size-label');
        if (label) label.textContent = pct + '%';
    }

    window.prFontUp = function() { if (currentIdx < STEPS.length - 1) { currentIdx++; apply(); } };
    window.prFontDown = function() { if (currentIdx > 0) { currentIdx--; apply(); } };
    window.prFontReset = function() { currentIdx = 0; apply(); };

    apply();
};

// ============================================================
// OFFLINE SYNC CONFLICT MODAL — 운영진 기록과 충돌해서 거부된 항목 표시
// ============================================================
// 서버가 거부한 오프라인 입력 목록. 심판이 '무엇이' 반영되지 않았는지 알아야 다시 입력할 수 있다.
function _showDroppedModal(dropped) {
    const existing = document.getElementById('pr-dropped-modal'); if (existing) existing.remove();
    const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const valueOf = b => {
        if (!b || typeof b !== 'object') return '-';
        if (b.result_mark != null) return `높이 ${b.bar_height}m ${b.attempt_number || '?'}차 → ${b.result_mark || '(지움)'}`;
        if (b.distance_meters != null) return `거리 ${b.distance_meters}m${b.attempt_number ? ` (${b.attempt_number}차)` : ''}`;
        if (b.time_seconds != null) return `시간 ${b.time_seconds}초`;
        if (b.status_code != null) return `상태 ${b.status_code || '(해제)'}`;
        if (b.wind != null) return `풍속 ${b.wind}`;
        if (b.status != null) return `소집 상태 ${b.status}`;
        if (b.barcode != null) return `소집 출석 ${b.barcode}`;
        if (b.memo != null) return `메모 "${b.memo}"`;
        if (b.manual_rank !== undefined) return `수동 순위 ${b.manual_rank}`;
        return '-';
    };
    const when = t => { try { return new Date(t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (e) { return ''; } };
    const rows = dropped.map(d => `<div style="border:1px solid #f0d4d4;border-radius:8px;padding:10px 12px;margin-bottom:8px;background:#fff;">
        <div style="font-weight:700;color:#4A4743;font-size:14px;">${esc(valueOf(d.body))}</div>
        <div style="font-size:12px;color:#6B6862;margin-top:3px;">입력 ${esc(when(d.offline_input_at))}${d.body && d.body.event_entry_id ? ` · 선수 항목 #${esc(d.body.event_entry_id)}` : ''}</div>
        <div style="font-size:12px;color:#B4232C;margin-top:3px;">사유: ${esc(d.error || ('서버 응답 ' + d.status))}</div></div>`).join('');
    const overlay = document.createElement('div');
    overlay.id = 'pr-dropped-modal';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px;';
    overlay.innerHTML = `<div style="background:#fff;border-radius:12px;max-width:560px;width:100%;max-height:80vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,.3);">
        <div style="padding:18px 20px;background:#F9E3E5;border-bottom:1px solid #f5c6c0;">
            <div style="font-size:18px;font-weight:700;color:#B4232C;">반영되지 않은 입력 ${dropped.length}건</div>
            <div style="font-size:13px;color:#B4232C;margin-top:6px;line-height:1.5;">연결이 끊긴 동안 입력한 아래 값은 서버가 받아들이지 않아 <b>저장되지 않았습니다.</b> 화면의 값을 확인하고 필요하면 다시 입력하세요.</div>
        </div>
        <div style="padding:14px 20px;overflow-y:auto;flex:1;background:#FAF9F6;">${rows}</div>
        <div style="padding:14px 20px;border-top:1px solid #E4E1DA;text-align:right;"><button type="button" id="pr-dropped-modal-close" style="padding:10px 24px;background:#2d9d78;color:#fff;border:none;border-radius:6px;font-size:14px;font-weight:600;cursor:pointer;">확인</button></div>
    </div>`;
    document.body.appendChild(overlay);
    document.getElementById('pr-dropped-modal-close').addEventListener('click', () => overlay.remove());
}

function _showConflictModal(conflicts) {
    if (!Array.isArray(conflicts) || conflicts.length === 0) return;

    // 기존 모달 있으면 제거
    const existing = document.getElementById('pr-conflict-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'pr-conflict-modal';
    overlay.style.cssText = `
        position: fixed; inset: 0; z-index: 100000;
        background: rgba(0,0,0,0.6); display: flex;
        align-items: center; justify-content: center;
        padding: 16px;
    `;

    const formatValue = (v) => {
        if (!v) return '-';
        if (v.result_mark) return `높이 ${v.bar_height || '?'}m ${v.attempt_number || '?'}차 → ${v.result_mark}`;
        if (v.distance_meters != null) return `거리 ${v.distance_meters}m${v.attempt_number ? ` (${v.attempt_number}차)` : ''}`;
        if (v.time_seconds != null) return `시간 ${v.time_seconds}초`;
        if (v.status_code) return `상태 ${v.status_code}`;
        if (v.wind !== undefined) return `풍속 ${v.wind == null || v.wind === '' ? '(없음)' : v.wind}`;
        if (v.status) return `소집 상태 ${{ registered: '미확인', checked_in: '출석', no_show: '결석' }[v.status] || v.status}`;
        return JSON.stringify(v);
    };

    const items = conflicts.map((c, i) => `
        <div style="border:1px solid #E4E1DA; border-radius:8px; padding:12px; margin-bottom:10px; background:#fff;">
            <div style="font-weight:600; color:#B4232C; margin-bottom:6px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#d97706;" class="ui-emoji"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> 항목 ${i+1}</div>
            <div style="font-size:13px; color:#5F5C56; margin-bottom:4px;"><b>경로:</b> ${c.url || '-'}</div>
            <div style="font-size:13px; color:#6B6862; margin-bottom:4px;"><b>오프라인 입력값 (거부됨):</b> ${formatValue(c.rejected_offline_value)}</div>
            <div style="font-size:13px; color:#17723F;"><b>운영진 기록 (유지됨):</b> ${formatValue(c.server_value)}</div>
        </div>
    `).join('');

    overlay.innerHTML = `
        <div style="background:#fff; border-radius:12px; max-width:560px; width:100%; max-height:80vh; display:flex; flex-direction:column; overflow:hidden; box-shadow:0 10px 40px rgba(0,0,0,0.3);">
            <div style="padding:18px 20px; background:#FEF6DC; border-bottom:1px solid #EBD896;">
                <div style="font-size:18px; font-weight:700; color:#8A5A00;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:#d97706;" class="ui-emoji"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> 오프라인 동기화 — 충돌 알림</div>
                <div style="font-size:13px; color:#8A5A00; margin-top:6px; line-height:1.5;">
                    아래 ${conflicts.length}건의 오프라인 입력값은 <b>운영진이 그 사이에 입력한 기록</b>이 우선되어 <b>적용되지 않았습니다.</b><br>
                    필요시 운영진 기록을 확인하고 수동으로 다시 입력해주세요.
                </div>
            </div>
            <div style="padding:14px 20px; overflow-y:auto; flex:1;">
                ${items}
            </div>
            <div style="padding:14px 20px; border-top:1px solid #E4E1DA; text-align:right; background:#FAF9F6;">
                <button type="button" id="pr-conflict-modal-close" style="padding:10px 24px; background:#2d9d78; color:#fff; border:none; border-radius:6px; font-size:14px; font-weight:600; cursor:pointer;">확인</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);
    document.getElementById('pr-conflict-modal-close').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
}

// ============================================================
// 앱 설치 유도 배너 (홈·대시보드) — 링크로 들어온 모바일 브라우저 사용자에게만
//   · 앱(standalone/TWA)에서 열었으면 표시 안 함
//   · iOS Safari 는 <meta name="apple-itunes-app"> 의 시스템 Smart App Banner 가 뜨므로 중복 표시 안 함
//   · 닫으면 7일간 숨김 (localStorage). 데스크톱은 표시 안 함.
// ============================================================
(function () {
    const STORE = {
        android: 'https://play.google.com/store/apps/details?id=com.pacerise.node',
        ios: 'https://apps.apple.com/kr/app/pace-rise-node/id6784736644',
    };
    const DISMISS_KEY = 'pr_app_banner_dismissed_at';
    const DISMISS_DAYS = 7;

    function shouldShow() {
        const p = location.pathname;
        const onHome = p === '/' || p === '/index.html';
        const onDash = p === '/dashboard.html' || p.startsWith('/e/');
        if (!onHome && !onDash) return false;
        const ua = navigator.userAgent || '';
        const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        const isAndroid = /Android/.test(ua);
        if (!isIOS && !isAndroid) return false;
        // 이미 앱으로 보는 중
        try { if (window.matchMedia('(display-mode: standalone)').matches) return false; } catch (e) {}
        if (navigator.standalone === true) return false;
        if ((document.referrer || '').startsWith('android-app://')) return false;
        // iOS Safari 본체 → 시스템 Smart App Banner 에 맡김 (인앱 브라우저·Chrome 등은 자체 배너)
        if (isIOS && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|KAKAOTALK|NAVER|Instagram|Line\/|whale|DaumApps|FBAN|FBAV/i.test(ua)) return false;
        try {
            const t = parseInt(localStorage.getItem(DISMISS_KEY) || '0', 10);
            if (t && Date.now() - t < DISMISS_DAYS * 86400000) return false;
        } catch (e) {}
        return true;
    }

    function render() {
        const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        const href = isIOS ? STORE.ios : STORE.android;
        const css = document.createElement('style');
        css.textContent = `
            .pr-app-banner { position: fixed; left: 0; right: 0; bottom: 0; z-index: 9500; display: flex; align-items: center; gap: 10px;
                padding: 10px 12px; padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px));
                background: #fff; border-top: 1px solid #EFC9BF; box-shadow: 0 -6px 20px rgba(38,35,36,.10);
                font-family: 'Noto Sans KR', 'Apple SD Gothic Neo', sans-serif; }
            .pr-app-banner img { width: 40px; height: 40px; border-radius: 10px; flex: 0 0 auto; }
            .pr-app-banner .t { flex: 1 1 auto; min-width: 0; line-height: 1.3; }
            .pr-app-banner .t b { display: block; font-size: 13px; color: #0E0E10; letter-spacing: -0.01em; }
            .pr-app-banner .t span { display: block; font-size: 12px; color: #6B6862; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .pr-app-banner .get { flex: 0 0 auto; background: #C24A2E; color: #fff; font-size: 13px; font-weight: 700; padding: 8px 14px; border-radius: 999px; text-decoration: none; letter-spacing: .02em; }
            .pr-app-banner .x { flex: 0 0 auto; width: 30px; height: 30px; border: none; background: none; color: #6B6862; font-size: 20px; line-height: 1; cursor: pointer; padding: 0; }
            body.pr-app-banner-on { padding-bottom: 64px; }
            body.pr-app-banner-on .events-scroll { padding-bottom: 72px; }
        `;
        document.head.appendChild(css);
        const el = document.createElement('div');
        el.className = 'pr-app-banner';
        el.setAttribute('role', 'complementary');
        el.innerHTML = `<img src="/icons/icon-192.png" alt="">
            <div class="t"><b>PACE RISE : Node 앱</b><span>실시간 기록 알림 · 더 빠른 결과 확인</span></div>
            <a class="get" href="${href}" target="_blank" rel="noopener">앱 받기</a>
            <button type="button" class="x pr-close" aria-label="닫기"><svg class="ui-icon" viewBox="0 0 48 48" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" aria-hidden="true"><path d="M12 12l24 24M36 12L12 36"/></svg></button>`;
        el.querySelector('.x').addEventListener('click', () => {
            try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (e) {}
            el.remove();
            document.body.classList.remove('pr-app-banner-on');
        });
        el.querySelector('.get').addEventListener('click', () => {
            try { if (typeof gtag === 'function') gtag('event', 'app_banner_click', { platform: isIOS ? 'ios' : 'android', page: location.pathname }); } catch (e) {}
        });
        document.body.appendChild(el);
        document.body.classList.add('pr-app-banner-on');
    }

    document.addEventListener('DOMContentLoaded', () => { try { if (shouldShow()) render(); } catch (e) { /* 배너는 실패해도 페이지에 영향 없음 */ } });
})();

// ============================================================
// 마우스 드래그 스크롤 (전 페이지 공통)
//   손가락으로 끄는 것처럼, 마우스로 눌러 끌어도 가로/세로로 넘치는 상자가 따라온다.
//   대상: 눌린 지점에서 위로 올라가며 처음 만나는 overflow auto/scroll 이고 실제로 넘치는 요소.
//   입력창·링크·select 위에서 시작한 드래그는 무시(기존 동작 유지). 버튼 위 시작은 허용(드래그면 click 삼킴). 4px 이상 움직였을 때만 드래그로 간주,
//   드래그 뒤 따라오는 click 은 한 번 삼킨다(셀 클릭 오작동 방지).
// ============================================================
(function () {
    if (typeof document === 'undefined') return;
    // 버튼 위에서 시작한 드래그도 허용 (버튼은 click 으로만 동작하고, 드래그면 click 을 삼키므로 안전) — 표가 버튼으로 가득한 높이뛰기 표 대응
    const SKIP = /^(INPUT|TEXTAREA|SELECT|A|LABEL)$/;
    function scrollBoxFrom(el) {
        for (let n = el; n && n !== document.body; n = n.parentElement) {
            if (n.nodeType !== 1) continue;
            const cs = getComputedStyle(n);
            const ox = /(auto|scroll)/.test(cs.overflowX), oy = /(auto|scroll)/.test(cs.overflowY);
            if ((ox && n.scrollWidth > n.clientWidth + 1) || (oy && n.scrollHeight > n.clientHeight + 1)) return n;
        }
        return null;
    }
    let box = null, sx = 0, sy = 0, sl = 0, st = 0, dragged = false;
    document.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;
        const t = e.target;
        if (!t || SKIP.test(t.tagName) || t.closest('input,textarea,select,a,label,[contenteditable="true"]')) return;
        box = scrollBoxFrom(t); if (!box) return;
        sx = e.clientX; sy = e.clientY; sl = box.scrollLeft; st = box.scrollTop; dragged = false;
    });
    document.addEventListener('mousemove', function (e) {
        if (!box) return;
        const dx = e.clientX - sx, dy = e.clientY - sy;
        if (!dragged && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
        if (!dragged) { dragged = true; document.documentElement.classList.add('is-drag-scrolling'); }
        box.scrollLeft = sl - dx; box.scrollTop = st - dy;
        e.preventDefault();
    });
    function end() {
        if (!box) return;
        box = null;
        document.documentElement.classList.remove('is-drag-scrolling');
        if (dragged) {
            // 드래그로 끝난 mouseup 뒤의 click 한 번 삼키기
            const swallow = ev => { ev.stopPropagation(); ev.preventDefault(); document.removeEventListener('click', swallow, true); };
            document.addEventListener('click', swallow, true);
            setTimeout(() => document.removeEventListener('click', swallow, true), 300);
        }
    }
    document.addEventListener('mouseup', end);
    document.addEventListener('mouseleave', end);
})();

// ============================================================
// 파일 끌어다 놓기 — 모든 파일 선택 칸 공통 (2026-09 사용성 점검)
//   업로드 칸 31곳 중 끌어다 놓기가 되는 곳은 3곳뿐이었다. 칸마다 따로 만들지 않고 여기서 한 번에 처리한다:
//   파일을 끌고 들어오면 마우스 아래에서 위로 올라가며 '파일 선택 칸이 정확히 하나 들어 있는 영역'을 찾고, 놓으면 그 칸에 파일을 넣은 뒤
//   change 이벤트를 낸다 → 기존 업로드 코드(버튼·미리보기)는 그대로 동작한다. 자체 드롭 영역(.txt/.lif/기록카드)은 이벤트 전파를 막으므로 영향 없음.
//   영역 밖에 놓으면 브라우저가 그 파일을 열어 작업 중인 화면이 날아가는데, 그것도 막는다.
// ============================================================
(function () {
    if (typeof document === 'undefined' || window.__prFileDrop) return;
    window.__prFileDrop = true;
    const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    function findInput(target) {
        for (let el = target; el && el !== document.documentElement; el = el.parentElement) {
            if (el.matches && el.matches('input[type=file]')) return el.disabled ? null : el;
            const list = el.querySelectorAll ? el.querySelectorAll('input[type=file]:not([disabled])') : [];
            if (list.length === 1) return list[0];
            if (list.length > 1) return null;          // 여러 칸이 든 큰 영역 — 어느 칸인지 알 수 없다
        }
        return null;
    }
    const accepts = (input, file) => {
        const acc = (input.getAttribute('accept') || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        if (!acc.length) return true;
        const name = file.name.toLowerCase(), type = (file.type || '').toLowerCase();
        return acc.some(a => a.startsWith('.') ? name.endsWith(a) : a.endsWith('/*') ? type.startsWith(a.slice(0, -1)) : type === a);
    };
    let marked = null;
    const zoneOf = input => { let z = input.parentElement; if (z && z.tagName === 'LABEL' && z.parentElement) z = z.parentElement; return z || input; };
    const unmark = () => { if (marked) { marked.style.outline = marked._prOutline || ''; marked.style.outlineOffset = ''; marked = null; } };
    const mark = z => { if (marked === z) return; unmark(); marked = z; z._prOutline = z.style.outline; z.style.outline = '2px dashed #0e7c66'; z.style.outlineOffset = '3px'; };

    document.addEventListener('dragover', e => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        const input = findInput(e.target);
        if (input) { e.dataTransfer.dropEffect = 'copy'; mark(zoneOf(input)); } else { e.dataTransfer.dropEffect = 'none'; unmark(); }
    });
    document.addEventListener('dragleave', e => { if (!e.relatedTarget) unmark(); });
    document.addEventListener('drop', e => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        unmark();
        const input = findInput(e.target);
        if (!input) return;
        let files = Array.from(e.dataTransfer.files || []);
        const bad = files.filter(f => !accepts(input, f));
        files = files.filter(f => accepts(input, f));
        if (!files.length) { showToast(`이 칸에는 ${input.getAttribute('accept') || '해당 형식의'} 파일만 올릴 수 있습니다`, 'error', 4000); return; }
        if (!input.multiple) files = files.slice(0, 1);
        try {
            const dt = new DataTransfer();
            files.forEach(f => dt.items.add(f));
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            if (bad.length) showToast(`형식이 맞지 않는 ${bad.length}개 파일은 제외했습니다`, 'warning', 3500);
        } catch (err) { showToast('이 브라우저에서는 끌어다 놓기를 쓸 수 없습니다 — 파일 선택 버튼을 이용하세요', 'warning', 4000); }
    });
})();

// ============================================================
// 안내창 (uiAlert) — 브라우저 기본 alert() 대체 (2026-09 사용성 점검)
//   기본 alert 은 브라우저마다 모양이 다르고 주소(도메인)가 제목으로 뜨며, 태블릿 전체화면(PWA)에서는 화면이 멈춘 것처럼 보인다.
//   같은 모양의 안내창으로 통일한다. 내용에 '실패·오류·없습니다' 등이 있으면 경고색. Enter/Esc/바깥 클릭으로 닫힌다.
//   ※ 화면을 멈추지 않는다(비차단). 알림 직후 페이지를 옮기는 곳은 기본 alert 을 그대로 쓴다.
// ============================================================
function uiAlert(message, opts) {
    opts = opts || {};
    const text = String(message == null ? '' : message);
    const isErr = opts.type ? opts.type === 'error' : /실패|오류|없습니다|않습니다|않았습니다|할 수 없|차단|필수|하세요|해주세요/.test(text);
    return new Promise(resolve => {
        const prev = document.getElementById('pr-ui-alert'); if (prev) prev.remove();
        const ov = document.createElement('div');
        ov.id = 'pr-ui-alert';
        ov.setAttribute('role', 'alertdialog'); ov.setAttribute('aria-modal', 'true');
        ov.style.cssText = 'position:fixed;inset:0;z-index:100002;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px;';
        const box = document.createElement('div');
        box.style.cssText = 'background:#fff;border-radius:12px;max-width:420px;width:100%;box-shadow:0 10px 40px rgba(0,0,0,.3);overflow:hidden;';
        const body = document.createElement('div');
        body.style.cssText = `padding:22px 22px 16px;font-size:16px;line-height:1.6;color:#0E0E10;white-space:pre-wrap;word-break:keep-all;border-top:3px solid ${isErr ? '#B4232C' : '#0E0E10'};`;   // 색은 의미에만: 오류 = 크림슨, 그 밖은 트랙 블랙
        body.textContent = text;
        const foot = document.createElement('div');
        foot.style.cssText = 'padding:0 16px 16px;display:flex;justify-content:flex-end;';
        const ok = document.createElement('button');
        ok.type = 'button'; ok.textContent = '확인';
        ok.style.cssText = 'padding:10px 28px;background:#C24A2E;color:#fff;border:none;border-radius:6px;font-size:14px;font-weight:700;cursor:pointer;min-height:44px;';   // 주 버튼 = 타탄 (초록 채움은 쓰지 않는다 — DESIGN_SYSTEM §5)
        foot.appendChild(ok); box.appendChild(body); box.appendChild(foot); ov.appendChild(box);
        const close = () => { document.removeEventListener('keydown', onKey, true); ov.remove(); resolve(); };
        const onKey = e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
        ok.addEventListener('click', close);
        ov.addEventListener('click', e => { if (e.target === ov) close(); });
        document.addEventListener('keydown', onKey, true);
        (document.body || document.documentElement).appendChild(ov);
        try { ok.focus(); } catch (e) {}
    });
}

// ============================================================
// 확인창 · 입력창 (uiConfirm / uiPrompt) — 브라우저 기본 confirm()/prompt() 대체 (2026-09 사용성 점검)
//   규칙: 버튼은 오른쪽 정렬 '취소 · 확인'. 삭제·초기화처럼 되돌리기 어려운 작업은 확인 버튼이 빨강이고 처음 초점이 '취소'에 있다(Enter 를 연타해도 실행되지 않게).
//   Esc = 취소. 반환: uiConfirm → true/false, uiPrompt → 문자열 / 취소 시 null (기본 prompt 와 동일)
//   ※ await 로 쓴다. 동기 함수 안(예: confirmCompletedEdit)에서는 기본 confirm 을 그대로 쓴다.
// ============================================================
function _uiDialog(kind, message, opts) {
    opts = opts || {};
    const text = String(message == null ? '' : message);
    const danger = opts.danger != null ? !!opts.danger : /삭제|초기화|되돌릴 수 없|복구할 수 없|덮어|제거|지웁|지워|폐기|강제/.test(text);
    return new Promise(resolve => {
        const prev = document.getElementById('pr-ui-dialog'); if (prev) prev.remove();
        const ov = document.createElement('div');
        ov.id = 'pr-ui-dialog'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true');
        ov.style.cssText = 'position:fixed;inset:0;z-index:100002;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px;';
        const box = document.createElement('div');
        box.style.cssText = 'background:#fff;border-radius:12px;max-width:440px;width:100%;box-shadow:0 10px 40px rgba(0,0,0,.3);overflow:hidden;';
        const body = document.createElement('div');
        body.style.cssText = `padding:22px 22px 14px;font-size:16px;line-height:1.6;color:#0E0E10;white-space:pre-wrap;word-break:keep-all;border-top:3px solid ${danger ? '#B4232C' : '#0E0E10'};`;
        body.textContent = text;
        box.appendChild(body);
        let input = null;
        if (kind === 'prompt') {
            input = document.createElement('input');
            input.type = opts.inputType || (/키를 입력|비밀번호|암호/.test(text) ? 'password' : 'text');      // 키·비밀번호는 화면에 드러나지 않게 input.value = opts.defaultValue == null ? '' : String(opts.defaultValue);
            input.style.cssText = 'display:block;width:calc(100% - 44px);margin:0 22px 14px;padding:10px 12px;font-size:16px;border:1px solid #D6D3CB;border-radius:8px;box-sizing:border-box;';
            box.appendChild(input);
        }
        const foot = document.createElement('div');
        foot.style.cssText = 'padding:0 16px 16px;display:flex;justify-content:flex-end;gap:8px;';
        const mk = (label, primary) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
            b.style.cssText = `padding:10px 22px;border-radius:6px;font-size:14px;font-weight:700;cursor:pointer;min-height:44px;` + (primary ? `background:${danger ? '#B4232C' : '#C24A2E'};color:#fff;border:none;` : 'background:#fff;color:#4A4743;border:1px solid #D6D3CB;'); return b; };
        const cancel = mk(opts.cancelText || '취소', false), ok = mk(opts.okText || '확인', true);
        foot.appendChild(cancel); foot.appendChild(ok); box.appendChild(foot); ov.appendChild(box);
        const done = v => { document.removeEventListener('keydown', onKey, true); ov.remove(); resolve(v); };
        const accept = () => done(kind === 'prompt' ? input.value : true);
        const reject = () => done(kind === 'prompt' ? null : false);
        const onKey = e => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); reject(); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); (document.activeElement === cancel) ? reject() : accept(); }
        };
        ok.addEventListener('click', accept); cancel.addEventListener('click', reject);
        document.addEventListener('keydown', onKey, true);
        (document.body || document.documentElement).appendChild(ov);
        try { if (input) { input.focus(); input.select(); } else (danger ? cancel : ok).focus(); } catch (e) {}
    });
}
function uiConfirm(message, opts) { return _uiDialog('confirm', message, opts); }
function uiPrompt(message, defaultValue, opts) { return _uiDialog('prompt', message, Object.assign({ defaultValue }, opts || {})); }

// ── GA 쿠키 동의 배너 (2026-10-12): EU/EEA·영국·스위스 조직 호스트(/ga.js 가 PACE_GA_NEEDS_CONSENT=true) 에서 동의 전엔 GA 를 싣지 않는다 ──
(function () {
    function show() {
        if (!window.PACE_GA_NEEDS_CONSENT || document.getElementById('pr-consent')) return;
        try { if (localStorage.getItem('pace_ga_consent') != null) return; } catch (e) { return; }
        const bar = document.createElement('div'); bar.id = 'pr-consent';
        bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:9998;background:#1B1B1E;color:#F4F3EF;border-radius:10px;padding:12px 14px;font-size:13px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;box-shadow:0 6px 24px rgba(0,0,0,.25)';
        bar.innerHTML = '<span style="flex:1;min-width:200px;">이 사이트는 이용 통계를 위해 Google Analytics 쿠키를 씁니다. 동의하면 통계가 수집되고, 거부해도 모든 기능을 쓸 수 있습니다. <a href="/privacy.html" style="color:#F4F3EF;text-decoration:underline;">개인정보 처리방침</a></span>' +
            '<button type="button" id="pr-consent-no" style="background:transparent;color:#F4F3EF;border:1px solid #8A867E;border-radius:999px;padding:6px 14px;cursor:pointer;">거부</button>' +
            '<button type="button" id="pr-consent-yes" style="background:#F4F3EF;color:#0E0E10;border:0;border-radius:999px;padding:6px 16px;font-weight:700;cursor:pointer;">동의</button>';
        document.body.appendChild(bar);
        const done = v => { try { localStorage.setItem('pace_ga_consent', v); } catch (e) {} bar.remove(); if (v === '1' && typeof window.PACE_GA_LOAD === 'function') window.PACE_GA_LOAD(); };
        document.getElementById('pr-consent-yes').onclick = () => done('1');
        document.getElementById('pr-consent-no').onclick = () => done('0');
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show); else show();
})();
