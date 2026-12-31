'use strict';
const { test } = require('node:test'),
    assert = require('node:assert/strict'),
    Database = require('better-sqlite3');
const { advanceNotices } = require('../annual-leave-review-notices');
test('daily charge years intersect the current employment, whitelist only notice and never add current demand again', () => {
    const calls = [],
        request = {
            id: 'r',
            employee_id: 'E',
            leave_type_id: 'annual',
            status: 'pending_admin',
            start_at: Date.parse('2024-01-01'),
            end_at: Date.parse('2029-01-01'),
        },
        before = JSON.stringify(request);
    const db = {
        getLeaveEntitlements: () => ({
            charges: () => [
                { date: '2025-02-01', hours: 8 },
                { date: '2027-12-31', hours: 8 },
                { date: '2029-01-01', hours: 8 },
            ],
        }),
        getAnnualLeave: () => ({
            balances: (ids, year) => {
                calls.push([ids, year]);
                return [
                    {
                        leave_type_id: 'annual',
                        advanceNotice: {
                            label: '預發',
                            warning: '已含本張88',
                            exceeded: true,
                            insufficient: true,
                            private: 'NO_EXPORT',
                        },
                    },
                ];
            },
        }),
    };
    const result = advanceNotices(db, request, { id: 'E', hire_date: '2027-01-01', termination_date: '2028-12-31' });
    assert.deepEqual(calls, [[['E'], 2027]]);
    assert.deepEqual(result, [
        { year: 2027, label: '預發', warning: '已含本張88', exceeded: true, insufficient: true },
    ]);
    assert.equal(JSON.stringify(request), before);
});
test('missing daily allocations falls back to Taipei range, excludes ending midnight and never blocks malformed data', () => {
    const calls = [],
        employee = { id: 'E', hire_date: '2027-01-01' },
        db = {
            getLeaveEntitlements: () => ({ charges: () => [] }),
            getAnnualLeave: () => ({
                balances: (_ids, year) => {
                    calls.push(year);
                    if (year === 2028) throw Error('unreliable account');
                    return [{ leave_type_id: 'annual', advanceNotice: { label: '預發' } }];
                },
            }),
        },
        request = {
            id: 'r',
            employee_id: 'E',
            leave_type_id: 'annual',
            status: 'pending_admin',
            start_at: Date.parse('2027-12-31T09:00:00+08:00'),
            end_at: Date.parse('2029-01-01T00:00:00+08:00'),
        };
    assert.equal(advanceNotices(db, request, employee).length, 1);
    assert.deepEqual(calls, [2027, 2028]);
    assert.deepEqual(
        advanceNotices(
            {
                ...db,
                getLeaveEntitlements: () => {
                    throw Error('missing charges');
                },
            },
            request,
            employee
        ),
        []
    );
    assert.deepEqual(advanceNotices(db, { ...request, status: 'approved' }, employee), []);
});

test('authorized review queues, calendars and confirmations receive subject-only notices with no business writes', async (t) => {
    const { departmentFixture } = require('./fixtures/department-demo');
    const f = await departmentFixture();
    const sql = new Database(f.databasePath);
    t.after(async () => {
        sql.close();
        await f.close();
    });
    const db = f.db,
        audit = (entry) => ({ actor_id: 'qa', actor_role: 'system_admin', ...entry }),
        ctx = { actorId: 'qa', sessionKey: 'qa' };
    db.saveEmployees(db.loadEmployees().map((e) => (e.id === 'E001' ? { ...e, hire_date: '2025-02-20' } : e)));
    const staff = await f.login('E001'),
        manager = await f.login('A001'),
        other = await f.login('A002'),
        admin = await f.login('D001', 'admin');
    const days = Array.from({ length: 11 }, (_, i) => `2027-01-${String(i + 4).padStart(2, '0')}`);
    const submitted = await f.api('/employee/leave/request', staff, {
        leaveTypeId: 'annual',
        startDate: days[0],
        endDate: days.at(-1),
        startTime: '08:00',
        endTime: '17:00',
        dateSelectionMode: 'explicit_dates',
        dailyHours: days.map((date) => ({ date, hours: 8 })),
        durationHours: 88,
        reason: '合成超額請假',
        requestDepartmentId: 'home',
    });
    assert.equal(submitted.http, 200, JSON.stringify(submitted));
    const req = db.queryLeaveRequests({ employeeId: 'E001', limit: false })[0];
    assert.equal(req.duration_hours, 88);
    const { createAnnualLeaveStore } = require('../annual-leave-store');
    const store = createAnnualLeaveStore(sql, () => {}, { now: () => Date.parse('2027-01-01T12:00:00+08:00') });
    const policy = store.savePolicy(
        {
            revision: store.revision(),
            name: '合成預給',
            leaveTypeId: 'annual',
            period: 'calendar_year',
            halfYearMode: 'full_at_acquisition_year_end',
            rounding: 'raw',
            prorationBasis: 'calendar_month',
            yearGrantMode: 'january_advance',
            effectiveFrom: '2027-01-01',
            agreementReference: '合成',
            reason: '合成',
            confirmAnnualLeave: true,
            confirm: true,
        },
        audit
    ).policy;
    const preview = store.automation.preview(
        { year: 2027, policyId: policy.id, dayHours: '8', exclude: ['A001', 'A002', 'D001'] },
        ctx
    );
    store.automation.confirm(
        { token: preview.token, settled: true, priorFullSettled: true, confirm: true },
        audit,
        ctx
    );
    const before = store.revision(),
        original = db.getLeaveRequestById(req.id),
        notice = store.balances(['E001'], 2027)[0].advanceNotice;
    assert.equal(notice.exceeded, true);
    assert.equal(notice.insufficient, true);
    assert.match(notice.warning, /88|11/);
    const queue = await f.api('/employee/leave/review-queue', manager);
    assert.deepEqual(queue.queue.records.find((r) => r.id === req.id).advanceNotices, [notice]);
    const calendar = await f.api('/employee/leave/calendar?month=2027-01&scope=review&requestId=' + req.id, manager);
    assert.deepEqual(calendar.calendar.request.advanceNotices, [notice]);
    const noAccess = await f.api('/employee/leave/calendar?month=2027-01&scope=review&requestId=' + req.id, other);
    assert.equal(noAccess.http, 404);
    assert.ok(!JSON.stringify(noAccess).includes('預發'));
    const body = { requestId: req.id, decision: 'approved', comment: '合成', previewDecision: true };
    const denied = await f.api('/employee/leave/supervisor-decision', other, body);
    assert.equal(denied.http, 403);
    assert.equal(denied.advanceNotices, undefined);
    const confirmation = await f.api('/employee/leave/supervisor-decision', manager, body);
    assert.equal(confirmation.http, 200);
    assert.deepEqual(confirmation.advanceNotices, [notice]);
    const own = await f.api('/employee/leave/balances?year=2027', staff);
    assert.deepEqual(own.balances.find((r) => r.leave_type_id === 'annual').advanceNotice, notice);
    assert.equal((await f.api('/employee/leave/balances?year=2027&employeeId=E001', other)).http, 403);
    const ownerCalendar = await f.api('/employee/leave/calendar?month=2027-01&requestId=' + req.id, staff);
    assert.equal(ownerCalendar.calendar.request.advanceNotices, undefined);
    const adminQuery = await f.api('/admin/leave/requests/query', admin, {});
    assert.deepEqual(adminQuery.data.records.find((r) => r.id === req.id).advanceNotices, [notice]);
    assert.equal(store.revision(), before);
    assert.deepEqual(db.getLeaveRequestById(req.id), original);
    // Advance to the normal administrative review stage using the unchanged confirmation flow.
    const approved = await f.api('/employee/leave/supervisor-decision', manager, {
        ...body,
        previewDecision: false,
        decisionConfirmation: confirmation.decisionConfirmation,
    });
    assert.equal(approved.http, 200);
    const adminPreview = await f.api('/admin/leave/final-decision', admin, body);
    assert.equal(adminPreview.http, 200);
    assert.deepEqual(adminPreview.advanceNotices, [notice]);
    const adminDashboard = await f.api('/dashboard', admin);
    assert.deepEqual(adminDashboard.dashboard.datasets.leave.pendingAdmin.find((r) => r.id === req.id).advanceNotices, [
        notice,
    ]);
    const limited = await f.login('A002', 'admin');
    assert.equal((await f.api('/admin/leave/requests/query', limited, {})).http, 403);
    const limitedDashboard = await f.api('/dashboard', limited);
    assert.equal(limitedDashboard.dashboard.datasets.leave, null);
    const b = await f.api('/leave-entitlements?year=2027', admin);
    assert.deepEqual(
        b.entitlements.balances.find((r) => r.employee_id === 'E001' && r.leave_type_id === 'annual').advanceNotice,
        notice
    );
    const liveStore = db.getAnnualLeave(),
        originalBalances = liveStore.balances;
    try {
        liveStore.balances = () => {
            throw new Error('synthetic unreliable previous employment');
        };
        const resilient = await f.api('/admin/leave/final-decision', admin, body);
        assert.equal(resilient.http, 200);
        assert.deepEqual(resilient.advanceNotices, []);
        assert.ok(resilient.decisionConfirmation);
    } finally {
        liveStore.balances = originalBalances;
    }
    const allocation = store.state(2027).allocations.find((a) => a.employeeId === 'E001' && a.kind === 'grant');
    const correction = store.correctionPreview(
        { revision: store.revision(), allocationId: allocation.id, quantity: '16', reason: '合成額外支應' },
        ctx
    );
    store.correctionConfirm(
        {
            previewId: correction.previewId,
            digest: correction.digest,
            revision: correction.revision,
            confirm: true,
            idempotencyKey: correction.previewId,
            reason: '合成額外支應',
        },
        audit,
        ctx
    );
    const afterCorrection = store.balances(['E001'], 2027)[0].advanceNotice;
    assert.equal(afterCorrection.exceeded, true);
    assert.equal(afterCorrection.insufficient, false);
    const updatedPreview = await f.api('/admin/leave/final-decision', admin, body);
    assert.deepEqual(updatedPreview.advanceNotices, [afterCorrection]);
});
