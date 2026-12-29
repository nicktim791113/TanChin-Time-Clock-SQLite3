'use strict';
const { buildEmployeeAttendance } = require('./employee-attendance');
const { punchHistoryWindow } = require('./employee-browser-settings');
const { classifyAttendanceReport } = require('./attendance-report');
const DAY = 86400000;
const date = at => new Date(at + 28800000).toISOString().slice(0, 10);
const data = value => {
    if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return {}; } }
    return value && typeof value === 'object' ? value : {};
};
const can = (ctx, permission) => Boolean(ctx.can?.(permission));
const ids = value => Array.isArray(value) ? value.filter(id => typeof id === 'string' && id) : [];
const canRecover = ctx => ctx.role === 'admin' && can(ctx, 'admin.security.view') && can(ctx, 'admin.security.manage');
function init(sql) {
    sql.exec('CREATE TABLE IF NOT EXISTS notification_operation_faults (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, active INTEGER NOT NULL)');
    const columns = new Set(sql.prepare('PRAGMA table_info(notification_operation_faults)').all().map(row => row.name));
    for (const [name, definition] of Object.entries({ last_success_at: 'INTEGER', last_event_at: 'INTEGER', failure_count: 'INTEGER NOT NULL DEFAULT 0' })) {
        if (!columns.has(name)) sql.exec(`ALTER TABLE notification_operation_faults ADD COLUMN ${name} ${definition}`);
    }
}
function onAudit(ctx, record) {
    const after = data(record.after_data), before = data(record.before_data);
    if (['automation_task_result', 'database_backup_result'].includes(record.action)) {
        if (!['error', 'warning', 'success'].includes(after.status)) return;
        const id = `${record.action}:${after.operationId || after.taskId || 'system'}`;
        const active = ['error', 'warning'].includes(after.status) ? 1 : 0;
        const at = Number.isFinite(record.timestamp) ? record.timestamp : ctx.now;
        ctx.sql.prepare(`INSERT INTO notification_operation_faults(id,title,created_at,active,last_success_at,last_event_at,failure_count) VALUES (?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET active=excluded.active,
            created_at=CASE WHEN active=0 AND excluded.active=1 THEN excluded.created_at ELSE created_at END,
            last_success_at=CASE WHEN excluded.active=0 THEN excluded.last_success_at ELSE last_success_at END,
            last_event_at=excluded.last_event_at,
            failure_count=CASE WHEN excluded.active=0 THEN 0 WHEN active=0 THEN 1 ELSE failure_count+1 END
            WHERE last_event_at IS NULL OR excluded.last_event_at>=last_event_at`).run(id,
                record.action === 'automation_task_result' ? '自動化任務需要處理' : '資料庫備份需要處理', at, active, active ? null : at, at, active);
    }
    const emit = (recipient, category, title, body, target) => recipient && ctx.emit({ recipient, category, title, body, target,
        key: `operations:${record.id}:${recipient}`, subjectId: String(record.target_id || '') });
    if (record.target_type === 'manual_punch' && record.action === 'punch') {
        emit(after.employee_id, 'attendance', '管理者已補登打卡', `${after.date} ${after.time} ${after.type === 'out' ? '下班' : '上班'}，請核對出勤紀錄。`,
            { kind: 'attendance', scope: 'mine', date: after.date });
    }
    if (record.action === 'supervisor_assignment') {
        const previous = new Set((Array.isArray(before) ? before : []).map(row => row.supervisor_id));
        const next = new Set(ids(after.supervisorIds));
        for (const id of new Set([...previous, ...next])) {
            if (previous.has(id) === next.has(id)) continue;
            emit(id, 'assignment', next.has(id) ? '新增代辦責任' : '代辦責任已取消',
                `員工 ${after.employeeId || record.target_id} 的指定代辦主管設定已變更。`,
                { kind: 'assignment', scope: 'mine', id: String(record.target_id) });
        }
    }
    if (record.action === 'employee_review_supervisor') {
        const previous = new Set(ids(before.supervisorIds)), next = new Set(ids(after.supervisorIds));
        const wasRequired = new Set(before.mode === 'required' ? ids(before.requiredSupervisorIds) : []);
        const isRequired = new Set(after.mode === 'required' ? ids(after.requiredSupervisorIds) : []);
        for (const id of new Set([...previous, ...next])) {
            if (previous.has(id) === next.has(id) && wasRequired.has(id) === isRequired.has(id)) continue;
            const title = !next.has(id) ? '審核責任已取消' : isRequired.has(id) ? '已指定為必審主管' : previous.has(id) ? '必審責任已調整' : '新增審核責任';
            emit(id, 'assignment', title, `員工 ${after.employeeId || record.target_id} 的請假／加班審核設定已變更。`,
                { kind: 'assignment', scope: 'mine', id: String(record.target_id) });
        }
    }
    if (['overtime_additional_settings', 'overtime_additional_reassign'].includes(record.action)) {
        const settings = record.action === 'overtime_additional_settings';
        const roles = snapshot => new Map((settings && !snapshot.enabled ? [] : ids(snapshot.reviewerIds))
            .map((id, index) => [id, index === 0 ? '主要' : '備援']));
        const previous = roles(before), next = roles(after);
        for (const id of new Set([...previous.keys(), ...next.keys()])) {
            if (previous.get(id) === next.get(id)) continue;
            const title = !next.has(id) ? '週六複核責任已取消' : previous.has(id) ? '週六複核職責已調整' : '新增週六複核責任';
            const subject = settings ? '週六加班追加複核設定' : '個案週六加班追加複核指派';
            emit(id, 'assignment', title,
                `${subject}已變更。${next.has(id) ? `目前職責為${next.get(id)}複核人；實際可處理案件依獨立複核資格判定。` : '已解除此項複核職責。'}`,
                { kind: 'assignment', scope: 'mine', id: String(record.target_id) });
        }
    }
}
function attendance(ctx) {
    if (ctx.role !== 'employee' || !ctx.userId || ctx.session?.impersonation?.active) return [];
    const now = ctx.now, historyWindow = punchHistoryWindow(ctx.db.getEmployeeBrowserSettings().forEmployee(ctx.userId).punchHistoryMode, now);
    const day = date(now - DAY), yesterday = Date.parse(day + 'T00:00:00+08:00');
    const start = Math.max(yesterday, historyWindow.startAt);
    const range = { start, end: yesterday + 2 * DAY, month: date(start).slice(0, 7) };
    const filters = { employeeId: ctx.userId, currentEmployeeOnly: true, overlapStartAt: start, overlapEndAt: range.end - 1, limit: null };
    const punches = ctx.db.queryEmployeeAttendancePunches(ctx.userId, start - DAY, now);
    const result = buildEmployeeAttendance({ range, historyWindow, calendar: ctx.db.getAttendanceCalendar().state(), punches,
        leaveRequests: ctx.db.queryLeaveRequests(filters), overtimeRequests: ctx.db.queryOvertimeRequests(filters), leaveTypes: ctx.db.loadLeaveTypes() });
    const reportPunches = punches.map(row => ({ ...row, employeeId: ctx.userId, recordKind: 'punch', attendanceStatusText: row.status || '正常' }));
    const classified = classifyAttendanceReport(reportPunches, reportPunches, now, (_, midnight) => {
        const row = result.days.find(item => item.date === date(midnight));
        return row?.requiredSegments.at(-1)?.endAt ?? midnight + DAY;
    });
    return result.days.filter(row => {
        if (!row.isWorkday) return false;
        if (row.date !== day) {
            const expectedEnd = row.requiredSegments.at(-1)?.endAt;
            return expectedEnd != null && now > expectedEnd && classified.some(punch => date(punch.timestamp) === row.date && punch.reportCategories.includes('missing_punch'));
        }
        return row.issues.some(code => ['missing_in', 'missing_out', 'missing_punches', 'ambiguous_punches', 'abnormal_punch', 'uncertain_leave'].includes(code));
    });
}
function tasks(ctx) {
    if (ctx.session?.impersonation?.active) return [];
    const items = [];
    if (ctx.role === 'developer') for (const row of ctx.sql.prepare('SELECT * FROM notification_operation_faults WHERE active=1').all()) {
        const success = row.last_success_at == null ? '尚無成功紀錄' : new Date(row.last_success_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
        items.push({ key: `maintenance:${row.id}`, category: 'maintenance', title: row.title,
            body: `本次連續故障 ${row.failure_count || 1} 次；最後成功：${success}。請查看${row.id.startsWith('database_backup_result:') ? '完整資料庫備份與還原' : '自動化日誌'}；同項故障合併，後續成功後解除。`,
            target: { kind: 'maintenance', scope: 'developer', id: row.id, lastSuccessAt: row.last_success_at,
                section: row.id.startsWith('database_backup_result:') ? 'databaseBackup' : 'automationLogs' }, createdAt: row.created_at });
    }
    if (canRecover(ctx)) {
        const exists = ctx.sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='device_recovery_requests'").get();
        if (exists) for (const row of ctx.sql.prepare("SELECT id,employee_id,requested_at FROM device_recovery_requests WHERE status='pending' AND expires_at>?").all(ctx.now)) {
            items.push({ key: `device:${row.id}`, category: 'device', title: '原裝置恢復待確認', body: `員工 ${row.employee_id} 等待確認原裝置。`,
                target: { kind: 'device', scope: 'admin', id: row.id }, createdAt: row.requested_at });
        }
    }
    return items;
}
function scheduled(ctx) {
    for (const row of attendance(ctx)) ctx.emit({ recipient: ctx.userId, category: 'attendance', title: '出勤需要核對',
        body: `${row.date} 有缺卡或待核對資料，請查看原始紀錄；此提醒不代表曠職或扣薪。`,
        target: { kind: 'attendance', scope: 'mine', date: row.date }, key: `attendance-check:${ctx.userId}:${row.date}` });
}
function visible(ctx, item) {
    const target = item.target || {};
    if (target.kind === 'device' && target.scope === 'admin') return !ctx.session?.impersonation?.active && canRecover(ctx);
    if (target.kind === 'maintenance') return ctx.role === 'developer';
    return ['attendance', 'assignment'].includes(target.kind) && target.scope === 'mine';
}
module.exports = { init, onAudit, tasks, scheduled, visible };
