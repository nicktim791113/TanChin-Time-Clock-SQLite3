'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');

function fixture(mode = 'online') {
    const listeners = {}, controls = new Map(), selected = new Set(['E1']);
    const escapeHtml = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
    const decode = value => value.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"').replaceAll('&#39;',"'").replaceAll('&amp;','&');
    let resetCount = 0, html = '';
    const common = { name:'reason',value:'Shared valid reason',required:true,minLength:5,dataset:{},closest:() => form };
    const proxy = { name:'proxyReason',value:'Shared proxy reason',dataset:{},closest:() => form };
    const host = {
        dataset:{employeeReasons:mode},hidden:true,nodes:[],counter:{textContent:''},
        get innerHTML() { return html; },
        set innerHTML(value) {
            html = value;
            this.nodes = [...value.matchAll(/<textarea[^>]*data-employee-reason-id="([^"]*)"[^>]*>([\s\S]*?)<\/textarea>/g)]
                .map(([,id,content]) => {
                    const error = {textContent:''}, attributes = new Map();
                    return { dataset:{employeeReasonId:decode(id)},value:decode(content),attributes,
                        closest: selector => selector === 'form' ? form : {querySelector:() => error},
                        setAttribute:(name,value) => attributes.set(name,value),removeAttribute:name => attributes.delete(name),
                        focus() { this.focused = true; },error };
                });
        },
        replaceChildren() { html=''; this.nodes=[]; },
        querySelectorAll() { return this.nodes; },
        querySelector:() => host.counter
    };
    const form = {
        dataset:{},elements:{namedItem:name => controls.get(name)},
        querySelector:selector => selector === '[data-employee-reasons]' ? host : null,
        querySelectorAll:selector => selector === '[name="employeeIds"]:checked' ? [...selected].map(value => ({value})) :
            selector === '[name="employeeIds"]' ? ['E1','E2','E3'].map(value => ({
                value,get checked() { return selected.has(value); },
                set checked(checked) { if (checked) selected.add(value); else selected.delete(value); }
            })) : []
    };
    controls.set('reason',common); controls.set('proxyReason',proxy);
    const context = vm.createContext({
        form,state:{dashboard:{role:'employee'}},supervisorState:{data:{employees:[{id:'E1',name:'<Worker & one>'},{id:'E2',name:'Second'}]}},
        escapeHtml,queueMicrotask,document:{addEventListener:(type,handler) => { listeners[type]=handler; }},
        cotResetForm:() => { resetCount++; }
    });
    const run = source => vm.runInContext(source,context);
    run(fs.readFileSync(require.resolve('../browser-client/employee-reasons.js'),'utf8'));
    const select = ids => {
        selected.clear(); ids.forEach(id => selected.add(id));
        listeners.change({target:{name:'employeeIds',closest:() => form}});
    };
    const input = (id,value) => {
        const node = host.nodes.find(node => node.dataset.employeeReasonId === id);
        assert.ok(node,'visible textarea for ' + id);
        node.value = value; listeners.input({target:node});
    };
    const collect = () => JSON.parse(JSON.stringify(run('collectEmployeeReasons(form)')));
    return { run,select,input,collect,host,form,common,proxy,listeners,resetCount:() => resetCount,
        apply:() => listeners.click({target:{closest:selector => selector === '[data-employee-reason-apply]' ? {closest:() => form} : null}}) };
}

test('selected employee reasons survive selection changes and unselected employees are excluded', () => {
    const f = fixture();
    f.select(['E1']);
    f.common.value='Original single employee reason';
    f.select(['E1','E2']);
    assert.equal(f.host.nodes.find(row => row.dataset.employeeReasonId === 'E1').value,'Original single employee reason');
    f.input('E1','First employee reason'); f.input('E2','Second employee reason');
    assert.deepEqual(f.collect(),{E1:'First employee reason',E2:'Second employee reason'});
    f.select(['E2','E3']);
    f.input('E3','Third employee reason');
    assert.deepEqual(f.collect(),{E2:'Second employee reason',E3:'Third employee reason'});
    f.select(['E1','E2']);
    assert.deepEqual(f.collect(),{E1:'First employee reason',E2:'Second employee reason'});
    f.select(['E1']);
    assert.equal(f.common.value,'First employee reason');
    assert.equal(f.collect(),null);
    assert.equal(f.common.required,true);
    assert.equal(f.common.minLength,5);
    f.select(['E1','E2']);
    assert.deepEqual(f.collect(),{E1:'First employee reason',E2:'Second employee reason'});
});

test('captured drafts restore selected employees and their own reasons after form replacement', () => {
    const original = fixture();
    original.select(['E1','E2']);
    original.input('E1','First preserved reason'); original.input('E2','Second preserved reason');
    original.select(['E1','E3']);
    original.input('E3','Third preserved reason');
    const saved = JSON.parse(JSON.stringify(original.run('captureEmployeeReasons(form)')));
    const restored = fixture();
    restored.run('globalThis.saved = ' + JSON.stringify(saved));
    restored.run('restoreEmployeeReasons(form,saved)');
    assert.deepEqual(restored.collect(),{E1:'First preserved reason',E3:'Third preserved reason'});
    restored.select(['E1','E2']);
    assert.deepEqual(restored.collect(),{E1:'First preserved reason',E2:'Second preserved reason'});
});

test('apply fills only blank reasons, online validation counts Unicode characters and escapes draft text', () => {
    const f = fixture();
    f.common.value='短';
    f.select(['E1','E2']);
    assert.equal(f.common.required,false);
    assert.equal(f.common.minLength,0);
    f.input('E1','Preserve this reason'); f.input('E2','   ');
    f.common.value='  Common reason  '; f.apply();
    assert.deepEqual(f.collect(),{E1:'Preserve this reason',E2:'Common reason'});
    f.input('E2','四 個 字 元');
    assert.throws(f.collect,/逐人欄位/);
    const invalid = f.host.nodes.find(node => node.dataset.employeeReasonId === 'E2');
    assert.equal(invalid.attributes.get('aria-invalid'),'true');
    assert.equal(invalid.focused,true);
    f.input('E2','𠮷𠮷𠮷𠮷𠮷');
    assert.equal(f.collect().E2,'𠮷𠮷𠮷𠮷𠮷');
    f.input('E1','<script>draft & value</script>'); f.select(['E1','E2']);
    assert.doesNotMatch(f.host.innerHTML,/<script>|<Worker/);
    assert.match(f.host.innerHTML,/&lt;script&gt;draft &amp; value/);
    assert.match(f.host.innerHTML,/&lt;Worker &amp; one&gt;/);
    assert.ok(f.resetCount()>0);
});

test('paper individual reasons require nonblank text without imposing the online minimum', () => {
    const f = fixture('paper');
    f.select(['E1','E2']);
    f.input('E1','甲'); f.input('E2',' \t ');
    assert.throws(f.collect,/逐人欄位/);
    f.input('E2','乙');
    assert.deepEqual(f.collect(),{E1:'甲',E2:'乙'});
    f.select(['E1','E3']);
    f.input('E3','丙');
    assert.deepEqual(f.collect(),{E1:'甲',E3:'丙'});
    f.input('E3','字'.repeat(2001));
    assert.equal(f.collect().E3.length,2001);
});
