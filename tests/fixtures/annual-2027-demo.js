'use strict';
// Run with Electron in Node mode. A disposable profile and server are created per process.
// Only the store clock advances. All browser, device and session lifetimes use real time.
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const Module = require('node:module');
const db = require('../../database');
const credentials = require('../../web-credentials');
const mode = process.argv[2];
if (!['annual', 'calendar', 'start'].includes(mode)) throw new Error('Specify annual, calendar or start.');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-annual-' + mode + '-'));
const file = path.join(dir, 'demo.db');
const clock = path.join(dir, 'date.txt');
let date = mode === 'start' ? '2026-12-30' : '2026-11-30';
fs.writeFileSync(clock, date);
const realNow = Date.now;
Date.now = () => Date.parse(date + 'T12:00:00+08:00');
try {
    db.init(file);
} finally {
    Date.now = realNow;
}
const store = db.getAnnualLeave();
const audit = (entry) => ({ actor_id: 'demo', role: 'system_admin', ...entry });
const ctx = { actorId: 'demo', sessionKey: 'isolated-demo' };
const person = (id, name, hire_date) => ({
    id,
    name,
    hire_date,
    department: '隔離測試',
    password: '1548',
    card: 'QA-' + id,
});
const hours = (id, employee_id, d, n, status = 'approved') =>
    db.createLeaveRequest({
        id,
        employee_id,
        leave_type_id: 'annual',
        start_at: Date.parse(d + 'T08:00:00+08:00'),
        end_at: Date.parse(d + 'T17:00:00+08:00'),
        duration_hours: n,
        daily_hours: [{ date: d, hours: n }],
        explicit_duration_hours: n,
        status,
        supervisor_id: 'ZQA',
        approval_mode: 'admin_paper_approved',
        reason: '隔離測試用假單',
        created_at: Date.now(),
        updated_at: Date.now(),
    });
function snapshot() {
    const list = store.state(2026);
    const balances = {};
    for (const year of [2026, 2027, 2028]) {
        balances[year] = store
            .balances(['T001', 'T002'], year)
            .map((b) => [
                b.employee_id,
                b.grantHours,
                b.usedHours,
                b.heldHours,
                b.availableHours,
                b.usableHours,
                b.expiredHours,
            ]);
    }
    const rows = {
        mode,
        date,
        history: list.employmentHistory.map((h) => ({
            id: h.employeeId,
            hire: h.hireDate,
            leave: h.leaveDate,
            segments: h.accounts.map((s) =>
                s.allocations.map((a) => [
                    a.grantHours.decimal,
                    a.usedHours.decimal,
                    a.closedHours.decimal,
                    a.availableHours.decimal,
                ])
            ),
        })),
        balances,
        events: list.lots.map((l) => [l.employeeId, l.eventKey, l.acquisitionDate]),
        closures: list.closures.map((c) => [c.status, c.amount.decimal]),
        orig: crypto
            .createHash('sha256')
            .update(JSON.stringify(['02', '03', '04', '05', '06', '09'].map((d) => db.getLeaveRequestById('OLD-' + d))))
            .digest('hex'),
    };
    fs.writeFileSync(path.join(dir, 'readback.json'), JSON.stringify(rows, null, 2));
}
async function run() {
    const staff = [person('T001', '測試甲', '2016-01-01'), person('ZQA', '測試管理者', '')];
    if (mode === 'start')
        staff.push(
            person('T002', '跨年度新人', '2026-06-01'),
            person('T003', '個別核對', '2025-05-31'),
            person('T004', '一般全時', '2024-07-01')
        );
    db.saveDepartments([{ id: 'QA', name: '隔離測試', enabled: true }]);
    db.saveEmployees(staff);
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
    for (const id of ['ZQA', 'T001']) {
        db.saveWebCredential(
            {
                employee_id: id,
                credential: await credentials.createCredential(file, id, 'Only-QA-1234'),
                revision: crypto.randomUUID(),
                must_change_password: false,
                privileged_access_enabled: id === 'ZQA',
                updated_by: 'fixture',
            },
            { action: 'test_seed', target_id: id, summary: 'Isolated demo credential' }
        );
    }
    const makePolicy = (effectiveFrom) =>
        store.savePolicy(
            {
                revision: store.revision(),
                name: mode === 'annual' ? '週年制測試' : '全公司曆年制',
                period: mode === 'annual' ? 'anniversary' : 'calendar_year',
                leaveTypeId: 'annual',
                prorationBasis: 'calendar_month',
                rounding: 'raw',
                halfYearMode: 'prorated',
                effectiveFrom,
                agreementReference: '僅供合成驗證',
                reason: '合成測試',
                confirmAnnualLeave: true,
                confirm: true,
            },
            audit
        ).policy;
    if (mode !== 'start') {
        const p = makePolicy('2026-01-01');
        store.saveService(
            {
                revision: store.revision(),
                employeeId: 'T001',
                serviceDate: '2016-01-01',
                dayHours: '8',
                employmentType: 'full_time',
                entitlementFactor: '1',
                excludedPeriods: [],
                verified: true,
                cutoverDate: '2026-01-01',
                openingHours: '0',
                openingExpires: '2026-12-31',
                takeoverConfirmed: true,
                openingSource: '前期已結清',
                reason: '合成對帳',
                confirm: true,
            },
            audit
        );
        const preview = store.grantPreview(
            {
                revision: store.revision(),
                policyId: p.id,
                employeeIds: ['T001'],
                year: 2026,
                asOf: '2026-01-01',
                reason: '十年',
            },
            ctx
        );
        store.grantConfirm(
            {
                previewId: preview.previewId,
                digest: preview.digest,
                revision: preview.revision,
                confirm: true,
                reason: '十年',
                idempotencyKey: crypto.randomUUID(),
            },
            audit,
            ctx
        );
    }
    if (mode !== 'annual') makePolicy('2026-11-01');
    for (const d of ['02', '03', '04', '05', '06', '09']) hours('OLD-' + d, 'T001', '2026-03-' + d, 8);
    if (mode === 'start') {
        hours('FUTURE', 'T001', '2027-01-04', 8);
        hours('HOLD', 'T001', '2027-01-05', 4, 'pending_supervisor');
    }
    const original = Module._load;
    Module._load = function (id, ...args) {
        if (id === 'electron')
            return {
                app: { getPath: () => dir, getVersion: () => require('../../package.json').version, quit() {} },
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
    const server = http.createServer(api.createServerApp());
    server.listen(0, '127.0.0.1', () => {
        console.log(
            JSON.stringify({
                url: 'http://localhost:' + server.address().port + '/browser/',
                mode,
                date,
                dir,
                pid: process.pid,
            })
        );
    });
    snapshot();
    const timer = setInterval(() => {
        if (fs.existsSync(path.join(dir, 'stop.flag'))) {
            clearInterval(timer);
            server.closeAllConnections();
            server.close(() => {
                snapshot();
                db.close();
                process.exit(0);
            });
            return;
        }
        const value = fs
            .readFileSync(clock, 'utf8')
            .replace(/^\uFEFF/, '')
            .trim();
        if (/^202[678]-\d\d-\d\d$/.test(value) && value > date && Number.isFinite(Date.parse(value))) {
            date = value;
            store.automation.tick({ daily: true });
            console.log('Store clock', store.today());
            snapshot();
        }
        if (fs.existsSync(path.join(dir, 'snapshot.flag'))) {
            snapshot();
            fs.unlinkSync(path.join(dir, 'snapshot.flag'));
        }
    }, 500);
}
run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
