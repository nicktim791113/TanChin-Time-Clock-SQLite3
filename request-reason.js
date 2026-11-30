'use strict';

// Online requests share the same business field across self-service and proxy entry.
// Keep historical/paper records readable; validate only when a new online request is submitted.
function normalizeRequestReason(kind, value, { maxLength = Infinity } = {}) {
    const label = kind === 'leave' ? '請假事由' : '加班事由';
    const reason = typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
    const count = Array.from(reason.replace(/\s/gu, '')).length;
    if (count < 5) {
        throw Object.assign(new Error(count === 0
            ? `請填寫${label}（至少 5 個非空白字元）。`
            : `${label}至少需要 5 個非空白字元。`), { status: 400, statusCode: 400 });
    }
    return reason;
}

function employeeRequestReasons(kind, body, employeeIds, { paper = false } = {}) {
    if (!Object.hasOwn(body, 'employeeReasons')) {
        const shared = paper ? String(body.reason || '').trim() : normalizeRequestReason(kind, body.reason, { maxLength: 2000 });
        return new Map(employeeIds.map(id => [id, shared]));
    }
    const values = body.employeeReasons;
    if (!values || typeof values !== 'object' || Array.isArray(values) ||
        Object.keys(values).length !== employeeIds.length || Object.keys(values).some(id => !employeeIds.includes(id)) ||
        employeeIds.some(id => !Object.hasOwn(values, id))) {
        throw Object.assign(new Error('每人事由必須完整對應本次已選員工，不能包含其他工號。'), { status:400, statusCode:400 });
    }
    return new Map(employeeIds.map(id => {
        const value = values[id];
        if (typeof value !== 'string' || !value.trim()) {
            throw Object.assign(new Error(`請填寫 ${id} 的申請事由。`), { status:400, statusCode:400 });
        }
        return [id, paper ? value.trim() : normalizeRequestReason(kind, value, { maxLength:2000 })];
    }));
}

module.exports = { normalizeRequestReason, employeeRequestReasons };
