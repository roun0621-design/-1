'use strict';
/**
 * 문자(SMS) 설정 — 조직별 한 행 (멀티테넌시 2단계, 2026-10-02)
 *   예전엔 sms_config 가 id=1 한 행뿐이었다(CHECK(id=1)). 이제 organization_id 로 조직마다 한 행을 두고,
 *   없으면 기본값 행을 만들어 돌려준다. 기본 조직(1)은 예전 id=1 행을 그대로 쓴다.
 */
async function getSmsConfig(db, orgId) {
    const o = Number(orgId || 1);
    let row = await db.get('SELECT * FROM sms_config WHERE organization_id=?', o);
    if (row) return row;
    // id 를 직접 정해 넣는다 (2026-12-16). PostgreSQL 의 sms_config.id 는 자동 번호가 아니라서(예전 한 행 구조의 흔적)
    //   organization_id 만 넣으면 id 가 비어 실패했고, 그 실패를 삼킨 채 null 을 돌려줘 **기본 조직이 아닌 조직은 문자 설정을 저장할 수 없었다(500)**.
    //   SQLite 는 자동 번호지만 같은 문장이 그대로 통한다.
    try { await db.run('INSERT INTO sms_config (id, organization_id) SELECT COALESCE(MAX(id), 0) + 1, ? FROM sms_config', o); } catch (e) { /* 동시 생성 — 아래에서 다시 읽는다 */ }
    row = await db.get('SELECT * FROM sms_config WHERE organization_id=?', o);
    return row || null;
}
module.exports = { getSmsConfig };
