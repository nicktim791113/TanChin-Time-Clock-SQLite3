'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');

function fixture() {
    const listeners = {}, events = [];
    const context = vm.createContext({
        document:{addEventListener:(name,callback) => { listeners[name] = callback; }},
        Event:class Event { constructor(type,options) { this.type=type; Object.assign(this,options); } }
    });
    const run = source => vm.runInContext(source,context);
    run(fs.readFileSync(require.resolve('../browser-client/overtime-defaults.js'),'utf8'));
    const fields = Object.fromEntries(Object.entries({
        startDate:'2026-12-05',endDate:'2026-12-05',startTime:'23:30',endTime:'01:30',breakMinutes:'0',durationHours:'2'
    }).map(([name,value]) => [name,{name,value,dispatchEvent:event => events.push(event)}]));
    fields.breakMinutes.setCustomValidity = function(message) { this.validationMessage=message; };
    fields.confirmLegacyBreak={checked:false};
    const form = {dataset:{},elements:{namedItem:name => fields[name]},querySelector:() => null};
    Object.assign(form.elements,fields);
    Object.assign(context,{form,fields});
    return {run,context,listeners,fields,form,events};
}

test('Saturday defaults use calendar dates, reject invalid dates, and keep ordinary day defaults', () => {
    const f=fixture();
    for (const date of ['2026-12-05','2035-02-03']) {
        assert.equal(f.run(`overtimeDefaultTimes('${date}').startTime`),'08:20');
        assert.equal(f.run(`overtimeDefaultTimes('${date}').endTime`),'17:00');
    }
    for (const date of ['2026-12-06','2026-12-07']) {
        assert.equal(f.run(`overtimeDefaultTimes('${date}').startTime`),'17:30');
        assert.equal(f.run(`overtimeDefaultTimes('${date}').endTime`),'19:30');
    }
    for (const date of ['2026-02-30','bad','']) assert.equal(f.run(`overtimeDefaultTimes('${date}')`),null);
});

test('proxy and paper date events share Saturday net defaults, retain manual zero and leave cross-night end dates intact', () => {
    for (const kind of ['proxy','paper']) {
        const f=fixture();
        const file = kind === 'proxy' ? 'supervisor.js' : 'app.js';
        const source=fs.readFileSync(require.resolve('../browser-client/' + file),'utf8');
        if (kind === 'proxy') {
            f.form.dataset.spForm='overtime';
            const begin=source.indexOf('function spSyncOvertime(');
            f.run(source.slice(begin,source.indexOf('function spOpenReasons(',begin)));
        } else {
            const begin=source.indexOf('function calculatePaperOvertimeNet(');
            f.run(source.slice(begin,source.indexOf('const previousPostRenderPaperOvertimeNet',begin)));
        }
        const sync = target => f.run((kind === 'proxy' ? 'spSyncOvertime' : 'syncPaperOvertimeNet') + '(form' + (target ? ',fields.' + target : '') + ')');
        sync('startDate');
        assert.deepEqual([f.fields.startTime.value,f.fields.endTime.value,f.fields.breakMinutes.value,f.fields.durationHours.value],
            ['08:20','17:00','40','8'],kind);
        f.fields.endTime.dispatchEvent=() => sync('endTime');
        const pill={dataset:{otTimeField:'endTime',otTimeValue:'22:30'},closest:() => f.form};
        f.listeners.click({target:{closest:() => pill},preventDefault() {}});
        assert.deepEqual([f.fields.endTime.value,f.fields.breakMinutes.value,f.fields.durationHours.value],
            ['22:30','40','13.5'],kind + ' shortcut recalculates net');
        f.fields.endTime.value='17:00'; sync('endTime');
        f.fields.breakMinutes.value='0'; sync('breakMinutes');
        assert.equal(f.fields.durationHours.value,'8.66',kind);
        f.fields.endDate.value='2026-12-06'; f.fields.startTime.value='23:30'; f.fields.endTime.value='01:30';
        sync('endDate');
        assert.deepEqual([f.fields.startTime.value,f.fields.endTime.value,f.fields.endDate.value,f.fields.durationHours.value],
            ['23:30','01:30','2026-12-06','2'],kind);
        sync();
        assert.equal(f.fields.startTime.value,'23:30',kind + ' render preserves draft');
        f.fields.startDate.value='2026-12-06'; sync('startDate');
        assert.deepEqual([f.fields.startTime.value,f.fields.endTime.value],['17:30','19:30'],kind);
        f.listeners.click({target:{closest:() => pill},preventDefault() {}});
        assert.deepEqual([f.fields.endTime.value,f.fields.breakMinutes.value,f.fields.durationHours.value],
            ['22:30','0','5'],kind + ' evening shortcut calculates five hours');
        if (kind === 'paper') {
            f.form.dataset.correctionRequestId='historical';
            f.fields.startTime.value='10:00'; f.fields.endTime.value='12:00'; f.fields.breakMinutes.value='30';
            f.fields.startDate.value='2026-12-05'; f.fields.endDate.value='2026-12-05'; sync('startDate');
            assert.deepEqual([f.fields.startTime.value,f.fields.endTime.value,f.fields.breakMinutes.value],['10:00','12:00','30']);
        }
    }
});

test('date defaults require an explicit start-date change and protect correction and restored cross-night timing', () => {
    const f=fixture();
    f.run('applyOvertimeDateDefaults(form)');
    f.run('applyOvertimeDateDefaults(form,fields.endDate)');
    assert.equal(f.fields.startTime.value,'23:30');
    f.form.dataset.correctionRequestId='existing';
    f.run('applyOvertimeDateDefaults(form,fields.startDate)');
    assert.equal(f.fields.startTime.value,'23:30');
    delete f.form.dataset.correctionRequestId;
    f.run("form.dataset.overtimeBreakManual='true'; globalThis.saved=captureOvertimeTiming(form)");
    f.run('applyOvertimeDateDefaults(form,fields.startDate)');
    assert.deepEqual([f.fields.startTime.value,f.fields.endTime.value],['08:20','17:00']);
    f.run('restoreOvertimeTiming(form,saved)');
    assert.deepEqual([f.fields.startTime.value,f.fields.endTime.value,f.fields.breakMinutes.value],['23:30','01:30','0']);
    assert.equal(f.form.dataset.overtimeBreakManual,'true');
});

test('shortcut buttons dispatch normal field events without submitting and respect locked fields', () => {
    const f=fixture();
    const html=f.run("overtimeTimeShortcuts('startTime') + overtimeTimeShortcuts('endTime')");
    assert.equal((html.match(/type="button"/g)||[]).length,5);
    assert.doesNotMatch(html,/type="submit"/);
    assert.doesNotMatch(html,/21:30/);
    let prevented=0;
    const button={dataset:{otTimeField:'endTime',otTimeValue:'22:30'},closest:() => f.form};
    f.listeners.click({target:{closest:() => button},preventDefault:() => { prevented++; }});
    assert.equal(f.fields.endTime.value,'22:30');
    assert.deepEqual(f.events.map(event=>event.type),['input','change']);
    assert.ok(f.events.every(event=>event.bubbles));
    assert.equal(prevented,1);
    f.fields.endTime.readOnly=true; button.dataset.otTimeValue='17:00';
    f.listeners.click({target:{closest:() => button},preventDefault() {}});
    assert.equal(f.fields.endTime.value,'22:30');
});
