'use strict';
// Call only after the enclosing request has passed its existing reviewer authorization.
// This returns the subject's existing aggregate notice, never other people's balances.
function readAdvanceNotices(db, request, employee) {
    if (!['pending_supervisor', 'pending_admin'].includes(request?.status)) return [];
    employee ||= db.loadEmployees().find((row) => row.id === request.employee_id);
    if (!employee?.hire_date) return [];
    const last = employee.leave_date || employee.termination_date || '';
    const inSegment = (date) => date >= employee.hire_date && (!last || date <= last);
    const validDate = (date) =>
        typeof date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        Number.isFinite(Date.parse(date + 'T00:00:00Z')) &&
        new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date;
    const years = new Set();
    const charges = db.getLeaveEntitlements().charges(request.id);
    if (charges.length) {
        for (const item of charges)
            if (validDate(item.date) && inSegment(item.date) && Number(item.hours) > 0)
                years.add(Number(item.date.slice(0, 4)));
    } else {
        const start = Number(request.start_at),
            end = Number(request.end_at);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
        const taipeiDate = (at) => new Date(at + 28800000).toISOString().slice(0, 10);
        const first = taipeiDate(start) > employee.hire_date ? taipeiDate(start) : employee.hire_date;
        const finish = last && last < taipeiDate(end - 1) ? last : taipeiDate(end - 1);
        if (first > finish) return [];
        for (let year = Number(first.slice(0, 4)); year <= Number(finish.slice(0, 4)) && year <= 2100; year++)
            if (year >= 2017) years.add(year);
    }
    const result = [];
    for (const year of [...years].sort()) {
        if (year < 2017 || year > 2100) continue;
        let balance;
        try {
            balance = db
                .getAnnualLeave()
                .balances([request.employee_id], year)
                .find((row) => row.leave_type_id === request.leave_type_id && row.advanceNotice);
        } catch {
            continue;
        }
        const notice = balance?.advanceNotice;
        if (notice)
            result.push({
                year,
                label: String(notice.label || ''),
                warning: String(notice.warning || ''),
                exceeded: notice.exceeded === true,
                insufficient: notice.insufficient === true,
            });
    }
    return result;
}
function advanceNotices(db, request, employee) {
    try {
        return readAdvanceNotices(db, request, employee);
    } catch {
        return [];
    }
}
module.exports = { advanceNotices };
