'use strict';
// This executes the real desktop timer function with captured timers, not an Electron UI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    vm = require('node:vm');

test('desktop minute timer ticks before empty tasks, uses Taipei rollover, and restart invokes startup tick', (t) => {
    const annual = require('../annual-leave-store'),
        factory = annual.createAnnualLeaveStore;
    let timestamp = Date.parse('2026-12-31T15:59:59Z');
    const calls = [],
        events = [];
    annual.createAnnualLeaveStore = (...args) => {
        const store = factory(...args),
            tick = store.automation.tick.bind(store.automation);
        store.automation.tick = (options) => {
            calls.push({ options, today: store.today() });
            events.push('annual');
            return tick(options);
        };
        return store;
    };
    const modulePath = require.resolve('../database');
    delete require.cache[modulePath];
    let db;
    try {
        db = require('../database');
    } finally {
        annual.createAnnualLeaveStore = factory;
    }
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-scheduler-layer-'));
    t.after(() => {
        db.close();
        fs.rmSync(directory, { recursive: true, force: true });
        delete require.cache[modulePath];
    });
    const init = () => {
        const realNow = Date.now;
        Date.now = () => timestamp;
        try {
            db.init(path.join(directory, 'synthetic.db'));
        } finally {
            Date.now = realNow;
        }
    };
    init();
    assert.deepEqual(calls[0], { options: undefined, today: '2026-12-31' });
    const main = fs.readFileSync(require.resolve('../main'), 'utf8');
    const source = main.slice(
        main.indexOf('function startAutomationScheduler()'),
        main.indexOf('function createWindow()', main.indexOf('function startAutomationScheduler()')),
    );
    const timers = [],
        cleared = [];
    const context = vm.createContext({
        dbModule: {
            getAnnualLeave: () => db.getAnnualLeave(),
            loadAutomationTasks: () => {
                events.push('tasks');
                return [];
            },
        },
        mainWindow: null,
        log: { error: () => {} },
        broadcastBrowserUpdate: () => {},
        setInterval: (fn, ms) => {
            timers.push({ fn, ms });
            return timers.length;
        },
        clearInterval: (id) => cleared.push(id),
    });
    vm.runInContext('let automationInterval;' + source + 'startAutomationScheduler();', context);
    assert.equal(timers[0].ms, 60000);
    events.length = 0;
    timers[0].fn();
    assert.deepEqual(events, ['annual', 'tasks']);
    assert.equal(calls.at(-1).options.daily, true);
    assert.equal(calls.at(-1).today, '2026-12-31');
    timestamp = Date.parse('2026-12-31T16:00:00Z');
    timers[0].fn();
    assert.equal(calls.at(-1).options.daily, true);
    assert.equal(calls.at(-1).today, '2027-01-01');
    vm.runInContext('startAutomationScheduler()', context);
    assert.deepEqual(cleared, [1]);
    db.close();
    init();
    assert.equal(calls.at(-1).options, undefined);
    assert.equal(calls.at(-1).today, '2027-01-01');
});
