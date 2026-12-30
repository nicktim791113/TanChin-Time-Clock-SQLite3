const crypto = require('node:crypto');
const { confirmation, requireConfirmation, decisionAudit } = require('./review-confirmation');
const { monthRange, buildCalendar } = require('./request-calendar');
const { proxyReason, requirePersonalSupervisor, isSupervisorSimulation } = require('./supervisor-management');
const { normalizeLeaveDateSelection, leaveOverlapsRange, getLeaveDateSegments } = require('./leave-date-selection');
const { calculateOvertimePeriod, resolveOvertimeBreakSource } = require('./overtime-duration');
const { employeeRequestReasons } = require('./request-reason');

function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function requestPeriod(body, kind) {
    if (kind === 'leave' && body.dateSelectionMode === 'explicit_segments') {
        const period = normalizeLeaveDateSelection({ date_selection_mode: 'explicit_segments', leave_segments: body.leaveSegments });
        for (const segment of period.leave_segments) {
            if (!Object.hasOwn(segment, 'breakMinutes')) fail('每段請假須填寫休息分鐘。');
            const minutes = (segment.endAt - segment.startAt) / 60000;
            if (!Number.isInteger(minutes) || segment.startAt % 60000 || segment.endAt % 60000 ||
                segment.hours !== Math.floor((minutes - segment.breakMinutes) * 100 / 60) / 100) fail('請假時數須依起訖時間扣除休息分鐘自動計算。');
        }
        return period;
    }
    const parse = (date, time) => {
        if (typeof date !== 'string' || !monthRange(date.slice(0, 7)).dates.includes(date) ||
            typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('請輸入有效日期與時間。');
        return Date.parse(`${date}T${time}:00+08:00`);
    };
    const start = parse(body.startDate, body.startTime || (kind === 'leave' ? '08:20' : '17:30'));
    const end = parse(body.endDate, body.endTime || (kind === 'leave' ? '17:00' : '19:30'));
    if (end <= start) fail('結束時間必須晚於開始時間。');
    if (kind === 'leave' && body.dateSelectionMode === 'explicit_dates') {
        return { start_at: start, end_at: end, ...normalizeLeaveDateSelection({ start_at: start, end_at: end,
            date_selection_mode: body.dateSelectionMode, daily_hours: body.dailyHours }) };
    }
    if (kind === 'leave' && body.dateSelectionMode != null && body.dateSelectionMode !== 'legacy_range') fail('請假日期選取模式不正確。');
    if (kind === 'overtime') {
        const period = calculateOvertimePeriod(start, end, body);
        const breakSource = resolveOvertimeBreakSource(start, end, period.break_minutes, body.breakSource);
        return { start_at: start, end_at: end, ...period, ...(breakSource === null ? {} : { break_source: breakSource }) };
    }
    const hours = body.durationHours == null || body.durationHours === '' ? (end - start) / 3600000 : Number(body.durationHours);
    if (!Number.isFinite(hours) || Math.round(hours * 100) <= 0) fail('請輸入有效時數。');
    return { start_at: start, end_at: end, duration_hours: Math.round(hours * 100) / 100 };
}
function attachSupervisorRoutes(server, context) {
    const { db, requireSession, requireRole, requirePermission, auditEntry, notify, buildLookup, formatRecord, validateBoundDevice } = context;
    const store = () => db.getSupervisors();
    const handle = (callback) => (request, response) => {
        try { callback(request, response); }
        catch (error) {
            console.error('[主管代辦]', error.message);
            response.status(error.status || error.statusCode || 500).json({ success: false,
                error: error.status || error.statusCode ? error.message : '主管代辦處理失敗，未儲存異動。' });
        }
    };
    const requireManage = (request, response, next) => {
        if (request.browserSession.impersonation?.active) return response.status(403).json({ success: false, error: '身份模擬不能修改主管授權。' });
        if (request.browserSession.role === 'system_admin') return next();
        return requirePermission('admin.supervisors.manage')(request, response, next);
    };
    server.get('/api/browser/supervisors/assignments', requireSession, requireManage, handle((request, response) => {
        const assignments = store().assignmentsState();
        assignments.reviewOnly = db.getReviewSupervisors().rows().filter((row) => row.supervisor_id &&
            assignments.employees.some((e) => e.id === row.employee_id && !e.supervisorIds.includes(row.supervisor_id)))
            .map(({ employee_id, supervisor_id }) => ({ employeeId: employee_id, supervisorId: supervisor_id }));
        response.json({ success: true, assignments });
    }));
    server.post('/api/browser/supervisors/assignments', requireSession, requireManage, handle((request, response) => {
        store().saveAssignments(request.body || {}, (entry) => auditEntry(request, entry));
        notify(request, 'supervisorAssignments');
        response.json({ success: true, message: '指定代辦主管已儲存。', assignments: store().assignmentsState() });
    }));
    server.post('/api/browser/supervisors/assignments/batch', requireSession, requireManage, handle((request, response) => {
        const result = store().saveAssignmentsBatch(request.body || {}, (entry) => auditEntry(request, entry));
        notify(request, 'supervisorAssignments');
        response.json({ success: true, ...result, message: `${result.updatedCount} 位員工的指定代辦主管已批量儲存。`, assignments: store().assignmentsState() });
    }));
    function requireSupervisor(request, readOnly = false) {
        if (!(readOnly && isSupervisorSimulation(request.browserSession))) {
            requirePersonalSupervisor(request.browserSession);
            validateBoundDevice(request.browserSession);
        }
        if (!readOnly && !store().assignedEmployees(request.browserSession.employeeId).length) fail('目前沒有指定代辦員工。', 403);
    }
    function autoApprovalFor(employeeId, actorId, staff) {
        const policy = db.getReviewSupervisors().policy(employeeId);
        const valid = policy.supervisorIds.length > 0 && policy.supervisorIds.every(id => staff.has(id) && id !== employeeId) &&
            ['any','required'].includes(policy.mode) &&
            (policy.mode === 'any' ? policy.requiredSupervisorIds.length === 0 :
                policy.requiredSupervisorIds.length > 0 && policy.requiredSupervisorIds.every(id => policy.supervisorIds.includes(id)));
        const canAutoApprove = valid && policy.mode === 'any' && policy.supervisorIds.includes(actorId);
        return { policy, valid, canAutoApprove, autoApproveHint: !valid ? '尚未設定有效審核主管，請聯絡管理者。' :
            policy.mode === 'required' ? '指定必審模式須由審核主管人工處理。' :
            !policy.supervisorIds.includes(actorId) ? '你不是此員工的審核主管，送出後等待主管審核。' :
            '可主動勾選自動通過第一關；未勾選則送交主管審核。' };
    }
    function targetFor(request, employeeId, readOnly = false) {
        requireSupervisor(request, readOnly);
        const target = store().assignedEmployees(request.browserSession.employeeId).find((e) => e.id === employeeId);
        if (!target) fail('只能代辦目前明確指定給自己的員工，主管授權可能已變更。', 403);
        return target;
    }
    function targetsFor(request, body, readOnly = false) {
        const ids = body.employeeIds === undefined ? [body.employeeId] : body.employeeIds;
        if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some((id) => typeof id !== 'string' || !id)) fail('請選擇 1 至 100 位代辦員工。');
        if (new Set(ids).size !== ids.length) fail('代辦員工不可重複。');
        return ids.map((id) => targetFor(request, id, readOnly));
    }
    server.post('/api/browser/employee/supervisor/reason-presets', requireSession, requireRole('employee'), handle((request, response) => {
        requireSupervisor(request);
        const reasonPresets = store().saveReasonPresets(request.browserSession.employeeId, request.body || {}, (entry) => auditEntry(request, entry));
        response.json({ success: true, reasonPresets: { ...reasonPresets, canEdit: true } });
    }));
    server.get('/api/browser/employee/supervisor', requireSession, requireRole('employee'), handle((request, response) => {
        requireSupervisor(request, true);
        const canWrite = !isSupervisorSimulation(request.browserSession);
        const range = monthRange(request.query.month);
        const staff = new Set(db.loadEmployees().map(employee => employee.id));
        const employees = store().assignedEmployees(request.browserSession.employeeId).map(employee => {
            const { canAutoApprove, autoApproveHint, valid } = autoApprovalFor(employee.id, request.browserSession.employeeId, staff);
            return { ...employee, canAutoApprove, autoApproveHint, canSubmitRequest: valid };
        });
        const explicitIds = Object.hasOwn(request.query, 'employeeIds');
        if (explicitIds && request.query.employeeId !== undefined) fail('請勿同時指定 employeeIds 與 employeeId。');
        const selection = explicitIds ? request.query.employeeIds : request.query.employeeId ?? employees[0]?.id ?? '';
        const values = Array.isArray(selection) ? selection : [selection];
        if (values.some((value) => typeof value !== 'string')) fail('無效的紀錄查詢員工。');
        const tokens = values.flatMap((value) => value.split(','));
        if (tokens.length > 1000) fail('最多選擇 100 位紀錄查詢員工。');
        if (tokens.length > 1 && tokens.some((id) => !id.trim())) fail('紀錄查詢員工不可包含空值。');
        const employeeIds = [...new Set(tokens.map((id) => id.trim()).filter(Boolean))];
        if (employeeIds.length > 100) fail('最多選擇 100 位紀錄查詢員工。');
        const employeeId = employeeIds[0] || '';
        employeeIds.forEach((id) => { if (!employees.some((employee) => employee.id === id)) fail('只能查詢目前明確指定的員工。', 403); targetFor(request, id, true); });
        const kind = request.query.kind || 'leave';
        if (!['leave', 'overtime'].includes(kind)) fail('無效的代辦項目。');
        if (request.query.date && !range.dates.includes(request.query.date)) fail('日期必須位於選取月份。');
        const page = request.query.page == null ? 1 : Number(request.query.page);
        if (!Number.isSafeInteger(page) || page < 1) fail('無效頁碼。');
        const rows = employeeIds.flatMap((employeeId) => (kind === 'leave' ? db.queryLeaveRequests : db.queryOvertimeRequests)({ employeeId, currentEmployeeOnly: true,
            overlapStartAt: range.start, overlapEndAt: range.end - 1, limit: null })).filter((row) => leaveOverlapsRange(row, range.start, range.end))
            .sort((a, b) => (b.created_at - a.created_at) || (String(a.id) < String(b.id) ? 1 : String(a.id) > String(b.id) ? -1 : 0) || String(a.employee_id).localeCompare(String(b.employee_id)));
        const calendar = buildCalendar(range.month, rows);
        const start = request.query.date ? Date.parse(`${request.query.date}T00:00:00+08:00`) : null;
        const details = start == null ? rows : rows.filter((row) => leaveOverlapsRange(row, start, start + 86400000));
        const totalPages = Math.max(1, Math.ceil(details.length / 50));
        const current = Math.min(page, totalPages);
        const lookup = buildLookup(kind);
        calendar.detail = { page: current, totalPages, totalCount: details.length, records: details.slice((current - 1) * 50, current * 50).map((row) => ({
            ...formatRecord(kind, row, lookup), employeeId: row.employee_id, employeeName: employees.find((e) => e.id === row.employee_id)?.name || '',
            applicantId: row.applicant_id || '', applicantName: row.applicant_id ? lookup.employeeMap.get(row.applicant_id)?.name || '' : '', canProxyWithdraw: kind === 'leave' && ['pending_supervisor', 'pending_admin'].includes(row.status)
        })) };
        const mealDate = request.query.date || range.dates[0];
        const mealDay = db.getMeals().dayState(mealDate);
        const mealCalendars = employeeIds.map((id) => db.getMeals().calendar({ month: range.month, employeeId: id }));
        const meals = mealCalendars.length ? { ...mealCalendars[0], days: mealCalendars[0].days.map((day, index) => ({ ...day,
            rows: mealCalendars.flatMap((calendar) => calendar.days[index].rows),
        })) } : { month: range.month, days: [] };
        response.json({ success: true, proxy: { employees, employeeId, employeeIds, kind, calendar, canWrite,
            reasonPresets: { ...store().reasonPresets(request.browserSession.employeeId), canEdit: canWrite },
            batchMeal: { date: mealDate, version: mealDay.version, employees: employees.map((employee) => {
                const row = mealDay.rows.find((item) => item.employee_id === employee.id);
                return { id: employee.id, eligible: Boolean(row?.eligible), canChange: Boolean(row?.canChange), eating: Boolean(row?.eating) };
            }) },
            leaveTypes: db.loadLeaveTypes().filter((type) => type.enabled).map(({ id, name }) => ({ id, name })),
            leaveBalances: db.getLeaveEntitlements().balances(employeeIds, Number(range.month.slice(0, 4))).map(({ records, updated_by, revision, ...row }) => row),
            meals } });
    }));
    server.post('/api/browser/employee/supervisor/leave/meal-options', requireSession, requireRole('employee'), handle((request, response) => {
        const targets = targetsFor(request, request.body || {}, true);
        const period = requestPeriod(request.body || {}, 'leave');
        response.json({ success: true, options: db.getMeals().getLeaveMealOptions(targets.map((row) => row.id), getLeaveDateSegments(period)) });
    }));
    for (const kind of ['leave', 'overtime']) {
        server.post(`/api/browser/employee/supervisor/${kind}`, requireSession, requireRole('employee'), handle((request, response) => {
            const body = request.body || {};
            const targets = targetsFor(request, body);
            const reason = proxyReason(body.proxyReason);
            const requestReasons = employeeRequestReasons(kind, body, targets.map(target => target.id));
            if (body.confirmApproval !== true) fail('請確認主管代申請送件。');
            const autoIds = body.autoApproveEmployeeIds === undefined ? [] : body.autoApproveEmployeeIds;
            if (!Array.isArray(autoIds) || autoIds.some(id => typeof id !== 'string' || !targets.some(target => target.id === id)) ||
                new Set(autoIds).size !== autoIds.length) fail('自動審核名單必須是本次已選員工且不可重複。');
            const period = requestPeriod(body, kind);
            const type = kind === 'leave' ? db.loadLeaveTypes().find((row) => row.id === body.leaveTypeId && row.enabled) : null;
            if (kind === 'leave' && !type) fail('請選擇有效假別。');
            const now = Date.now();
            const actorId = request.browserSession.employeeId;
            const departments = body.requestDepartmentIds === undefined ? {} : body.requestDepartmentIds;
            const targetIds = new Set(targets.map(target => target.id));
            if (!departments || typeof departments !== 'object' || Array.isArray(departments) ||
                Object.keys(departments).some(id => !targetIds.has(id))) fail('請核對每位代辦員工的申請部門。');
            const batchId = crypto.randomUUID();
            const records = targets.map((target) => ({ id: `${kind}_${now}_${crypto.randomBytes(8).toString('hex')}`, employee_id: target.id,
                applicant_id: actorId, applicant_role: 'supervisor_proxy', proxy_reason: reason, ...period,
                ...db.reviewDepartments.resolve(Object.hasOwn(departments, target.id) ? departments[target.id] : ''),
                ...(kind === 'overtime' ? { conditional_review_fingerprint: body.conditionalReviewFingerprints?.[target.id] } : {}),
                reason: requestReasons.get(target.id),
                status: 'pending_supervisor', supervisor_id: null,
                supervisor_decision: null, supervisor_comment: null, supervisor_decided_at: null,
                approval_mode: 'supervisor_proxy', created_at: now, updated_at: now,
                ...(type ? { leave_type_id: type.id, daily_hours: period.daily_hours ?? body.dailyHours,
                    explicit_duration_hours: period.date_selection_mode === 'explicit_dates' ? period.duration_hours : body.durationHours || '' } : {}) }));
            let preview;
            store().transaction(() => {
                const staff = new Set(db.loadEmployees().map(employee => employee.id));
                const overlap = kind === 'leave' ? db.hasOverlappingLeaveRequest : db.hasOverlappingOvertimeRequest;
                targets.forEach((target) => targetFor(request, target.id));
                // Validate all recipients before any insert, including those without auto-approval.
                const subjects = records.map(record => db.getReviewWorkflow().subjectIdentity(record.employee_id, record.created_at));
                records.forEach(record => {
                    const eligibility = autoApprovalFor(record.employee_id, actorId, staff);
                    if (!eligibility.valid) fail(record.employee_id + ' 尚未設定有效審核主管，整批未建立。', 409);
                    if (autoIds.includes(record.employee_id) && !eligibility.canAutoApprove) fail(record.employee_id + ' 不符合自動審核資格，整批未建立。', 403);
                    Object.assign(record, { status: 'pending_supervisor', supervisor_id: eligibility.policy.supervisorId,
                        supervisor_decision: null, supervisor_comment: null, supervisor_decided_at: null,
                        approval_mode: 'supervisor_proxy', review_policy: eligibility.policy });
                });
                const conflicts = targets.filter((target) => overlap(target.id, period.start_at, period.end_at, '', kind === 'leave' ? period : undefined));
                if (conflicts.length) fail(`${conflicts.map((e) => `${e.id} ${e.name}`).join('、')} 這段時間已有待審或已核准的申請；整批未建立。`, 409);
                const notices = new Map();
                if (autoIds.length || body.previewDepartments === true || body.departmentConfirmation !== undefined) {
                    const departmentWarnings = [];
                    records.forEach((record, index) => {
                        if (!autoIds.includes(record.employee_id)) return;
                        const notice = db.reviewDepartments.notice(record, actorId, kind);
                        notices.set(record.employee_id, notice);
                        if (notice.code !== 'matched') departmentWarnings.push({
                            employeeId: record.employee_id, employeeName: subjects[index].name, ...notice
                        });
                    });
                    const { previewDepartments, departmentConfirmation, ...submitted } = body;
                    const expected = confirmation(request.browserSession, ['auto', kind], [submitted, subjects,
                        records.map(r => [r.employee_id, r.requestDepartmentId, r.requestDepartmentName, r.review_policy]),
                        [...notices]]);
                    if (previewDepartments === true) {
                        preview = { departmentWarnings, departmentConfirmation: expected };
                        return;
                    }
                    requireConfirmation(departmentConfirmation, expected);
                }
                records.forEach((record, index) => {
                    (kind === 'leave' ? db.createLeaveRequest : db.createOvertimeRequest)(record);
                    if (autoIds.includes(record.employee_id)) {
                        const comment = '主管代辦時主動勾選自動通過第一關：' + reason;
                        (kind === 'leave' ? db.updateLeaveRequestSupervisorDecision : db.updateOvertimeRequestSupervisorDecision)({
                            requestId: record.id, reviewerId: actorId, decision: 'approved', comment, decidedAt: now
                        });
                    }
                    if (kind === 'leave' && body.mealOptOuts !== undefined) {
                        if (!Array.isArray(body.mealOptOuts) || body.mealOptOuts.some((item) => !item || !targets.some((target) => target.id === item.employeeId))) fail('不用餐對象必須是本次授權代辦的員工。', 403);
                        db.getMeals().applyLeaveMealOptOut({ employeeIds: [record.employee_id], periods: getLeaveDateSegments(period),
                            selections: body.mealOptOuts.filter((item) => item.employeeId === record.employee_id), requestId: record.id },
                            { actorId, label: '指定主管代請假並取消午餐', audit: (entry) => auditEntry(request, entry) }, now);
                    }
                    const target = targets[index];
                    const savedRecord = kind === 'leave' ? db.getLeaveRequestById(record.id) : db.getOvertimeRequestById(record.id);
                    db.addAuditLog(auditEntry(request, { action: 'supervisor_proxy_create', target_type: `${kind}_request`, target_id: record.id,
                        summary: `指定主管代 ${target.id} ${target.name} 申請${kind === 'leave' ? '請假' : '加班'}（${savedRecord.status === 'pending_supervisor' ? '待主管審核' : savedRecord.status === 'pending_admin' ? '送管理部終審' : savedRecord.status === 'pending_additional' ? '待額外複核' : '已核准'}）：${reason}`,
                        after_data: { ...savedRecord, autoApproveRequested: autoIds.includes(record.employee_id), batchId, batchSize: targets.length,
                            ...(notices.has(record.employee_id) ? { departmentReview: decisionAudit(notices.get(record.employee_id), 'approved') } : {}) } }));
                });
            });
            if (preview) return response.json({ success: true, ...preview });
            notify(request, kind === 'leave' ? 'leaveRequests' : 'overtimeRequests');
            if (kind === 'leave' && body.mealOptOuts?.length) notify(request, 'meals');
            response.json({ success: true, requestId: records[0].id, requestIds: records.map((row) => row.id), createdCount: records.length,
                message: `${records.length} 位員工的代辦${kind === 'leave' ? '請假' : '加班'}已依各人審核規則建立。` });
        }));
    }
    server.post('/api/browser/employee/supervisor/leave/withdraw', requireSession, requireRole('employee'), handle((request, response) => {
        const body = request.body || {};
        requireSupervisor(request);
        const reason = proxyReason(body.reason);
        store().transaction(() => {
            const row = db.getLeaveRequestById(body.requestId);
            if (!row) fail('找不到請假申請。', 404);
            targetFor(request, row.employee_id);
            if (!['pending_supervisor', 'pending_admin'].includes(row.status)) fail('只有尚未終審的請假可以代撤回，已核准案件請聯絡管理部。', 409);
            if (body.updatedAt !== row.updated_at) fail('請假資料已變更，請重新整理。', 409);
            db.withdrawLeaveRequest({ requestId: row.id, withdrawnAt: Date.now() });
            db.addAuditLog(auditEntry(request, { action: 'supervisor_proxy_withdraw', target_type: 'leave_request', target_id: row.id,
                summary: `指定主管代撤回請假：${reason}`, before_data: row, after_data: { ...db.getLeaveRequestById(row.id), withdrawal_reason: reason } }));
        });
        notify(request, 'leaveRequests');
        response.json({ success: true, message: '請假已代撤回。' });
    }));
    server.post('/api/browser/employee/supervisor/meals/choice', requireSession, requireRole('employee'), handle((request, response) => {
        const body = request.body || {};
        const targets = targetsFor(request, body);
        const reason = proxyReason(body.reason);
        const meals = db.getMeals(), now = Date.now();
        store().transaction(() => {
            targets.forEach((target) => targetFor(request, target.id));
            const day = meals.dayState(body.date, now);
            if (body.version !== day.version) fail('資料已變更，請重新整理後再確認。', 409);
            if (day.locked) fail('已達變更截止時間或已結單，請聯絡團膳管理者。', 403);
            const unavailable = targets.filter((target) => !day.serving || !day.rows.find((row) => row.employee_id === target.id)?.eligible);
            if (unavailable.length) fail(`${unavailable.map((e) => `${e.id} ${e.name}`).join('、')} 本日未供餐或未參加團膳；整批未儲存。`);
            targets.forEach((target) => meals.saveChoice({ ...body, employeeId: target.id, reason, version: meals.dayState(body.date, now).version },
                { manager: false, actorId: request.browserSession.employeeId, label: '指定主管代登午餐', audit: (entry) => auditEntry(request, entry) }, now));
        });
        notify(request, 'meals');
        response.json({ success: true, message: `${targets.length} 位員工的午餐代登已儲存。` });
    }));
}
module.exports = { attachSupervisorRoutes, requestPeriod };
