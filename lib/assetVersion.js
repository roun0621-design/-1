'use strict';
/**
 * 정적 자원 캐시 버전 자동화 (2026-09 Phase 4)
 *   전에는 JS/CSS 를 고칠 때마다 HTML 의 `?v=NN` 과 sw.js 의 CACHE_NAME 을 손으로 올렸다. 빠뜨리면 브라우저·서비스워커가 옛 파일을 쓴다.
 *   이제 서버가 파일 내용의 해시로 버전을 만든다:
 *     - HTML 을 내보낼 때 `xxx.js?v=…` / `xxx.css?v=…` 를 그 파일의 해시로 바꿔 쓴다 (원본 파일은 그대로)
 *     - sw.js 의 CACHE_NAME 을 모든 JS/CSS/HTML 해시의 해시로 바꿔 쓴다 → 어느 파일이든 바뀌면 SW 가 새 버전으로 설치된다
 *   파일의 mtime 이 바뀌면 해시를 다시 계산한다(배포 후 재시작 없이도 반영).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function create(publicDir) {
    const cache = new Map();   // rel path → { mtimeMs, size, hash }
    function hashOf(rel) {
        const p = path.join(publicDir, rel);
        let st; try { st = fs.statSync(p); } catch (e) { return null; }
        const c = cache.get(rel);
        if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.hash;
        const hash = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex').slice(0, 10);
        cache.set(rel, { mtimeMs: st.mtimeMs, size: st.size, hash });
        return hash;
    }
    /** HTML 안의 ?v= 를 파일 해시로 */
    function stampHtml(html) {
        return String(html).replace(/((?:src|href)=["'])([^"']+?\.(?:js|css))\?v=[^"'&]*/g, (m, pre, file) => {
            const rel = file.replace(/^\//, '').replace(/^\.\//, '');
            const h = hashOf(rel);
            return h ? `${pre}${file}?v=${h}` : m;
        });
    }
    /** 서비스워커 CACHE_NAME 을 자원 전체 해시로 */
    function swCacheName() {
        const files = [];
        (function walk(dir, rel) {
            let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
            for (const e of ents) {
                if (e.name.startsWith('.')) continue;
                const r = rel ? rel + '/' + e.name : e.name;
                if (e.isDirectory()) { if (!/^(uploads|fonts|icons|node_modules)$/.test(e.name)) walk(path.join(dir, e.name), r); }
                else if (/\.(js|css|html)$/.test(e.name) && e.name !== 'sw.js') files.push(r);
            }
        })(publicDir, '');
        files.sort();
        const h = crypto.createHash('sha1');
        for (const f of files) h.update(f).update(':').update(hashOf(f) || '');
        return 'pacerise-' + h.digest('hex').slice(0, 10);
    }
    /** sw.js: CACHE_NAME 을 자원 전체 해시로, APP_SHELL 의 JS/CSS 는 ?v=<해시> 주소로.
     *  APP_SHELL 을 버전 없는 주소('/common.js')로 미리 받으면 화면이 쓰는 주소('/common.js?v=…')와 달라 같은 파일을 한 번 더 내려받는다.
     *  해시 주소로 받으면 브라우저 HTTP 캐시(immutable)에 이미 있는 파일은 네트워크를 타지 않는다. */
    function stampSw(js) {
        return String(js)
            .replace(/const CACHE_NAME = '[^']*';/, `const CACHE_NAME = '${swCacheName()}';`)
            .replace(/(const APP_SHELL = \[)([\s\S]*?)(\];)/, (m, a, body, z) => a + body.replace(/'(\/[^'?]+\.(?:js|css))'/g, (mm, file) => {
                const h = hashOf(file.replace(/^\//, ''));
                return h ? `'${file}?v=${h}'` : mm;
            }) + z);
    }
    /** 정적 파일 요청의 ?v= 가 지금 파일의 해시와 같은가 — 같으면 영구 캐시(immutable)로 내보내도 안전하다 */
    function isCurrentVersion(rel, v) {
        if (!v || typeof v !== 'string') return false;
        const h = hashOf(String(rel).split(path.sep).join('/'));
        return !!h && h === v;
    }
    /** 스탬프한 HTML 을 메모리에 둔다 — 요청마다 파일을 읽고 정규식으로 바꾸던 것(admin.html 은 1MB)을
     *  HTML 파일이나 참조하는 JS/CSS 가 바뀔 때만 다시 한다. variant·transform 은 같은 파일의 다른 판(iOS 앱용)에 쓴다. */
    const htmlCache = new Map();   // rel|variant → { mtimeMs, size, raw, refs, sig, out }
    function stampedHtmlFile(rel, variant, transform) {
        const p = path.join(publicDir, rel);
        let st; try { st = fs.statSync(p); } catch (e) { return null; }
        if (!st.isFile()) return null;
        const key = rel + '|' + (variant || '');
        let c = htmlCache.get(key);
        if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) {
            let raw; try { raw = fs.readFileSync(p, 'utf8'); } catch (e) { return null; }
            if (transform) raw = transform(raw);
            const refs = new Set(); const re = /(?:src|href)=["']([^"']+?\.(?:js|css))\?v=[^"'&]*/g; let m;
            while ((m = re.exec(raw))) refs.add(m[1].replace(/^\//, '').replace(/^\.\//, ''));
            c = { mtimeMs: st.mtimeMs, size: st.size, raw, refs: [...refs], sig: null, out: null };
            htmlCache.set(key, c);
        }
        const sig = c.refs.map(r => hashOf(r) || '').join(',');
        if (sig !== c.sig) { c.out = stampHtml(c.raw); c.sig = sig; }
        return c.out;
    }
    return { hashOf, stampHtml, stampSw, swCacheName, isCurrentVersion, stampedHtmlFile };
}
module.exports = { create };
