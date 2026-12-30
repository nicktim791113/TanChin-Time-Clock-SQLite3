'use strict';

// Opt-in HTTP helper for tests that exercise a complete review action.
// No process-wide fetch replacement; unrelated requests pass through untouched.
async function fetchConfirmedReview(url, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    if (method !== 'POST' || typeof options.body !== 'string') return fetch(url, options);
    let body;
    try { body = JSON.parse(options.body); } catch { return fetch(url, options); }
    const path = new URL(url).pathname;
    let previewUrl = url, previewOptions, field;
    if (/\/api\/browser\/(employee\/(leave|overtime)\/supervisor-decision|admin\/leave\/final-decision)$/.test(path)) {
        if (body.previewDecision || body.decisionConfirmation) return fetch(url, options);
        field = 'decisionConfirmation';
        previewOptions = { ...options, body: JSON.stringify({ ...body, previewDecision: true }) };
    } else if (/\/api\/browser\/employee\/supervisor\/(leave|overtime)$/.test(path) && Array.isArray(body.autoApproveEmployeeIds) && body.autoApproveEmployeeIds.length) {
        if (body.previewDepartments || body.departmentConfirmation) return fetch(url, options);
        field = 'departmentConfirmation';
        previewOptions = { ...options, body: JSON.stringify({ ...body, previewDepartments: true }) };
    } else if (/\/conditional-overtime\/[^/]+\/decision$/.test(path)) {
        if (body.decisionConfirmation) return fetch(url, options);
        field = 'decisionConfirmation';
        previewUrl = String(url).replace(/\/decision(?:\?.*)?$/, '/history');
        previewOptions = { ...options, method: 'GET' };
        delete previewOptions.body;
    } else return fetch(url, options);
    const preview = await fetch(previewUrl, previewOptions);
    if (!preview.ok) return preview;
    const data = await preview.clone().json();
    // Do not fabricate a credential when the API has refused to provide one.
    if (typeof data[field] !== 'string' || !data[field]) throw new Error(`Review preview did not return ${field}: ${path}`);
    return fetch(url, { ...options, body: JSON.stringify({ ...body, [field]: data[field] }) });
}
module.exports = { fetchConfirmedReview };
