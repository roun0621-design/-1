'use strict';
/**
 * bcrypt 확인 결과 기억 (2026-12-16)
 *   키 검사 함수(isAdminKey · isOperationKey …)는 요청 하나에서 여러 번 불리고, 그때마다 bcrypt 를 동기로 돌렸다.
 *   bcrypt 한 번은 일부러 느리다(비용 10 ≈ 50ms 이상) — 그동안 서버는 다른 요청을 하나도 처리하지 못한다.
 *   심판이 개인 운영키로 기록을 저장하면 '관리자 키인가?'를 두 번 확인해 건당 115ms 를 멈췄고,
 *   심판 10명이 동시에 저장하는 동안 관중 조회는 최대 7.9초까지 밀렸다(측정: 로컬 맥, 운영 서버는 더 느리다).
 *
 *   같은 (키, 해시) 쌍의 답은 바뀌지 않는다 → 맞든 틀리든 한 번만 계산하고 기억한다.
 *   · 기억하는 것은 SHA-256(해시 + 키) 와 참/거짓뿐 — 평문 키는 두지 않는다
 *   · 해시가 바뀌면(비밀번호 변경) 쌍이 달라져 저절로 새로 계산한다
 *   · 처음 보는 키는 여전히 bcrypt 를 거친다 → 무차별 대입이 빨라지지 않는다
 *   · 최근에 쓴 max 개만 둔다(틀린 키를 쏟아부어 메모리를 채우지 못하게)
 *   · '확인된 키' 표시(isVerified — 요청 한도 묶음용)는 마지막으로 맞다고 답한 뒤 10분만 유효하다.
 *     키가 폐기되면 그 키로는 더 이상 '맞다'는 답이 나오지 않으므로 표시가 저절로 사라진다(2026-12-17 검토: 폐기된 키가 재시작 때까지 따로 세어졌다).
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

function create(max = 2000, opts) {
    const ttlMs = (opts && opts.verifiedTtlMs) || 10 * 60 * 1000;
    const now = (opts && opts.now) || Date.now;
    const memo = new Map();   // id → boolean (Map 은 넣은 순서를 지킨다 → 맨 앞이 가장 오래 안 쓴 것)
    const verified = new Map();   // SHA-256(키) → 마지막으로 '맞다'고 답한 시각 (요청 한도 계산용 — isVerified)
    const fingerprint = key => crypto.createHash('sha256').update('k\0').update(key).digest('base64');
    const stats = { computed: 0, hits: 0 };
    const usable = (key, hash) => typeof key === 'string' && key !== '' && typeof hash === 'string' && hash !== '';
    const idOf = (key, hash) => crypto.createHash('sha256').update(hash).update('\0').update(key).digest('base64');
    function touch(key) {
        const f = fingerprint(key);
        verified.delete(f); verified.set(f, now());
        if (verified.size > max) verified.delete(verified.keys().next().value);
    }
    function recall(id, key) {
        const hit = memo.get(id);
        if (hit === undefined) return undefined;
        memo.delete(id); memo.set(id, hit); stats.hits++;
        if (hit) touch(key);
        return hit;
    }
    function remember(id, ok, key) {
        memo.set(id, ok);
        if (memo.size > max) memo.delete(memo.keys().next().value);
        if (ok) touch(key);
        return ok;
    }
    /** 이 키가 최근(10분 안)에 맞는 키로 확인됐는가 — bcrypt 를 돌리지 않는다. 권한 판단에는 쓰지 않는다(요청 한도를 어느 묶음으로 셀지 고를 때만). */
    function isVerified(key) {
        if (!(typeof key === 'string' && key !== '' && key.length <= 256)) return false;
        const at = verified.get(fingerprint(key));
        return at !== undefined && now() - at < ttlMs;
    }
    /** 동기 — 키 검사 함수용. 형식이 틀린 값(빈 값·배열·깨진 해시)은 예외 없이 false */
    function match(key, hash) {
        if (!usable(key, hash)) return false;
        const id = idOf(key, hash);
        const hit = recall(id, key);
        if (hit !== undefined) return hit;
        let ok = false;
        try { ok = bcrypt.compareSync(key, hash); } catch (e) { ok = false; }
        stats.computed++;
        return remember(id, ok, key);
    }
    /** 비동기 — 외부 API 키 미들웨어용 */
    async function matchAsync(key, hash) {
        if (!usable(key, hash)) return false;
        const id = idOf(key, hash);
        const hit = recall(id, key);
        if (hit !== undefined) return hit;
        let ok = false;
        try { ok = await bcrypt.compare(key, hash); } catch (e) { ok = false; }
        stats.computed++;
        return remember(id, ok, key);
    }
    return { match, matchAsync, isVerified, fingerprint, clear: () => { memo.clear(); verified.clear(); }, stats, get size() { return memo.size; } };
}

module.exports = { create };
