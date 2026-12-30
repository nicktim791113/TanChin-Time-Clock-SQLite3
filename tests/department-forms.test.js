const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveRequestDepartments } = require('../browser-client/department-forms');
test('batch common department respects explicit empty and individual department', () => {
 assert.deepEqual(resolveRequestDepartments(['a','b','c'], 'D1', {b:'D2', c:''}), {a:'D1',b:'D2',c:''});
 assert.deepEqual(resolveRequestDepartments(['a','b','c'], 'D3', {b:'D2', c:''}), {a:'D3',b:'D2',c:''});
});
test('removed people are not submitted and saved individual choice survives reselection', () => {
 const choices={b:'D2'};
 assert.deepEqual(resolveRequestDepartments(['a'], '', choices), {a:''});
 assert.deepEqual(resolveRequestDepartments(['b'], '', choices), {b:'D2'});
});
const fs = require('node:fs');
const vm = require('node:vm');
function previewFixture() {
 const context = vm.createContext({ module: {exports:{}}, state:{token:'t'}, supervisorState:{identity:'u',busy:false}, spCanWrite:()=>true, FormData:class { *[Symbol.iterator]() {yield ['reason','valid reason'];} } });
 vm.runInContext(fs.readFileSync(require.resolve('../browser-client/department-forms'), 'utf8'),context);
 context.collectRequestDepartments=()=>({a:'D1'});
 context.employeeReasonsSnapshot=()=> 'same';
 const form={isConnected:true};
 return {context,form,body:{autoApproveEmployeeIds:['a'],requestDepartmentIds:{a:'D1'}}};
}
test('auto approval previews once and carries the server confirmation', async () => {
 const {context,form,body}=previewFixture(); let calls=0,confirms=0;
 context.requestJson=async (url,options)=>{calls++; assert.equal(url,'/api/browser/employee/supervisor/leave');assert.equal(options.body.previewDepartments,true);return {departmentWarnings:[{employeeId:'a'}],departmentConfirmation:'fresh'};};
 context.departmentWarningDialog=async()=>{confirms++;return true;};
 assert.equal(await context.confirmDepartmentSubmission(form,'leave',body),true);
 assert.equal(body.departmentConfirmation,'fresh'); assert.equal(calls,1);assert.equal(confirms,1);
});
test('changed identity while preview is pending blocks submission', async () => {
 const {context,form,body}=previewFixture();
 context.requestJson=async()=>{context.state.token='other';return {departmentWarnings:[],departmentConfirmation:'stale'};};
 await assert.rejects(context.confirmDepartmentSubmission(form,'overtime',body),/已變更/);
 assert.equal(body.departmentConfirmation,undefined);
});
test('cancel keeps payload unconfirmed and duplicate preview is ignored', async () => {
 const {context,form,body}=previewFixture();let release;
 context.requestJson=()=>new Promise(resolve=>{release=resolve;});
 context.departmentWarningDialog=async()=>false;
 const pending=context.confirmDepartmentSubmission(form,'overtime',body);
 assert.equal(await context.confirmDepartmentSubmission(form,'overtime',body),false);
 release({departmentWarnings:[{employeeId:'a'}],departmentConfirmation:'unused'});
 assert.equal(await pending,false); assert.equal(body.departmentConfirmation,undefined);
});
test('actual personal leave and overtime payloads carry the selected department without inferring membership', () => {
 const source=fs.readFileSync(require.resolve('../browser-client/employee-requests'),'utf8');
 const context=vm.createContext({state:{dashboard:{user:{id:'E1'},leave:{leaveTypes:[{id:'annual'}]}}}, collectLeaveSegments:()=>({startDate:'2026-12-30'}), validateOnlineRequestReason:(_kind,value)=>value, collectLeaveMealChoices:()=>[], erOvertimeNetHours:()=>2, overtimeBreakProvenance:()=>null});
 vm.runInContext(source.slice(source.indexOf('function erBuildPayload('),source.indexOf('function erButton(')),context);
 const draft={leaveTypeId:'annual',rows:[],reason:'valid reason',breakMinutes:'0',requestDepartmentId:'D2'};
 assert.equal(context.erBuildPayload('leave',draft).requestDepartmentId,'D2');
 assert.equal(context.erBuildPayload('overtime',draft).requestDepartmentId,'D2');
 draft.requestDepartmentId='';
 assert.equal(context.erBuildPayload('leave',draft).requestDepartmentId,'');
 assert.equal(context.erBuildPayload('overtime',draft).requestDepartmentId,'');
});
test('original personal/notification detail distinguishes departments and escapes saved department names', () => {
 const source=fs.readFileSync(require.resolve('../browser-client/employee-requests'),'utf8');
 const context=vm.createContext({erState:()=>({}),erEscape:value=>String(value).replaceAll('<','&lt;').replaceAll('>','&gt;'),erBadge:()=>'',renderLeaveDaysSummary:()=>''});
 vm.runInContext(source.slice(source.indexOf('function erFullRecord('),source.indexOf('function erWithdrawalPeriods(')),context);
 const html=context.erFullRecord('leave',{id:'R1',employeeId:'E1',employeeName:'N',employeeDepartment:'品保',requestDepartmentName:'<射出>',applicantId:'E1',duration_hours:2});
 assert.match(html,/所屬部門/);assert.match(html,/品保/);assert.match(html,/申請部門/);assert.match(html,/&lt;射出&gt;/);assert.doesNotMatch(html,/<射出>/);
});
