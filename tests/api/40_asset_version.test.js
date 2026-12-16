/**
 * 캐시 버전 자동화 — HTML 의 ?v= 와 sw.js 의 CACHE_NAME 이 파일 내용 해시로 나간다
 */
const request = require('supertest');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
let app;
beforeAll(async () => { app = require('../../server.js').app; });
const PUB = path.join(__dirname, '..', '..', 'public');
const sha = f => crypto.createHash('sha1').update(fs.readFileSync(path.join(PUB, f))).digest('hex').slice(0, 10);

describe('자원 버전', () => {
    it('HTML 의 common.js?v= 가 손으로 적은 번호가 아니라 파일 해시', async () => {
        const r = await request(app).get('/dashboard.html');
        expect(r.status).toBe(200);
        const m = r.text.match(/common\.js\?v=([0-9a-f]{10})/);
        expect(m && m[1]).toBe(sha('common.js'));
        expect(r.text).toMatch(new RegExp(`dashboard\\.js\\?v=${sha('dashboard.js')}`));
        expect(r.text).toMatch(new RegExp(`styles\\.css\\?v=${sha('styles.css')}`));
        expect(r.headers['cache-control']).toContain('no-store');
    });
    it('/ 와 /e/<slug> 도 같은 처리', async () => {
        expect((await request(app).get('/')).text).toMatch(new RegExp(`common\\.js\\?v=${sha('common.js')}`));
        const e = await request(app).get('/e/some-slug');
        expect(e.status).toBe(200); expect(e.text).toMatch(new RegExp(`dashboard\\.js\\?v=${sha('dashboard.js')}`));
    });
    it('sw.js 의 CACHE_NAME 은 자원 전체 해시 — 한 파일이 바뀌면 이름이 바뀐다', async () => {
        const r = await request(app).get('/sw.js');
        const m = r.text.match(/const CACHE_NAME = 'pacerise-([0-9a-f]{10})';/);
        expect(m).toBeTruthy();
        const { create } = require('../../lib/assetVersion');
        const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'av-')); fs.writeFileSync(path.join(tmp, 'a.js'), 'x'); fs.writeFileSync(path.join(tmp, 'sw.js'), "const CACHE_NAME = 'pacerise-v1';");
        const av = create(tmp); const n1 = av.swCacheName();
        fs.writeFileSync(path.join(tmp, 'a.js'), 'y'); const later = Date.now() / 1000 + 5; fs.utimesSync(path.join(tmp, 'a.js'), later, later);
        expect(av.swCacheName()).not.toBe(n1);
        expect(av.stampSw(fs.readFileSync(path.join(tmp, 'sw.js'), 'utf8'))).toContain(`const CACHE_NAME = '${av.swCacheName()}';`);
    });
    it('정적 파일 캐시 — ?v= 가 지금 해시면 immutable, 아니면 no-cache + ETag(304)', async () => {
        const cur = await request(app).get(`/common.js?v=${sha('common.js')}`);
        expect(cur.status).toBe(200);
        expect(cur.headers['cache-control']).toBe('public, max-age=31536000, immutable');
        // 옛 해시·손으로 적은 번호·버전 없음 → 영구 캐시 금지 (배포 직후 옛 HTML 이 새 파일을 옛 주소로 영구 저장하지 않게)
        for (const u of ['/common.js?v=0000000000', '/common.js?v=107', '/common.js', '/styles.css']) {
            const r = await request(app).get(u);
            expect([u, r.headers['cache-control']]).toEqual([u, 'no-cache']);
            expect(r.headers.etag).toBeTruthy();
            const again = await request(app).get(u).set('If-None-Match', r.headers.etag);
            expect([u, again.status]).toEqual([u, 304]);
        }
        expect((await request(app).get(`/lib/icons.js?v=${sha('lib/icons.js')}`)).headers['cache-control']).toContain('immutable');   // 하위 폴더
        expect((await request(app).get('/locales/en.json')).headers['cache-control']).toBe('no-cache');
        expect((await request(app).get('/fonts/d2coding-subset.woff2')).headers['cache-control']).toBe('public, max-age=2592000');
        expect((await request(app).get('/icons/icon-192.png')).headers['cache-control']).toBe('public, max-age=3600');
    });
    it('스탬프한 HTML 은 메모리에 두되, 참조하는 파일이 바뀌면 다시 만든다 · iOS 앱 판은 따로', async () => {
        const { create } = require('../../lib/assetVersion');
        const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'av-'));
        fs.writeFileSync(path.join(tmp, 'a.js'), 'x');
        fs.writeFileSync(path.join(tmp, 'p.html'), '<script src="a.js?v=1"></script><!--S-->app<!--/S-->');
        const av = create(tmp);
        const h1 = av.hashOf('a.js'), out1 = av.stampedHtmlFile('p.html');
        expect(out1).toContain(`a.js?v=${h1}`);
        expect(av.stampedHtmlFile('p.html')).toBe(out1);
        fs.writeFileSync(path.join(tmp, 'a.js'), 'yy');
        const out2 = av.stampedHtmlFile('p.html');
        expect(out2).toContain(`a.js?v=${av.hashOf('a.js')}`); expect(av.hashOf('a.js')).not.toBe(h1);
        const ios = av.stampedHtmlFile('p.html', 'ios', s => s.replace(/<!--S-->[\s\S]*?<!--\/S-->/, ''));
        expect(ios).not.toContain('app'); expect(av.stampedHtmlFile('p.html')).toContain('app');
        expect(av.stampedHtmlFile('none.html')).toBe(null);
        expect(av.isCurrentVersion('a.js', av.hashOf('a.js'))).toBe(true);
        expect(av.isCurrentVersion('a.js', h1)).toBe(false); expect(av.isCurrentVersion('a.js', undefined)).toBe(false);
    });
    it('sw.js 의 APP_SHELL 은 JS/CSS 를 해시 주소로 — 화면이 쓰는 주소와 같아 두 번 받지 않는다', async () => {
        const r = await request(app).get('/sw.js');
        expect(r.text).toContain(`'/common.js?v=${sha('common.js')}'`);
        expect(r.text).toContain(`'/styles.css?v=${sha('styles.css')}'`);
        expect(r.text).toMatch(/'\/dashboard\.html',/);          // HTML·글꼴·그림은 그대로
        expect(r.text).not.toContain("'/admin.html'");
    });
    it('iOS 앱(PWAShell)에는 홈의 다른 스토어 안내 구간을 뺀 판', async () => {
        const web = await request(app).get('/');
        const ios = await request(app).get('/').set('User-Agent', 'PWAShell/1.0');
        expect(ios.status).toBe(200);
        expect(ios.text).not.toContain('<!--PWASHELL-STRIP-->');
        if (web.text.includes('<!--PWASHELL-STRIP-->')) expect(ios.text.length).toBeLessThan(web.text.length);
        expect((await request(app).get('/')).text).toBe(web.text);   // iOS 판이 웹 판을 덮어쓰지 않는다
    });
    it('open.html 은 iOS 앱에서 홈으로 우회하는 기존 동작 유지', async () => {
        const r = await request(app).get('/open.html').set('User-Agent', 'PWAShell/1.0');
        expect(r.status).toBe(302);
    });
});
