'use strict';
const { compare } = require('./annual-leave-calculator');
const { getLeaveDateSegments, guaranteedLeaveHoursInRange } = require('./leave-date-selection');

// Notifications contain navigation and generic outcomes only. Amounts, notes and
// evidence stay behind the destination's existing authorization checks.
const parse = value => { if (!value) return {}; if (typeof value !== 'string') return value; try { return JSON.parse(value) || {}; } catch { return {}; } };
const today = ctx => new Date(ctx.now + 28800000).toISOString().slice(0, 10);
const employee = value => value.employeeId || value.employee_id;
const isCurrent = (ctx,id,createdAt) => {
    const removed = ctx.db.getReviewWorkflow?.()?.removedAt?.(id);
    return removed == null || (typeof createdAt === 'string' ? Date.parse(createdAt) : createdAt) > removed;
};
const can = (ctx, permission) => !ctx.session?.impersonation?.active && Boolean(ctx.can && ctx.can(permission));
const at = (date, time = '00:00') => Date.parse(`${date}T${time}:00+08:00`);
const dateOf = time => new Date(time + 28800000).toISOString().slice(0, 10);
const addDays = (date, days) => dateOf(at(date) + days * 86400000);
function rows(ctx, table, query = '', params = [], columns = '*') {
    if (!ctx.sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) return [];
    return ctx.sql.prepare(`SELECT ${columns} FROM ${table} ${query}`).all(...params);
}
function emit(ctx, recipient, category, title, target, extra = {}) {
    if (recipient) ctx.emit({ recipient: String(recipient), category, title, body: '請開啟對應頁面核對最新內容。', target, ...extra });
}
function mealAction(day, row) {
    return day.serving && row?.eligible && !day.locked && row.canChange !== false
        ? { body: '午餐仍已取消；如需用餐，可開啟該日重新登記。', actionable: true }
        : { body: '午餐仍已取消；已截止、結單或無法自行變更，請洽團膳管理者。', actionable: false };
}
function mealForPerson(ctx, date, id) {
    const schedule = { weekdays: [], cutoff: '09:00', leaveStart: '08:00', leaveEnd: '17:00', ...parse(rows(ctx, 'meal_schedules', 'WHERE effective_date<=? ORDER BY effective_date DESC LIMIT 1', [date])[0]?.data_json) };
    const override = rows(ctx, 'meal_days', 'WHERE date=?', [date])[0];
    const membership = rows(ctx, 'meal_memberships', 'WHERE employee_id=? AND effective_date<=? ORDER BY effective_date DESC LIMIT 1', [id, date])[0];
    const choice = rows(ctx, 'meal_choices', 'WHERE employee_id=? AND date=?', [id, date])[0];
    const serving = override ? Boolean(override.serving) : schedule.weekdays.includes(new Date(`${date}T00:00:00Z`).getUTCDay());
    const eligible = Boolean(membership?.participating), eating = serving && eligible && (!choice || Boolean(choice.eating));
    const locked = ctx.now >= at(date, override?.cutoff || schedule.cutoff) || rows(ctx, 'meal_orders', 'WHERE date=? LIMIT 1', [date]).length > 0;
    return { date, serving, eligible, eating, locked, canChange: serving && eligible && !locked, schedule };
}
function leaveDates(leaves, start, end) {
    const dates = new Set();
    for (const leave of leaves) for (let date = dateOf(Math.max(at(start), at(dateOf(leave.start_at)))); date < end && at(date) < leave.end_at; date = addDays(date, 1)) dates.add(date);
    return dates;
}
function fullDayLeave(ctx, leave, date, schedule) {
    const hydrated = { ...leave };
    if (leave.date_selection_mode === 'explicit_dates') hydrated.daily_hours = rows(ctx, 'leave_entitlement_charges', 'WHERE request_id=? ORDER BY date', [leave.id]).map(row => ({ date: row.date, hours: row.units / 100 }));
    if (leave.date_selection_mode === 'explicit_segments') hydrated.leave_segments = rows(ctx, 'leave_request_segments', 'WHERE request_id=? ORDER BY start_at', [leave.id]).map(row => ({ id: row.id, startAt: row.start_at, endAt: row.end_at, hours: row.units / 100 }));
    const segments = getLeaveDateSegments(hydrated).filter(segment => segment.date === date);
    if (leave.date_selection_mode === 'explicit_segments') return segments.length > 0 && guaranteedLeaveHoursInRange(segments, at(date, schedule.leaveStart), at(date, schedule.leaveEnd)) >= 7.5 && segments[0].startAt <= at(date, schedule.leaveStart) && segments.at(-1).endAt >= at(date, schedule.leaveEnd);
    return segments.some(segment => (leave.date_selection_mode !== 'explicit_dates' || segment.hours >= 7.5) && segment.startAt <= at(date, schedule.leaveStart) && segment.endAt >= at(date, schedule.leaveEnd));
}
function onAudit(ctx, record) {
    const after = parse(record.after_data), before = parse(record.before_data), action = record.action || '';
    if (action.startsWith('salary_advance_') && !['salary_advance_submitted', 'salary_advance_exported'].includes(action)) {
        const labels = { approved: '借支申請已複核', rejected: '借支申請已退回', cancelled: '借支申請已取消', withdrawn: '借支申請已撤回', paper_approved: '借支紙本核准已補登', paper_corrected: '借支補登紀錄已修正' };
        let title = labels[action.slice('salary_advance_'.length)];
        if (action === 'salary_advance_approved' && after.approvedAmount !== after.requestedAmount) title = '借支已複核，核准金額有調整（不表示已發放）';
        else if (action === 'salary_advance_approved') title += '（不表示已發放）';
        if (title && isCurrent(ctx,employee(after),after.createdAt) && !(action === 'salary_advance_withdrawn' && String(record.actor_id) === String(employee(after)))) emit(ctx, employee(after), 'salary', title, { kind: 'salary', id: record.target_id, date: `${after.applicationMonth}-01`, scope: 'mine' }, { subjectId: record.target_id });
        const registeredBy = after.registeredBy || before.registeredBy;
        if (['salary_advance_paper_corrected', 'salary_advance_cancelled'].includes(action) && registeredBy && isCurrent(ctx,registeredBy,after.createdAt) && String(registeredBy) !== String(employee(after)) && String(registeredBy) !== String(record.actor_id)) emit(ctx, registeredBy, 'salary', '原補登借支紀錄已有後續異動', { kind: 'salary', id: record.target_id, date: `${after.applicationMonth}-01`, scope: 'admin', watcher: true }, { subjectId: record.target_id });
    }
    if (action === 'meal_choice' && String(record.actor_id) !== String(employee(after)) && Boolean(before.eating) !== Boolean(after.eating)) {
        emit(ctx, employee(after), 'meals', '午餐代登結果已更新', { kind: 'meals', date: after.date, scope: 'mine' });
    }
    if (action === 'meal_membership') emit(ctx, employee(after), 'meals', '團膳參加資格已更新', { kind: 'meals', date: after.effective_date, scope: 'mine' });
    if (record.target_type === 'leave_request') {
        const request = rows(ctx, 'leave_requests', 'WHERE id=?', [record.target_id])[0];
        if (request && isCurrent(ctx,request.employee_id,request.created_at) && ['withdrawn', 'rejected', 'cancelled', 'voided'].includes(request.status)) {
            for (const choice of rows(ctx, 'meal_choices', 'WHERE employee_id=? AND eating=0 AND date>=?', [request.employee_id, today(ctx)])) {
                if (choice.reason?.startsWith(`請假申請 ${request.id}：`)) {
                    const day = mealForPerson(ctx, choice.date, request.employee_id);
                    if (day.eating) continue;
                    const action = mealAction(day, day);
                    emit(ctx, request.employee_id, 'meals', '請假已異動，午餐仍已取消', { kind: 'meals', date: choice.date, scope: 'mine', actionable: action.actionable }, { body: action.body, key: `meals:restore:${request.id}:${choice.date}:${record.id}` });
                }
            }
        }
    }
    if (action === 'meal_day' && after.serving === false) {
        const oldSchedule = parse(rows(ctx, 'meal_schedules', 'WHERE effective_date<=? ORDER BY effective_date DESC LIMIT 1', [after.date])[0]?.data_json);
        const previouslyServing = before.serving == null ? (oldSchedule.weekdays || []).includes(new Date(`${after.date}T00:00:00Z`).getUTCDay()) : Boolean(before.serving);
        if (!previouslyServing) return;
        const day = ctx.db.getMeals().dayState(after.date, ctx.now);
        for (const row of day.rows.filter(row => row.eligible && row.choice !== 'skip')) emit(ctx, employee(row), 'meals', '午餐供餐安排已變更', { kind: 'meals', date: after.date, scope: 'mine' });
    }
    if (action === 'meal_schedule' && Array.isArray(after.weekdays)) {
        const effective = String(record.target_id || today(ctx));
        const previous = before.data_json ? parse(before.data_json) : Array.isArray(before.weekdays) ? before : parse(rows(ctx, 'meal_schedules', 'WHERE effective_date<? ORDER BY effective_date DESC LIMIT 1', [effective])[0]?.data_json);
        const removed = (previous.weekdays || []).filter(day => !after.weekdays.includes(day));
        if (removed.length) {
            const next = rows(ctx, 'meal_schedules', 'WHERE effective_date>? ORDER BY effective_date LIMIT 1', [effective])[0]?.effective_date || '9999-12-31';
            const start = effective > today(ctx) ? effective : today(ctx), dates = new Set();
            for (let date = start; date < next && date < addDays(start, 31); date = addDays(date, 1)) dates.add(date);
            for (const choice of rows(ctx, 'meal_choices', 'WHERE date>=? AND date<? AND eating=1', [start, next])) dates.add(choice.date);
            const recipients = new Set();
            for (const date of dates) if (removed.includes(new Date(`${date}T00:00:00Z`).getUTCDay()) && !rows(ctx, 'meal_days', 'WHERE date=?', [date]).length) {
                const day = ctx.db.getMeals().dayState(date, ctx.now);
                if (!day.serving) for (const row of day.rows.filter(row => row.eligible && row.choice !== 'skip')) recipients.add(employee(row));
            }
            for (const id of recipients) emit(ctx, id, 'meals', '午餐供餐制度已變更，請確認預訂', { kind: 'meals', date: effective, scope: 'mine' });
        }
    }
    if (action === 'leave_entitlement') emit(ctx, employee(after), 'balances', '假別額度已更新', { kind: 'balances', id: record.target_id, year: after.year, scope: 'mine' });
    if (['annual_leave_grant', 'annual_leave_correction', 'annual_leave_close'].includes(action)) {
        const title = { annual_leave_grant: '特休額度已入帳', annual_leave_correction: '特休額度已調整', annual_leave_close: '特休結算或遞延已登記' }[action];
        for (const id of new Set((after.rows || []).filter(row => row.status !== 'unchanged' && row.status !== 'blocked').map(employee).filter(Boolean))) emit(ctx, id, 'balances', title, { kind: 'balances', id: record.target_id, scope: 'mine' });
    }
}
function tasks(ctx) {
    const result = [], date = today(ctx), month = date.slice(0, 7);
    if (can(ctx, 'admin.salary_advances.review')) {
        for (const row of rows(ctx, 'salary_advance_requests', "WHERE status='pending_admin'")) result.push({ key: `salary:review:${row.id}`, category: 'salary', title: '借支申請待複核', body: '請開啟管理部待複核頁面處理。', target: { kind: 'salary', id: row.id, date: `${row.application_month}-01`, scope: 'admin' }, createdAt: row.created_at });
    }
    if (can(ctx, 'admin.meals.view') && can(ctx, 'admin.meals.close') && ctx.db.getMeals) {
        // Unresolved supplier differences do not expire. Read each submitted
        // date once from the order index without loading every revision snapshot.
        for (const order of rows(ctx, 'meal_orders', '', [], 'DISTINCT date')) {
            const day = ctx.db.getMeals().dayState(order.date, ctx.now);
            if (day.revision && day.changes.length) result.push({ key: `meals:difference:${day.date}`, category: 'meals', title: '午餐交單內容有異動', body: '請核對已交單內容與最新登記。', target: { kind: 'meals', date: day.date, scope: 'admin' }, createdAt: ctx.now });
        }
    }
    if (can(ctx, 'admin.meals.view') && can(ctx, 'admin.meals.manage') && ctx.db.getMeals) {
        const end = addDays(date, 31), leaves = rows(ctx, 'leave_requests', "WHERE status='approved' AND end_at>? AND start_at<?", [at(date), at(end)]);
        const dates = leaveDates(leaves, date, end);
        for (const value of dates) {
            const day = ctx.db.getMeals().dayState(value, ctx.now);
            if (day.rows.some(row => row.warning)) result.push({ key: `meals:leave-warning:${day.date}`, category: 'meals', title: '請假日期仍有午餐預訂待確認', body: '請與員工確認是否保留餐點。', target: { kind: 'meals', date: day.date, scope: 'admin', permission: 'admin.meals.manage' }, createdAt: ctx.now });
        }
    }
    const policyAccess = can(ctx, 'admin.leave.entitlements.policy.manage'), closeAccess = can(ctx, 'admin.leave.entitlements.close');
    if (policyAccess) {
        for (const source of rows(ctx, 'employee_service_periods')) {
            const row = parse(source.data_json);
            if (row.reviewRequired) result.push({ key: `balances:review:${row.employeeId}`, category: 'balances', title: '特休年資資料待核對', body: '請核對年資與歷史權利資料。', target: { kind: 'balances', id: row.employeeId, scope: 'admin' }, createdAt: source.updated_at || ctx.now });
        }
    }
    if (closeAccess) {
        for (const source of rows(ctx, 'annual_leave_year_closures')) {
            const row = parse(source.data_json);
            if (row.status === 'wage_pending') result.push({ key: `balances:wage:${source.id}`, category: 'balances', title: '特休未休工資待核對', body: '結算紀錄尚待薪資人員核對；不表示已付款。', target: { kind: 'balances', id: source.id, scope: 'admin', permission: 'admin.leave.entitlements.close' }, createdAt: row.calculatedAt || ctx.now });
        }
    }
    return result;
}
function scheduled(ctx) {
    if (!ctx.userId) return;
    const date = today(ctx), month = date.slice(0, 7), id = String(ctx.userId);
    if (ctx.db.getMeals) {
        const end = addDays(date, 31), leaves = rows(ctx, 'leave_requests', "WHERE employee_id=? AND status='approved' AND end_at>? AND start_at<?", [id, at(date), at(end)]).filter(row => isCurrent(ctx,id,row.created_at));
        for (const value of leaveDates(leaves, date, end)) {
            const day = mealForPerson(ctx, value, id);
            if (day.eating && leaves.some(leave => fullDayLeave(ctx, leave, value, day.schedule))) emit(ctx, id, 'meals', '請假日期仍預訂午餐，請確認', { kind: 'meals', date: value, scope: 'mine', actionable: day.canChange }, { body: day.canChange ? '請開啟該日確認是否保留午餐；可於截止前自行變更。' : '已截止或結單，請洽團膳管理者確認是否保留午餐。', key: `meals:leave-warning:${id}:${value}` });
        }
    }
    if (ctx.db.getAnnualLeave && rows(ctx, 'annual_leave_accounts', 'WHERE employee_id=? AND active=1 LIMIT 1', [id]).length) {
        const years = new Set([Number(date.slice(0, 4)), Number(addDays(date, 30).slice(0, 4))]);
        const allocations = new Map();
        for (const year of years) for (const account of ctx.db.getAnnualLeave().employeeView([id], year).employees) for (const row of account.allocations) allocations.set(row.id, row);
        for (const row of allocations.values()) {
            const days = (Date.parse(row.periodEndExclusive) - Date.parse(date)) / 86400000;
            if (days > 0 && days <= 30 && row.availableHours != null && compare(row.availableHours, '0') > 0) emit(ctx, id, 'balances', '特休權利期間即將到期', { kind: 'balances', id: row.id, scope: 'mine' }, { key: `balances:expiry:${id}:${row.id}:${row.periodEndExclusive}` });
        }
    }
}
function visible(ctx, item) {
    const target = item.target || {};
    if (target.scope === 'mine') return String(item.recipient ?? item.recipient_id) === String(ctx.userId);
    if (target.scope !== 'admin') return false;
    if (item.category === 'salary') return target.watcher ? can(ctx, 'admin.salary_advances.view') && (can(ctx, 'admin.salary_advances.paper') || can(ctx, 'admin.salary_advances.review')) : can(ctx, 'admin.salary_advances.review');
    if (item.category === 'meals') return can(ctx, 'admin.meals.view') && can(ctx, target.permission === 'admin.meals.manage' ? target.permission : 'admin.meals.close');
    return item.category === 'balances' && can(ctx, target.permission === 'admin.leave.entitlements.close' ? target.permission : 'admin.leave.entitlements.policy.manage');
}
module.exports = { onAudit, tasks, scheduled, visible };
