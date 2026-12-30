'use strict';

// The projection is a closed list. Schema changes never add a public column or endpoint.
const SCOPE = 'records.read';
const incompatible = codes => codes.includes(SCOPE) &&
    codes.some(code => ['punch', 'employees.write', 'employees'].includes(code));
const projections = {
    employees: 'id name gender nationality department job_title hire_date termination_date',
    departments: 'id name description enabled display_order created_at updated_at',
    shifts: 'id name start end',
    punch_records: 'id timestamp type shift status source gps_status risk_flags',
    bell_schedules: 'id title time days duration enabled',
    bell_history: 'timestamp scheduleId time',
    automation_tasks: 'id frequency day time task_type enabled',
    automation_log: 'timestamp status',
    supervisor_assignments: 'employee_id supervisor_id updated_at updated_by',
    employee_review_members: 'employee_id supervisor_id',
    employee_review_policies: 'employee_id mode required_json',
    employee_review_supervisors: 'employee_id supervisor_id updated_at updated_by',
    review_department_settings: 'department_id updated_at updated_by reason',
    review_department_supervisors: 'department_id supervisor_id',
    request_review_policies: 'kind request_id mode',
    request_review_votes: 'kind request_id reviewer_id required decision comment decided_at revoked',
    request_review_epochs: 'employee_id after_at',
    leave_approval_routes: 'id department supervisor_id enabled',
    leave_types: 'id name description unit requires_attachment deducts_balance paid pay_mode enabled display_order',
    leave_request_segments: 'request_id id date start_at end_at units break_minutes',
    leave_entitlements: 'employee_id leave_type_id year day_units grant_units carry_units adjustment_units mode accounting_start updated_at updated_by',
    leave_entitlement_charges: 'request_id date units',
    leave_entitlement_employee_epochs: 'employee_id after_at',
    overtime_additional_reviews: 'request_id data_json',
    overtime_additional_review_events: 'id request_id at action data_json',
    approved_change_requests: 'id kind request_id action employee_id proposer_id proposed_at reason proposal status',
    approved_change_events: 'id change_id action actor_id occurred_at reason',
    approved_request_corrections: 'id kind request_id actor_id corrected_at reason',
    approved_request_voids: 'id kind request_id actor_id voided_at reason',
    annual_leave_policy_versions: 'id leave_type_id effective_from data_json created_at',
    annual_leave_policy_revisions: 'id policy_id before_json after_json created_at',
    employee_service_periods: 'employee_id data_json updated_at',
    annual_leave_accounts: 'id employee_id leave_type_id active data_json created_at',
    annual_leave_employment_history: 'id employee_id data_json created_at',
    annual_leave_automation: 'id config last_run',
    annual_leave_auto_status: 'employee_id hire_date result',
    annual_leave_grant_lots: 'id account_id event_key data_json created_at',
    annual_leave_allocations: 'id account_id source_lot_id year data_json created_at',
    annual_leave_adjustments: 'id allocation_id amount_json data_json created_at',
    annual_leave_year_closures: 'id account_id allocation_id amount_json data_json created_at',
    annual_leave_batches: 'id actor_id result_json created_at',
    annual_leave_ledger: 'id account_id allocation_id request_id action data_json created_at',
    annual_leave_charge_state: 'account_id request_id data_json',
    meal_memberships: 'employee_id effective_date participating name department updated_at',
    meal_schedules: 'effective_date data_json updated_at',
    meal_choices: 'employee_id date eating name department reason updated_at',
    meal_days: 'date serving cutoff note updated_at',
    meal_orders: 'date revision snapshot_json created_at created_by reason',
    salary_advance_settings: 'id revision data_json updated_at',
    salary_advance_requests: 'id employee_id application_month status revision data_json created_at updated_at',
    salary_advance_events: 'sequence event_id request_id revision employee_id application_month status data_json created_at',
    personal_notifications: 'id recipient category title body subject_id created_at read_at',
    notification_operation_faults: 'id title created_at active last_success_at last_event_at failure_count',
    notification_preferences: 'recipient reminders sound',
    notification_workflow_subjects: 'kind subject_id creator_id batch_id',
    browser_punch_permissions: 'employee_id enabled updated_at updated_by',
    employee_browser_settings: 'employee_id punch_history_mode device_limit updated_at updated_by',
    employee_devices: 'employee_id platform created_at last_seen_at status',
    device_recovery_requests: 'id employee_id requested_at expires_at status decided_by decided_at completed_at',
    account_access: 'employee_id allowed_roles admin_preset admin_permissions updated_at updated_by',
    // Even failed logins can include typed secrets in the audit payload, target or summary.
    audit_logs: 'id timestamp role channel action target_type success',
    audit_archives: 'id created_at source_table archive_month start_timestamp end_timestamp record_count retention_days'
};
for (const kind of ['leave', 'overtime']) {
    projections[kind+'_requests'] = 'id employee_id applicant_id applicant_role proxy_reason start_at end_at duration_hours reason status supervisor_id supervisor_decision supervisor_comment supervisor_decided_at approval_mode paper_no paper_approved_by paper_comment corrected_from_request_id created_at updated_at withdrawn_at cancelled_at request_department_id request_department_name ' +
        (kind === 'leave' ? 'leave_type_id date_selection_mode admin_decision_by admin_comment admin_decided_at' : 'break_minutes break_source');
    projections[kind+'_approval_steps'] = 'id request_id step_order reviewer_role reviewer_id status comment decided_at created_at';
}
const catalog = new Map(Object.entries(projections).map(([dataset, fields]) => {
    const columns = fields.split(' ');
    const employee = columns.includes('employee_id') ? 'employee_id' :
        ['employees','punch_records'].includes(dataset) ? 'id' : null;
    return [dataset, { dataset, columns, employee }];
}));

// Only these business payloads are parsed. Never expose raw JSON, generic settings or audit blobs.
const jsonColumns = new Set(['proposal','config','result','risk_flags','allowed_roles','admin_permissions']);
function sanitize(value) {
    if (Array.isArray(value)) return value.map(sanitize);
    if (!value || typeof value !== 'object') return value;
    const output = {};
    for (const [key, child] of Object.entries(value)) {
        if (/__proto__|constructor|prototype|card|password|credential|ticket|secret|token|signature|device|hash|key$|salt|bank|nationalid|mobile|address|birth|emergency|gps|proof|session|nonce/i.test(key.replace(/[_-]/g, '')) || key === '__proto__') continue;
        output[key] = sanitize(child);
    }
    return output;
}
function project(row) {
    const result = {};
    for (const [key, value] of Object.entries(row)) {
        if (key === '_cursor') continue;
        if (value != null && (key.endsWith('_json') || jsonColumns.has(key))) {
            try { result[key] = sanitize(JSON.parse(value)); }
            catch { result[key] = null; }
        } else result[key] = value;
    }
    return result;
}
function check(condition) {
    if (!condition) throw Object.assign(new Error('Invalid read filter'), { statusCode:400 });
}
function number(text, fallback) {
    if (text === undefined) return fallback;
    check(typeof text === 'string' && /^\d+$/.test(text) && Number.isSafeInteger(Number(text)));
    return Number(text);
}
function queryPage(sql, q) {
    const def = catalog.get(q.dataset);
    check(def && Object.keys(q).every(k => ['dataset','after','snapshot','limit','employeeId'].includes(k)));
    const after = number(q.after, 0);
    const limit = number(q.limit, 200);
    check(limit >= 1 && limit <= 500 && (!after || q.snapshot !== undefined));
    const values = [];
    let filter = '';
    if (q.employeeId !== undefined) {
        check(def.employee && typeof q.employeeId === 'string' && q.employeeId.trim() && q.employeeId.length<=100);
        filter = ' AND '+def.employee+' = ?';
        values.push(q.employeeId);
    }
    // Identifiers come only from the static catalog. Bind all client values.
    // Upper rowid excludes later appends. Updates between pages can still be observed.
    return sql.transaction(() => {
        const max = sql.prepare('SELECT COALESCE(MAX(rowid),0) AS n FROM '+def.dataset).get().n;
        const snapshot = number(q.snapshot, max);
        check(after <= snapshot && snapshot <= max);
        const stmt = sql.prepare('SELECT rowid AS _cursor,'+def.columns.join(',')+' FROM '+def.dataset+
            ' WHERE rowid > ? AND rowid <= ?'+filter+' ORDER BY rowid LIMIT ?');
        if (!stmt.readonly) throw new Error('Expected a read-only query');
        const rows = stmt.all(after, snapshot, ...values, limit+1);
        const hasMore = rows.length > limit;
        if (hasMore) rows.pop();
        return {dataset:def.dataset, snapshot, hasMore, next: rows.at(-1)?._cursor ?? after, records:rows.map(project)};
    })();
}
const views = {
    '': () => [...catalog.values()].map(({dataset,columns,employee})=>({dataset,columns,employeeFilter:Boolean(employee)})),
    records: (db, q) => db.queryBusinessRecords(q),
    annual: (db, {year}) => require('./annual-leave-report').report(db,{year}),
    forecast: (db, {year}) => require('./annual-leave-forecast').forecast(db,{year}),
    balances: (db, {year}) => db.getLeaveEntitlements().state(year).balances,
    meals: (db, {date}) => db.getMeals().dayState(date)
};
const descriptions = ['可讀資料集與欄位','分頁查詢營運紀錄','年度特休總表','全年特休預估','年度假別額度','指定日期團膳與交單'];
const routes = Object.keys(views).map((view,i) => ({
    category:'外部 API',method:'GET',path:'/api/readonly'+(view ? '/'+view : ''),
    auth:'API Key',description:descriptions[i]+'（營運紀錄唯讀）'
}));
function attach(server, db, guard) {
    for (const [i, [view, read]] of Object.entries(views).entries()) {
        server.get(routes[i].path, guard, (req,res) => {
            if (!req.externalApiKey?.permissions?.includes(SCOPE)) return res.status(403).json({success:false});
            try {
                const q = req.query;
                if (view === '') check(!Object.keys(q).length);
                else if (view === 'meals') {
                    check(Object.keys(q).length === 1 && typeof q.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(q.date));
                    const d = new Date(q.date+'T00:00:00Z');
                    check(Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === q.date);
                } else if (view !== 'records') {
                    const year = number(q.year);
                    check(Object.keys(q).length === 1 && year>=2017 && year<=2100);
                    return res.json({success:true, data:sanitize(read(db,{year}))});
                }
                const data = read(db,q);
                return res.json({success:true, data:view==='meals' ? sanitize(data) : data});
            } catch (error) {
                const invalid = error.statusCode===400;
                return res.status(invalid?400:500).json({success:false,error:invalid?'請確認資料集及查詢條件。':'暫時無法讀取資料。'});
            }
        });
    }
}
module.exports = { SCOPE, routes, attach, queryPage, incompatible };
