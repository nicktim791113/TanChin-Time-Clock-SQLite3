const { createHash, randomUUID } = require('node:crypto');

function fail(message, status = 400) { throw Object.assign(new Error(message), { status, statusCode: status }); }
function createReviewDepartmentStore(sql, audit) {
    sql.exec(`CREATE TABLE IF NOT EXISTS review_department_settings (
        department_id TEXT PRIMARY KEY, revision TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, reason TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS review_department_supervisors (
        department_id TEXT NOT NULL, supervisor_id TEXT NOT NULL, PRIMARY KEY(department_id,supervisor_id));`);
    for (const table of ['leave_requests', 'overtime_requests']) {
        const columns = sql.prepare(`PRAGMA table_info(${table})`).all();
        for (const name of ['request_department_id', 'request_department_name'])
            if (!columns.some(c => c.name === name)) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
    }
    const active = e => e && (!e.termination_date || e.termination_date > new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }));
    const employees = () => sql.prepare('SELECT id,name,termination_date FROM employees ORDER BY id').all();
    const department = id => sql.prepare('SELECT * FROM departments WHERE id=?').get(id);
    const options = () => sql.prepare('SELECT id,name FROM departments WHERE enabled=1 ORDER BY display_order,name').all();
    const row = id => {
        const d = department(id), saved = sql.prepare('SELECT * FROM review_department_settings WHERE department_id=?').get(id);
        const assigned = sql.prepare('SELECT supervisor_id FROM review_department_supervisors WHERE department_id=? ORDER BY supervisor_id').all(id).map(r => r.supervisor_id);
        const staff = employees(), effective = assigned.filter(id => active(staff.find(e => e.id === id)));
        return { id, name: d?.name || '', enabled: Boolean(d?.enabled), supervisorIds: effective,
            configured: effective.length > 0, updatedAt: saved?.updated_at || null, updatedBy: saved?.updated_by || '', reason: saved?.reason || '',
            revision: createHash('sha256').update(JSON.stringify({ d: d || null, saved: saved || null, assigned,
                staff: assigned.map(id => { const e = staff.find(e => e.id === id); return { id, name: e?.name, terminationDate: e?.termination_date, active: Boolean(active(e)) }; }) })).digest('hex') };
    };
    const list = () => sql.prepare('SELECT id FROM departments ORDER BY display_order,name').all().map(d => row(d.id));
    const resolve = id => {
        if (id == null || id === '') return { requestDepartmentId: '', requestDepartmentName: '' };
        if (typeof id !== 'string') fail('請選擇有效部門。');
        const d = department(id);
        if (!d || !d.enabled) fail('所選部門已停用或不存在，請重新選擇。');
        return { requestDepartmentId: d.id, requestDepartmentName: d.name };
    };
    const save = (body, actorId, buildAudit) => sql.transaction(() => {
        resolve(body.departmentId);
        if (!body.departmentId) fail('請選擇部門。');
        const before = row(body.departmentId), ids = body.supervisorIds;
        if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) fail('請選擇最多 100 位不重複的部門主管。');
        if (!body.revision || body.revision !== before.revision) fail('部門或主管名單已變更，請重新整理。', 409);
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (!reason || reason.length > 500) fail('請填寫設定原因（最多 500 字）。');
        if (typeof actorId !== 'string' || !actorId) fail('缺少操作者。');
        if (ids.some(id => !active(employees().find(e => e.id === id)))) fail('所選主管已離職或不存在，請重新選擇。', 409);
        sql.prepare('INSERT OR REPLACE INTO review_department_settings VALUES(?,?,?,?,?)').run(body.departmentId, randomUUID(), Date.now(), actorId, reason);
        sql.prepare('DELETE FROM review_department_supervisors WHERE department_id=?').run(body.departmentId);
        for (const id of [...ids].sort()) sql.prepare('INSERT INTO review_department_supervisors VALUES(?,?)').run(body.departmentId,id);
        const after = row(body.departmentId);
        const entry = { actor_id: actorId, actor_role: 'admin', role: 'admin', action: 'review_department_settings', target_type: 'review_department', target_id: body.departmentId,
            summary: `設定請假／加班部門主管提醒：${reason}`, before_data: before, after_data: after };
        audit(typeof buildAudit === 'function' ? buildAudit(entry) : entry);
        return after;
    })();
    const notice = (request, actorId, kind) => {
        if (!['leave','overtime'].includes(kind)) fail('申請類型不正確。');
        const id = request.requestDepartmentId ?? request.request_department_id ?? '';
        const name = request.requestDepartmentName ?? request.request_department_name ?? '';
        const current = row(id), label = kind === 'leave' ? '請假' : '加班';
        const code = !id ? 'missing' : !current.enabled || !current.supervisorIds.length ? 'unconfigured' : current.supervisorIds.includes(actorId) ? 'matched' : 'mismatch';
        const message = code === 'missing' ? `本筆未填${label}部門，請確認內容後再核准。` : code === 'unconfigured' ? `目前無法核對「${name || current.name}」的主管名單，請確認後再核准。` : code === 'mismatch' ? `本筆${label}部門為「${name || current.name}」，您未列在該部門主管名單，仍要核准嗎？` : '';
        return { code, message, requestDepartmentId: id, requestDepartmentName: name, revision: current.revision };
    };
    const removeEmployees = ids => {
        for (const id of new Set(ids)) {
            const affected = sql.prepare('SELECT department_id FROM review_department_supervisors WHERE supervisor_id=?').all(id);
            for (const { department_id: departmentId } of affected) {
                const before = row(departmentId);
                sql.prepare('DELETE FROM review_department_supervisors WHERE department_id=? AND supervisor_id=?').run(departmentId,id);
                audit({ actor_id: '__system__', role: 'system', action: 'review_department_supervisor_removed', target_type: 'review_department', target_id: departmentId,
                    summary: `人員 ${id} 已移除或失效，清除部門主管提醒對應`, before_data: before, after_data: row(departmentId) });
            }
        }
    };
    return { options, list, save, notice, resolve, removeEmployees };
}
module.exports = { createReviewDepartmentStore };
