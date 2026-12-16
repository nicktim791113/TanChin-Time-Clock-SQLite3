'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {test}=require('node:test');
const app=fs.readFileSync(require.resolve('../browser-client/app.js'),'utf8');
const helpers=app.slice(app.indexOf('function requestReviewSubmitter('),app.indexOf('function renderEmployeeLeaveRequestRows('));
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function fixture(){const calls=[],prompts=[];const context=vm.createContext({state:{token:'one',dashboard:{role:'employee',user:{id:'A1'}}},escapeHtml:esc,window:{confirm:text=>{prompts.push(text);return false;}},requestJson:async(url,options)=>{calls.push({url,options});return {data:{dashboard:{}},message:'ok'};},renderDashboard(){},renderLeaveDaysSummary:()=>'',renderRequestReviewProgress:()=>'',setMessage(){},ui:{dashboardMessage:{}},document:{addEventListener(){},getElementById(){return null;}},renderEmployeeWorkspaceItems:()=>[],getWorkspaceSubnavItemPanelHtml(){},getAdminPaperRequest(){},postRenderSetup(){},handleDashboardClick(){},handleLogout(){},handleRealtimeSyncMessage(){},workspaceSubnavConfigs:{admin:{leave:{groups:[{items:[{id:'records'}]}]},overtime:{groups:[{items:[{id:'records'}]}]}}}});vm.runInContext(helpers,context);return {context,calls,prompts,run:s=>vm.runInContext(s,context)};}
function branch(kind){const start=app.indexOf(`        if (action === "${kind}-supervisor-decision") {`),end=app.indexOf('\n        }',start)+10;assert.ok(start>0&&end>start);return `async function decide(actionTarget){const action=actionTarget.dataset.action;${app.slice(start,end)}}`;}
function button(kind,id='OTHER',decision='approved'){const comment={value:'Keep this draft note'};return {comment,dataset:{id:'REQ',action:kind+'-supervisor-decision',decision,reviewSubmitterId:id},closest:()=>({querySelector:()=>comment})};}
for(const kind of ['leave','overtime'])test(kind+' actual supervisor handler cancels without posting or clearing notes; rejection skips prompt',async()=>{
 const f=fixture();f.run(branch(kind));const b=button(kind);f.context.b=b;await f.run('decide(b)');assert.equal(f.calls.length,0);assert.equal(b.comment.value,'Keep this draft note');assert.deepEqual(f.prompts,[`此${kind==='leave'?'請假':'加班'}不是由您申請，確認要由您核准嗎?`]);
 f.context.window.confirm=()=>true;await f.run('decide(b)');assert.equal(f.calls.length,1);assert.equal(f.calls[0].options.body.comment,'Keep this draft note');assert.equal(f.calls[0].options.body.requestId,'REQ');
 f.context.b=button(kind,'OTHER','rejected');f.context.window.confirm=()=>{throw Error('Reject must not prompt');};await f.run('decide(b)');assert.equal(f.calls.length,2);assert.equal(f.calls[1].options.body.decision,'rejected');
 f.context.b=button(kind,'A1');await f.run('decide(b)');assert.equal(f.calls.length,3);
 f.context.b=button(kind,'OTHER');f.context.window.confirm=()=>{f.context.state.token='new-session';return true;};await f.run('decide(b)');assert.equal(f.calls.length,3);
});
test('submitter resolver uses proxy actor, self fallback and safe unknown identities',()=>{
 const f=fixture();f.context.row={employeeId:'E1',employeeName:'Worker',applicantId:'P1',applicantName:'<Proxy>',approval_mode:'supervisor_proxy'};
 assert.equal(f.run('requestReviewSubmitterText(row)'),'代辦人：<Proxy> P1');
 assert.match(f.run('requestReviewSubmitterAttributes(row)'),/data-review-submitter-id="P1"/);
 f.context.row={employeeId:'E1',employeeName:'Worker',approval_mode:'self_request'};assert.equal(f.run('requestReviewSubmitter(row).id'),'E1');
 f.context.row.approval_mode='supervisor_proxy';assert.equal(f.run('requestReviewSubmitter(row).id'),'');assert.match(f.run('requestReviewSubmitterText(row)'),/未記錄/);
});
test('real calendar review rows and history details display escaped proxy names and bind actor to approve buttons',()=>{
 const f=fixture();f.run(fs.readFileSync(require.resolve('../browser-client/request-calendar.js'),'utf8'));
 f.context.row={id:'R',employeeId:'E1',employeeName:'Worker',applicantId:'P1',applicantName:'<Proxy>',approval_mode:'supervisor_proxy',status:'pending_supervisor',calendarActions:{review:'supervisor'}};
 f.run("state.employeeWorkspacePanel='supervisor-review';requestCalendars.identity='one/employee/A1';requestCalendars.reviewKind='leave'");
 for(const kind of ['leave','overtime']){f.context.kind=kind;f.run('requestCalendars.reviewKind=kind');const html=f.run('rcEntries(kind,{records:[row]})');assert.match(html,/代辦人：&lt;Proxy&gt; P1/);assert.match(html,/data-review-submitter-id="P1"/);assert.doesNotMatch(html,/<Proxy>/);f.context.row.status='approved';f.context.row.calendarActions={};assert.match(f.run('rcExpandedEntries(kind,{records:[row]})'),/代辦人：&lt;Proxy&gt; P1/);f.context.row.status='pending_supervisor';f.context.row.calendarActions={review:'supervisor'};}
});
test('independent Saturday review shows submitter and cancelled approval retains decision draft without writing',async()=>{
 const f=fixture(),listeners={},content={innerHTML:'',removeAttribute(){}},error={textContent:''};
 const dialog={isConnected:true,setAttribute(){},querySelector:s=>s==='[data-cot-content]'?content:s==='[data-cot-error]'?error:{addEventListener(){}},querySelectorAll:()=>[],addEventListener:(name,fn)=>{listeners[name]=fn;},showModal(){},close(){},remove(){this.isConnected=false;}};
 Object.assign(f.context.document,{createElement:()=>dialog,body:{append(){}}});
 f.context.FormData=class{constructor(form){this.values=form.values;}get(k){return this.values[k];}has(k){return Boolean(this.values[k]);}};
 f.context.reloadDashboard=async()=>{};f.context.renderRequestReviewProgress=()=>'';
 f.context.requestJson=async(url,options)=>{if(options?.method==='POST'){f.calls.push({url,options});return {};}return {record:{id:'R',employeeId:'E1',employeeName:'Worker',applicantId:'P1',applicantName:'<Proxy>',approval_mode:'supervisor_proxy',additionalReview:{status:'pending',revision:'1',canReview:true,reviewerIds:[],evidence:[]}},canReview:true,history:[]};};
 f.run(fs.readFileSync(require.resolve('../browser-client/conditional-overtime.js'),'utf8'));
 await f.run("cotOpenReview('R')");assert.match(content.innerHTML,/代辦人：&lt;Proxy&gt; P1/);assert.equal(error.textContent,'');
 const form={values:{decision:'approved',reason:'Keep independent note',confirm:true},reportValidity:()=>true,hasAttribute:n=>n==='data-cot-decision'};
 await listeners.submit({preventDefault(){},target:form});assert.equal(f.calls.length,0);assert.equal(form.values.reason,'Keep independent note');assert.equal(f.prompts[0],'此加班不是由您申請，確認要由您核准嗎?');
 f.context.window.confirm=()=>true;f.context.requestJson=async(url,options)=>{f.calls.push({url,options});throw Error('Isolated retryable failure');};await listeners.submit({preventDefault(){},target:form});assert.equal(f.calls.length,1);assert.equal(f.calls[0].options.body.decision,'approved');assert.equal(form.values.reason,'Keep independent note');
 form.values.decision='rejected';f.context.window.confirm=()=>{throw Error('Reject must not prompt');};await listeners.submit({preventDefault(){},target:form});assert.equal(f.calls.length,2);assert.equal(f.calls[1].options.body.decision,'rejected');
});
test('legacy supervisor review tables retain submitter identities and approval attributes for both kinds',()=>{
 const f=fixture();Object.assign(f.context,{getLeaveStatusBadge:()=>'',getOvertimeStatusBadge:()=>'',renderEmptyState:()=>''});
 f.context.rows=[{id:'R',employeeId:'E1',employeeName:'Worker',applicantId:'P1',applicantName:'<Proxy>',approval_mode:'supervisor_proxy'}];
 for(const name of ['renderEmployeeLeaveRequestRows','renderOvertimeRequestRows']){const start=app.indexOf('function '+name+'('),end=app.indexOf('\n}',start)+2;f.run(app.slice(start,end));const html=f.run(name+"(rows,{showEmployee:true,reviewMode:'supervisor'})");assert.match(html,/代辦人：&lt;Proxy&gt; P1/);assert.match(html,/data-review-submitter-id="P1"/);assert.doesNotMatch(html,/<Proxy>/);}
});
