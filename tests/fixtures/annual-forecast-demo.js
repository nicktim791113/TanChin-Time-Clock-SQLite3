'use strict';
// Disposable synthetic UI station. Run with Electron in Node mode:
// tests/fixtures/annual-forecast-demo.js annual|calendar|rehire [--self-test]
// Only the business-store clock is fixed. Browser credentials and sessions use real time.
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const Module = require('node:module');
const Database = require('better-sqlite3');
const db = require('../../database');
const credentials = require('../../web-credentials');
const calculator = require('../../annual-leave-calculator');
const mode = process.argv[2];
if (!['annual', 'calendar', 'rehire'].includes(mode)) throw new Error('Specify annual, calendar or rehire.');
const selfTest = process.argv.includes('--self-test');
const date = '2026-12-30';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-annual-forecast-' + mode + '-'));
const file = path.join(dir, 'demo.db');
const output = path.join(dir, 'readback.json');
const storeNow = () => Date.parse(date + 'T12:00:00+08:00');
const realNow = Date.now;
Date.now = storeNow;
try {
    db.init(file);
} finally {
    Date.now = realNow;
}
const store = db.getAnnualLeave();
const audit = (entry) => ({
    actor_id: 'forecast-demo',
    actor_role: 'system_admin',
    ...entry,
});
const ctx = { actorId: 'forecast-demo', sessionKey: 'isolated-forecast' };
const period = mode === 'annual' ? 'anniversary' : 'calendar_year';
let baseline,
    timer,
    server,
    application,
    stopping = false;
const checks = {};
const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const quote = (value) => '"' + value.replace(/"/g, '""') + '"';
const person = (id, hire_date = '', termination_date = '') => ({
    id,
    name: '合成驗收' + id,
    hire_date,
    termination_date,
    department: '隔離驗收',
    password: '1548',
    card: 'QA-' + id,
});
function request(id, employee_id, day, hours, status = 'approved') {
    db.createLeaveRequest({
        id,
        employee_id,
        leave_type_id: 'annual',
        start_at: Date.parse(day + 'T08:00:00+08:00'),
        end_at: Date.parse(day + 'T17:00:00+08:00'),
        duration_hours: hours,
        explicit_duration_hours: hours,
        daily_hours: [{ date: day, hours }],
        status,
        supervisor_id: 'ZQA',
        approval_mode: 'admin_paper_approved',
        reason: '全合成驗收資料',
        created_at: realNow(),
        updated_at: realNow(),
    });
}
const recognized = {
    serviceDate: '2016-01-01',
    employmentType: 'part_time_same_days',
    dayHours: '4',
    excludedPeriods: [{ start: '2026-07-01', end: '2026-08-01', reason: 'QA_PRIVATE_ABSENCE' }],
};
function saveService(employeeId, serviceDate, effectiveFrom = '2026-01-01', terms = {}) {
    return store.saveService(
        {
            revision: store.revision(),
            employeeId,
            serviceDate,
            serviceEffectiveFrom: effectiveFrom,
            dayHours: '8',
            employmentType: 'full_time',
            entitlementFactor: '1',
            excludedPeriods: [],
            ...terms,
            verified: true,
            edgeDateConfirmed: true,
            cutoverDate: effectiveFrom,
            openingHours: '0',
            openingExpires: effectiveFrom.slice(0, 4) + '-12-31',
            takeoverConfirmed: true,
            openingSource: '合成舊期已完成核對',
            reason: '全合成核對',
            confirm: true,
        },
        audit
    );
}
function confirm(kind, preview) {
    if (preview.blocked)
        throw new Error('Synthetic ' + kind + ' seed blocked: ' + JSON.stringify(preview.rows.map((r) => r.warnings)));
    return store[kind + 'Confirm'](
        {
            previewId: preview.previewId,
            digest: preview.digest,
            revision: preview.revision,
            confirm: true,
            reason: '全合成驗收入帳',
            idempotencyKey: crypto.randomUUID(),
        },
        audit,
        ctx
    );
}
function grant(policyId, employeeIds, asOf) {
    return confirm(
        'grant',
        store.grantPreview(
            {
                revision: store.revision(),
                policyId,
                employeeIds,
                year: Number(asOf.slice(0, 4)),
                asOf,
                reason: '全合成到期給假',
            },
            ctx
        )
    );
}
function businessTables() {
    const sql = new Database(file, { readonly: true, fileMustExist: true });
    sql.pragma('query_only = ON');
    try {
        return sql.transaction(() => {
            const names = sql
                .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
                .all()
                .map((r) => r.name)
                .filter((name) =>
                    /^(employees|departments|leave_types|leave_approval_routes|leave_requests|leave_request_segments|leave_approval_steps|leave_entitlements|leave_entitlement_charges|leave_entitlement_employee_epochs|employee_service_periods|annual_leave_.+|request_review_policies|request_review_votes|request_review_epochs)$/.test(
                        name
                    )
                );
            const result = {};
            for (const name of names) {
                const rows = sql
                    .prepare('SELECT * FROM ' + quote(name))
                    .all()
                    .map((r) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b))))
                    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
                result[name] = { count: rows.length, sha256: digest(rows) };
            }
            // Only business rules are included; no passwords, device diagnostics,
            // login audit, session state, web credentials or browser preferences.
            const settings = sql
                .prepare(
                    "SELECT key,value FROM settings WHERE key LIKE 'annual%' OR key LIKE 'leaveEntitlement%' ORDER BY key"
                )
                .all();
            result['settings:annual-and-entitlements'] = {
                count: settings.length,
                sha256: digest(settings),
            };
            return result;
        })();
    } finally {
        sql.close();
    }
}
function expectedNumbers() {
    const result = {};
    for (const year of [2026, 2027, 2028]) {
        result[year] = db
            .loadEmployees()
            .filter((p) => p.id !== 'ZQA')
            .map((p) => {
                if (!p.hire_date) return { employeeId: p.id, state: 'missing_hire_date' };
                const value = calculator.calculate({
                    employeeId: p.id,
                    hireDate: p.hire_date,
                    serviceDate: p.hire_date,
                    leaveDate: p.termination_date || undefined,
                    year,
                    asOf: year + '-12-31',
                    period,
                    prorationBasis: 'calendar_month',
                    rounding: 'raw',
                    halfYearMode: 'prorated',
                    dayHours: '8',
                    employmentType: 'full_time',
                    entitlementFactor: '1',
                    edgeDateConfirmed: true,
                    ...(p.id === '0008' ? recognized : {}),
                });
                if (p.termination_date && p.termination_date < year + '-01-01')
                    return {
                        employeeId: p.id,
                        annualDays: calculator.rational('0'),
                        annualHours: calculator.rational('0'),
                        sourceEvents: [],
                    };
                return {
                    employeeId: p.id,
                    annualDays: value.annual.rawDays,
                    annualHours: value.annual.rawHours,
                    sourceEvents: value.sourceLots
                        .filter((s) => s.status === 'acquired')
                        .map((s) => ({
                            eventKey: s.eventKey,
                            acquisitionDate: s.acquisitionDate,
                            statutoryHours: s.statutoryHours,
                        })),
                };
            });
    }
    return result;
}
function snapshot(phase) {
    const current = businessTables();
    if (!baseline) baseline = current;
    const changedTables = [...new Set([...Object.keys(baseline), ...Object.keys(current)])].filter(
        (name) => digest(baseline[name] || null) !== digest(current[name] || null)
    );
    const state = store.state(2026);
    const summary = {
        rosterCount: db.loadEmployees().length,
        employees: db.loadEmployees().filter((p) => p.id !== 'ZQA').length,
        services: state.services.length,
        activeAccounts: state.accounts.length,
        history: state.employmentHistory.length,
        policies: state.policies.length,
        automationEnabled: Boolean(store.automation.status().config?.enabled || store.automation.status().enabled),
        currentBalances: state.balances.map((b) => ({
            employeeId: b.employee_id,
            grantHours: b.grantHours,
            usedHours: b.usedHours,
            heldHours: b.heldHours,
            availableHours: b.availableHours,
        })),
        historicalBalances: state.employmentHistory.map((h) => ({
            employeeId: h.employeeId,
            hireDate: h.hireDate,
            leaveDate: h.leaveDate,
            accounts: h.accounts.length,
            usedHours: h.accounts.reduce(
                (n, v) => n + v.allocations.reduce((m, a) => m + Number(a.usedHours.decimal), 0),
                0
            ),
        })),
    };
    const data = {
        mode,
        date,
        phase,
        recordedAt: new Date(realNow()).toISOString(),
        databasePath: file,
        summary,
        checks,
        unchanged: changedTables.length === 0,
        changedTables,
        baseline,
        current,
        expected: expectedNumbers(),
        expectedNote:
            'Pure calculator annual allocation through each year end; forecast is not granted balance, wages or payment. Historical employment is separate. Expected employee figures exclude login administrator ZQA, who remains in the roster with no hire date. No source data or login credentials are exported.',
    };
    fs.writeFileSync(output, JSON.stringify(data, null, 2));
    console.log(
        JSON.stringify({
            event: 'readback',
            mode,
            phase,
            unchanged: data.unchanged,
            changedTables,
            summary,
            output,
        })
    );
    return data;
}
async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    application?.locals.disposeDatabaseBackupRoutes?.();
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    const result = snapshot('stopped');
    db.close();
    process.exit(result.unchanged && !checks.error ? 0 : 1);
}
async function exercise(url) {
    let forecastDigest = '';
    try {
        for (const [employeeId, role] of [
            ['ZQA', 'admin'],
            ['0001', 'employee'],
        ]) {
            const response = await fetch(url + '/api/browser/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    role,
                    employeeId,
                    secret: 'Only-QA-1234',
                    deviceInfo: {
                        deviceId: 'synthetic-' + mode + '-' + employeeId,
                        platform: 'fixture',
                    },
                }),
            });
            const body = await response.json();
            if (!response.ok || !body.token) throw new Error('Normal login failed for synthetic ' + role);
            let token = body.token;
            if (role === 'admin') {
                const select = await fetch(url + '/api/browser/workspace', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + token,
                    },
                    body: JSON.stringify({ role: 'admin' }),
                });
                const selected = await select.json();
                if (!select.ok || !selected.token) throw new Error('Normal admin workspace selection failed');
                token = selected.token;
            }
            checks[role + 'Login'] = true;
            if (role === 'admin') {
                checks.forecasts = {};
                for (const year of [2027, 2028]) {
                    const read = await fetch(url + '/api/browser/annual-leave/forecast?year=' + year, {
                        headers: { Authorization: 'Bearer ' + token },
                    });
                    const data = await read.json();
                    if (!read.ok || !data.forecast?.digest) throw new Error('Forecast query failed for ' + year);
                    checks.forecasts[year] = data.forecast.rows.map((r) => ({
                        employeeId: r.employeeId,
                        annualDays: r.annual?.days,
                        annualHours: r.annual?.hours,
                        earnedHours: r.earned?.hours,
                        warnings: r.warnings,
                    }));
                    if (year === 2027) {
                        forecastDigest = data.forecast.digest;
                        const download = await fetch(
                            url + '/api/browser/annual-leave/forecast.xlsx?year=2027&digest=' + forecastDigest,
                            { headers: { Authorization: 'Bearer ' + token } }
                        );
                        const bytes = new Uint8Array(await download.arrayBuffer());
                        if (!download.ok || bytes[0] !== 80 || bytes[1] !== 75)
                            throw new Error('Forecast XLSX download failed');
                        checks.forecastXlsx = true;
                    }
                }
                checks.queryAndExport = true;
            } else {
                for (const endpoint of ['/forecast?year=2027', '/forecast.xlsx?year=2027&digest=' + forecastDigest]) {
                    const forbidden = await fetch(url + '/api/browser/annual-leave' + endpoint, {
                        headers: { Authorization: 'Bearer ' + token },
                    });
                    await forbidden.arrayBuffer();
                    if (forbidden.status !== 403) throw new Error('Employee forecast access must return 403');
                }
                checks.employeeForecastJsonAndXlsxForbidden = true;
            }
        }
        fs.writeFileSync(path.join(dir, 'snapshot.flag'), '');
        const deadline = realNow() + 5000;
        while (fs.existsSync(path.join(dir, 'snapshot.flag'))) {
            if (realNow() > deadline) throw new Error('snapshot.flag timeout');
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    } catch (error) {
        checks.error = error.message;
        console.error('Synthetic station self-test failed:', error.message);
    }
    fs.writeFileSync(path.join(dir, 'stop.flag'), '');
}
async function run() {
    db.saveDepartments([{ id: 'QA', name: '隔離驗收', enabled: true }]);
    const people = [
        person('0001', mode === 'rehire' ? '2016-01-01' : '2026-07-01', mode === 'rehire' ? '2026-05-15' : ''),
        person('0002', '2026-06-01'),
        person('0003', '2016-01-01'),
        person('0004', '2027-03-10'),
        person('0005'),
        person('0006', '2026-07-01', '2027-03-31'),
        person('ZQA'),
    ];
    if (mode !== 'rehire') people.splice(6, 0, person('0007', '2026-08-31'));
    else people.splice(6, 0, person('0008', '2026-06-01'));
    db.saveEmployees(people);
    db.setSetting('browserSecuritySettings', {
        deviceBindingEnabled: false,
        maxDevicesPerEmployee: 1,
        gpsRequiredOnPunch: false,
        maxGpsAccuracyMeters: 300,
    });
    db.saveAccountAccessRecords([
        {
            employee_id: 'ZQA',
            allowed_roles: ['employee', 'admin'],
            admin_preset: 'complete_admin',
            admin_permissions: [],
        },
    ]);
    for (const id of ['ZQA', '0001'])
        db.saveWebCredential(
            {
                employee_id: id,
                credential: await credentials.createCredential(file, id, 'Only-QA-1234'),
                revision: crypto.randomUUID(),
                must_change_password: false,
                privileged_access_enabled: id === 'ZQA',
                updated_by: 'fixture',
            },
            {
                action: 'test_seed',
                target_id: id,
                summary: 'Synthetic forecast credential',
            }
        );
    const policy = store.savePolicy(
        {
            revision: store.revision(),
            name: period === 'anniversary' ? '合成週年制' : '合成曆年制',
            period,
            leaveTypeId: 'annual',
            prorationBasis: 'calendar_month',
            rounding: 'raw',
            halfYearMode: 'prorated',
            effectiveFrom: '2026-01-01',
            agreementReference: '全合成驗收',
            reason: '合成制度設定',
            confirmAnnualLeave: true,
            confirm: true,
        },
        audit
    ).policy;
    if (mode === 'rehire') {
        saveService('0008', recognized.serviceDate, '2026-06-01', recognized);
        saveService('0001', '2016-01-01');
        grant(policy.id, ['0001'], '2026-05-15');
        request('SYNTHETIC-OLD-USED', '0001', '2026-03-10', 8);
        const rows = store
            .state(2026)
            .allocations.filter((a) => a.employeeId === '0001' && calculator.compare(a.availableHours, '0') > 0);
        confirm(
            'close',
            store.closePreview(
                {
                    revision: store.revision(),
                    year: 2026,
                    asOf: '2026-05-15',
                    closureType: 'termination',
                    reason: '全合成舊任職離職結算',
                    rows: rows.map((a) => ({ allocationId: a.id, mode: 'wage' })),
                },
                ctx
            )
        );
        store.rehire(
            {
                revision: store.revision(),
                employeeId: '0001',
                hireDate: '2026-06-01',
                serviceDate: '2026-06-01',
                dayHours: '8',
                employmentType: 'full_time',
                reason: '合成同人重新入職',
                confirm: true,
            },
            audit
        );
        grant(policy.id, ['0001'], date);
        request('SYNTHETIC-NEW-USED', '0001', '2026-12-10', 2);
        request('SYNTHETIC-NEW-HELD', '0001', '2026-12-20', 1, 'pending_supervisor');
        saveService('0003', '2016-01-01');
        grant(policy.id, ['0003'], date);
        request('SYNTHETIC-CURRENT-USED', '0003', '2026-03-11', 8);
        request('SYNTHETIC-CURRENT-HELD', '0003', '2026-12-21', 4, 'pending_admin');
    }
    const original = Module._load;
    Module._load = function (id, ...args) {
        if (id === 'electron')
            return {
                app: {
                    getPath: () => dir,
                    getVersion: () => require('../../package.json').version,
                    quit() {},
                },
                dialog: {},
            };
        return original.call(this, id, ...args);
    };
    let api;
    try {
        api = require('../../server');
    } finally {
        Module._load = original;
    }
    application = api.createServerApp();
    // Loopback QA only. Reused browser profiles can send localhost cookies from many prior test ports.
    server = http.createServer({ maxHeaderSize: 128 * 1024 }, application);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    snapshot('startup');
    console.log(
        JSON.stringify({
            event: 'ready',
            url: 'http://127.0.0.1:' + server.address().port + '/browser/',
            mode,
            date,
            dir,
            pid: process.pid,
        })
    );
    timer = setInterval(() => {
        if (fs.existsSync(path.join(dir, 'stop.flag'))) {
            stop().catch((error) => {
                console.error(error.message);
                process.exit(1);
            });
            return;
        }
        if (fs.existsSync(path.join(dir, 'snapshot.flag'))) {
            snapshot('snapshot');
            fs.unlinkSync(path.join(dir, 'snapshot.flag'));
        }
    }, 250);
    process.once('SIGTERM', () => stop());
    process.once('SIGINT', () => stop());
    if (selfTest) exercise('http://127.0.0.1:' + server.address().port);
}
run().catch((error) => {
    console.error(error);
    checks.error = error.message;
    if (server) stop();
    else {
        db.close();
        process.exitCode = 1;
    }
});
