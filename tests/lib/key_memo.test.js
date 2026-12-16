/**
 * bcrypt 확인 결과 기억 (lib/keyMemo.js) — 같은 (키, 해시) 쌍은 한 번만 계산한다.
 *   기록 입력 요청마다 bcrypt 를 동기로 돌려 서버가 건당 100ms 넘게 멈추던 것을 막는 장치라, 판정이 bcrypt 와 항상 같아야 한다.
 */
const bcrypt = require('bcryptjs');
const { create } = require('../../lib/keyMemo');

const HASH = bcrypt.hashSync('correct-horse', 4);
const HASH2 = bcrypt.hashSync('new-password', 4);

describe('keyMemo', () => {
    it('맞는 키·틀린 키 모두 bcrypt 와 같은 답, 두 번째부터는 계산하지 않는다', () => {
        const m = create();
        expect(m.match('correct-horse', HASH)).toBe(true);
        expect(m.match('wrong', HASH)).toBe(false);
        expect(m.stats.computed).toBe(2);
        for (let i = 0; i < 50; i++) { expect(m.match('correct-horse', HASH)).toBe(true); expect(m.match('wrong', HASH)).toBe(false); }
        expect(m.stats.computed).toBe(2);
        expect(m.stats.hits).toBe(100);
    });
    it('해시가 바뀌면(비밀번호 변경) 옛 키는 더 이상 통하지 않는다', () => {
        const m = create();
        expect(m.match('correct-horse', HASH)).toBe(true);
        expect(m.match('correct-horse', HASH2)).toBe(false);
        expect(m.match('new-password', HASH2)).toBe(true);
        expect(m.match('new-password', HASH)).toBe(false);
    });
    it('형식이 틀린 값은 예외 없이 false (빈 값 · 배열 · 숫자 · 깨진 해시)', () => {
        const m = create();
        for (const k of ['', null, undefined, 123, ['a', 'b'], {}]) expect(m.match(k, HASH)).toBe(false);
        for (const h of ['', null, undefined, 'not-a-hash']) expect(m.match('correct-horse', h)).toBe(false);
        expect(m.match('correct-horse', HASH)).toBe(true);     // 위의 틀린 호출이 맞는 답을 오염시키지 않는다
    });
    it('평문 키를 기억에 두지 않는다 · 최근 것 max 개만 둔다', () => {
        const m = create(5);
        for (let i = 0; i < 12; i++) m.match('guess' + i, HASH);
        expect(m.size).toBe(5);
        expect(m.match('correct-horse', HASH)).toBe(true);
        for (let i = 100; i < 104; i++) m.match('guess' + i, HASH);
        expect(m.match('correct-horse', HASH)).toBe(true);     // 방금 쓴 것은 밀려나지 않는다
        const before = m.stats.computed;
        m.match('correct-horse', HASH);
        expect(m.stats.computed).toBe(before);
    });
    it('비동기 판도 같은 기억을 쓴다', async () => {
        const m = create();
        expect(await m.matchAsync('correct-horse', HASH)).toBe(true);
        expect(await m.matchAsync('nope', HASH)).toBe(false);
        expect(m.match('correct-horse', HASH)).toBe(true);
        expect(m.stats.computed).toBe(2);
        expect(await m.matchAsync(null, HASH)).toBe(false);
    });
});

describe('keyMemo.isVerified — 요청 한도 묶음을 고를 때만 쓴다', () => {
    it('맞다고 확인된 키만 true · 틀린 키·처음 보는 키·이상한 값은 false · bcrypt 를 돌리지 않는다', () => {
        const m = create();
        expect(m.isVerified('correct-horse')).toBe(false);          // 아직 확인 전
        m.match('wrong', HASH); m.match('correct-horse', HASH);
        const computed = m.stats.computed;
        expect(m.isVerified('correct-horse')).toBe(true);
        expect(m.isVerified('wrong')).toBe(false);
        for (const k of ['', null, undefined, 7, ['correct-horse'], 'x'.repeat(300)]) expect(m.isVerified(k)).toBe(false);
        expect(m.stats.computed).toBe(computed);
        expect(m.fingerprint('correct-horse')).not.toContain('correct-horse');
        m.clear();
        expect(m.isVerified('correct-horse')).toBe(false);
    });
    it('표시는 마지막으로 맞다고 답한 뒤 10분만 유효 — 폐기된 키는 저절로 빠지고, 계속 쓰는 키는 유지된다', () => {
        let t = 1_000_000; const m = create(2000, { now: () => t });
        m.match('correct-horse', HASH);
        expect(m.isVerified('correct-horse')).toBe(true);
        t += 9 * 60 * 1000; expect(m.isVerified('correct-horse')).toBe(true);
        m.match('correct-horse', HASH);                                 // 계속 쓰는 키 — 기억에서 답해도(계산 없이) 표시는 새로 찍힌다
        const computed = m.stats.computed;
        t += 9 * 60 * 1000; expect(m.isVerified('correct-horse')).toBe(true);
        expect(m.stats.computed).toBe(computed);
        t += 2 * 60 * 1000; expect(m.isVerified('correct-horse')).toBe(false);   // 그 뒤로 맞다는 답이 없었다(키 폐기 = 해시가 사라져 더는 비교되지 않는다)
        m.match('correct-horse', HASH2);                                // 다른 해시와는 틀리다 → 표시되지 않는다
        expect(m.isVerified('correct-horse')).toBe(false);
    });
});
