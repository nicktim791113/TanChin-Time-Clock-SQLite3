'use strict';
// Disposable loopback UI fixture; never opens a browser or reads operational data.
// Electron Node mode: annual-advance-demo.js start|manual|leave|notices|schedule [--self-test]
const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    http = require('node:http'),
    crypto = require('node:crypto'),
    Module = require('node:module');
const db = require('../../database'),
    credentials = require('../../web-credentials');
const mode = process.argv[2] || 'start';
if (!['start', 'manual', 'leave', 'notices', 'schedule'].includes(mode))
    throw Error('Specify start, manual, leave, notices or schedule.');
const scheduleDemo = mode === 'schedule';
const noticeDemo = mode === 'notices',
    year = noticeDemo ? 2026 : 2027,
    firstDay = year + '-01-01';
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-advance-' + mode + '-')),
    file = path.join(directory, 'demo.db'),
    dateFile = path.join(directory, 'date.txt'),
    timeFile = path.join(directory, 'time.txt');
let date = mode === 'start' || scheduleDemo ? '2026-12-31' : firstDay,
    instant = scheduleDemo ? '2026-12-31T15:59:00Z' : null,
    lastTime = instant || '',
    server,
    application,
    timer,
    busy = false,
    stopping = false,
    port = 0;
const realNow = Date.now,
    clock = () => Date.parse(instant || date + 'T12:00:00+08:00');
fs.writeFileSync(dateFile, date);
if (scheduleDemo) fs.writeFileSync(timeFile, lastTime);
function init() {
    Date.now = clock;
    try {
        db.init(file);
    } finally {
        Date.now = realNow;
    }
}
init();
const store = () => db.getAnnualLeave(),
    audit = (entry) => ({ actor_id: 'advance-demo', actor_role: 'system_admin', ...entry }),
    ctx = { actorId: 'advance-demo', sessionKey: 'advance-demo-local' };
const person = (id, hire_date = '') => ({
    id,
    name: '合成驗收' + id,
    hire_date,
    department: '隔離驗收',
    card: 'QA-' + id,
    password: '1548',
});
function request(id, employeeId, days, status = 'approved', hours = 8) {
    const daily = days.map((date) => ({ date, hours }));
    db.createLeaveRequest({
        id,
        employee_id: employeeId,
        leave_type_id: 'annual',
        start_at: Date.parse(days[0] + 'T08:00:00+08:00'),
        end_at: Date.parse(days.at(-1) + 'T17:00:00+08:00'),
        duration_hours: daily.length * hours,
        explicit_duration_hours: daily.length * hours,
        daily_hours: daily,
        status,
        supervisor_id: 'ZQA',
        approval_mode:
            scheduleDemo && status !== 'approved'
                ? 'employee_request'
                : noticeDemo && status !== 'approved'
                  ? 'self_request'
                  : 'admin_paper_approved',
        ...(scheduleDemo && status === 'pending_admin'
            ? { supervisor_decision: 'approved', supervisor_decided_at: realNow() }
            : {}),
        reason: '全合成驗收，無營運資料',
        created_at: realNow(),
        updated_at: realNow(),
    });
}
function policy(advance = false) {
    return store().savePolicy(
        {
            revision: store().revision(),
            name: advance ? '合成公司元旦預給' : '合成舊曆年制',
            effectiveFrom: advance ? firstDay : '2026-11-01',
            leaveTypeId: 'annual',
            period: 'calendar_year',
            halfYearMode: 'full_at_acquisition_year_end',
            rounding: 'raw',
            prorationBasis: 'calendar_month',
            ...(advance ? { yearGrantMode: 'january_advance' } : {}),
            agreementReference: '全合成制度驗收',
            reason: '全合成設定',
            confirmAnnualLeave: true,
            confirm: true,
        },
        audit,
    ).policy;
}
function service(employeeId) {
    const e = db.loadEmployees().find((e) => e.id === employeeId);
    return store().saveService(
        {
            revision: store().revision(),
            employeeId,
            serviceDate: e.hire_date,
            serviceEffectiveFrom: firstDay,
            cutoverDate: firstDay,
            dayHours: '8',
            employmentType: 'full_time',
            entitlementFactor: '1',
            excludedPeriods: [],
            openingHours: '0',
            openingExpires: year + '-12-31',
            openingSource: '全合成：前期已實際結清',
            verified: true,
            takeoverConfirmed: true,
            edgeDateConfirmed: true,
            confirm: true,
            reason: '全合成年資核實',
        },
        audit,
    );
}
function grant(policyId, employeeId) {
    const s = store(),
        p = s.grantPreview(
            {
                revision: s.revision(),
                policyId,
                employeeIds: [employeeId],
                year,
                asOf: firstDay,
                priorFullSettled: true,
                reason: '合成元旦手動給假',
            },
            ctx,
        );
    if (p.blocked) throw Error('fixture grant blocked: ' + JSON.stringify(p.rows.map((r) => r.warnings)));
    return s.grantConfirm(
        {
            previewId: p.previewId,
            digest: p.digest,
            revision: p.revision,
            confirm: true,
            idempotencyKey: crypto.randomUUID(),
            reason: '合成元旦入帳',
        },
        audit,
        ctx,
    );
}
let initialTables = null;
const selfChecks = {};
function tableDigests() {
    const Database = require('better-sqlite3'),
        sql = new Database(file, { readonly: true, fileMustExist: true });
    sql.pragma('query_only=ON');
    try {
        return sql.transaction(() => {
            const names = sql
                .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
                .all()
                .map((r) => r.name)
                .filter((name) =>
                    /^(annual_leave_.+|employee_service_periods|employees|leave_.+|request_review_.+)$/.test(
                        name,
                    ),
                );
            return Object.fromEntries(
                names.map((name) => {
                    const rows = sql
                        .prepare('SELECT * FROM "' + name.replace(/"/g, '""') + '"')
                        .all()
                        .map((r) =>
                            Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b))),
                        )
                        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
                    return [
                        name,
                        {
                            count: rows.length,
                            sha256: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
                        },
                    ];
                }),
            );
        })();
    } finally {
        sql.close();
    }
}
function setupSchedule() {
    const savePolicy = (effectiveFrom, period = 'calendar_year') =>
        store().savePolicy(
            {
                revision: store().revision(),
                name: '合成舊權利-' + effectiveFrom,
                effectiveFrom,
                leaveTypeId: 'annual',
                period,
                halfYearMode: 'prorated',
                rounding: 'raw',
                prorationBasis: 'calendar_month',
                agreementReference: '全合成舊段核對',
                reason: '合成排程例外',
                confirmAnnualLeave: true,
                confirm: true,
            },
            audit,
        ).policy;
    const old = savePolicy('2026-01-01'),
        mid = savePolicy('2026-06-01', 'anniversary');
    policy(true);
    const seed = (id, p, cutover, asOf) => {
        const e = db.loadEmployees().find((r) => r.id === id),
            s = store();
        s.saveService(
            {
                revision: s.revision(),
                employeeId: id,
                serviceDate: e.hire_date,
                serviceEffectiveFrom: cutover,
                cutoverDate: cutover,
                dayHours: '8',
                employmentType: 'full_time',
                entitlementFactor: '1',
                excludedPeriods: [],
                openingHours: '0',
                openingExpires: '2026-12-31',
                openingSource: '全合成前段已核對',
                verified: true,
                takeoverConfirmed: true,
                edgeDateConfirmed: true,
                confirm: true,
                reason: '合成舊權利帳',
            },
            audit,
        );
        const pvw = s.grantPreview(
            {
                revision: s.revision(),
                policyId: p.id,
                employeeIds: [id],
                year: 2026,
                asOf,
                reason: '合成舊帳給假',
            },
            ctx,
        );
        if (pvw.blocked)
            throw Error(
                'Schedule historical grant blocked: ' + JSON.stringify(pvw.rows.map((r) => r.warnings)),
            );
        s.grantConfirm(
            {
                previewId: pvw.previewId,
                digest: pvw.digest,
                revision: pvw.revision,
                confirm: true,
                reason: '合成舊帳入帳',
                idempotencyKey: crypto.randomUUID(),
            },
            audit,
            ctx,
        );
    };
    seed('0005', old, '2026-01-01', '2026-01-01');
    seed('0007', mid, '2026-06-01', '2026-07-01');
    request('SCHEDULE-NEW-ONLY', '0002', ['2027-01-04'], 'pending_admin', 8);
    request('SCHEDULE-CROSS-YEAR', '0003', ['2026-12-31', '2027-01-04'], 'pending_admin', 4);
    request('SCHEDULE-OLD-ONLY', '0004', ['2026-12-30'], 'pending_admin', 8);
    request('SCHEDULE-OLD-APPROVED', '0009', ['2026-12-20'], 'approved', 8);
    const ent = db.getLeaveEntitlements(),
        body = {
            revision: ent.revision(),
            rows: [
                {
                    employeeId: '0006',
                    leaveTypeId: 'annual',
                    year: 2026,
                    grantHours: '8',
                    dayHours: '8',
                    reason: '合成舊年度尚有額度',
                },
            ],
        };
    const preview = ent.preview(body);
    ent.save({ ...body, digest: preview.digest, confirm: true }, audit);
}
function snapshot(phase = 'manual') {
    const s = store(),
        v = s.state(year);
    const businessTables = scheduleDemo ? tableDigests() : null;
    if (scheduleDemo && !initialTables) initialTables = businessTables;
    const result = {
        mode,
        selfChecks,
        storeToday: s.today(),
        instant: new Date(clock()).toISOString(),
        ...(scheduleDemo
            ? {
                  businessTables,
                  initialTables,
                  changedTables: Object.keys(businessTables).filter(
                      (name) => JSON.stringify(businessTables[name]) !== JSON.stringify(initialTables[name]),
                  ),
                  balancesByYear: Object.fromEntries(
                      [2026, 2027, 2028].map((y) => [
                          y,
                          s
                              .state(y)
                              .balances.map((b) => ({
                                  employeeId: b.employee_id,
                                  grantHours: b.grantHours,
                                  usedHours: b.usedHours,
                                  heldHours: b.heldHours,
                                  usableHours: b.usableHours,
                                  pendingSettlementHours: b.pendingSettlementHours,
                              })),
                      ]),
                  ),
                  requests: db
                      .queryLeaveRequests({ limit: false })
                      .map((r) => ({
                          id: r.id,
                          employeeId: r.employee_id,
                          status: r.status,
                          start: new Date(r.start_at).toISOString(),
                          end: new Date(r.end_at).toISOString(),
                      })),
              }
            : {}),
        date,
        phase,
        url: 'http://127.0.0.1:' + port + '/browser/',
        directory,
        pid: process.pid,
        revision: s.revision(),
        policyCount: v.policies.length,
        policies: v.policies.map((p) => ({
            id: p.id,
            name: p.name,
            effectiveFrom: p.effectiveFrom,
            yearGrantMode: p.yearGrantMode,
        })),
        automation: s.automation.status(),
        employees: v.employees.map((e) => ({ id: e.id, hireDate: e.hire_date, leaveDate: e.leave_date })),
        balances: v.balances.map((b) => ({
            employeeId: b.employee_id,
            grantHours: b.grantHours,
            usedHours: b.usedHours,
            heldHours: b.heldHours,
            availableHours: b.availableHours,
            usableHours: b.usableHours,
            expiredHours: b.expiredHours,
            pendingSettlementHours: b.pendingSettlementHours,
            advanceNotice: b.advanceNotice,
        })),
        lots: v.lots.map((l) => ({
            employeeId: l.employeeId,
            id: l.id,
            eventKey: l.eventKey,
            acquisitionDate: l.acquisitionDate,
            availableFrom: l.availableFrom,
            yearGrantMode: l.yearGrantMode,
            hours: l.statutoryHours,
        })),
        closures: v.closures.map((c) => ({ employeeId: c.employeeId, status: c.status, amount: c.amount })),
        employmentHistory: v.employmentHistory.map((h) => ({
            employeeId: h.employeeId,
            hireDate: h.hireDate,
            leaveDate: h.leaveDate,
            rehireDate: h.rehireDate,
        })),
    };
    fs.writeFileSync(path.join(directory, 'readback.json'), JSON.stringify(result, null, 2));
    return result;
}
let api;
const original = Module._load;
Module._load = function (id, ...args) {
    if (id === 'electron')
        return {
            app: {
                getPath: () => directory,
                getVersion: () => require('../../package.json').version,
                quit() {},
            },
            dialog: {},
        };
    return original.call(this, id, ...args);
};
try {
    api = require('../../server');
} finally {
    Module._load = original;
}
async function listen() {
    application = api.createServerApp();
    server = http.createServer({ maxHeaderSize: 128 * 1024 }, application);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
    });
    port = server.address().port;
}
async function closeServer() {
    application?.locals.disposeDatabaseBackupRoutes?.();
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
}
async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    snapshot('stopped');
    await closeServer();
    db.close();
    console.log(JSON.stringify({ event: 'stopped', directory }));
}
function setupNotices() {
    // The browser's personal balance tile uses the desktop calendar year. This separate
    // synthetic year lets the operator view an advance there without changing the PC clock.
    const review = db.getReviewSupervisors();
    review.saveBatch(
        {
            employeeIds: ['0003'],
            supervisorIds: ['ZQA'],
            mode: 'any',
            requiredSupervisorIds: [],
            confirmReview: true,
            confirmClear: false,
            reason: '合成主管審核',
            revisions: { '0003': review.state().employees.find((r) => r.id === '0003').revision },
        },
        audit,
    );
    db.reviewDepartments.save(
        {
            departmentId: 'QA',
            supervisorIds: ['ZQA'],
            reason: '合成部門',
            revision: db.reviewDepartments.list().find((row) => row.id === 'QA').revision,
        },
        'ZQA',
    );
    const p = policy(true);
    const eight = [14, 15, 16, 17, 18, 21, 22, 23].map((d) => '2026-12-' + d);
    for (const employee of ['0001', '0002', '0003', '0006']) {
        service(employee);
        if (employee !== '0006') {
            request('QA-USED-' + employee, employee, eight);
            request('QA-TWO-' + employee, employee, ['2026-12-24', '2026-12-25'], 'pending_admin');
            if (employee === '0001') request('QA-EXTRA', employee, ['2026-12-28'], 'pending_admin');
            if (employee === '0002') request('QA-PART', employee, ['2026-12-29'], 'pending_admin', 0.5);
        }
        grant(p.id, employee);
    }
    const s = store(),
        allocation = s.state(year).allocations.find((a) => a.employeeId === '0001');
    const preview = s.correctionPreview(
        { revision: s.revision(), allocationId: allocation.id, quantity: '16', reason: '合成額外核實額度' },
        ctx,
    );
    s.correctionConfirm(
        {
            previewId: preview.previewId,
            digest: preview.digest,
            revision: preview.revision,
            confirm: true,
            idempotencyKey: crypto.randomUUID(),
            reason: '合成其他額度',
        },
        audit,
        ctx,
    );
}
async function run() {
    db.saveDepartments([{ id: 'QA', name: '隔離驗收', enabled: true }]);
    const roster = [
        person('0001', noticeDemo ? '2024-02-20' : '2025-02-20'),
        person('0002', noticeDemo ? '2024-04-01' : '2019-04-01'),
        person('0003', noticeDemo ? '2024-08-04' : '2010-08-04'),
        person('0004', '2026-03-17'),
        person('0005', '2026-07-09'),
        person('0006', '2026-01-01'),
        person('0007', '1990-03-01'),
        person('0008', '2026-12-31'),
        person('0009', '2025-06-01'),
        person('0010', '2025-01-01'),
        person('0011', '2025-02-20'),
        person('ZQA'),
    ];
    if (scheduleDemo) {
        const hires = {
            '0004': '2026-03-17',
            '0005': '2025-01-01',
            '0006': '2025-06-01',
            '0007': '2025-07-01',
            '0008': '2026-07-09',
            '0011': '2027-03-10',
        };
        for (const e of roster) if (hires[e.id]) e.hire_date = hires[e.id];
    }
    db.saveEmployees(roster);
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
    for (const id of ['ZQA', '0003', '0001'])
        db.saveWebCredential(
            {
                employee_id: id,
                credential: await credentials.createCredential(file, id, 'Only-QA-1234'),
                revision: crypto.randomUUID(),
                must_change_password: false,
                privileged_access_enabled: id === 'ZQA',
                updated_by: 'fixture',
            },
            { action: 'test_seed', target_id: id, summary: 'Disposable synthetic fixture login' },
        );
    if (scheduleDemo) setupSchedule();
    else if (noticeDemo) setupNotices();
    else {
        policy(false);
        request(
            'QA-0003-PENDING',
            '0003',
            ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'],
            'pending_admin',
        );
        request('QA-0009-OLD-PENDING', '0009', ['2026-12-20'], 'pending_admin');
        request('QA-0011-APPROVED', '0011', ['2027-01-05']);
        const ent = db.getLeaveEntitlements(),
            body = {
                revision: ent.revision(),
                rows: [
                    {
                        employeeId: '0010',
                        leaveTypeId: 'annual',
                        year: 2027,
                        grantHours: '40',
                        dayHours: '8',
                        reason: '合成既有人工額度',
                    },
                ],
            },
            preview = ent.preview(body);
        ent.save({ ...body, digest: preview.digest, confirm: true }, audit);
        if (mode !== 'start') {
            const p = policy(true);
            service('0001');
            if (mode === 'leave') {
                grant(p.id, '0001');
                request('QA-EARLY-USED', '0001', ['2027-01-05']);
                date = '2027-02-01';
                fs.writeFileSync(dateFile, date);
                db.saveEmployees(
                    db
                        .loadEmployees()
                        .map((e) => (e.id === '0001' ? { ...e, termination_date: '2027-02-01' } : e)),
                );
                store().saveService(
                    {
                        revision: store().revision(),
                        employeeId: '0001',
                        serviceDate: '2025-02-20',
                        serviceEffectiveFrom: '2027-02-01',
                        cutoverDate: '2027-01-01',
                        dayHours: '8',
                        employmentType: 'full_time',
                        entitlementFactor: '1',
                        excludedPeriods: [],
                        openingHours: '0',
                        openingExpires: '2027-12-31',
                        openingSource: '全合成：前期已實際結清',
                        verified: true,
                        takeoverConfirmed: true,
                        edgeDateConfirmed: true,
                        confirm: true,
                        reason: '合成正式登記離職後核對新版本',
                    },
                    audit,
                );
            }
        }
    }
    await listen();
    const ready = snapshot('startup');
    fs.writeFileSync(
        path.join(directory, 'station.json'),
        JSON.stringify({ url: ready.url, directory, pid: process.pid, mode, date }, null, 2),
    );
    console.log(
        JSON.stringify({
            event: 'ready',
            url: ready.url,
            directory,
            dir: directory,
            pid: process.pid,
            mode,
            date,
            login: 'ZQA admin / 0003 and 0001 employees',
            password: 'Only-QA-1234',
            controls: [
                'date.txt',
                ...(scheduleDemo ? ['time.txt', 'daily.flag'] : []),
                'tick.flag',
                'snapshot.flag',
                'restart.flag',
                'stop.flag',
            ],
        }),
    );
    if (process.argv.includes('--self-test')) {
        if (scheduleDemo) {
            const base = 'http://127.0.0.1:' + port;
            const call = async (route, body, token) => {
                const response = await fetch(base + route, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(token ? { Authorization: 'Bearer ' + token } : {}),
                    },
                    body: JSON.stringify(body),
                });
                const data = await response.json();
                if (!response.ok)
                    throw Error('Schedule self-test request failed: ' + route + ' ' + JSON.stringify(data));
                return data;
            };
            const login = await call('/api/browser/login', {
                employeeId: 'ZQA',
                secret: 'Only-QA-1234',
                role: 'admin',
            });
            const workspace = await call('/api/browser/workspace', { role: 'admin' }, login.token);
            selfChecks.adminLogin = Boolean(workspace.token);
            const review = await call(
                '/api/browser/admin/leave/final-decision',
                { requestId: 'SCHEDULE-OLD-ONLY', decision: 'approved', previewDecision: true },
                workspace.token,
            );
            selfChecks.oldRequestReviewPreview = Boolean(review.success);
            if (store().today() !== '2026-12-31') throw Error('Expected Taipei December 31 before UTC 16:00');
            instant = '2026-12-31T16:00:00Z';
            lastTime = instant;
            date = '2027-01-01';
            fs.writeFileSync(timeFile, instant);
            fs.writeFileSync(dateFile, date);
            if (store().today() !== '2027-01-01') throw Error('Taipei midnight boundary failed');
            store().automation.tick({ daily: true });
            selfChecks.dailyTaipeiBoundary = true;
            snapshot('self-test-daily-midnight');
        }
        const before = store().revision(),
            firstPort = port;
        await closeServer();
        db.close();
        init();
        await listen();
        if (port !== firstPort || store().revision() !== before)
            throw new Error('Synthetic restart changed URL or business revision');
        snapshot('self-test-restarted');
        console.log(JSON.stringify({ event: 'self-test-restart-ok', mode, port, date }));
        await stop();
        return;
    }
    timer = setInterval(async () => {
        if (busy || stopping) return;
        busy = true;
        try {
            if (fs.existsSync(path.join(directory, 'stop.flag'))) {
                await stop();
                return;
            }
            const proposed = fs
                .readFileSync(dateFile, 'utf8')
                .replace(/^\uFEFF/, '')
                .trim();
            if (
                /^\d{4}-\d{2}-\d{2}$/.test(proposed) &&
                new Date(proposed + 'T00:00:00Z').toISOString().slice(0, 10) === proposed &&
                proposed !== date
            ) {
                date = proposed;
                instant = null;
                if (scheduleDemo) {
                    lastTime = new Date(clock()).toISOString();
                    fs.writeFileSync(timeFile, lastTime);
                }
                snapshot('clock-change');
                console.log(JSON.stringify({ event: 'clock', date }));
            }
            if (scheduleDemo) {
                const proposedTime = fs
                    .readFileSync(timeFile, 'utf8')
                    .replace(/^\uFEFF/, '')
                    .trim();
                if (proposedTime && proposedTime !== lastTime && Number.isFinite(Date.parse(proposedTime))) {
                    instant = proposedTime;
                    lastTime = proposedTime;
                    date = new Date(clock() + 28800000).toISOString().slice(0, 10);
                    fs.writeFileSync(dateFile, date);
                    snapshot('clock-change');
                    console.log(JSON.stringify({ event: 'clock', date, instant }));
                }
                if (fs.existsSync(path.join(directory, 'daily.flag'))) {
                    store().automation.tick({ daily: true });
                    fs.unlinkSync(path.join(directory, 'daily.flag'));
                    snapshot('daily');
                }
            }
            if (fs.existsSync(path.join(directory, 'tick.flag'))) {
                store().automation.tick();
                fs.unlinkSync(path.join(directory, 'tick.flag'));
                snapshot('tick');
            }
            if (fs.existsSync(path.join(directory, 'restart.flag'))) {
                await closeServer();
                db.close();
                init();
                await listen();
                fs.unlinkSync(path.join(directory, 'restart.flag'));
                snapshot('restarted');
                console.log(
                    JSON.stringify({ event: 'restarted', url: 'http://127.0.0.1:' + port + '/browser/' }),
                );
            }
            if (fs.existsSync(path.join(directory, 'snapshot.flag'))) {
                snapshot('snapshot');
                fs.unlinkSync(path.join(directory, 'snapshot.flag'));
            }
        } catch (error) {
            console.error(error.stack);
            fs.writeFileSync(path.join(directory, 'control-error.txt'), error.stack);
        } finally {
            busy = false;
        }
    }, 300);
    process.once('SIGTERM', () => stop());
    process.once('SIGINT', () => stop());
}
run().catch(async (error) => {
    console.error(error.stack);
    try {
        if (server) await closeServer();
        db.close();
    } catch {}
    process.exitCode = 1;
});
