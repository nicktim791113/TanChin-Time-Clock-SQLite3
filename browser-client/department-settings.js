const rdSettings = { identity: '', data: null, selected: '', draft: null, query: '', filter: 'all', loading: false, saving: false, error: '', message: '', sequence: 0 };
const rdIdentity = () => JSON.stringify([state.token,state.dashboard?.role,state.dashboard?.user?.id,Boolean(state.dashboard?.impersonation?.active)]);
const rdCanWrite = () => spCanRoutes() && !state.dashboard?.impersonation?.active;
function rdReset() { Object.assign(rdSettings,{identity:rdIdentity(),data:null,selected:'',draft:null,query:'',filter:'all',loading:false,saving:false,error:'',message:'',sequence:rdSettings.sequence+1}); }
function rdPaint() { const host=document.getElementById('review-department-settings'); if(host) host.outerHTML=rdRenderSettings(); }
function rdPeople(ids) { return ids.map(id=>{const e=rdSettings.data?.employees.find(e=>e.id===id);return `${id} ${e?.name || '（人員已失效）'}`;}).join('、') || '尚未設定'; }
function rdSelect(id) {
    const d=rdSettings.data?.departments.find(d=>d.id===id);
    rdSettings.selected=d?.id || ''; rdSettings.draft=d?{departmentId:d.id,supervisorIds:[...d.supervisorIds],revision:d.revision,reason:'',confirmClear:false}:null;
    rdSettings.error=''; rdSettings.message='';
}
function rdRenderSettings() {
    if(!spCanRoutes()) return '';
    if(rdSettings.identity!==rdIdentity())rdReset();
    const s=rdSettings,d=s.data?.departments.find(d=>d.id===s.selected),draft=s.draft,locked=s.saving || !rdCanWrite();
    const rows=(s.data?.departments || []).filter(d=>(s.filter!=='missing' || !d.supervisorIds.length) && (s.filter!=='active' || d.enabled) && `${d.name} ${rdPeople(d.supervisorIds)}`.toLowerCase().includes(s.query.toLowerCase()));
    return `<section id="review-department-settings" class="rd-settings" aria-label="部門主管提醒"><div class="sp-toolbar"><h3>部門主管提醒</h3><button type="button" class="outline-btn" data-rd-action="refresh" ${s.loading || s.saving?'disabled':''}>重新整理</button></div>
        <p class="helper-text">請假與加班共用一份設定。只用來判斷核准前的部門提醒，不授予審核權限，也不改變待辦或審核順序。</p>
        <p role="alert" class="rd-error">${spEscape(s.error)}</p><p role="status">${spEscape(s.message)}</p>
        ${!s.data?`<p role="status">${s.loading?'讀取部門與人員中…':'請重新整理載入部門。'}</p>`:`<div class="rd-filters"><label class="field"><span>搜尋部門或主管</span><input type="search" data-rd-search value="${spEscape(s.query)}"></label><label class="field"><span>顯示範圍</span><select data-rd-filter><option value="all" ${s.filter==='all'?'selected':''}>所有部門</option><option value="active" ${s.filter==='active'?'selected':''}>啟用中</option><option value="missing" ${s.filter==='missing'?'selected':''}>尚未設定有效主管</option></select></label></div>
        <div class="rd-layout"><div class="rd-departments" aria-label="部門清單">${rows.length?rows.map(row=>`<button type="button" class="rd-department ${row.id===s.selected?'is-active':''}" data-rd-action="select" data-id="${spEscape(row.id)}" ${s.saving?'disabled':''}><strong>${spEscape(row.name)}${row.enabled?'':'（停用）'}</strong><span>${spEscape(rdPeople(row.supervisorIds))}</span><small>${row.updatedAt?`最後修改 ${spEscape(new Date(row.updatedAt).toLocaleString('zh-TW'))}`:''}</small></button>`).join(''):'<p>沒有符合條件的部門。</p>'}</div>
        <div class="rd-editor">${!draft?'<p>請先選擇部門。</p>':`<form data-rd-form><h4>${spEscape(d.name)}</h4>${!d.enabled?'<p>部門已停用，請先啟用後再編輯。</p>':''}<fieldset ${locked || !d.enabled?'disabled':''}><legend>負責主管（可選多人）</legend><div class="rd-supervisors">${s.data.employees.map(e=>`<label><input type="checkbox" name="rdSupervisorIds" value="${spEscape(e.id)}" ${draft.supervisorIds.includes(e.id)?'checked':''}><span>${spEscape(e.id)} ${spEscape(e.name)}${e.department?` · ${spEscape(e.department)}`:''}</span></label>`).join('')}</div>
        <button type="button" class="outline-btn" data-rd-action="clear">清空主管</button><p class="helper-text">一人可負責多個部門。清空後，該部門所有核准者都會收到無法核對名單的提醒。</p>
        ${!draft.supervisorIds.length?`<label class="sp-confirm"><input type="checkbox" name="rdConfirmClear" ${draft.confirmClear?'checked':''} required>確認清空此部門的主管提醒名單</label>`:''}
        <label class="field"><span>設定原因</span><textarea name="rdReason" maxlength="500" required>${spEscape(draft.reason)}</textarea></label>
        <div class="inline-actions"><button type="submit" class="primary-btn">${s.saving?'儲存中…':'儲存部門主管提醒'}</button><button type="button" class="outline-btn" data-rd-action="cancel">取消編輯</button></div></fieldset></form>`}</div></div>`}</section>`;
}
async function rdLoadSettings() {
    if(!spCanRoutes() || rdSettings.loading || rdSettings.saving) return;
    const identity=rdIdentity(),sequence=++rdSettings.sequence;
    rdSettings.loading=true;rdSettings.error='';rdPaint();
    try {
        const data=await requestJson('/api/browser/review-departments',{auth:true});
        if(identity!==rdIdentity() || sequence!==rdSettings.sequence) return;
        rdSettings.data=data;rdSelect(rdSettings.selected);supervisorState.dirty=false;
    } catch(error) {if(identity===rdIdentity() && sequence===rdSettings.sequence)rdSettings.error=error.message;}
    finally {if(identity===rdIdentity() && sequence===rdSettings.sequence){rdSettings.loading=false;rdPaint();}}
}
function rdCapture(form) {
    if(!rdSettings.draft || !form)return;
    rdSettings.draft.supervisorIds=[...form.querySelectorAll('[name="rdSupervisorIds"]:checked')].map(input=>input.value);
    rdSettings.draft.reason=form.elements.namedItem('rdReason').value;
    rdSettings.draft.confirmClear=Boolean(form.elements.namedItem('rdConfirmClear')?.checked);
    supervisorState.dirty=true;
}
const rdPreviousClick=handleDashboardClick;
handleDashboardClick=async function handleDepartmentSettingsClick(event) {
    const button=event.target.closest('[data-rd-action]');
    if(!button)return rdPreviousClick(event);
    event.preventDefault();if(rdSettings.saving)return;
    const action=button.dataset.rdAction;
    if(action==='clear'){rdCapture(button.closest('form'));rdSettings.draft.supervisorIds=[];rdSettings.draft.confirmClear=false;rdPaint();return;}
    if(!await spDiscard())return;
    supervisorState.dirty=false;
    if(action==='refresh')await rdLoadSettings();
    else {rdSelect(action==='select'?button.dataset.id:rdSettings.selected);rdPaint();}
};
const rdPreviousChange=handleDashboardChange;
handleDashboardChange=async function handleDepartmentSettingsChange(event) {
    if(event.target.matches('[data-rd-filter]')){rdSettings.filter=event.target.value;rdPaint();return;}
    const form=event.target.closest('[data-rd-form]');
    if (form) {
        rdCapture(form);
        if (event.target.name === 'rdSupervisorIds') {
            const list = form.querySelector('.rd-supervisors');
            const top = list.scrollTop;
            const id = event.target.value;
            rdPaint();
            const fresh = document.querySelector('#review-department-settings .rd-supervisors');
            fresh.scrollTop = top;
            [...fresh.querySelectorAll('input')].find(input => input.value === id)?.focus({ preventScroll: true });
        }
        return;
    }
    return rdPreviousChange(event);
};
document.addEventListener('input',event=>{
    if(event.target.matches('[data-rd-search]')){rdSettings.query=event.target.value;const input=event.target,start=input.selectionStart;rdPaint();const next=document.querySelector('[data-rd-search]');next?.focus();next?.setSelectionRange(start,start);return;}
    if(event.target.closest('[data-rd-form]'))rdCapture(event.target.closest('form'));
});
const rdPreviousSubmit=handleDashboardSubmit;
handleDashboardSubmit=async function submitDepartmentSettings(event) {
    const form=event.target.closest('[data-rd-form]');if(!form)return rdPreviousSubmit(event);
    event.preventDefault();if(rdSettings.saving || !rdCanWrite() || !form.reportValidity())return;
    rdCapture(form);const draft=rdSettings.draft;
    if(!draft.supervisorIds.length && !draft.confirmClear)return;
    const identity=rdIdentity(),sequence=++rdSettings.sequence;
    rdSettings.saving=true;rdSettings.error='';rdSettings.message='';rdPaint();
    try {
        const data=await requestJson('/api/browser/review-departments',{method:'POST',auth:true,body:{departmentId:draft.departmentId,supervisorIds:draft.supervisorIds,reason:draft.reason,revision:draft.revision}});
        if(identity!==rdIdentity() || sequence!==rdSettings.sequence)return;
        rdSettings.data=data;rdSelect(draft.departmentId);rdSettings.message=data.message || '部門主管提醒已儲存。';supervisorState.dirty=false;
    } catch(error){if(identity===rdIdentity() && sequence===rdSettings.sequence)rdSettings.error=`${error.message} 原選擇與原因已保留；資料過期時請先重新整理，再重新核對後儲存。`;}
    finally {if(identity===rdIdentity() && sequence===rdSettings.sequence){rdSettings.saving=false;rdPaint();}}
};
const rdPreviousPostRender=postRenderSetup;
postRenderSetup=function postRenderDepartmentSettings(){
    if(rdSettings.identity!==rdIdentity())rdReset();
    rdPreviousPostRender();
    if(document.getElementById('review-department-settings') && !rdSettings.data && !rdSettings.loading && !rdSettings.error)rdLoadSettings();
};
const rdPreviousLogout=handleLogout;
handleLogout=function logoutDepartmentSettings(...args){rdReset();return rdPreviousLogout(...args);};
Object.assign(auditActionLabels,{review_department_settings:'設定部門主管提醒',review_department_supervisor_removed:'清除失效部門主管'});
auditTargetTypeLabels.review_department='部門主管提醒';
