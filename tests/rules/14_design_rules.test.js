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
 *
 *   틀 2 (2026-12-18, 사용자: "디자인틀도 바꾸고 싶어 — 더 고급스럽고 직관적으로", "12는 너무 커", "버튼 위치를 일체감 있게")
 *   ⑦ 미세 단계(10 · 11px)는 토큰(--fs-chip · --fs-chip-lg)으로만, 대시보드 종목 줄의 칩 · 라운드 버튼에만 쓴다
 *   ⑧ 조용한 면 — 카드 · 표의 --shadow 는 그림자가 아니라 1px 선
 *   ⑨ 색은 신호 — 출석은 초록(타탄 아님), 진행 중은 타탄
 *   ⑩ 같은 기능은 같은 자리 — 종목 머리(.ev-head) · 끝 줄(.ev-actions), 채움 버튼은 끝 줄 오른쪽 끝의 하나
 *   ⑪ 설정(관리) 카드의 저장은 끝 줄(.adm-foot)의 마지막 버튼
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

// ════════════════════════════════════════════════════════════════════════
// 틀 2 (2026-12-18)
// ════════════════════════════════════════════════════════════════════════
describe('⑦ 미세 단계 — 칩 전용 10 · 11px', () => {
    const CHIP = /(round-btn|card-chip|status-badge|spot-chip|ico-callroom|gender-badge|div-chip)/;
    it('토큰이 정의돼 있다 (--fs-chip 10px · --fs-chip-lg 11px)', () => {
        const css = read('styles.css');
        expect(css).toMatch(/--fs-chip:\s*10px/); expect(css).toMatch(/--fs-chip-lg:\s*11px/);
    });
    it('토큰은 대시보드 종목 줄의 칩 · 라운드 버튼에만 쓴다 (본문 · 표 · 설명 글자에는 쓰지 않는다)', () => {
        const bad = [];
        for (const f of FILES) {
            const src = read(f);
            if (!/var\(--fs-chip/.test(src)) continue;
            if (!['styles.css', 'dashboard.html', 'dashboard.js'].includes(f)) { bad.push(f + ': 이 파일에서는 미세 단계를 쓰지 않는다'); continue; }
            if (f.endsWith('.js')) { for (const l of lines(f)) if (/var\(--fs-chip/.test(l.text) && !CHIP.test(l.text)) bad.push(where(f, l)); continue; }
            // CSS(또는 HTML 의 <style>): 토큰을 쓰는 규칙의 선택자가 칩이어야 한다
            const css = f.endsWith('.html') ? (src.match(/<style[^>]*>[\s\S]*?<\/style>/g) || []).join('\n') : src;
            const re = /([^{}]+)\{([^{}]*)\}/g; let m;
            while ((m = re.exec(css))) if (/var\(--fs-chip/.test(m[2]) && !/^\s*:root\s*$/.test(m[1]) && !CHIP.test(m[1])) bad.push(f + ': ' + m[1].trim().slice(0, 80));
        }
        expect(bad).toEqual([]);
    });
});

describe('⑧ 조용한 면 · ⑨ 색은 신호', () => {
    const css = read('styles.css');
    const layer2 = css.slice(css.indexOf('디자인 틀 2 (2026-12-18)'));
    it('둘째 디자인 층이 맨 뒤에 있다', () => { expect(css.indexOf('디자인 틀 2 (2026-12-18)')).toBeGreaterThan(css.indexOf('디자인 틀 정리 (2026-12-17)')); expect(layer2.length).toBeGreaterThan(2000); });
    it('카드 · 표의 --shadow 는 1px 선이다 (떠 있는 것만 --shadow-md · --shadow-lg)', () => {
        expect(css).toMatch(/--shadow:\s*0 0 0 1px var\(--line\)/);
        expect(css).toMatch(/--shadow-lg:/);
    });
    it('출석은 초록 — 타탄 연한 바탕(분홍)을 쓰지 않는다', () => {
        expect(layer2).toMatch(/\.status-checked_in\s*\{[^}]*var\(--success-light\)[^}]*var\(--success\)/);
        const row = (layer2.match(/\.row-checked-in\s*\{([^}]*)\}/) || [])[1] || '';
        expect(row).toBeTruthy(); expect(row).not.toMatch(/green-light|F6E4DF/i);
        expect(layer2).toMatch(/\.btn-ok\s*\{[^}]*var\(--success\)/);
    });
    it('대시보드: 진행 중 칩은 타탄, 시간 칩은 중립', () => {
        const d = read('dashboard.html'), js = read('dashboard.js');
        expect(d).toMatch(/\.status-badge\.status-live\s*\{[^}]*#A63E26[^}]*#F6E4DF/);
        expect(js).toMatch(/const tBg = '#F1EFEA';/);
    });
});

describe('⑩ 같은 기능은 같은 자리 — 소집실 · 기록입력', () => {
    const css = read('styles.css'), cr = read('callroom.js'), rec = read('record.js');
    const fnBody = (src, name) => { const i = src.indexOf('function ' + name + '('); if (i < 0) return ''; const j = src.indexOf('\n}\n', i); return src.slice(i, j < 0 ? i + 4000 : j); };
    it('뼈대 컴포넌트가 정의돼 있다 — 종목 머리 · 종목 도구 · 입력 줄 · 끝 줄(왼쪽 | 오른쪽)', () => {
        for (const sel of ['.ev-head', '.ev-head-title', '.ev-tools', '.ev-bar', '.ev-actions', '.ev-actions-left', '.ev-actions-right', '.page-tools']) expect(css).toContain(sel + ' {');
    });
    it('소집실: 줄 동작에 채움 버튼이 없고, 소집 완료는 끝 줄 오른쪽에 있다', () => {
        const row = fnBody(cr, '_crRowActionsHtml');
        expect(row).toContain('btn-ok'); expect(row).not.toContain('btn-primary');
        const i = cr.indexOf('<div class="ev-actions">'); expect(i).toBeGreaterThan(0);
        const block = cr.slice(i, cr.indexOf('`}`;', i));
        expect(block).toMatch(/ev-actions-right[\s\S]*btn-primary[\s\S]*completeCallroom\(\)/);
        expect((block.match(/btn-primary/g) || []).length).toBe(1);
        expect(read('callroom.html')).not.toMatch(/btn-primary[^>]*openBatchCallroom/);       // 일괄 소집은 페이지 도구(아웃라인)
    });
    it('기록입력: 끝 줄은 한 곳에서 만든다 — 왼쪽 되돌리기 · 오른쪽 끝에 주 동작 하나', () => {
        const act = fnBody(rec, '_evActionsHTML');
        expect(act).toContain('ev-actions-left'); expect(act).toContain('ev-actions-right');
        expect((act.match(/btn-primary/g) || []).length).toBe(1);
        expect(act.indexOf('btn-danger')).toBeLessThan(act.indexOf('btn-primary'));
        expect(rec).not.toContain('function _buildCompleteUI(');
        // 종목 유형 넷 모두 같은 머리를 쓴다
        expect((rec.match(/_evHeadHTML\(evt/g) || []).length).toBeGreaterThanOrEqual(4);
        expect(rec).not.toContain('class="cr-detail-header"');
    });
    it('같은 기능을 두 번 두지 않는다 — 보기 전환(정렬 줄) · 대회 선택칸', () => {
        expect(rec).not.toMatch(/sort-toggle-bar" style=/);                                   // 정렬 줄은 조 탭 줄의 보기 전환 하나로
        expect(read('common.js')).toMatch(/function renderCompSelector[\s\S]{0,400}getElementById\('comp-info-bar'\)\) \{ container\.style\.display = 'none'; return; \}/);
    });
    it('저장 버튼은 색이 아니라 표식(.js-save-btn)으로 찾는다', () => {
        expect(rec).not.toContain("querySelector('.track-actions .btn-primary')");
        expect((rec.match(/querySelector\('\.track-actions \.js-save-btn'\)/g) || []).length).toBe(4);
    });
});

describe('⑪ 설정(관리) — 저장은 카드 끝 줄의 마지막 버튼', () => {
    const html = read('admin.html'), css = read('admin.css');
    it('폼 배치 컴포넌트가 정의돼 있다 — 구획 · 격자 · 항목 · 끝 줄', () => {
        for (const sel of ['.adm-sec', '.adm-sec-head b', '.adm-grid', '.adm-f', '.adm-foot']) expect(css).toContain('.admin-main ' + sel + ' {');
    });
    it('대회 정보 카드는 구획으로 나뉜다 (기본 정보 · 다른 언어 이름 · 운영 · 분류 · 영상)', () => {
        const i = html.indexOf('id="card-comp-edit"'); const card = html.slice(i, html.indexOf('id="card-chief-judge"', i));
        expect((card.match(/class="adm-sec"/g) || []).length).toBe(5);
        for (const id of ['comp-edit-name', 'comp-edit-start', 'comp-edit-end', 'comp-edit-venue', 'comp-edit-timezone', 'comp-edit-name-en', 'comp-edit-name-ja', 'comp-edit-status', 'comp-edit-home-vis', 'comp-edit-mode', 'comp-edit-federation', 'comp-edit-division', 'comp-edit-series', 'comp-edit-video', 'comp-event-branding']) expect(card).toContain('id="' + id + '"');
    });
    it.each(['saveCompSettings()', 'saveQuickJudgeLogo()', 'saveSiteConfig()', 'saveDocTemplates()', 'generateCertificates()', 'sendPushNotice()', 'saveSmsConfig()', 'sendSingleSms()', 'runSmsBatch()', 'saveEmailConfig()', 'sendCertificateEmails(false)', 'savePacingConfig()'])('%s — 끝 줄의 마지막 버튼', call => {
        const at = html.indexOf('onclick="' + call + '"'); expect(at).toBeGreaterThan(0);
        const open = html.lastIndexOf('<div class="adm-actions adm-foot"', at); expect(open).toBeGreaterThan(0);
        expect(html.slice(open, at)).not.toContain('</div>');                                 // 같은 끝 줄 안에 있다
        const close = html.indexOf('</div>', at);
        expect(html.slice(html.indexOf('</button>', at), close)).not.toContain('<button');    // 그 뒤에 다른 버튼이 없다
    });
});
