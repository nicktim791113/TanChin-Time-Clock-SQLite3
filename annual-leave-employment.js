'use strict';

// Employment snapshots are append-only. Inactive accounts remain historical,
// never a second source for a new period with the same employee number.
function createAnnualLeaveEmployment(sql, { fail, date, taipeiDay, parse }) {
    sql.exec(`CREATE TABLE IF NOT EXISTS annual_leave_employment_history (
      id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, data_json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS annual_leave_roster_departure_guards (employee_id TEXT PRIMARY KEY, data_json TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS annual_employment_history_no_update BEFORE UPDATE ON annual_leave_employment_history
      BEGIN SELECT RAISE(ABORT,'任職歷史不可覆寫'); END;
      CREATE TRIGGER IF NOT EXISTS annual_employment_history_no_delete BEFORE DELETE ON annual_leave_employment_history
      BEGIN SELECT RAISE(ABORT,'任職歷史不可刪除'); END;`);
    const history = (employeeId) =>
        sql
            .prepare(
                "SELECT * FROM annual_leave_employment_history ORDER BY json_extract(data_json,'$.hireDate'),created_at,id"
            )
            .all()
            .filter((row) => !employeeId || row.employee_id === employeeId)
            .map((row) => ({ ...parse(row.data_json), id: row.id, employeeId: row.employee_id }));
    function assertRoster(employees) {
        const current = sql.prepare('SELECT id,hire_date,termination_date FROM employees').all();
        for (const next of employees) {
            const employeeId = String(next.id || '').trim(),
                before = current.find((p) => p.id === employeeId);
            const managed =
                sql.prepare('SELECT 1 FROM employee_service_periods WHERE employee_id=?').get(employeeId) ||
                sql.prepare('SELECT 1 FROM annual_leave_accounts WHERE employee_id=? AND active=1').get(employeeId);
            const past = history(employeeId);
            if (!before && past.length)
                fail('此工號已有任職歷史，請使用重新入職流程核對，不可用新增名冊重用工號。', 409);
            if (!before || (!managed && !past.length)) continue;
            const hire = String(next.hire_date || '').trim(),
                leave = String(next.termination_date || '').trim();
            // Keep the registered boundary across ordinary roster corrections.
            // A verified rehire appends history, which starts a fresh guard scope.
            const historyId = past.at(-1)?.id || '';
            const guardRow = sql
                .prepare('SELECT data_json FROM annual_leave_roster_departure_guards WHERE employee_id=?')
                .get(employeeId);
            let guard = guardRow ? parse(guardRow.data_json) : null;
            if (guard?.historyId !== historyId) guard = null;
            if (!guard && before.termination_date) {
                guard = { historyId, leaveDate: before.termination_date };
            }
            if (guard && hire !== before.hire_date && (!hire || hire > guard.leaveDate))
                fail(
                    '名冊已登錄離職日期；重新入職請使用專用流程，不能先清除離職日再改到職日。原任職日期更正須仍在原區間內。',
                    409
                );
            const serviceRow = sql
                .prepare('SELECT data_json FROM employee_service_periods WHERE employee_id=?')
                .get(employeeId);
            const service = serviceRow ? parse(serviceRow.data_json) : null;
            if (service?.leaveDate && (hire > service.leaveDate || !leave))
                fail('已核對舊任職離職日，請使用重新入職流程，不可由名冊清除或跨越。', 409);
            const confirmedTermination =
                (service?.leaveDate === before.termination_date && service?.hireDate === before.hire_date) ||
                sql
                    .prepare(
                        "SELECT 1 FROM annual_leave_year_closures c JOIN annual_leave_accounts a ON a.id=c.account_id WHERE a.employee_id=? AND a.active=1 AND json_extract(c.data_json,'$.closureType')='termination'"
                    )
                    .get(employeeId);
            if (
                before.termination_date &&
                ((hire !== before.hire_date && (!hire || hire > before.termination_date)) ||
                    (!leave && confirmedTermination))
            )
                fail('名冊已登錄離職日期；重新入職請使用專用流程，已核對的任職邊界不可直接清除。', 409);
            if (past.length && hire !== before.hire_date)
                fail('此員工已有封存任職歷史，到職日變更須人工核對，不可改寫任職邊界。', 409);
            if (past.length && (date(hire) <= past.at(-1).leaveDate || (leave && date(leave) < hire)))
                fail('任職區間與歷史重疊或倒置，請先核對。', 409);
        }
    }
    // All request writers (including approved correction/void modules) meet
    // these SQL guards. Reason-only edits remain available for history notes.
    const oldDate = "date(OLD.start_at / 1000,'unixepoch','+8 hours')";
    const oldLast = "date((OLD.end_at - 1) / 1000,'unixepoch','+8 hours')";
    const nextDate = "date(NEW.start_at / 1000,'unixepoch','+8 hours')";
    const nextLast = "date((NEW.end_at - 1) / 1000,'unixepoch','+8 hours')";
    const historical = (
        who,
        start,
        end
    ) => `EXISTS(SELECT 1 FROM annual_leave_employment_history h WHERE h.employee_id=${who}
        AND ${start} < json_extract(h.data_json,'$.rehireDate'))`;
    const managedType = (who, type) =>
        `(${type}='annual' OR EXISTS(SELECT 1 FROM leave_types t WHERE t.id=${type} AND trim(t.name) IN ('特休','特休假','特別休假')) OR EXISTS(SELECT 1 FROM annual_leave_accounts a WHERE a.employee_id=${who} AND a.leave_type_id=${type}) OR EXISTS(SELECT 1 FROM annual_leave_policy_versions p WHERE p.leave_type_id=${type}))`;
    sql.exec(`CREATE TRIGGER IF NOT EXISTS annual_employment_leave_insert BEFORE INSERT ON leave_requests
      WHEN ${managedType('NEW.employee_id', 'NEW.leave_type_id')} AND EXISTS(SELECT 1 FROM annual_leave_employment_history h WHERE h.employee_id=NEW.employee_id)
      AND (${historical('NEW.employee_id', nextDate, nextLast)} OR ${nextLast} < ${nextDate})
      BEGIN SELECT RAISE(ABORT,'舊任職或跨任職請假須先人工核對，不可扣新任職額度'); END;
      CREATE TRIGGER IF NOT EXISTS annual_employment_leave_update BEFORE UPDATE ON leave_requests
      WHEN (OLD.employee_id IS NOT NEW.employee_id OR OLD.leave_type_id IS NOT NEW.leave_type_id OR OLD.start_at IS NOT NEW.start_at OR OLD.end_at IS NOT NEW.end_at OR OLD.duration_hours IS NOT NEW.duration_hours OR OLD.status IS NOT NEW.status)
      AND ((${managedType('OLD.employee_id', 'OLD.leave_type_id')} AND ${historical('OLD.employee_id', oldDate, oldLast)})
        OR (${managedType('NEW.employee_id', 'NEW.leave_type_id')} AND ${historical('NEW.employee_id', nextDate, nextLast)}))
      BEGIN SELECT RAISE(ABORT,'更動已結清舊任職請假須先人工核對'); END;
      CREATE TRIGGER IF NOT EXISTS annual_employment_charge_insert BEFORE INSERT ON leave_entitlement_charges
      WHEN EXISTS(SELECT 1 FROM leave_requests r JOIN annual_leave_employment_history h ON h.employee_id=r.employee_id
        WHERE r.id=NEW.request_id AND ${managedType('r.employee_id', 'r.leave_type_id')} AND NEW.date < json_extract(h.data_json,'$.rehireDate'))
      BEGIN SELECT RAISE(ABORT,'更動舊任職每日扣抵須先人工核對'); END;
      CREATE TRIGGER IF NOT EXISTS annual_employment_leave_delete BEFORE DELETE ON leave_requests
      WHEN ${managedType('OLD.employee_id', 'OLD.leave_type_id')} AND ${historical('OLD.employee_id', oldDate, oldLast)}
      BEGIN SELECT RAISE(ABORT,'刪除舊任職請假須先人工核對'); END;
      CREATE TRIGGER IF NOT EXISTS annual_employment_charge_update BEFORE UPDATE ON leave_entitlement_charges
      WHEN EXISTS(SELECT 1 FROM leave_requests r JOIN annual_leave_employment_history h ON h.employee_id=r.employee_id
        WHERE r.id IN (OLD.request_id,NEW.request_id) AND ${managedType('r.employee_id', 'r.leave_type_id')}
          AND (OLD.date < json_extract(h.data_json,'$.rehireDate') OR NEW.date < json_extract(h.data_json,'$.rehireDate')))
      BEGIN SELECT RAISE(ABORT,'更動舊任職每日扣抵須先人工核對'); END;
      CREATE TRIGGER IF NOT EXISTS annual_employment_charge_delete BEFORE DELETE ON leave_entitlement_charges
      WHEN EXISTS(SELECT 1 FROM leave_requests r JOIN annual_leave_employment_history h ON h.employee_id=r.employee_id
        WHERE r.id=OLD.request_id AND ${managedType('r.employee_id', 'r.leave_type_id')} AND OLD.date < json_extract(h.data_json,'$.rehireDate'))
      BEGIN SELECT RAISE(ABORT,'更動舊任職每日扣抵須先人工核對'); END;`);
    return { history, assertRoster };
}
// The shared roster writer calls this only inside its existing save transaction,
// before replacing the roster. Reading/asserting a roster never records a guard.
function recordRosterDepartureGuards(sql, nextEmployees) {
    const retained = new Set(nextEmployees.map((e) => String(e.id || '').trim()));
    for (const before of sql.prepare("SELECT id,termination_date FROM employees WHERE termination_date<>''").all()) {
        if (!retained.has(before.id)) continue;
        const history = sql
            .prepare(
                "SELECT id FROM annual_leave_employment_history WHERE employee_id=? ORDER BY json_extract(data_json,'$.hireDate'),created_at,id"
            )
            .all(before.id);
        const managed =
            sql.prepare('SELECT 1 FROM employee_service_periods WHERE employee_id=?').get(before.id) ||
            sql.prepare('SELECT 1 FROM annual_leave_accounts WHERE employee_id=? AND active=1').get(before.id);
        if (!managed && !history.length) continue;
        const historyId = history.at(-1)?.id || '';
        const row = sql
            .prepare('SELECT data_json FROM annual_leave_roster_departure_guards WHERE employee_id=?')
            .get(before.id);
        if (row && JSON.parse(row.data_json).historyId === historyId) continue;
        sql.prepare('INSERT OR REPLACE INTO annual_leave_roster_departure_guards VALUES (?,?)').run(
            before.id,
            JSON.stringify({ historyId, leaveDate: before.termination_date })
        );
    }
}
module.exports = { createAnnualLeaveEmployment, recordRosterDepartureGuards };
