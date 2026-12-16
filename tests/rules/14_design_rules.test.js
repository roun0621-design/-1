/**
 * [디자인 틀] 정적 규칙 (docs/DESIGN_SYSTEM.md §1 글자 · §2 기호 · §3 색 · §5 버튼) — 2026-12-17
 *   화면 UI 소스에 틀을 어기는 선언이 다시 들어오지 않게 못 박는다. 브라우저 없이 소스만 본다.
 *   (실제로 그려진 화면을 재는 것은 scripts/design/audit.js — 67개 화면의 계산된 스타일)
 *
 *   ① 글자 크기 12px 미만 금지 — 2026-12-17 점검에서 보이는 글자의 44.7% 가 10~11px 이었다(금지 규칙이 있는데도).
 *      제외: 인쇄 창(종이 크기 기준) · 이미지 생성(1080px 캔버스) · 방송 오버레이(1920 화면)
 *   ② 글자색은 팔레트 값만 — 차가운 회색(#6b7280 …)과 제각각인 빨강·초록·주황을 다시 쓰지 않는다
 *   ③ 글자 기호로 그린 아이콘 금지 — 트리(├ └) · 세모(▼ ▲ ▶ ◀). uiChevron() · uiDot() · PaceIcons 를 쓴다
 *   ④ 쓰는 CSS 변수는 어딘가에 정의돼 있다 (정의 없는 var(--primary) 는 테두리·배경이 조용히 사라진다)
 *   ⑤ 주 버튼은 타탄, hover 도 타탄 계열 — 옛 초록·파랑 hover 찌꺼기가 없다
 *   ⑥ 닫힌 모바일 메뉴는 그림자를 그리지 않는다 (모든 화면 오른쪽 끝에 회색 띠로 비쳤다)
 */
const fs = require('fs'), path = require('path');
const PUB = path.join(__dirname, '..', '..', 'public');
const FILES = ['styles.css', 'admin.css', 'lib/responsive.css', 'index.html', 'dashboard.html', 'results.html', 'record.html', 'callroom.html', 'login.html', 'open.html', 'privacy.html', 'oplog.html', 'account.html', 'event-record.html',
    'display-manage.html', 'admin.html', 'monitor.html', 'callroom-monitor.html', 'dashboard.js', 'results.js', 'common.js', 'record.js', 'callroom.js', 'record-fieldpad.js', 'field-card-upload.js', 'i18n.js', 'push.js'];
const read = f => fs.readFileSync(path.join(PUB, f), 'utf8');

/** 검사에서 빼는 줄: 인쇄 창(printWin.document.write … close) 안 · 주석만 있는 줄 */
function lines(file) {
    const out = []; let inPrint = false;
    read(file).split('\n').forEach((text, i) => {
        if (/printWin\.document\.write\(/.test(text)) inPrint = true;
        const skip = inPrint || /^\s*(\/\/|\*|\/\*)/.test(text);
        if (/printWin\.document\.close\(\)/.test(text)) inPrint = false;
        if (!skip) out.push({ n: i + 1, text });
    });
    return out;
}
const where = (file, l) => `${file}:${l.n}  ${l.text.trim().slice(0, 110)}`;

describe('① 글자 크기 — 12px 미만 금지', () => {
    it('화면 UI 소스에 font-size 가 12px 미만인 선언이 없다', () => {
        const bad = [];
        for (const f of FILES) for (const l of lines(f)) {
            const re = /font-size:\s*(\d+(?:\.\d+)?)px/g; let m;
            while ((m = re.exec(l.text))) if (parseFloat(m[1]) < 12) bad.push(where(f, l));
        }
        expect(bad).toEqual([]);
    });
    it('6단계 변수가 정의돼 있다 (12 · 13 · 14 · 16 · 20 · 28)', () => {
        const css = read('styles.css');
        for (const [k, v] of [['--fs-caption', 12], ['--fs-sub', 13], ['--fs-body', 14], ['--fs-title', 16], ['--fs-screen', 20], ['--fs-kpi', 28]]) expect(css).toMatch(new RegExp(k + ':\\s*' + v + 'px'));
    });
});

describe('② 글자색 — 팔레트 값만', () => {
    // 예전에 쓰이던 값들(2026-12-17 에 팔레트 값으로 모았다). 아이콘(svg.ui-emoji)의 색은 예외.
    const OLD = ['#111827', '#1f2937', '#1f2328', '#374151', '#4b5563', '#475569', '#6b7280', '#64748b', '#9ca3af', '#94a3b8', '#b0b8c4', '#d1d5db', '#cbd5e1',
        '#333', '#444', '#555', '#666', '#777', '#888', '#999', '#aaa', '#bbb', '#ccc',
        '#dc2626', '#c0392b', '#ef4444', '#c62828', '#e53935', '#e53e3e', '#b91c1c', '#991b1b', '#f44336',
        '#16a34a', '#2e7d32', '#27ae60', '#166534', '#15803d', '#22c55e',
        '#d97706', '#92400e', '#f59e0b', '#b45309'];
    it('차가운 회색 · 제각각인 의미색을 글자색으로 쓰지 않는다', () => {
        const re = new RegExp('(^|[^-\\w])color:\\s*(' + OLD.map(h => h.replace('#', '\\#')).join('|') + ')\\b(?![0-9a-fA-F])([^<>]{0,24})', 'gi');
        const bad = [];
        for (const f of FILES) {
            if (f === 'open.html') continue;                       // 앱 열기 안내 — 어두운 바탕 화면이라 밝은 회색을 쓴다
            for (const l of lines(f)) { re.lastIndex = 0; let m; while ((m = re.exec(l.text))) if (!/class="ui-emoji"/.test(m[3])) bad.push(where(f, l)); }
        }
        expect(bad).toEqual([]);
    });
    it('보조 글자 토큰은 Line White 바탕에서 4.5:1 이상', () => {
        const css = read('styles.css');
        const lum = h => { const c = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
        const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
        const token = name => (css.match(new RegExp(name + ':\\s*(#[0-9a-fA-F]{6})')) || [])[1];
        const bg = token('--bg');
        expect(bg).toBeTruthy();
        for (const t of ['--text-strong', '--text-muted', '--text-light']) { expect(token(t)).toBeTruthy(); expect(ratio(token(t), bg)).toBeGreaterThanOrEqual(4.5); expect(ratio(token(t), '#ffffff')).toBeGreaterThanOrEqual(4.5); }
        for (const t of ['--danger', '--success', '--warning-text']) expect(ratio(token(t), '#ffffff')).toBeGreaterThanOrEqual(4.5);
    });
});

describe('③ 글자 기호로 그린 아이콘 금지', () => {
    it('트리 기호(├ └)와 세모(▼ ▲ ▶ ◀)가 UI 소스에 없다', () => {
        const bad = [];
        for (const f of FILES) for (const l of lines(f)) {
            const code = l.text.replace(/\/\/.*$/, '');           // 줄 끝 주석은 뺀다(설명에 기호가 나올 수 있다)
            if (/[├└▼▲▶◀]|\\u25B[26C]|\\u25C0|&#96(?:50|54|60|64);/.test(code)) bad.push(where(f, l));
        }
        expect(bad).toEqual([]);
    });
    it('공통 도우미가 있다 — uiChevron · uiDot · uiIcon, 그리고 PaceIcons 의 꺾쇠·깃발', () => {
        const c = read('common.js');
        for (const fn of ['function uiChevron(', 'function uiDot(', 'function uiIcon(']) expect(c).toContain(fn);
        const icons = require(path.join(PUB, 'lib', 'icons.js'));
        for (const n of ['chevronDown', 'chevronRight', 'chevronLeft', 'chevronUp', 'flag', 'check', 'close']) expect(icons.names).toContain(n);
    });
});

describe('④ CSS 변수', () => {
    it('var(--이름) 으로 쓰는 변수는 어딘가에 정의돼 있다', () => {
        const all = FILES.concat(['brand/splash.js', 'overlay-scoreboard.html', 'overlay-lower-third.html', 'share-card.js', 'result-image.js']).filter(f => fs.existsSync(path.join(PUB, f))).map(read).join('\n');
        const used = new Set((all.match(/var\(--[a-z0-9-]+/g) || []).map(x => x.slice(4)));
        const defined = new Set((all.match(/--[a-z0-9-]+\s*:/g) || []).map(x => x.replace(/\s*:$/, '')));
        const missing = [...used].filter(v => !defined.has(v) && !['--font', '--font-base', '--ov-point'].includes(v));   // 기본값을 같이 주는 것(var(--x, 기본값))
        expect(missing).toEqual([]);
    });
});

describe('⑤ 버튼 · ⑥ 모바일 메뉴', () => {
    const css = read('styles.css');
    const layer = css.slice(css.indexOf('디자인 틀 정리 (2026-12-17)'));
    it('디자인 층이 맨 뒤에서 버튼 4종을 정한다 — 주 버튼 hover 는 타탄 계열', () => {
        expect(layer.length).toBeGreaterThan(500);
        expect(layer).toMatch(/\.btn-primary:hover:not\(:disabled\)[^{]*\{[^}]*var\(--green-hover\)/);
        expect(css).toMatch(/--green-hover:\s*#A63E26/i);
        expect(layer).toMatch(/\.btn\s*\{[^}]*min-height:\s*32px/);
        expect(layer).toMatch(/\.btn-danger[^{]*\{[^}]*background:\s*var\(--white\)/);        // 파괴 동작 = 빨강 아웃라인
        expect(layer).toMatch(/button, input, select, textarea, optgroup\s*\{\s*font-family:\s*inherit/);   // 폼 컨트롤도 본문 글꼴
    });
    it('닫힌 모바일 메뉴는 그림자가 없고 보이지 않는다 — 열렸을 때만', () => {
        expect(layer).toMatch(/\.mobile-menu\s*\{[^}]*box-shadow:\s*none[^}]*visibility:\s*hidden/);
        expect(layer).toMatch(/\.mobile-menu\.open\s*\{[^}]*visibility:\s*visible/);
    });
});
