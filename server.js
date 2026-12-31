const express = require('express');
const { attachBrowserAssets } = require('./browser-assets');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { app, dialog } = require('electron');
const dbModule = require('./database');
const businessReader = require('./external-readonly');
const databaseBackup = require('./database-backup');
const { normalizeLeaveDateSelection, getLeaveDateSegments } = require('./leave-date-selection');
const { calculateOvertimePeriod, resolveOvertimeBreakSource } = require('./overtime-duration');
const { attachDatabaseBackupRoutes } = require('./database-backup-routes');
const { createBrowserAccounts, RESET_PERMISSION, REVEAL_PERMISSION } = require('./browser-accounts');
const { attachMealRoutes } = require('./meal-routes');
const { attachRequestCalendarRoutes, monthRange: leaveAuditMonthRange } = require('./request-calendar');
const { decisionPreview, requireConfirmation, decisionAudit } = require('./review-confirmation');
const { advanceNotices } = require('./annual-leave-review-notices');
const { attachSupervisorRoutes } = require('./supervisor-routes');
const { isSupervisorSimulation, requirePersonalSupervisor } = require('./supervisor-management');
const { punchHistoryWindow } = require('./employee-browser-settings');
const { attachEmployeeAttendanceRoutes } = require('./employee-attendance');
const { classifyAttendanceReport, DETAIL_CATEGORIES, DAY_MS: REPORT_DAY_MS } = require('./attendance-report');
const { attachConditionalOvertimeRoutes, SETTINGS_PERMISSION: CONDITIONAL_OVERTIME_PERMISSION } = require('./overtime-conditional-routes');
const { attachReportSummaryOrderRoutes } = require('./report-summary-order');
const { normalizeRequestReason, employeeRequestReasons } = require('./request-reason');
const { attachRequestHistoryRoutes } = require('./request-history');
const { attachLeaveEntitlementRoutes } = require('./leave-entitlement-routes');
const { attachLeaveUsageRoutes } = require('./leave-usage');
const { attachAnnualLeaveRoutes, ANNUAL_LEAVE_PERMISSIONS } = require('./annual-leave-routes');
const { attachSalaryAdvanceRoutes, SALARY_ADVANCE_PERMISSIONS } = require('./salary-advance-routes');
const { buildDashboardMetrics, attachDashboardMetricRoutes } = require('./dashboard-metrics');
const { recentTaipeiDateRange, groupBrowserPunches, confirmedDeviceClear } = require('./admin-security-data');
const { buildDeviceLoginDiagnostic, mapDeviceLoginDiagnostic } = require('./browser-device-diagnostics');
const { tokenCandidates, verifyDeviceProof } = require('./device-proof');
const { attachDeviceRecoveryRoutes } = require('./device-recovery');
const { normalizeLeavePay } = require('./leave-type-pay');
const {
  ATTENDANCE_EXPORT_FIELD_DEFINITIONS,
  DEFAULT_ATTENDANCE_EXPORT_TEMPLATE_ID,
  buildAttendanceExportCsv,
  getAttendanceExportTemplateDefinitions,
  isAttendanceExportTarget,
  normalizeAttendanceExportCustomFields,
  normalizeAttendanceExportTemplateId
} = require('./attendance-export');

const PORT = 3000;
const DEFAULT_ADMIN_PASSWORD = 'TC5128';
const DEFAULT_SYSTEM_PASSWORD = '0000';
const DEFAULT_SYSTEM_ADMIN_USERNAME = 'system-admin';
const DEFAULT_SYSTEM_ADMIN_PASSWORD = 'TC-SYS-0000';
const SYSTEM_ADMIN_ROLE = 'system_admin';
const SYSTEM_ADMIN_SESSION_ID = '__system_admin__';
const DEFAULT_BROWSER_HERO_DESCRIPTION = '透過瀏覽器快速查看打卡資料、管理設定與系統狀態。';
const DEFAULT_MAIN_TITLE = '震欣科技AI作息系統';
const DEFAULT_SUBTITLE = '您的 AI 智慧好夥伴';
const DEFAULT_BROWSER_SECURITY_SETTINGS = {
  deviceBindingEnabled: true,
  maxDevicesPerEmployee: 4,
  gpsRequiredOnPunch: true,
  maxGpsAccuracyMeters: 300
};
const BROWSER_CLIENT_DIR = path.join(__dirname, 'browser-client');
const ACCOUNT_ASSIGNABLE_ROLES = ['employee', 'admin', 'developer'];
const ADMIN_PERMISSION_DEFINITIONS = [
  { code: 'admin.people.view', category: '人員資料', label: '查看人員資料', section: 'people' },
  { code: 'admin.people.edit', category: '人員資料', label: '新增與編輯人員', section: 'people' },
  { code: 'admin.people.delete', category: '人員資料', label: '刪除人員', section: 'people', highRisk: true },
  { code: 'admin.security.view', category: '安全設定', label: '查看安全狀態', section: 'security' },
  { code: 'admin.security.manage', category: '安全設定', label: '調整裝置與 GPS 安全設定', section: 'security', highRisk: true },
  { code: 'admin.security.password', category: '安全設定', label: '變更管理者密碼', section: 'security', highRisk: true },
  { code: RESET_PERMISSION, category: '網頁帳號', label: '重設一般員工網頁密碼', section: 'security', highRisk: true, delegatedOnly: true },
  { code: REVEAL_PERMISSION, category: '網頁帳號', label: '查看一般員工目前網頁密碼', section: 'security', highRisk: true, delegatedOnly: true },
  { code: 'admin.shifts.manage', category: '考勤作業', label: '班別設定', section: 'shifts' },
  { code: 'admin.manualPunch.create', category: '考勤作業', label: '手動補登', section: 'manualPunch', highRisk: true },
  { code: 'admin.reports.view', category: '考勤報表', label: '查詢考勤報表', section: 'reports' },
  { code: 'admin.reports.export', category: '考勤報表', label: '匯出考勤報表', section: 'reports', highRisk: true },
  { code: 'admin.leave.review', category: '請假管理', label: '請假終審', section: 'leave' },
  { code: 'admin.leave.paperCreate', category: '請假管理', label: '紙本請假補登', section: 'leave', highRisk: true },
  { code: 'admin.leave.approvedCorrect', category: '請假管理', label: '修正已核准線上請假', section: 'leave', highRisk: true, delegatedOnly: true },
  { code: 'admin.leave.settings', category: '主管與請假設定', label: '假別與請假／加班共用審核路徑設定', section: 'supervisors' },
  { code: 'admin.leave.approvedVoid', category: '請假管理', label: '作廢已核准線上請假', section: 'leave', highRisk: true, delegatedOnly: true },
  { code: 'admin.leave.balances.view', category: '請假管理', label: '查看與匯出員工假別額度', section: 'leave' },
  { code: 'admin.leave.balances.manage', category: '請假管理', label: '設定、匯入與調整員工假別額度', section: 'leave', highRisk: true },
  { code: ANNUAL_LEAVE_PERMISSIONS.policyManage, category: '特休制度', label: '管理特休制度與年資認列', section: 'leave', highRisk: true, delegatedOnly: true },
  { code: ANNUAL_LEAVE_PERMISSIONS.grant, category: '特休制度', label: '確認特休年資給假入帳', section: 'leave', highRisk: true, delegatedOnly: true },
  { code: ANNUAL_LEAVE_PERMISSIONS.close, category: '特休制度', label: '確認特休結算與協商遞延', section: 'leave', highRisk: true, delegatedOnly: true },
  { code: 'admin.overtime.view', category: '加班管理', label: '查看加班申請、警示與匯出', section: 'overtime' },
  { code: 'admin.overtime.paperCreate', category: '加班管理', label: '紙本加班補登', section: 'overtime', highRisk: true },
  { code: 'admin.overtime.approvedCorrect', category: '加班管理', label: '修正已核准線上加班', section: 'overtime', highRisk: true, delegatedOnly: true },
  { code: 'admin.overtime.approvedVoid', category: '加班管理', label: '作廢已核准線上加班', section: 'overtime', highRisk: true, delegatedOnly: true },
  { code: CONDITIONAL_OVERTIME_PERMISSION, category: '主管指定', label: '管理週六加班條件複核與改派', section: 'supervisors', highRisk: true, delegatedOnly: true },
  { code: 'admin.meals.view', category: '午餐團膳', label: '查看團膳名單、餐數與匯出', section: 'meals' },
  { code: 'admin.meals.manage', category: '午餐團膳', label: '參加資格與代登用餐', section: 'meals' },
  { code: 'admin.meals.settings', category: '午餐團膳', label: '供餐日與截止時間設定', section: 'meals' },
  { code: 'admin.meals.close', category: '午餐團膳', label: '結單與更新供應商訂餐', section: 'meals', highRisk: true },
  { code: SALARY_ADVANCE_PERMISSIONS.view, category: '借支管理', label: '查看借支申請', section: 'salaryAdvances', delegatedOnly: true },
  { code: SALARY_ADVANCE_PERMISSIONS.review, category: '借支管理', label: '審核與作廢借支申請', section: 'salaryAdvances', highRisk: true, delegatedOnly: true },
  { code: SALARY_ADVANCE_PERMISSIONS.paper, category: '借支管理', label: '紙本借支補登與修正', section: 'salaryAdvances', highRisk: true, delegatedOnly: true },
  { code: SALARY_ADVANCE_PERMISSIONS.settings, category: '借支管理', label: '調整借支活動設定', section: 'salaryAdvances', highRisk: true, delegatedOnly: true },
  { code: SALARY_ADVANCE_PERMISSIONS.export, category: '借支管理', label: '匯出借支總表', section: 'salaryAdvances', highRisk: true, delegatedOnly: true },
  { code: 'admin.supervisors.manage', category: '主管代辦', label: '指定員工的代辦主管', section: 'supervisors', highRisk: true },
  { code: 'admin.system.manage', category: '系統外觀與提醒', label: '主畫面與問候語設定', section: 'system' },
  { code: 'admin.bells.manage', category: '系統外觀與提醒', label: '響鈴與聲音設定', section: 'bells' },
  { code: 'admin.themes.manage', category: '系統外觀與提醒', label: '主題與特效設定', section: 'themes' }
];
const ADMIN_PERMISSION_CODES = new Set(ADMIN_PERMISSION_DEFINITIONS.map((permission) => permission.code));
const AUTOMATION_ATTENDANCE_EXPORT_TEMPLATE_IDS = new Set(
  getAttendanceExportTemplateDefinitions().map((template) => template.id)
);
const ADMIN_SECTION_RULES = [
  { id: 'people', label: '人員資料', permissions: ['admin.people.view', 'admin.people.edit', 'admin.people.delete'] },
  { id: 'security', label: '安全設定', permissions: ['admin.security.view', 'admin.security.manage', 'admin.security.password', RESET_PERMISSION, REVEAL_PERMISSION] },
  { id: 'shifts', label: '班別設定', permissions: ['admin.shifts.manage'] },
  { id: 'manualPunch', label: '手動補登', permissions: ['admin.manualPunch.create'] },
  { id: 'reports', label: '考勤報表', permissions: ['admin.reports.view', 'admin.reports.export'] },
  { id: 'leave', label: '請假管理', permissions: ['admin.leave.review', 'admin.leave.paperCreate', 'admin.leave.settings', 'admin.leave.balances.view', 'admin.leave.balances.manage', ANNUAL_LEAVE_PERMISSIONS.policyManage, ANNUAL_LEAVE_PERMISSIONS.grant, ANNUAL_LEAVE_PERMISSIONS.close] },
  { id: 'overtime', label: '加班管理', permissions: ['admin.overtime.view', 'admin.overtime.paperCreate'] },
  { id: 'meals', label: '午餐團膳', permissions: ['admin.meals.view'] },
  { id: 'salaryAdvances', label: '借支管理', permissions: Object.values(SALARY_ADVANCE_PERMISSIONS) },
  { id: 'supervisors', label: '主管指定', permissions: ['admin.supervisors.manage', 'admin.leave.settings', CONDITIONAL_OVERTIME_PERMISSION] },
  { id: 'system', label: '系統設定', permissions: ['admin.system.manage'] },
  { id: 'bells', label: '響鈴設定', permissions: ['admin.bells.manage'] },
  { id: 'themes', label: '主題特效', permissions: ['admin.themes.manage'] }
];
const WORKSPACE_NAV_ROLE_DEFINITIONS = {
  admin: {
    id: 'admin',
    label: '管理者工作台',
    sections: ADMIN_SECTION_RULES.map(({ id, label }) => ({ id, label }))
  },
  developer: {
    id: 'developer',
    label: '開發者工作台',
    sections: [
      { id: 'automation', label: '自動化任務' },
      { id: 'automationLogs', label: '自動化日誌' },
      { id: 'auditLogs', label: '稽核紀錄' },
      { id: 'systemSettings', label: '系統設定' },
      { id: 'export', label: '匯出設定' },
      { id: 'status', label: '系統狀態' }
    ]
  }
};
const ADMIN_PERMISSION_PRESETS = [
  {
    id: 'none',
    label: '無管理者權限',
    description: '只能以員工身份使用。',
    permissions: []
  },
  {
    id: 'full_admin',
    label: '一般管理者（既有模板）',
    description: '沿用舊版「完整管理者」的權限範圍，不含他人網頁帳號、特休制度與借支管理。需要這些功能時，請改選完整管理者或使用自訂權限。',
    permissions: ADMIN_PERMISSION_DEFINITIONS.filter((permission) => !permission.delegatedOnly).map((permission) => permission.code)
  },
  {
    id: 'complete_admin',
    label: '完整管理者',
    description: '包含所有管理者功能，含一般員工網頁帳號、特休制度與借支管理。儲存後才生效；不包含開發人員角色、帳號權限管理或管理者／開發人員的密碼管理。',
    permissions: ADMIN_PERMISSION_DEFINITIONS.map((permission) => permission.code)
  },
  {
    id: 'hr_admin',
    label: '人事管理者',
    description: '管理人員資料、請假、加班與報表查詢。',
    permissions: [
      'admin.people.view',
      'admin.people.edit',
      'admin.leave.review',
      'admin.leave.paperCreate',
      'admin.leave.settings',
      'admin.leave.balances.view',
      'admin.leave.balances.manage',
      'admin.overtime.view',
      'admin.overtime.paperCreate',
      'admin.meals.view',
      'admin.meals.manage',
      'admin.meals.settings',
      'admin.meals.close',
      'admin.supervisors.manage',
      'admin.reports.view'
    ]
  },
  {
    id: 'attendance_admin',
    label: '考勤管理者',
    description: '管理班別、補登與考勤報表。',
    permissions: [
      'admin.shifts.manage',
      'admin.manualPunch.create',
      'admin.overtime.view',
      'admin.overtime.paperCreate',
      'admin.reports.view',
      'admin.reports.export'
    ]
  },
  {
    id: 'report_viewer',
    label: '報表查詢者',
    description: '只能查詢考勤報表。',
    permissions: ['admin.reports.view']
  },
  {
    id: 'appearance_admin',
    label: '系統外觀管理者',
    description: '管理主畫面、問候語、響鈴與主題。',
    permissions: [
      'admin.system.manage',
      'admin.bells.manage',
      'admin.themes.manage'
    ]
  },
  {
    id: 'custom',
    label: '自訂權限',
    description: '逐項勾選管理者功能。',
    permissions: []
  }
];
const ADMIN_PERMISSION_PRESET_IDS = new Set(ADMIN_PERMISSION_PRESETS.map((preset) => preset.id));
// The legacy full_admin preset deliberately retains its original scope. System
// administration and developer simulation use the complete catalog instead.
const FULL_ADMIN_PERMISSION_CODES = ADMIN_PERMISSION_DEFINITIONS.map((permission) => permission.code);

let serverInstance = null;
let mainWindowRef = null;
let serverStartedAt = null;
let auditArchiveInterval = null;
let auditArchiveInProgress = false;

const browserSessions = new Map();
const browserEventClients = new Map();
const browserAccounts = createBrowserAccounts({
  db: dbModule, sessions: browserSessions, eventClients: browserEventClients,
  getEmployee: getEmployeeById, getAccess: getAccountAccessForEmployee, hasPermission: hasAdminPermission,
  createSession: createBrowserSession, buildDashboard: buildDashboardForSession,
  getSystemAdminCredentials, normalizeDeviceInfo: normalizeClientDeviceInfo,
  authorizeDevice: authorizeEmployeeDeviceForLogin, validateBoundDevice: validateBoundEmployeeDevice, getIp: getRequestIpAddress,
  auditEntry: buildBrowserAuditLogEntry, displaySettings: getBrowserDisplaySettings,
  recordDeviceDiagnostic: writeDeviceLoginDiagnostic
});
const DEFAULT_AUDIT_LOG_RETENTION_DAYS = 180;
const AUDIT_ARCHIVE_BATCH_SIZE = 2000;
const AUDIT_ARCHIVE_INTERVAL_MS = 6 * 60 * 60 * 1000;

const SOURCE_LABELS = {
  auto: '卡號',
  password: '密碼',
  manual: '手動補登',
  api: '外部裝置',
  browser: '瀏覽器'
};
const EXTERNAL_API_PERMISSION_DEFINITIONS = [
  {
    code: businessReader.SCOPE,
    label: '營運紀錄唯讀',
    description: '全公司名冊摘要、考勤、特休、審核、團膳、借支、通知及稽核等紀錄。不提供登入憑證。不得與完整員工名冊、寫入或打卡併用。',
    examples: ['GET /api/readonly', 'GET /api/readonly/records?dataset=employees']
  },
  {
    code: 'employees',
    label: '員工名冊',
    description: '完整資料含卡號、密碼欄、身分證及銀行帳號。僅供確實需要的既有串接。',
    examples: ['GET /api/employees', 'GET /api/employees/:id']
  },
  {
    code: 'employees.write',
    label: '人員資料同步寫入',
    description: '允許外部系統（ERP）以工號為鍵新增或更新員工基本資料，僅寫入既有欄位',
    examples: ['POST /api/employees/upsert']
  },
  {
    code: 'attendance',
    label: '出勤紀錄',
    description: '查詢打卡紀錄與含核准請假的考勤報表',
    examples: ['GET /api/records', 'GET /api/attendance/report']
  },
  {
    code: 'leave',
    label: '請假資料',
    description: '查詢假別與請假申請紀錄',
    examples: ['GET /api/leave-types', 'GET /api/leave-requests']
  },
  {
    code: 'overtime',
    label: '加班資料',
    description: '查詢加班申請紀錄',
    examples: ['GET /api/overtime-requests']
  },
  {
    code: 'punch',
    label: '外部打卡',
    description: '允許外部裝置送出卡號打卡',
    examples: ['POST /api/punch']
  },
  { code: 'salary_advances', label: '借支申請資料', description: '唯讀查詢員工借支申請及審核結果；不代表已付款或已扣薪', examples: ['GET /api/salary-advance-requests'] }
];
const EXTERNAL_API_PERMISSION_CODES = new Set(EXTERNAL_API_PERMISSION_DEFINITIONS.map((item) => item.code));
// 舊版單一 API Key 轉入多組 Key 時，不可自動取得升級後新增的寫入權限。
const LEGACY_EXTERNAL_API_PERMISSIONS = ['employees', 'attendance', 'leave', 'overtime', 'punch'];
const LEGACY_EXTERNAL_API_KEY_ID_PREFIX = 'legacy_external_api_';
const LEGACY_EXTERNAL_API_KEY_NOTES = '由舊版單一 API Key 自動轉入。';
const LEGACY_EMPLOYEE_WRITE_REVIEW_SETTING = 'legacyExternalApiEmployeeWriteReviewedV1151';
const EXTERNAL_EMPLOYEE_FIELD_DEFINITIONS = [
  { key: 'id', label: '工號', alias: ['employeeId', 'employeeNo'] },
  { key: 'name', label: '姓名', alias: ['employeeName'] },
  { key: 'gender', label: '性別' },
  { key: 'nationality', label: '國籍' },
  { key: 'department', label: '部門' },
  { key: 'job_title', label: '職稱', alias: ['jobTitle'] },
  { key: 'card', label: '卡號' },
  { key: 'password', label: '密碼' },
  { key: 'national_id', label: '身分證字號', alias: ['nationalId'] },
  { key: 'birth_date', label: '出生日', alias: ['birthDate'] },
  { key: 'hire_date', label: '到職日', alias: ['hireDate'] },
  { key: 'termination_date', label: '離職日', alias: ['terminationDate'] },
  { key: 'notes', label: '備註' },
  { key: 'bank_account', label: '銀行帳戶號碼', alias: ['bankAccount'] },
  { key: 'mobile_phone', label: '聯絡手機', alias: ['mobilePhone'] },
  { key: 'emergency_contact', label: '緊急聯絡人', alias: ['emergencyContact'] },
  { key: 'emergency_phone', label: '緊急聯絡電話', alias: ['emergencyPhone'] },
  { key: 'contact_address', label: '聯絡地址', alias: ['contactAddress'] },
  { key: 'registered_address', label: '戶籍地址', alias: ['registeredAddress'] },
  { key: 'family_status', label: '家庭概況', alias: ['familyStatus'] }
];
const LEAVE_ATTENDANCE_STATUS_TEXT = '已核准請假';
const LEAVE_ATTENDANCE_SOURCE_TEXT = '請假模組';
const LEAVE_RECORD_KIND_TEXT = '請假';
// ★ [3] 考勤報表新增已核准加班單的標準識別文字，與打卡、請假紀錄明確分流。
const OVERTIME_ATTENDANCE_STATUS_TEXT = '已核准加班';
const OVERTIME_ATTENDANCE_SOURCE_TEXT = '加班模組';
const OVERTIME_RECORD_KIND_TEXT = '加班';
const PUNCH_RECORD_KIND_TEXT = '打卡';

const THEME_STYLE_DEFAULTS = {
  bgDayStart: '#f5fbff',
  bgDayEnd: '#e8f2f8',
  bgNightStart: '#edf5fa',
  bgNightEnd: '#dce9f3',
  dayStartTime: '05:00',
  nightStartTime: '17:00',
  mainTitleColor: '#18384a',
  btnAdminBg: '#edf3f7',
  btnAdminText: '#0f556f',
  btnReportBg: '#e1f4fb',
  btnReportText: '#0d607a',
  btnAiBg: '#e6efff',
  btnAiText: '#154f78',
  clockBg: '#dff2fb',
  clockText: '#164b67',
  pageBgImage: '',
  titleBgImage: '',
  clockBgImage: '',
  clockBgPos: 'center',
  clockSymbolsLeft: '',
  clockSymbolsRight: '',
  blinkEnabled: false,
  blinkDayColor: '#fbc02d',
  blinkNightColor: '#29d9ff',
  punchEffect: 'none',
  punchFallContent: '★,☆',
  punchFlashContent: 'OK'
};

const API_ROUTE_CATALOG = [
  ...businessReader.routes,
  { category: '外部 API', method: 'GET', path: '/api/employees', auth: 'API Key', description: '查詢完整員工名冊欄位' },
  { category: '外部 API', method: 'GET', path: '/api/employees/:id', auth: 'API Key', description: '查詢單一員工所有基本資料欄位' },
  { category: '外部 API', method: 'POST', path: '/api/employees/upsert', auth: 'API Key', description: 'ERP 人員資料同步：以工號為鍵單筆或批次新增/更新員工（僅既有欄位；卡號/密碼有提供即覆寫、未提供不變更）' },
  { category: '外部 API', method: 'GET', path: '/api/records', auth: 'API Key', description: '查詢全部打卡紀錄' },
  { category: '外部 API', method: 'GET', path: '/api/records/range?start=YYYY-MM-DD&end=YYYY-MM-DD', auth: 'API Key', description: '依日期區間查詢打卡紀錄' },
  { category: '外部 API', method: 'GET', path: '/api/records/employee/:id', auth: 'API Key', description: '查詢單一員工的打卡紀錄' },
  { category: '外部 API', method: 'GET', path: '/api/attendance/report?start=YYYY-MM-DD&end=YYYY-MM-DD', auth: 'API Key', description: '查詢考勤報表紀錄，包含打卡與核准請假' },
  { category: '外部 API', method: 'POST', path: '/api/punch', auth: 'API Key', description: '外部裝置送出卡號打卡' },
  { category: '外部 API', method: 'GET', path: '/api/leave-types', auth: 'API Key', description: '查詢請假假別' },
  { category: '外部 API', method: 'GET', path: '/api/leave-requests?start=YYYY-MM-DD&end=YYYY-MM-DD&status=approved', auth: 'API Key', description: '依日期區間查詢請假申請' },
  { category: '外部 API', method: 'GET', path: '/api/overtime-requests?start=YYYY-MM-DD&end=YYYY-MM-DD&status=approved', auth: 'API Key', description: '依日期區間查詢加班申請' },
  { category: '外部 API', method: 'GET', path: '/api/leave/requests?start=YYYY-MM-DD&end=YYYY-MM-DD', auth: 'API Key', description: '查詢請假申請紀錄（相容路徑）' },
  { category: '外部 API', method: 'GET', path: '/api/overtime/requests?start=YYYY-MM-DD&end=YYYY-MM-DD', auth: 'API Key', description: '查詢加班申請紀錄（相容路徑）' },
  { category: '外部 API', method: 'GET', path: '/api/salary-advance-requests?cursor=0&limit=200', auth: 'API Key：salary_advances', description: '借支申請修訂事件（含取消）；後續游標搭配 cursorEventId，上界搭配 untilEventId，不表示已發放或扣薪' },
  { category: '借支 API', method: 'GET', path: '/api/browser/employee/salary-advances', auth: '員工本人與有效裝置', description: '查看本人借支紀錄與活動設定，不開放代辦或身份模擬' },
  { category: '借支 API', method: 'POST', path: '/api/browser/employee/salary-advances/submit', auth: '員工本人與有效裝置', description: '開放期間送交管理部審核；冪等送件識別碼防止重複建立' },
  { category: '借支 API', method: 'POST', path: '/api/browser/employee/salary-advances/withdraw', auth: '員工本人與有效裝置', description: '撤回本人待管理部審核的申請，驗證修訂版本並留原因' },
  { category: '借支 API', method: 'GET', path: '/api/browser/salary-advances', auth: '借支管理權限', description: '按月份查看借支申請、總額與可用操作' },
  { category: '借支 API', method: 'POST', path: '/api/browser/salary-advances/settings', auth: '借支活動設定權限', description: '調整開放日期、金額、筆數與預計扣回月份；保留送件規則快照' },
  { category: '借支 API', method: 'POST', path: '/api/browser/salary-advances/review', auth: '借支審核權限', description: '管理部直接核准或退回，不發放款項、不扣薪' },
  { category: '借支 API', method: 'POST', path: '/api/browser/salary-advances/cancel', auth: '借支審核權限', description: '取消待審或已核准申請並建立修訂事件，不自動沖回ERP' },
  { category: '借支 API', method: 'POST', path: '/api/browser/salary-advances/paper-approved', auth: '紙本借支補登與修正權限', description: '依已核准紙本補登借支，確認後直接核准並建立操作紀錄' },
  { category: '借支 API', method: 'POST', path: '/api/browser/salary-advances/paper-approved/correct', auth: '紙本借支補登與修正權限', description: '修正同筆紙本借支，以 revision 防止覆蓋並保留 ERP 修訂事件' },
  { category: '借支 API', method: 'GET', path: '/api/browser/salary-advances/export', auth: '借支匯出權限', description: '下載借支明細與總表 Excel，工號保留前導零' },

  { category: '瀏覽器入口', method: 'GET', path: '/api/browser/health', auth: '公開', description: '查詢 Express 服務健康狀態摘要' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/login', auth: '公開', description: '瀏覽器入口登入，取得 Session Token' },
  { category: '網頁個人帳號', method: 'POST', path: '/api/browser/workspace', auth: '個人網頁密碼登入', description: '選擇或切換本人已授權的工作台，輪替登入 Token' },
  { category: '網頁個人帳號', method: 'POST', path: '/api/browser/account/password/initialize', auth: '本人卡號登入與卡號再次驗證', description: '尚未設定密碼的員工首次自行設定；不啟用管理者或開發者權限' },
  { category: '網頁個人帳號', method: 'POST', path: '/api/browser/account/password', auth: '本人登入與目前個人網頁密碼', description: '修改本人個人網頁密碼並使原登入失效' },
  { category: '網頁個人帳號', method: 'POST', path: '/api/browser/accounts/privileged-access', auth: '系統管理者或開發者與操作者再次驗證', description: '另行啟用或停用已指派的管理者／開發者工作台登入資格，並留下稽核' },
  { category: '網頁個人帳號', method: 'POST', path: '/api/browser/accounts/password/reset', auth: '密碼管理權限與操作者再次驗證', description: '設定或重設臨時網頁密碼，下次登入須修改' },
  { category: '網頁個人帳號', method: 'POST', path: '/api/browser/accounts/password/reveal', auth: '密碼查看權限與操作者再次驗證', description: '查回目前有效的個人網頁密碼並留下稽核' },
  { category: '瀏覽器入口', method: 'GET', path: '/api/browser/dashboard', auth: 'Session', description: '取得目前登入角色的儀表板資料' },
  { category: '瀏覽器入口', method: 'GET', path: '/api/browser/events', auth: 'Authorization Bearer', description: '即時同步事件流（SSE），僅接受登入授權標頭' },
  { category: '網頁個人帳號', method: 'GET', path: '/api/browser/notifications', auth: '本人登入', description: '依目前權限取得通知、未讀數和待辦' },
  { category: '網頁個人帳號', method: 'GET', path: '/api/browser/notifications/task', auth: '本人登入', description: '重新核對待辦是否仍可處理' },
  { category: '網頁個人帳號', method: 'POST', path: '/api/browser/notifications/read', auth: '本人登入', description: '開啟單則通知或標記截至指定通知的全部已讀' },
  { category: '網頁個人帳號', method: 'POST', path: '/api/browser/notifications/preferences', auth: '本人登入', description: '儲存新消息提示與提示音偏好' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/punch', auth: '員工', description: '瀏覽器版員工自行打卡' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/browser-punch-permissions', auth: '安全管理者或系統管理者', description: '設定個別員工網頁打卡權限，不影響實體卡' },
  { category: '主管設定 API', method: 'GET', path: '/api/browser/supervisors/routes', auth: '審核路徑設定權限或系統管理者', description: '讀取請假／加班共用部門主管審核路徑' },
  { category: '主管設定 API', method: 'POST', path: '/api/browser/supervisors/routes', auth: '審核路徑設定權限或系統管理者', description: '儲存請假／加班共用部門主管審核路徑' },
  { category: '主管設定 API', method: 'GET', path: '/api/browser/supervisors/reviewers', auth: '審核路徑設定權限或系統管理者', description: '讀取個別員工請假／加班審核主管' },
  { category: '主管設定 API', method: 'POST', path: '/api/browser/supervisors/reviewers/batch', auth: '審核路徑設定權限或系統管理者', description: '批量指定個別員工的單一審核主管；完整版本、原因、確認與稽核' },
  { category: '條件複核 API', method: 'GET', path: '/api/browser/supervisors/conditional-overtime/settings', auth: '條件複核設定權限或系統管理者', description: '讀取週六加班規則、指定假別與主備複核人' },
  { category: '條件複核 API', method: 'POST', path: '/api/browser/supervisors/conditional-overtime/settings', auth: '條件複核設定權限或系統管理者', description: '核對版本、原因與確認後儲存；身份模擬禁止' },
  { category: '條件複核 API', method: 'POST', path: '/api/browser/supervisors/conditional-overtime/preview', auth: '本人、授權代辦或紙本補登管理者', description: '預覽平日請假觸發及獨立複核人；送出時驗證預覽指紋' },
  { category: '條件複核 API', method: 'GET', path: '/api/browser/supervisors/conditional-overtime/inbox', auth: '本關複核人或加班查看管理者', description: '取得待額外複核案件，原主管完成後才進入本關' },
  { category: '條件複核 API', method: 'GET', path: '/api/browser/supervisors/conditional-overtime/:id/history', auth: '案件可查閱者', description: '讀取案件條件依據與不可改寫的複核歷程' },
  { category: '條件複核 API', method: 'POST', path: '/api/browser/supervisors/conditional-overtime/:id/decision', auth: '獨立複核人本人', description: '驗證本人、版本、意見與確認後完成額外複核；不得自審或重複第一關' },
  { category: '條件複核 API', method: 'POST', path: '/api/browser/supervisors/conditional-overtime/:id/reassign', auth: '條件複核設定權限或系統管理者', description: '有原因及確認的改派；保留原複核人及歷史決定' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/employee/leave/request', auth: '員工', description: '員工送出請假申請' },
  { category: '瀏覽器入口', method: 'GET', path: '/api/browser/employee/workspace-nav-order', auth: '員工', description: '讀取本人工作台功能順序；不改變功能權限' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/employee/workspace-nav-order/save', auth: '員工本人', description: '儲存個人工作台功能順序，跨裝置保留，禁止身份模擬' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/employee/workspace-nav-order/reset', auth: '員工本人', description: '還原本人預設功能順序，不影響其他員工或全域排序' },
  { category: '請假 API', method: 'POST', path: '/api/browser/employee/leave/meal-options', auth: '員工本人', description: '核對本人請假午休重疊日期的團膳資格與取消期限，唯讀不改午餐' },
  { category: '請假 API', method: 'POST', path: '/api/browser/employee/supervisor/leave/meal-options', auth: '指定代辦主管', description: '核對本次授權代辦員工請假日期的不用餐選項' },
  { category: '瀏覽器入口', method: 'GET', path: '/api/browser/employee/leave/calendar?month=YYYY-MM', auth: '員工', description: '本人請假月曆／指定主管待審，台北日期、月份重疊與明細分頁' },
  { category: '瀏覽器入口', method: 'GET', path: '/api/browser/employee/overtime/calendar?month=YYYY-MM', auth: '員工', description: '本人與本人代申請加班月曆／指定主管待審，完整月份查詢' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/employee/leave/withdraw', auth: '員工', description: '員工撤回尚未終審的請假申請' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/employee/leave/supervisor-decision', auth: '員工主管', description: '原案件指定主管審核員工請假申請' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/employee/overtime/request', auth: '員工', description: '僅本人送出加班申請，主管代申請統一使用主管代辦 API' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/employee/overtime/withdraw', auth: '員工', description: '員工撤回尚未核准的加班申請' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/employee/overtime/supervisor-decision', auth: '員工主管', description: '主管審核加班申請' },
  { category: '瀏覽器入口', method: 'POST', path: '/api/browser/logout', auth: 'Session', description: '登出目前瀏覽器 Session' },
  { category: '特休權利 API', method: 'GET', path: '/api/browser/annual-leave', auth: '額度查看或獨立特休權限', description: '依年度讀取特休制度、年資與權利帳，回傳細分操作權限' },
  { category: '特休權利 API', method: 'GET', path: '/api/browser/annual-leave/policies', auth: '額度查看或獨立特休權限', description: '讀取特休制度版本及資料 revision' },
  { category: '特休權利 API', method: 'POST', path: '/api/browser/annual-leave/policy', auth: '特休制度管理權限', description: '儲存特休制度版本；身份模擬禁止，資料與稽核同一交易' },
  { category: '特休權利 API', method: 'POST', path: '/api/browser/annual-leave/service', auth: '特休制度管理權限', description: '核對員工年資、適用制度與既有人工額度接管依據' },
  { category: '特休權利 API', method: 'POST', path: '/api/browser/annual-leave/grant-preview', auth: '額度查看或獨立特休權限', description: '依年資試算給假；預覽綁定操作者與登入，不入帳' },
  { category: '特休權利 API', method: 'POST', path: '/api/browser/annual-leave/grant-confirm', auth: '特休給假權限', description: '驗證 revision/digest/確認/冪等鍵後整批給假入帳' },
  { category: '特休權利 API', method: 'POST', path: '/api/browser/annual-leave/close-preview', auth: '額度查看或獨立特休權限', description: '預覽結算與協商遞延、待結案及未休工資待核對項目' },
  { category: '特休權利 API', method: 'POST', path: '/api/browser/annual-leave/close-confirm', auth: '特休結轉權限', description: '確認結算與有依據的遞延；不核定薪資、不標記付款' },
  { category: '特休權利 API', method: 'POST', path: '/api/browser/annual-leave/correction-preview', auth: '額度調整權限', description: '預覽可追溯的特休權利差額修正，不覆寫原流水' },
  { category: '特休權利 API', method: 'POST', path: '/api/browser/annual-leave/correction-confirm', auth: '額度調整權限', description: '確認修正及稽核同一交易；給假權限不能代替調整權限' },
  { category: '特休權利 API', method: 'GET', path: '/api/browser/annual-leave/export', auth: '額度查看或獨立特休權限', description: '依年度匯出 JSON/CSV 額度核對資料，不含年資證據與無關個資' },
  { category: '特休權利 API', method: 'GET', path: '/api/browser/employee/annual-leave', auth: '本人或明確代辦授權主管', description: '僅查看本人或一位授權員工已入帳特休快照；主管可用本人卡號或個人網頁密碼登入' },

  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/employees/save', auth: '管理者', description: '整批覆寫員工資料' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/employee/save', auth: '管理者', description: '新增或更新單一員工' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/departments/save', auth: '管理者', description: '儲存部門設定' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/card-reader-capture/latest', auth: '管理者', description: '從最新打卡失敗稽核帶回讀到的卡號' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/card-reader-test-log', auth: '管理者', description: '寫入讀卡測試診斷紀錄' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/employee/delete', auth: '管理者', description: '刪除單一員工' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/shifts/save', auth: '管理者', description: '儲存班別設定' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/manual-punch', auth: '管理者', description: '建立手動補登打卡' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/reports/query', auth: '管理者', description: '查詢考勤報表資料' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/reports/export', auth: '管理者', description: '匯出考勤報表 CSV' },
  // ★ [4] 管理端請假／加班紀錄改由專用查詢端點提供總筆數、篩選與每頁 50 筆資料。
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/leave/requests/query', auth: '管理者', description: '分頁查詢請假申請紀錄' },
  { category: '管理者 API', method: 'GET', path: '/api/browser/admin/leave/calendar?month=YYYY-MM', auth: '管理者：請假審核', description: '請假月曆摘要、員工／部門／假別篩選與唯讀分頁明細' },
  { category: '管理者 API', method: 'GET', path: '/api/browser/admin/overtime/calendar?month=YYYY-MM', auth: '管理者：加班查看', description: '加班月曆摘要、員工／部門／狀態篩選與唯讀分頁明細' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/overtime/requests/query', auth: '管理者', description: '分頁查詢加班申請紀錄' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/leave/paper-approved', auth: '管理者', description: '依紙本核准資料直接補登已核准請假' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/leave/paper-approved/correct', auth: '管理者', description: '直接修正同一筆紙本請假補登' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/leave/paper-approved/cancel', auth: '管理者', description: '作廢紙本請假補登' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/leave/final-decision', auth: '管理者', description: '管理部終審請假申請' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/leave-types/save', auth: '管理者', description: '儲存請假假別設定' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/leave-routes/save', auth: '管理者', description: '儲存請假／加班共用主管審核路徑（相容舊入口）' },
  { category: '管理者 API', method: 'GET', path: '/api/browser/admin/leave-audit', auth: '管理者', description: '依月份、部門、員工與警示類型查詢請假出勤查核' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/leave-audit/export', auth: '管理者', description: '匯出請假與實際打卡查核 CSV' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/overtime/paper-approved', auth: '管理者', description: '依紙本核准資料直接補登已核准加班' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/overtime/paper-approved/correct', auth: '管理者', description: '直接修正同一筆紙本加班補登' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/overtime/paper-approved/cancel', auth: '管理者', description: '作廢紙本加班補登' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/overtime/export', auth: '管理者', description: '匯出加班申請或加班出勤查核 CSV' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/data-settings', auth: '管理者', description: '更新主畫面標題與副標題' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/change-admin-password', auth: '管理者', description: '變更管理者密碼' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/greetings/save', auth: '管理者', description: '儲存問候語設定' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/bell-schedules/save', auth: '管理者', description: '儲存響鈴排程' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/custom-sounds/save', auth: '管理者', description: '儲存自訂聲音清單' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/custom-sounds/upload', auth: '管理者', description: '上傳自訂聲音檔' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/bell-history/clear', auth: '管理者', description: '清空響鈴歷史' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/special-effects/save', auth: '管理者', description: '儲存節日特效' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/theme-schedules/save', auth: '管理者', description: '儲存主題排程' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/custom-themes/save', auth: '管理者', description: '儲存自訂主題' },
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/custom-themes/upload-image', auth: '管理者', description: '上傳主題背景圖' },

  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/automation-tasks/save', auth: '開發人員', description: '儲存自動化任務清單' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/automation-tasks/execute', auth: '開發人員', description: '立即執行自動化任務' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/audit-logs/query', auth: '開發人員', description: '查詢操作稽核紀錄' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/audit-archive-directory/select', auth: '開發人員', description: '開啟稽核封存資料夾選擇器' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/audit-archive-settings/save', auth: '開發人員', description: '儲存稽核封存設定' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/audit-archive/run', auth: '開發人員', description: '立即執行稽核封存' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/attendance-export-settings/save', auth: '開發人員', description: '儲存考勤報表匯出欄位設定' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/external-api-settings/save', auth: '開發人員', description: '儲存外部 API 總開關狀態' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/external-api-keys/save', auth: '開發人員', description: '新增或更新外部 API Key 與可用 API 範圍' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/external-api-keys/delete', auth: '開發人員', description: '刪除外部 API Key' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/automation-log/clear', auth: '開發人員', description: '清空自動化日誌' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/impersonation/settings', auth: '開發人員', description: '啟用或停用開發人員身份切換' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/impersonation/start', auth: '開發人員', description: '切換到管理者或指定員工測試身份' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/impersonation/stop', auth: '開發人員', description: '返回原本的開發人員身份' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/change-system-password', auth: '開發人員', description: '變更系統密碼' },

  { category: '靜態入口', method: 'GET', path: '/', auth: '公開', description: '瀏覽器版入口導向 /browser/' },
  { category: '靜態入口', method: 'GET', path: '/browser/', auth: '公開', description: '瀏覽器版前端首頁' },
  { category: '靜態入口', method: 'GET', path: '/user-media/sounds/:file', auth: '公開', description: '自訂聲音檔靜態路徑' },
  { category: '靜態入口', method: 'GET', path: '/user-media/themes/:file', auth: '公開', description: '主題圖片靜態路徑' }
];

API_ROUTE_CATALOG.push(
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/workspace-nav-order/save', auth: '開發人員', description: '儲存主功能頁籤全域排序' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/workspace-nav-order/reset', auth: '開發人員', description: '還原主功能頁籤預設排序' }
);

API_ROUTE_CATALOG.push(
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/automation-export-directory/select', auth: '開發人員', description: '開啟自動化匯出資料夾選擇器' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/automation-export-directory/save', auth: '開發人員', description: '儲存自動化匯出的預設資料夾' }
);

API_ROUTE_CATALOG.push(
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/database-backup-directory/select', auth: '開發人員', description: '開啟完整資料庫備份資料夾選擇器' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/database-backup-settings/save', auth: '開發人員', description: '儲存兩個完整資料庫備份位置與保留份數' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/database-backup/run', auth: '開發人員', description: '在本次選定位置建立完整資料庫備份，可取得 ZIP 下載憑證' },
  { category: '開發人員 API', method: 'GET', path: '/api/browser/developer/database-backup/download/:token', auth: '原開發人員登入工作階段', description: '下載 15 分鐘內建立的完整資料庫 ZIP' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/database-restore-file/select', auth: '開發人員', description: '選擇完整資料庫備份檔' },
  { category: '開發人員 API', method: 'POST', path: '/api/browser/developer/database-restore/run', auth: '開發人員', description: '以備份檔還原資料庫' }
);

API_ROUTE_CATALOG.push(
  { category: '管理者 API', method: 'POST', path: '/api/browser/admin/account-access/save', auth: '系統管理者或開發人員', description: '儲存帳號可登入角色與管理者功能權限' }
);
API_ROUTE_CATALOG.push(
  { category: '系統管理者 API', method: 'POST', path: '/api/browser/system-admin/credentials/save', auth: '系統管理者', description: '更新網頁端系統管理者帳號與密碼' }
);

API_ROUTE_CATALOG.push(
  { category: '午餐團膳 API', method: 'GET', path: '/api/browser/employee/meals', auth: '員工本人', description: '自己的午餐月曆與請假提醒' },
  { category: '午餐團膳 API', method: 'POST', path: '/api/browser/employee/meals/choice', auth: '員工本人', description: '截止前登記午餐例外' },
  { category: '午餐團膳 API', method: 'GET', path: '/api/browser/admin/meals', auth: '團膳查看', description: '團膳名單、月曆與交單差額' },
  { category: '午餐團膳 API', method: 'GET', path: '/api/browser/admin/meals/export', auth: '團膳查看', description: '匯出午餐預訂月報 CSV' },
  ...[['choice', '團膳代登', '代登或修正午餐'], ['membership', '團膳代登', '參加資格'], ['schedule', '團膳設定', '供餐制度'], ['day', '團膳設定', '每日供餐與截止時間'], ['close', '團膳結單', '保存供應商交單快照']]
    .map(([action, auth, description]) => ({ category: '午餐團膳 API', method: 'POST', path: `/api/browser/admin/meals/${action}`, auth: `${auth}與團膳查看`, description }))
);

API_ROUTE_CATALOG.push(
  ...['GET', 'POST'].map((method) => ({ category: '主管代辦 API', method, path: '/api/browser/supervisors/assignments',
    auth: '系統管理者或主管指定管理權限', description: method === 'GET' ? '查看明確指定代辦主管' : '儲存多選代辦主管與稽核' })),
  { category: '主管代辦 API', method: 'GET', path: '/api/browser/employee/supervisor', auth: '本人卡號或網頁密碼與明確主管指定', description: '指定員工的請假／加班日曆及午餐資料' },
  ...[['leave', '依員工審核規則代請假，保留管理部終審'], ['overtime', '依員工審核規則代申請加班'], ['leave/withdraw', '代撤回尚未終審請假'], ['meals/choice', '截止前代登午餐例外']].map(([route, description]) => ({
    category: '主管代辦 API', method: 'POST', path: `/api/browser/employee/supervisor/${route}`, auth: '本人卡號或網頁密碼與明確主管指定', description }))
);

function ensureDirectory(directoryPath) {
  if (!fs.existsSync(directoryPath)) {
    fs.mkdirSync(directoryPath, { recursive: true });
  }
  return directoryPath;
}

function getUserDataPath() {
  return app.getPath('userData');
}

function getCustomSoundsDirectory() {
  return ensureDirectory(path.join(getUserDataPath(), 'CustomSounds'));
}

function getThemeImagesDirectory() {
  return ensureDirectory(path.join(getUserDataPath(), 'ThemeImages'));
}

function toFileSystemPath(filePath) {
  if (!filePath) return '';
  if (!filePath.startsWith('file://')) return filePath;

  let decoded = decodeURIComponent(filePath.replace('file://', ''));
  if (/^\/[A-Za-z]:/.test(decoded)) decoded = decoded.slice(1);
  return decoded.replace(/\//g, path.sep);
}

function toFileUri(filePath) {
  const normalized = path.resolve(filePath).replace(/\\/g, '/');
  return `file://${normalized}`;
}

function getBrowserMediaUrl(filePath) {
  const resolvedPath = toFileSystemPath(filePath);
  if (!resolvedPath) return '';

  const absolutePath = path.resolve(resolvedPath);
  const soundsDir = path.resolve(getCustomSoundsDirectory());
  const themesDir = path.resolve(getThemeImagesDirectory());

  if (absolutePath.startsWith(soundsDir)) {
    return `/user-media/sounds/${encodeURIComponent(path.basename(absolutePath))}`;
  }
  if (absolutePath.startsWith(themesDir)) {
    return `/user-media/themes/${encodeURIComponent(path.basename(absolutePath))}`;
  }
  return '';
}

function normalizeBoolean(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function formatLocalDate(date, format = 'YYYY-MM-DD') {
  const pad = (value) => String(value).padStart(2, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  if (format === 'YYYY-MM') return `${year}-${month}`;
  return `${year}-${month}-${day}`;
}

function formatLocalTime(date) {
  return date.toLocaleTimeString('zh-TW', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function getSettingValue(key, fallbackValue) {
  const value = dbModule.getSetting(key);
  return value === null || value === undefined || value === '' ? fallbackValue : value;
}

function getSystemAdminCredentials() {
  const username = String(getSettingValue('systemAdminUsername', DEFAULT_SYSTEM_ADMIN_USERNAME) || '').trim()
    || DEFAULT_SYSTEM_ADMIN_USERNAME;
  const password = String(getSettingValue('systemAdminPassword', DEFAULT_SYSTEM_ADMIN_PASSWORD) || '').trim()
    || DEFAULT_SYSTEM_ADMIN_PASSWORD;
  return { username, password };
}

function isSystemAdminSession(session = {}) {
  return (session.realRole || session.role) === SYSTEM_ADMIN_ROLE;
}

function buildSystemAdminProfile() {
  return {
    id: getSystemAdminCredentials().username,
    name: '系統管理者',
    department: '網頁端',
    job_title: '帳號權限管理'
  };
}

function normalizeStringList(values = []) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value || '').trim())
    .filter(Boolean))];
}

function normalizeAllowedRoles(values = []) {
  const roleSet = new Set(normalizeStringList(values).filter((role) => ACCOUNT_ASSIGNABLE_ROLES.includes(role)));
  roleSet.add('employee');
  return ACCOUNT_ASSIGNABLE_ROLES.filter((role) => roleSet.has(role));
}

function normalizeAdminPermissionCodes(values = []) {
  const permissionSet = new Set(normalizeStringList(values).filter((code) => ADMIN_PERMISSION_CODES.has(code)));
  return ADMIN_PERMISSION_DEFINITIONS
    .map((permission) => permission.code)
    .filter((code) => permissionSet.has(code));
}

function getAdminPermissionPreset(presetId) {
  return ADMIN_PERMISSION_PRESETS.find((preset) => preset.id === presetId) || ADMIN_PERMISSION_PRESETS[0];
}

function buildPermissionCatalog() {
  return {
    roles: [
      { id: 'employee', label: '員工' },
      { id: 'admin', label: '管理者' },
      { id: 'developer', label: '開發人員' }
    ],
    adminSections: ADMIN_SECTION_RULES,
    adminPermissions: ADMIN_PERMISSION_DEFINITIONS,
    adminPresets: ADMIN_PERMISSION_PRESETS
  };
}

function getWorkspaceNavDefaultOrder(role) {
  return (WORKSPACE_NAV_ROLE_DEFINITIONS[role]?.sections || []).map((section) => section.id);
}

const EMPLOYEE_WORKSPACE_NAV_DEFAULT_ORDER = [
  'leave', 'overtime', 'meals', 'salaryAdvances', 'records',
  'supervisor-review', 'supervisor', 'private', 'security'
];
const EMPLOYEE_WORKSPACE_NAV_LEGACY_IDS = {
  'leave-request': 'leave', 'leave-history': 'leave',
  'overtime-request': 'overtime', 'overtime-history': 'overtime'
};

function normalizeEmployeeWorkspaceNavOrder(order = []) {
  // Merge each old application/history pair at its first saved position. Reading
  // preferences does not rewrite the historic record or alter other workspaces.
  const submitted = [...new Set(normalizeStringList(order)
    .map((id) => EMPLOYEE_WORKSPACE_NAV_LEGACY_IDS[id] || id)
    .filter((id) => EMPLOYEE_WORKSPACE_NAV_DEFAULT_ORDER.includes(id)))];
  return [...submitted, ...EMPLOYEE_WORKSPACE_NAV_DEFAULT_ORDER.filter((id) => !submitted.includes(id))];
}

function buildEmployeeWorkspaceNavState(employeeId, session = {}) {
  const record = dbModule.getWorkspaceNavOrderRecord('employee', 'main', 'personal', employeeId);
  return {
    order: normalizeEmployeeWorkspaceNavOrder(record?.order || []),
    defaultOrder: [...EMPLOYEE_WORKSPACE_NAV_DEFAULT_ORDER],
    source: record ? 'custom' : 'default',
    updatedAt: record?.updated_at || 0,
    canEdit: session?.role === 'employee' && session?.employeeId === employeeId && !session?.impersonation?.active
  };
}

function validateEmployeeWorkspaceNavOwner(request) {
  const session = request.browserSession;
  if (!session?.employeeId || session.impersonation?.active) {
    throw createHttpError('請使用本人的員工工作台調整個人功能順序。', 403);
  }
  return session.employeeId;
}

function validateEmployeeWorkspaceNavOrder(order) {
  const accepted = [...EMPLOYEE_WORKSPACE_NAV_DEFAULT_ORDER, ...Object.keys(EMPLOYEE_WORKSPACE_NAV_LEGACY_IDS)];
  if (!Array.isArray(order) || order.length > accepted.length
      || order.some((id) => typeof id !== 'string' || !accepted.includes(id))
      || new Set(order).size !== order.length) {
    throw createHttpError('個人功能順序格式不正確，請重新整理後再試。', 400);
  }
  return normalizeEmployeeWorkspaceNavOrder(order);
}

function normalizeWorkspaceNavOrder(role, order = []) {
  const defaultOrder = getWorkspaceNavDefaultOrder(role);
  const allowedIds = new Set(defaultOrder);
  const submittedOrder = normalizeStringList(order).filter((sectionId) => allowedIds.has(sectionId));
  const submittedSet = new Set(submittedOrder);
  return [
    ...submittedOrder,
    ...defaultOrder.filter((sectionId) => !submittedSet.has(sectionId))
  ];
}

function buildWorkspaceNavOrderState(session = {}, options = {}) {
  const includeDefinitions = Boolean(options.includeDefinitions);
  const canManage = session?.role === 'developer';
  const orders = Object.fromEntries(
    Object.keys(WORKSPACE_NAV_ROLE_DEFINITIONS).map((role) => {
      const record = dbModule.getWorkspaceNavOrderRecord(role, 'main', 'global', '');
      const defaultOrder = getWorkspaceNavDefaultOrder(role);
      const order = record ? normalizeWorkspaceNavOrder(role, record.order) : defaultOrder;
      return [role, {
        role,
        navType: 'main',
        scope: 'global',
        order,
        defaultOrder,
        source: record ? 'custom' : 'default',
        updatedAt: record?.updated_at || 0,
        updatedBy: record?.updated_by || ''
      }];
    })
  );

  return {
    canManage,
    orders,
    roles: includeDefinitions && canManage
      ? Object.values(WORKSPACE_NAV_ROLE_DEFINITIONS)
      : []
  };
}

function validateWorkspaceNavOrderInput(body = {}, request) {
  const role = String(body.role || '').trim();
  if (!WORKSPACE_NAV_ROLE_DEFINITIONS[role]) {
    throw createHttpError('主功能頁籤排序角色不正確。', 400);
  }

  return {
    role,
    nav_type: 'main',
    scope: 'global',
    employee_id: '',
    order: normalizeWorkspaceNavOrder(role, body.order || []),
    updated_at: Date.now(),
    updated_by: request?.browserSession?.realEmployeeId || request?.browserSession?.employeeId || ''
  };
}

function normalizeAccountAccessInput(record = {}, options = {}) {
  const presetId = ADMIN_PERMISSION_PRESET_IDS.has(String(record.admin_preset || record.adminPreset || '').trim())
    ? String(record.admin_preset || record.adminPreset || '').trim()
    : 'none';
  const preset = getAdminPermissionPreset(presetId);
  const allowedRoles = normalizeAllowedRoles(record.allowed_roles || record.allowedRoles || ['employee']);
  const adminPermissions = presetId === 'custom'
    ? normalizeAdminPermissionCodes(record.admin_permissions || record.adminPermissions || [])
    : normalizeAdminPermissionCodes(preset.permissions);

  return {
    employee_id: String(record.employee_id || record.employeeId || '').trim(),
    allowed_roles: allowedRoles,
    admin_preset: presetId,
    admin_permissions: allowedRoles.includes('admin') ? adminPermissions : [],
    updated_at: Number(record.updated_at || record.updatedAt) || Date.now(),
    updated_by: String(record.updated_by || record.updatedBy || options.updatedBy || '').trim()
  };
}

function hasExplicitAccountAccessRules() {
  return dbModule.countAccountAccessRecords() > 0;
}

function getEmployeeDefaultAccountAccess(employeeId) {
  return {
    employee_id: String(employeeId || '').trim(),
    allowed_roles: ['employee'],
    admin_preset: 'none',
    admin_permissions: [],
    updated_at: 0,
    updated_by: '',
    source: 'default'
  };
}

function getAccountAccessForEmployee(employeeId) {
  const normalizedEmployeeId = String(employeeId || '').trim();
  const explicitRecord = dbModule.getAccountAccessRecord(normalizedEmployeeId);
  if (explicitRecord) {
    return {
      ...normalizeAccountAccessInput(explicitRecord),
      source: 'explicit'
    };
  }
  return getEmployeeDefaultAccountAccess(normalizedEmployeeId);
}

function canEmployeeLoginAsRole(employeeId, role) {
  if (role === 'employee') return true;
  return getAccountAccessForEmployee(employeeId).allowed_roles.includes(role);
}

function getAdminPermissionsForSession(session = {}) {
  if (isSystemAdminSession(session)) {
    return FULL_ADMIN_PERMISSION_CODES;
  }
  if (session?.impersonation?.active && (session.realRole || session.role) === 'developer') {
    return FULL_ADMIN_PERMISSION_CODES;
  }
  if ((session.realRole || session.role) === 'developer' && session.role !== 'admin') {
    return FULL_ADMIN_PERMISSION_CODES;
  }
  if (!session?.employeeId) return [];
  return getAccountAccessForEmployee(session.employeeId).admin_permissions;
}

function hasAdminPermission(session, permissionCode) {
  return getAdminPermissionsForSession(session).includes(permissionCode);
}

function hasAnyAdminPermission(session, permissionCodes = []) {
  const permissionSet = new Set(getAdminPermissionsForSession(session));
  return permissionCodes.some((code) => permissionSet.has(code));
}

function getAdminSectionAccess(session = {}) {
  return ADMIN_SECTION_RULES.filter((section) => hasAnyAdminPermission(session, section.permissions));
}

function buildAccountAccessState(employees = dbModule.loadEmployees()) {
  const initialized = hasExplicitAccountAccessRules();
  return {
    initialized,
    canManage: true,
    catalog: buildPermissionCatalog(),
    accounts: employees.map((employee) => {
      const access = getAccountAccessForEmployee(employee.id);
      return {
        employee: sanitizeEmployeeForProfile(employee),
        access
      };
    })
  };
}

function validateAccountAccessSave(records, request) {
  const employees = dbModule.loadEmployees();
  const employeeIds = new Set(employees.map((employee) => employee.id));
  const normalizedRecords = (Array.isArray(records) ? records : [])
    .map((record) => normalizeAccountAccessInput(record, {
      updatedBy: request.browserSession?.realEmployeeId || request.browserSession?.employeeId || ''
    }))
    .filter((record) => record.employee_id && employeeIds.has(record.employee_id));
  const explicitIds = new Set(normalizedRecords.map((record) => record.employee_id));

  const completeRecords = employees.map((employee) => {
    const explicit = normalizedRecords.find((record) => record.employee_id === employee.id);
    if (explicit) return explicit;
    const existing = getAccountAccessForEmployee(employee.id);
    return normalizeAccountAccessInput({
      ...existing,
      employee_id: employee.id,
      updated_by: request.browserSession?.realEmployeeId || request.browserSession?.employeeId || ''
    });
  });

  const session = request.browserSession || {};
  const actorId = session.realEmployeeId || session.employeeId || '';

  return completeRecords.map((record) => ({
    ...record,
    updated_at: Date.now(),
    updated_by: actorId
  })).filter((record) => explicitIds.has(record.employee_id) || record.source !== 'default');
}

function getAttendanceExportCustomFields() {
  return normalizeAttendanceExportCustomFields(
    getSettingValue('attendanceExportCustomFields', null)
  );
}

function hashExternalApiKey(apiKey) {
  return crypto.createHash('sha256').update(String(apiKey || '').trim()).digest('hex');
}

function getExternalApiKeySuffix(apiKey) {
  const text = String(apiKey || '').trim();
  return text ? text.slice(-4) : '';
}

function normalizeExternalApiPermissions(values = []) {
  const rawValues = Array.isArray(values)
    ? values
    : String(values || '').split(',');
  return [...new Set(rawValues
    .map((value) => String(value || '').trim())
    .filter((value) => EXTERNAL_API_PERMISSION_CODES.has(value)))];
}

function formatExternalApiKeyForDashboard(key = {}) {
  return {
    id: key.id,
    name: key.name,
    keySuffix: key.keySuffix || key.key_suffix || '',
    permissions: normalizeExternalApiPermissions(key.permissions),
    enabled: key.enabled === true,
    notes: key.notes || '',
    createdAt: key.createdAt || key.created_at || 0,
    createdText: formatDateTimeText(key.createdAt || key.created_at),
    updatedAt: key.updatedAt || key.updated_at || 0,
    updatedText: formatDateTimeText(key.updatedAt || key.updated_at),
    lastUsedAt: key.lastUsedAt || key.last_used_at || 0,
    lastUsedText: key.lastUsedAt || key.last_used_at ? formatDateTimeText(key.lastUsedAt || key.last_used_at) : '尚未使用',
    lastUsedIp: key.lastUsedIp || key.last_used_ip || ''
  };
}

function reviewLegacyExternalApiWritePermissions() {
  if (normalizeBoolean(getSettingValue(LEGACY_EMPLOYEE_WRITE_REVIEW_SETTING, false))) return;

  const correctedKeyIds = [];
  const manuallyChangedKeyIds = [];
  dbModule.loadExternalApiKeys().forEach((key) => {
    const keyId = String(key.id || '').trim();
    const notes = String(key.notes || '').trim();
    const permissions = normalizeExternalApiPermissions(key.permissions);
    if (
      !keyId.startsWith(LEGACY_EXTERNAL_API_KEY_ID_PREFIX)
      || notes !== LEGACY_EXTERNAL_API_KEY_NOTES
      || !permissions.includes('employees.write')
    ) {
      return;
    }

    const createdAt = Number(key.createdAt || key.created_at) || 0;
    const updatedAt = Number(key.updatedAt || key.updated_at) || 0;
    if (createdAt && updatedAt && createdAt !== updatedAt) {
      // 曾由使用者編輯過的舊 Key 不自動撤權，保留給開發者人工確認。
      manuallyChangedKeyIds.push(keyId);
      return;
    }

    const now = Date.now();
    dbModule.saveExternalApiKey({
      id: keyId,
      name: key.name,
      keyHash: key.keyHash || key.key_hash,
      keySuffix: key.keySuffix || key.key_suffix,
      permissions: permissions.filter((permission) => permission !== 'employees.write'),
      enabled: key.enabled,
      notes,
      createdAt,
      updatedAt: now,
      lastUsedAt: key.lastUsedAt || key.last_used_at,
      lastUsedIp: key.lastUsedIp || key.last_used_ip
    });
    correctedKeyIds.push(keyId);
  });

  dbModule.setSetting(LEGACY_EMPLOYEE_WRITE_REVIEW_SETTING, true);
  if (correctedKeyIds.length || manuallyChangedKeyIds.length) {
    writeAuditLog({
      actor_id: null,
      actor_name: 'system',
      role: 'system',
      channel: 'system',
      action: 'permission_migration',
      target_type: 'external_api_key',
      target_id: 'legacy_employee_write_review_v1151',
      summary: `舊版 API Key 寫入權限檢查：自動移除 ${correctedKeyIds.length} 組、保留人工確認 ${manuallyChangedKeyIds.length} 組。`,
      after_data: {
        correctedKeyIds,
        manuallyChangedKeyIds
      }
    });
  }
}

function ensureLegacyExternalApiKeyMigrated() {
  const legacyApiKey = String(getSettingValue('externalApiKey', '') || '').trim();
  if (legacyApiKey) {
    const keyHash = hashExternalApiKey(legacyApiKey);
    const existing = dbModule.getExternalApiKeyByHash(keyHash);
    if (!existing) {
      const now = Date.now();
      dbModule.saveExternalApiKey({
        id: `${LEGACY_EXTERNAL_API_KEY_ID_PREFIX}${now}`,
        name: '舊版外部 API Key',
        keyHash,
        keySuffix: getExternalApiKeySuffix(legacyApiKey),
        permissions: LEGACY_EXTERNAL_API_PERMISSIONS,
        enabled: true,
        notes: LEGACY_EXTERNAL_API_KEY_NOTES,
        createdAt: now,
        updatedAt: now
      });
    }
    dbModule.setSetting('externalApiKey', '');
  }
  reviewLegacyExternalApiWritePermissions();
}

function getExternalApiAccessSettings() {
  ensureLegacyExternalApiKeyMigrated();
  const keys = dbModule.loadExternalApiKeys().map(formatExternalApiKeyForDashboard);
  const enabledKeys = keys.filter((key) => key.enabled);
  return {
    enabled: normalizeBoolean(getSettingValue('externalApiEnabled', false)),
    keys,
    keyCount: keys.length,
    enabledKeyCount: enabledKeys.length,
    keyConfigured: enabledKeys.length > 0,
    permissions: EXTERNAL_API_PERMISSION_DEFINITIONS
  };
}

function isDeveloperImpersonationEnabled() {
  return normalizeBoolean(getSettingValue('developerImpersonationEnabled', false));
}

function getAttendanceExportSettings() {
  const customFields = getAttendanceExportCustomFields();
  return {
    defaultTemplateId: DEFAULT_ATTENDANCE_EXPORT_TEMPLATE_ID,
    customFields,
    fieldCatalog: ATTENDANCE_EXPORT_FIELD_DEFINITIONS,
    templates: getAttendanceExportTemplateDefinitions(customFields)
  };
}

function normalizeExportDirectoryPath(directoryPath) {
  const trimmed = String(directoryPath || '').trim();
  if (!trimmed) return '';
  if (!path.isAbsolute(trimmed)) {
    throw new Error('匯出資料夾必須是完整路徑。');
  }
  const resolvedPath = path.resolve(trimmed);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`匯出資料夾不存在：${resolvedPath}`);
  }
  if (!fs.statSync(resolvedPath).isDirectory()) {
    throw new Error(`匯出位置不是資料夾：${resolvedPath}`);
  }
  return resolvedPath;
}

function getAutomationExportDirectorySettings() {
  const defaultDirectory = normalizeExportDirectoryPath(getSettingValue('automationExportDirectory', ''));
  const fallbackDirectory = app.getPath('desktop');
  return {
    defaultDirectory,
    fallbackDirectory,
    effectiveDirectory: defaultDirectory || fallbackDirectory,
    usingFallback: !defaultDirectory
  };
}

function normalizeRetentionDays(value, fallbackValue = DEFAULT_AUDIT_LOG_RETENTION_DAYS) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return fallbackValue;
  return Math.max(30, Math.min(Math.floor(numericValue), 3650));
}

function normalizeArchiveDirectoryPath(directoryPath) {
  const trimmed = String(directoryPath || '').trim();
  if (!trimmed) return '';
  if (!path.isAbsolute(trimmed)) {
    throw new Error('封存資料夾必須是絕對路徑。');
  }
  const resolvedPath = path.resolve(trimmed);
  if (fs.existsSync(resolvedPath) && !fs.statSync(resolvedPath).isDirectory()) {
    throw new Error(`封存路徑不是資料夾：${resolvedPath}`);
  }
  return resolvedPath;
}

function getAuditArchiveDefaultDirectory() {
  return path.join(getUserDataPath(), 'AuditArchives');
}

function getAuditArchiveSettings() {
  const retentionDays = normalizeRetentionDays(getSettingValue('auditLogRetentionDays', DEFAULT_AUDIT_LOG_RETENTION_DAYS));
  const defaultDirectory = normalizeArchiveDirectoryPath(getSettingValue('auditArchiveDirectory', ''));
  const fallbackDirectory = getAuditArchiveDefaultDirectory();
  return {
    retentionDays,
    defaultDirectory,
    fallbackDirectory,
    effectiveDirectory: defaultDirectory || fallbackDirectory,
    usingFallback: !defaultDirectory
  };
}

function mapAuditArchiveRecord(archive) {
  return {
    ...archive,
    createdAtText: archive.created_at
      ? new Date(archive.created_at).toLocaleString('zh-TW', { hour12: false })
      : '-',
    startText: archive.start_timestamp
      ? new Date(archive.start_timestamp).toLocaleString('zh-TW', { hour12: false })
      : '-',
    endText: archive.end_timestamp
      ? new Date(archive.end_timestamp).toLocaleString('zh-TW', { hour12: false })
      : '-',
    fileName: path.basename(archive.file_path || '')
  };
}

function getAutomationExportDirectoryInfo(task = {}) {
  const taskDirectory = normalizeExportDirectoryPath(task.export_directory);
  if (taskDirectory) {
    return { directoryPath: taskDirectory, sourceLabel: '任務自訂資料夾' };
  }

  const settings = getAutomationExportDirectorySettings();
  if (settings.defaultDirectory) {
    return { directoryPath: settings.defaultDirectory, sourceLabel: '預設匯出資料夾' };
  }

  return { directoryPath: settings.fallbackDirectory, sourceLabel: '桌面資料夾' };
}

function normalizeDatabaseBackupDirectoryPath(directoryPath) {
  const trimmed = String(directoryPath || '').trim();
  if (!trimmed) return '';
  return databaseBackup.validateDirectoryPath(
    trimmed,
    databaseBackup.getDefaultDatabaseBackupDirectory(getUserDataPath())
  );
}

function mapDatabaseBackupFile(file) {
  const manifestPath = file.filePath.replace(/\.db$/i, '.manifest.json');
  let manifest = null;
  if (fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      manifest = null;
    }
  }
  return {
    ...file,
    manifestPath,
    manifest,
    createdText: new Date(file.modifiedTime || file.createdTime || Date.now()).toLocaleString('zh-TW', { hour12: false }),
    sizeMb: Math.round((fs.statSync(file.filePath).size / 1024 / 1024) * 100) / 100
  };
}

function getDatabaseBackupSettings() {
  const fallbackDirectory = databaseBackup.getDefaultDatabaseBackupDirectory(getUserDataPath());
  const defaultDirectory = normalizeDatabaseBackupDirectoryPath(getSettingValue('databaseBackupDirectory', ''));
  const locations = databaseBackup.resolveDatabaseBackupLocations({
    primaryDirectory: defaultDirectory,
    secondaryDirectory: dbModule.getSetting('databaseBackupSecondaryDirectory'),
    userDataPath: getUserDataPath()
  });
  const retentionCount = databaseBackup.normalizeRetentionCount(
    getSettingValue('databaseBackupRetentionCount', databaseBackup.DEFAULT_DATABASE_BACKUP_RETENTION_COUNT),
    databaseBackup.DEFAULT_DATABASE_BACKUP_RETENTION_COUNT
  );
  const effectiveDirectory = locations.primaryDirectory;
  let recentBackups = [], recentEmergencyBackups = [], recentBackupsError = '';
  try {
    recentBackups = databaseBackup.listBackupFiles(effectiveDirectory, 'standard').slice(0, 20).map(mapDatabaseBackupFile);
    recentEmergencyBackups = databaseBackup.listBackupFiles(effectiveDirectory, 'emergency').slice(0, 10).map(mapDatabaseBackupFile);
  } catch {
    recentBackupsError = '目前無法讀取打卡鐘備份位置的檔案清單，請確認該位置的連線與權限。';
  }
  return {
    retentionCount,
    defaultDirectory,
    secondaryDirectory: locations.secondaryDirectory,
    fallbackDirectory,
    effectiveDirectory,
    usingFallback: !defaultDirectory,
    recentBackups,
    recentEmergencyBackups,
    recentBackupsError
  };
}

async function createDatabaseBackup({ reason = 'manual', actor = 'developer', directoryPath = '', retentionCount = null, metadata = {}, downloadDirectory } = {}) {
  const settings = getDatabaseBackupSettings();
  return databaseBackup.createFullDatabaseBackup({
    dbModule,
    directoryPath: directoryPath || settings.effectiveDirectory,
    fallbackDirectory: settings.fallbackDirectory,
    retentionCount: retentionCount || settings.retentionCount,
    reason,
    actor,
    metadata,
    downloadDirectory
  });
}

async function openDirectoryPicker(defaultPath = '') {
  const normalizedDefaultPath = String(defaultPath || '').trim();
  const options = {
    title: '選擇資料夾',
    properties: ['openDirectory', 'createDirectory']
  };
  if (normalizedDefaultPath && fs.existsSync(normalizedDefaultPath)) {
    options.defaultPath = normalizedDefaultPath;
  }

  const dialogInvoker = mainWindowRef && !mainWindowRef.isDestroyed?.()
    ? dialog.showOpenDialog.bind(dialog, mainWindowRef)
    : dialog.showOpenDialog.bind(dialog);
  const result = await dialogInvoker(options);
  if (result.canceled || !result.filePaths?.length) {
    return { success: false, canceled: true, message: '使用者取消選擇' };
  }
  return { success: true, path: path.resolve(result.filePaths[0]) };
}

async function openDatabaseBackupFilePicker(defaultPath = '') {
  const normalizedDefaultPath = String(defaultPath || '').trim();
  const options = {
    title: '選擇要還原的資料庫備份檔',
    properties: ['openFile'],
    filters: [
      { name: 'SQLite database backup', extensions: ['db', 'sqlite', 'sqlite3'] },
      { name: 'All files', extensions: ['*'] }
    ]
  };
  if (normalizedDefaultPath && fs.existsSync(normalizedDefaultPath)) {
    options.defaultPath = fs.statSync(normalizedDefaultPath).isDirectory()
      ? normalizedDefaultPath
      : path.dirname(normalizedDefaultPath);
  }

  const dialogInvoker = mainWindowRef && !mainWindowRef.isDestroyed?.()
    ? dialog.showOpenDialog.bind(dialog, mainWindowRef)
    : dialog.showOpenDialog.bind(dialog);
  const result = await dialogInvoker(options);
  if (result.canceled || !result.filePaths?.length) {
    return { success: false, canceled: true, message: '已取消選擇資料庫備份檔。' };
  }
  return { success: true, path: path.resolve(result.filePaths[0]) };
}

function normalizePositiveInteger(value, fallbackValue, { min = 1, max = 10000 } = {}) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return fallbackValue;
  return Math.min(max, Math.max(min, Math.round(numericValue)));
}

function normalizeBrowserSecuritySettings(settings = {}) {
  const maximum = ['number', 'string'].includes(typeof settings.maxDevicesPerEmployee) ? Number(settings.maxDevicesPerEmployee) : NaN;
  return {
    deviceBindingEnabled: normalizeBoolean(settings.deviceBindingEnabled ?? DEFAULT_BROWSER_SECURITY_SETTINGS.deviceBindingEnabled),
    maxDevicesPerEmployee: Number.isInteger(maximum) && maximum >= 1 && maximum <= 4 ? maximum : 4,
    gpsRequiredOnPunch: normalizeBoolean(settings.gpsRequiredOnPunch ?? DEFAULT_BROWSER_SECURITY_SETTINGS.gpsRequiredOnPunch),
    maxGpsAccuracyMeters: normalizePositiveInteger(
      settings.maxGpsAccuracyMeters ?? DEFAULT_BROWSER_SECURITY_SETTINGS.maxGpsAccuracyMeters,
      DEFAULT_BROWSER_SECURITY_SETTINGS.maxGpsAccuracyMeters,
      { min: 30, max: 5000 }
    )
  };
}

function getBrowserSecuritySettings() {
  return normalizeBrowserSecuritySettings(
    getSettingValue('browserSecuritySettings', DEFAULT_BROWSER_SECURITY_SETTINGS)
  );
}

function hashDeviceToken(token) {
  return crypto.createHash('sha256').update(String(token || '').trim()).digest('hex');
}

function buildDefaultDeviceName(deviceInfo = {}) {
  const platform = String(deviceInfo.platform || '').trim();
  const browserName = String(deviceInfo.browserName || '').trim();
  const parts = [platform, browserName].filter(Boolean);
  return parts.join(' / ') || 'Browser Device';
}

function normalizeClientDeviceInfo(deviceInfo = {}) {
  const deviceId = String(deviceInfo.deviceId || '').trim().slice(0, 160);
  const deviceToken = String(deviceInfo.deviceToken || '').trim().slice(0, 256);
  const platform = String(deviceInfo.platform || '').trim().slice(0, 80);
  const browserName = String(deviceInfo.browserName || '').trim().slice(0, 80);
  const deviceName = String(deviceInfo.deviceName || '').trim().slice(0, 120) || buildDefaultDeviceName({ platform, browserName });
  return {
    deviceId,
    deviceToken,
    deviceTokenCandidates: tokenCandidates(deviceInfo),
    platform,
    browserName,
    deviceName,
    identitySource: ['local_storage', 'cookie', 'generated'].includes(deviceInfo.identitySource) ? deviceInfo.identitySource : 'unknown',
    tokenSource: ['local_storage', 'cookie', 'legacy', 'none'].includes(deviceInfo.tokenSource) ? deviceInfo.tokenSource : 'unknown',
    localStorageStatus: ['available', 'unavailable'].includes(deviceInfo.localStorageStatus) ? deviceInfo.localStorageStatus : 'unknown',
    cookieStorageStatus: ['available', 'unavailable'].includes(deviceInfo.cookieStorageStatus) ? deviceInfo.cookieStorageStatus : 'unknown'
  };
}

function formatDeviceDisplayName(device = {}) {
  return String(device.device_name || '').trim() || buildDefaultDeviceName(device);
}

function normalizeBrowserLocation(location = {}) {
  if (!location || typeof location !== 'object') return null;
  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  const accuracy = Number(location.accuracy);
  const capturedAt = Number(location.capturedAt) || Date.now();
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  if (!Number.isFinite(accuracy) || accuracy <= 0) return null;
  return {
    latitude,
    longitude,
    accuracy,
    capturedAt
  };
}

function formatLocationSummary(location = {}) {
  if (!Number.isFinite(Number(location.latitude)) || !Number.isFinite(Number(location.longitude))) {
    return '未提供定位';
  }
  const accuracy = Number(location.accuracy);
  const accuracyText = Number.isFinite(accuracy) ? `±${Math.round(accuracy)}m` : '精度未知';
  return `${Number(location.latitude).toFixed(5)}, ${Number(location.longitude).toFixed(5)} (${accuracyText})`;
}

function normalizePunchStatus(status) {
  return String(status || '正常').trim();
}

function isDuplicatePunchRecord(record = {}) {
  const status = normalizePunchStatus(record.status);
  return status === '重複打卡' || status === 'duplicate';
}

function getPunchRiskFlags(record = {}) {
  return Array.isArray(record.risk_flags) ? record.risk_flags : [];
}

function isNormalPunchRecord(record = {}) {
  const status = normalizePunchStatus(record.status);
  const hasRiskFlags = getPunchRiskFlags(record).length > 0;
  return !isDuplicatePunchRecord(record)
    && !hasRiskFlags
    && (!status || status === '正常' || status === 'normal');
}

function isAbnormalPunchRecord(record = {}) {
  return !isDuplicatePunchRecord(record) && !isNormalPunchRecord(record);
}

function getPunchAttendanceStatusText(record = {}) {
  if (isDuplicatePunchRecord(record)) return '重複打卡';
  if (isNormalPunchRecord(record)) return '正常';

  const status = normalizePunchStatus(record.status);
  if (status && status !== '正常' && status !== 'normal') return status;
  return '異常';
}

function mapEmployeeDeviceForDashboard(device, employeeMap = new Map()) {
  const employee = employeeMap.get(device.employee_id) || null;
  const { device_token_hash, ...publicDevice } = device;
  const location = {
    latitude: device.last_gps_lat,
    longitude: device.last_gps_lng,
    accuracy: device.last_gps_accuracy
  };
  return {
    ...publicDevice,
    employeeName: employee?.name || '已刪除員工',
    employeeMissing: !employee,
    employeeDepartment: employee?.department || '',
    deviceDisplayName: formatDeviceDisplayName(device),
    createdAtText: device.created_at ? new Date(device.created_at).toLocaleString('zh-TW', { hour12: false }) : '-',
    lastSeenText: device.last_seen_at ? new Date(device.last_seen_at).toLocaleString('zh-TW', { hour12: false }) : '-',
    lastLocationText: device.last_gps_at ? formatLocationSummary(location) : '尚未記錄 GPS',
    lastLocationAtText: device.last_gps_at ? new Date(device.last_gps_at).toLocaleString('zh-TW', { hour12: false }) : '-'
  };
}

function sanitizeEmployeeForProfile(employee) {
  return {
    id: employee.id,
    name: employee.name,
    gender: employee.gender,
    nationality: employee.nationality,
    department: employee.department,
    job_title: employee.job_title,
    national_id: employee.national_id,
    birth_date: employee.birth_date,
    hire_date: employee.hire_date,
    termination_date: employee.termination_date,
    notes: employee.notes,
    bank_account: employee.bank_account,
    mobile_phone: employee.mobile_phone,
    emergency_contact: employee.emergency_contact,
    emergency_phone: employee.emergency_phone,
    contact_address: employee.contact_address,
    registered_address: employee.registered_address,
    family_status: employee.family_status
  };
}

function formatEmployeeForExternal(employee = {}) {
  const normalized = EXTERNAL_EMPLOYEE_FIELD_DEFINITIONS.reduce((record, field) => {
    record[field.key] = String(employee[field.key] || '').trim();
    return record;
  }, {});

  return {
    ...normalized,
    employeeId: normalized.id,
    employeeNo: normalized.id,
    employeeName: normalized.name,
    jobTitle: normalized.job_title,
    nationalId: normalized.national_id,
    birthDate: normalized.birth_date,
    hireDate: normalized.hire_date,
    terminationDate: normalized.termination_date,
    bankAccount: normalized.bank_account,
    mobilePhone: normalized.mobile_phone,
    emergencyContact: normalized.emergency_contact,
    emergencyPhone: normalized.emergency_phone,
    contactAddress: normalized.contact_address,
    registeredAddress: normalized.registered_address,
    familyStatus: normalized.family_status
  };
}

function formatPunchRecord(record) {
  const date = new Date(record.timestamp);
  const typeText = record.type === 'in' ? '上班' : '下班';
  const attendanceStatusText = getPunchAttendanceStatusText(record);
  const statusText = isDuplicatePunchRecord(record)
    ? `${typeText}（重複打卡）`
    : typeText;

  return {
    ...record,
    dateText: formatLocalDate(date),
    timeText: formatLocalTime(date),
    typeText,
    attendanceStatusText,
    statusText,
    sourceText: SOURCE_LABELS[record.source] || record.source || '卡號'
  };
}

function normalizeAttendanceRangeTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const timestamp = Number(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function roundAttendanceHours(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.round(numeric * 100) / 100;
}

function formatAttendanceDateTime(timestamp) {
  const date = new Date(timestamp);
  return `${formatLocalDate(date)} ${formatLocalTime(date)}`;
}

function formatTaipeiDateTime(timestamp) {
  return new Date(Number(timestamp) + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
}

function buildPunchAttendanceRecord(record, employeeMap) {
  const employee = employeeMap.get(record.id) || {};
  const formatted = formatPunchRecord(record);
  return {
    employeeId: record.id,
    employeeName: employee.name || '未知員工',
    department: employee.department || '',
    jobTitle: employee.job_title || '',
    shift: record.shift || '',
    timestamp: record.timestamp,
    dateText: formatted.dateText,
    timeText: formatted.timeText,
    type: record.type,
    typeText: formatted.typeText,
    status: record.status || '正常',
    attendanceStatusText: formatted.attendanceStatusText,
    source: record.source || '',
    sourceText: formatted.sourceText,
    recordKind: 'punch',
    recordKindText: PUNCH_RECORD_KIND_TEXT
  };
}

function splitLeaveRequestIntoAttendanceSegments(request, rangeStartMs = null, rangeEndMs = null) {
  const leaveStartAt = Number(request.start_at) || 0;
  const leaveEndAt = Number(request.end_at) || 0;
  if (leaveEndAt <= leaveStartAt) return [];

  const effectiveStartAt = Math.max(leaveStartAt, rangeStartMs ?? leaveStartAt);
  const effectiveEndAt = Math.min(leaveEndAt, rangeEndMs ?? leaveEndAt);
  if (effectiveEndAt <= effectiveStartAt) return [];

  const currentDay = new Date(effectiveStartAt);
  currentDay.setHours(0, 0, 0, 0);
  const finalDay = new Date(effectiveEndAt);
  finalDay.setHours(0, 0, 0, 0);

  const segments = [];
  while (currentDay.getTime() <= finalDay.getTime()) {
    const dayStartAt = currentDay.getTime();
    const nextDay = new Date(currentDay);
    nextDay.setDate(nextDay.getDate() + 1);
    const nextDayStartAt = nextDay.getTime();
    const segmentStartAt = Math.max(effectiveStartAt, dayStartAt);
    const segmentEndAt = Math.min(effectiveEndAt, nextDayStartAt);

    if (segmentEndAt > segmentStartAt) {
      segments.push({
        dayStartAt,
        segmentStartAt,
        segmentEndAt,
        rawHours: Math.max(0, (segmentEndAt - segmentStartAt) / 3_600_000)
      });
    }

    currentDay.setDate(currentDay.getDate() + 1);
  }

  return segments;
}

function allocateLeaveSegmentDurations(segments, approvedHours) {
  if (!segments.length) return [];
  const totalApprovedHours = roundAttendanceHours(approvedHours);
  if (totalApprovedHours <= 0) {
    return segments.map((segment) => roundAttendanceHours(segment.rawHours));
  }
  if (segments.length === 1) return [totalApprovedHours];

  const rawTotalHours = segments.reduce((total, segment) => total + segment.rawHours, 0);
  let remainingHours = totalApprovedHours;
  return segments.map((segment, index) => {
    if (index === segments.length - 1) {
      return Math.max(0, roundAttendanceHours(remainingHours));
    }
    const baseHours = rawTotalHours > 0
      ? totalApprovedHours * (segment.rawHours / rawTotalHours)
      : totalApprovedHours / segments.length;
    const durationHours = Math.min(remainingHours, roundAttendanceHours(baseHours));
    remainingHours = roundAttendanceHours(remainingHours - durationHours);
    return durationHours;
  });
}

function getActualLeaveAttendanceSegments(request) {
  return getLeaveDateSegments(request).map((segment) => ({
    segmentId: segment.id || null,
    dayStartAt: new Date(`${segment.date}T00:00:00+08:00`).getTime(),
    dateText: segment.date,
    segmentStartAt: segment.startAt,
    segmentEndAt: segment.endAt,
    rawHours: (segment.endAt - segment.startAt) / 3_600_000,
    durationHours: segment.hours,
    explicitDates: ['explicit_dates', 'explicit_segments'].includes(request.date_selection_mode)
  }));
}

function buildApprovedLeaveAttendanceRecords({ employees, employeeMap, employeeId = '', rangeStartMs = null, rangeEndMs = null } = {}) {
  const leaveTypes = dbModule.loadLeaveTypes();
  const typeMap = new Map(leaveTypes.map((type) => [type.id, type]));
  const query = {
    status: 'approved',
    limit: null
  };
  if (employeeId) query.employeeId = employeeId;
  if (rangeStartMs !== null && rangeEndMs !== null) {
    query.overlapStartAt = rangeStartMs;
    query.overlapEndAt = rangeEndMs;
  }

  return dbModule.queryLeaveRequests(query).flatMap((request) => {
    const employee = employeeMap.get(request.employee_id) || {};
    const leaveTypeName = typeMap.get(request.leave_type_id)?.name || request.leave_type_id;
    const segments = getActualLeaveAttendanceSegments(request);

    return segments
      .map((segment) => ({ segment, durationHours: segment.durationHours }))
      .filter(({ segment }) => (rangeStartMs === null || segment.segmentEndAt > rangeStartMs) &&
        (rangeEndMs === null || segment.segmentStartAt <= rangeEndMs))
      .map(({ segment, durationHours }) => ({
        employeeId: request.employee_id,
        employeeName: employee.name || '未知員工',
        department: employee.department || '',
        jobTitle: employee.job_title || '',
        shift: LEAVE_RECORD_KIND_TEXT,
        timestamp: segment.segmentStartAt,
        dateText: segment.dateText,
        timeText: formatTaipeiDateTime(segment.segmentStartAt).slice(11),
        type: 'leave',
        typeText: `請假：${leaveTypeName}`,
        status: 'approved_leave',
        attendanceStatusText: LEAVE_ATTENDANCE_STATUS_TEXT,
        source: 'leave',
        sourceText: LEAVE_ATTENDANCE_SOURCE_TEXT,
        recordKind: 'leave',
        recordKindText: LEAVE_RECORD_KIND_TEXT,
        leaveRequestId: request.id,
        leaveSegmentId: segment.segmentId,
        leaveTypeName,
        leaveStartText: formatTaipeiDateTime(segment.segmentStartAt),
        leaveEndText: formatTaipeiDateTime(segment.segmentEndAt),
        leaveDurationHours: durationHours,
        leaveRequestDurationHours: roundAttendanceHours(request.duration_hours),
        durationHours
      }));
  });
}

// ★ [5] 薪資考勤查詢納入「已核准」加班單；待審、駁回與撤回資料不會進入薪資明細。
function buildApprovedOvertimeAttendanceRecords({ employeeMap, employeeId = '', rangeStartMs = null, rangeEndMs = null } = {}) {
  const query = {
    status: 'approved',
    limit: null
  };
  if (employeeId) query.employeeId = employeeId;
  if (rangeStartMs !== null && rangeEndMs !== null) {
    query.overlapStartAt = rangeStartMs;
    query.overlapEndAt = rangeEndMs;
  }

  return dbModule.queryOvertimeRequests(query).flatMap((request) => {
    const employee = employeeMap.get(request.employee_id) || {};
    const segments = splitLeaveRequestIntoAttendanceSegments(request);
    const segmentDurations = allocateLeaveSegmentDurations(segments, request.duration_hours);
    return segments
      .map((segment, index) => ({ segment, durationHours: segmentDurations[index] }))
      .filter(({ segment }) => (rangeStartMs === null || segment.segmentEndAt > rangeStartMs) &&
        (rangeEndMs === null || segment.segmentStartAt <= rangeEndMs))
      .map(({ segment, durationHours }) => ({
        employeeId: request.employee_id,
        employeeName: employee.name || '未知員工',
        department: employee.department || '',
        jobTitle: employee.job_title || '',
        shift: OVERTIME_RECORD_KIND_TEXT,
        timestamp: segment.segmentStartAt,
        dateText: formatLocalDate(new Date(segment.dayStartAt)),
        timeText: formatLocalTime(new Date(segment.segmentStartAt)),
        type: 'overtime',
        typeText: OVERTIME_RECORD_KIND_TEXT,
        status: 'approved_overtime',
        attendanceStatusText: OVERTIME_ATTENDANCE_STATUS_TEXT,
        source: 'overtime',
        sourceText: OVERTIME_ATTENDANCE_SOURCE_TEXT,
        recordKind: 'overtime',
        recordKindText: OVERTIME_RECORD_KIND_TEXT,
        overtimeRequestId: request.id,
        overtimeStartText: formatAttendanceDateTime(segment.segmentStartAt),
        overtimeEndText: formatAttendanceDateTime(segment.segmentEndAt),
        overtimeDurationHours: durationHours,
        overtimeRequestDurationHours: roundAttendanceHours(request.duration_hours),
        overtimeRequestBreakMinutes: request.break_minutes ?? null,
        overtimeReason: request.reason || '',
        overtimeStatusText: getOvertimeStatusText(request.status),
        overtimeApprovalModeText: getOvertimeApprovalModeText(request.approval_mode),
        durationHours
      }));
  });
}
// ★ [5] 結束。

function buildAttendanceRecordsWithApprovedLeave(options = {}) {
  const employees = options.employees || getAllEmployees();
  const employeeMap = options.employeeMap || new Map(employees.map((employee) => [employee.id, employee]));
  const employeeId = String(options.employeeId || '').trim();
  const rangeStartMs = normalizeAttendanceRangeTimestamp(options.rangeStartMs);
  const rangeEndMs = normalizeAttendanceRangeTimestamp(options.rangeEndMs);
  const sourceFilter = String(options.sourceFilter || '').trim();
  const punchRecords = (options.punchRecords || getAllPunchRecords())
    .filter((record) => rangeStartMs === null || record.timestamp >= rangeStartMs)
    .filter((record) => rangeEndMs === null || record.timestamp <= rangeEndMs)
    .filter((record) => !employeeId || record.id === employeeId)
    .filter((record) => !sourceFilter || record.source === sourceFilter)
    .map((record) => buildPunchAttendanceRecord(record, employeeMap));

  const leaveRecords = options.includeLeave === false
    ? []
    : buildApprovedLeaveAttendanceRecords({ employees, employeeMap, employeeId, rangeStartMs, rangeEndMs });
  // ★ [6] 只有明確選用新版薪資明細模板時才加入加班列，避免改變既有自動化與舊薪資格式。
  const overtimeRecords = options.includeOvertime === true
    ? buildApprovedOvertimeAttendanceRecords({ employeeMap, employeeId, rangeStartMs, rangeEndMs })
    : [];

  return [...punchRecords, ...leaveRecords, ...overtimeRecords].sort((a, b) => b.timestamp - a.timestamp);
}

function getAllEmployees() {
  return dbModule.loadEmployees();
}

function getAllPunchRecords() {
  return dbModule.loadPunchRecords();
}

function getEmployeeById(employeeId) {
  return getAllEmployees().find((employee) => employee.id === employeeId) || null;
}

function getEmployeeByCard(cardId) {
  const normalizedCardId = String(cardId || '').trim();
  return getAllEmployees().find((employee) => String(employee.card || '').trim() === normalizedCardId) || null;
}

function getEmployeeByAnyCredential(keyword) {
  const normalizedKeyword = String(keyword || '').trim();
  return getAllEmployees().find((employee) =>
    String(employee.id || '').trim() === normalizedKeyword ||
    String(employee.card || '').trim() === normalizedKeyword ||
    String(employee.password || '').trim() === normalizedKeyword
  ) || null;
}

function getLastValidPunch(employeeId) {
  return getAllPunchRecords()
    .filter((record) => record.id === employeeId && record.status !== '重複打卡')
    .sort((a, b) => b.timestamp - a.timestamp)[0] || null;
}

function determinePunchType(employeeId, punchDate = new Date()) {
  const dayStart = new Date(punchDate);
  dayStart.setHours(0, 0, 0, 0);
  const validPunches = getAllPunchRecords().filter((record) =>
    record.id === employeeId &&
    record.timestamp >= dayStart.getTime() &&
    record.status !== '重複打卡'
  );
  return validPunches.length % 2 === 0 ? 'in' : 'out';
}

function findShiftForDate(date = new Date()) {
  const shifts = dbModule.loadShifts();
  if (!shifts.length) return null;

  const currentMinutes = date.getHours() * 60 + date.getMinutes();
  const toMinutes = (timeText) => {
    const [hours, minutes] = String(timeText || '00:00').split(':').map(Number);
    return (hours * 60) + minutes;
  };

  for (const shift of shifts) {
    const startMinutes = toMinutes(shift.start);
    const endMinutes = toMinutes(shift.end);

    if (endMinutes < startMinutes) {
      if (currentMinutes >= startMinutes || currentMinutes < endMinutes) return shift;
    } else if (currentMinutes >= startMinutes && currentMinutes < endMinutes) {
      return shift;
    }
  }

  let nextShift = null;
  let smallestDifference = Number.POSITIVE_INFINITY;
  for (const shift of shifts) {
    const startMinutes = toMinutes(shift.start);
    let difference = startMinutes - currentMinutes;
    if (difference < 0) difference += 24 * 60;
    if (difference < smallestDifference) {
      smallestDifference = difference;
      nextShift = shift;
    }
  }
  return nextShift;
}

function createPunchRecord(employee, options = {}) {
  const timestamp = options.timestamp || Date.now();
  const source = options.source || 'browser';
  const shiftName = options.shift || findShiftForDate(new Date(timestamp))?.name || '未指定班別';
  const lastValidPunch = getLastValidPunch(employee.id);
  const securityFields = {
    ip_address: options.ip_address || null,
    user_agent: options.user_agent || null,
    device_id: options.device_id || null,
    device_name: options.device_name || null,
    gps_lat: options.gps_lat ?? null,
    gps_lng: options.gps_lng ?? null,
    gps_accuracy: options.gps_accuracy ?? null,
    gps_captured_at: options.gps_captured_at ?? null,
    gps_status: options.gps_status || null,
    risk_flags: Array.isArray(options.risk_flags) ? options.risk_flags : []
  };

  if (lastValidPunch && Math.abs(timestamp - lastValidPunch.timestamp) < 60 * 1000) {
    if (!options.allowDuplicateRecord) {
      const duplicateError = new Error(withSupportCode('P103', `${employee.name} 在 1 分鐘內已打過卡，請稍後再試。`));
      duplicateError.statusCode = 409;
      throw duplicateError;
    }

    const duplicateRecord = {
      id: employee.id,
      timestamp,
      type: options.type || lastValidPunch.type,
      shift: shiftName,
      status: '重複打卡',
      source,
      ...securityFields
    };
    dbModule.addPunchRecord(duplicateRecord);
    return { record: duplicateRecord, duplicate: true };
  }

  const type = options.type || determinePunchType(employee.id, new Date(timestamp));
  const record = {
    id: employee.id,
    timestamp,
    type,
    shift: shiftName,
    status: options.status || '正常',
    source,
    ...securityFields
  };
  dbModule.addPunchRecord(record);
  return { record, duplicate: false };
}

function getEmployeeRecentRecords(employeeId, range = punchHistoryWindow()) {
  return getAllPunchRecords()
    .filter((record) => record.id === employeeId && record.timestamp >= range.startAt && record.timestamp <= range.endAt)
    .sort((a, b) => b.timestamp - a.timestamp)
    .map(formatPunchRecord);
}

// ★ [7] 報表產生器接受明確的加班納入選項，舊版查詢與精簡匯出維持原資料列集合。
function buildAdminAttendanceReport(input = {}, options = {}) {
  const employeeId = String(input.employeeId || '').trim();
  const startDate = String(input.startDate || '').trim();
  const endDate = String(input.endDate || '').trim();
  const category = input.category === undefined || input.category === '' || input.category === 'all' ? '' : input.category;
  if (category !== '' && !DETAIL_CATEGORIES.has(category)) throw createHttpError('考勤明細篩選不正確。', 400);
  if (options.exporting && category === 'overtime' && !options.includeOvertime) {
    throw createHttpError('請選擇包含核准加班的匯出模板。', 400);
  }

  if (!startDate || !endDate) {
    const error = new Error('請選擇開始與結束日期。');
    error.statusCode = 400;
    throw error;
  }

  const parsedRange = parseAdminRequestDateRange({ startDate, endDate });
  const rangeStart = new Date(parsedRange.startAt);
  const rangeEnd = new Date(parsedRange.endAt);
  if (Number.isNaN(rangeStart.getTime()) || Number.isNaN(rangeEnd.getTime())) {
    const error = new Error('日期格式不正確，請重新選擇。');
    error.statusCode = 400;
    throw error;
  }
  if (rangeStart.getTime() > rangeEnd.getTime()) {
    const error = new Error('開始日期不能晚於結束日期。');
    error.statusCode = 400;
    throw error;
  }

  const employees = getAllEmployees();
  const employeeMap = new Map(employees.map((employee) => [employee.id, employee]));
  const selectedEmployee = employeeId ? employeeMap.get(employeeId) : null;
  if (employeeId && !selectedEmployee) {
    const error = new Error('找不到指定的員工資料。');
    error.statusCode = 404;
    throw error;
  }

  const rawPunches = getAllPunchRecords().filter(record =>
    (!employeeId || record.id === employeeId) && record.timestamp >= parsedRange.startAt - REPORT_DAY_MS &&
    record.timestamp <= parsedRange.endAt + REPORT_DAY_MS
  );
  const baseRecords = buildAttendanceRecordsWithApprovedLeave({
    employees,
    employeeMap,
    employeeId,
    punchRecords: rawPunches,
    rangeStartMs: rangeStart.getTime(),
    rangeEndMs: rangeEnd.getTime(),
    includeOvertime: options.includeOvertime === true
  });
  const shifts = new Map(dbModule.loadShifts().map(shift => [shift.name, shift]));
  const approvedOvertime = dbModule.queryOvertimeRequests({
    employeeId, status: 'approved', overlapStartAt: parsedRange.startAt - REPORT_DAY_MS,
    overlapEndAt: parsedRange.endAt + REPORT_DAY_MS, limit: null
  });
  const overtimeByEmployee = new Map();
  for (const overtime of approvedOvertime) {
    if (!overtimeByEmployee.has(overtime.employee_id)) overtimeByEmployee.set(overtime.employee_id, []);
    overtimeByEmployee.get(overtime.employee_id).push(overtime);
  }
  const expectedEnd = (record, dayStart) => {
    const shift = shifts.get(record.shift);
    const toMinutes = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value || '') ? parseShiftTimeMinutes(value) : null;
    const start = toMinutes(shift?.start), end = toMinutes(shift?.end);
    const current = (record.timestamp - dayStart) / 60000;
    let endsAt = null;
    if (start !== null && end !== null && start !== end) {
      const overnight = end < start;
      // The recorded daytime shift keeps its cutoff even for a late entry.
      // An overnight entry after its morning cutoff uses the next instance.
      endsAt = dayStart + end * 60000 + (overnight && current >= end ? REPORT_DAY_MS : 0);
    }
    for (const overtime of overtimeByEmployee.get(record.employeeId) || []) {
      if (overtime.end_at <= record.timestamp ||
          overtime.start_at < dayStart || overtime.start_at >= dayStart + REPORT_DAY_MS) continue;
      endsAt = Math.max(endsAt ?? overtime.end_at, overtime.end_at);
    }
    return endsAt;
  };
  const punchContext = rawPunches.map(record => ({
    employeeId: record.id, timestamp: record.timestamp, type: record.type, shift: record.shift,
    attendanceStatusText: getPunchAttendanceStatusText(record)
  }));
  const records = classifyAttendanceReport(baseRecords, punchContext, options.now ?? Date.now(), expectedEnd);
  const count = category => records.filter(record => record.reportCategories.includes(category)).length;
  const filtered = category ? records.filter(record => record.reportCategories.includes(category)) : records;

  return {
    filters: {
      employeeId,
      employeeName: selectedEmployee?.name || '',
      startDate,
      endDate,
      category
    },
    summary: {
      recordCount: records.length,
      validCount: count('valid'),
      abnormalCount: count('abnormal'),
      rawAbnormalCount: count('raw_abnormal'),
      missingPunchDayCount: count('missing_punch'),
      missingInDayCount: count('missing_in'),
      missingOutDayCount: count('missing_out'),
      pendingPunchDayCount: count('pending_punch'),
      leaveCount: records.filter((record) => record.recordKind === 'leave' || record.attendanceStatusText === LEAVE_ATTENDANCE_STATUS_TEXT).length,
      overtimeCount: records.filter((record) => record.recordKind === 'overtime' || record.attendanceStatusText === OVERTIME_ATTENDANCE_STATUS_TEXT).length,
      duplicateCount: records.filter((record) => record.attendanceStatusText === '重複打卡').length,
      employeeCount: new Set(records.map((record) => record.employeeId)).size,
      inCount: records.filter((record) => record.type === 'in').length,
      outCount: records.filter((record) => record.type === 'out').length
    },
    filteredRecordCount: filtered.length,
    records: filtered
  };
}

const LEAVE_STATUS_LABELS = {
  pending_supervisor: '主管審核中',
  pending_admin: '管理部複核中',
  approved: '已核准',
  rejected: '已駁回',
  withdrawn: '已撤回',
  cancelled: '已取消'
};
const LEAVE_APPROVAL_MODE_LABELS = {
  employee_request: '員工線上申請',
  supervisor_proxy: '指定主管代申請',
  admin_paper_approved: '管理者紙本核准補登'
};

function getLeaveStatusText(status) {
  return LEAVE_STATUS_LABELS[status] || status || '-';
}

function getLeaveApprovalModeText(mode) {
  return LEAVE_APPROVAL_MODE_LABELS[mode] || mode || '-';
}

function formatDateTimeText(timestamp) {
  if (!timestamp) return '-';
  const date = new Date(timestamp);
  return `${formatLocalDate(date)} ${formatLocalTime(date)}`;
}

function normalizeLeaveTypePayload(type = {}, index = 0) {
  const id = String(type.id || type.name || `leave_${Date.now()}_${index}`).trim();
  return {
    id,
    name: String(type.name || id).trim(),
    description: String(type.description || '').trim(),
    unit: String(type.unit || 'hour').trim(),
    requires_attachment: normalizeBoolean(type.requires_attachment ?? type.requiresAttachment),
    deducts_balance: normalizeBoolean(type.deducts_balance ?? type.deductsBalance),
    ...normalizeLeavePay(type, dbModule.loadLeaveTypes().find((existing) => existing.id === id) || {}),
    enabled: type.enabled === false || type.enabled === 0 || type.enabled === '0' || type.enabled === 'false' ? false : true,
    display_order: Number(type.display_order ?? type.displayOrder ?? index * 10) || 0
  };
}

function normalizeLeaveRoutePayload(route = {}) {
  return {
    id: Number(route.id) || null,
    department: String(route.department || '').trim(),
    supervisor_id: String(route.supervisor_id ?? route.supervisorId ?? '').trim(),
    enabled: route.enabled === false || route.enabled === 0 || route.enabled === '0' || route.enabled === 'false' ? false : true
  };
}

function parseLeaveDateTime(dateText, timeText, fallbackTime) {
  const dateValue = String(dateText || '').trim();
  const timeValue = String(timeText || fallbackTime || '00:00').trim();
  const timestamp = new Date(`${dateValue}T${timeValue}+08:00`).getTime();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(timeValue) ||
      !Number.isFinite(timestamp) || new Date(timestamp + 8 * 3600000).toISOString().slice(0, 10) !== dateValue) {
    throw createHttpError('請輸入有效的請假日期與時間。', 400);
  }
  return timestamp;
}

function calculateLeaveDurationHours(startAt, endAt, submittedHours) {
  const submitted = Number(submittedHours);
  if (Number.isFinite(submitted) && submitted > 0) return Math.round(submitted * 100) / 100;
  return Math.max(0, Math.round(((Number(endAt) - Number(startAt)) / 36_000) / 100));
}

function resolveSubmittedLeaveSelection(body, startAt, endAt, original = null) {
  const mode = body?.dateSelectionMode ?? original?.date_selection_mode ?? 'legacy_range';
  if (original?.date_selection_mode === 'explicit_segments' && mode !== 'explicit_segments') {
    throw createHttpError('多時段請假不能改回單一範圍，請在時段明細內修正。', 400);
  }
  if (original?.date_selection_mode === 'explicit_dates' && !['explicit_dates', 'explicit_segments'].includes(mode)) {
    throw createHttpError('逐日請假不能改回連續日期模式，請重新核對勾選日期與每日時數。', 400);
  }
  if (['explicit_dates', 'explicit_segments'].includes(mode)) {
    const selected = normalizeLeaveDateSelection({
      start_at: startAt, end_at: endAt, date_selection_mode: mode,
      daily_hours: body?.dailyHours ?? original?.daily_hours,
      leave_segments: body?.leaveSegments ?? original?.leave_segments
    });
    return { ...selected, explicit_duration_hours: selected.duration_hours };
  }
  if (mode !== 'legacy_range') throw createHttpError('不支援的請假日期選擇模式。', 400);
  return {
    date_selection_mode: 'legacy_range',
    duration_hours: calculateLeaveDurationHours(startAt, endAt, body?.durationHours),
    explicit_duration_hours: body?.durationHours || '',
    daily_hours: body?.dailyHours
  };
}

function resolveSubmittedLeavePeriod(body, original = null) {
  if ((body?.dateSelectionMode ?? original?.date_selection_mode) === 'explicit_segments') {
    const selection = resolveSubmittedLeaveSelection(body, null, null, original);
    return { startAt: selection.start_at, endAt: selection.end_at, selection };
  }
  const startAt = parseLeaveDateTime(body?.startDate, body?.startTime, '09:00');
  const endAt = parseLeaveDateTime(body?.endDate, body?.endTime, '18:00');
  if (endAt <= startAt) throw createHttpError('請假結束時間必須晚於開始時間。', 400);
  return { startAt, endAt, selection: resolveSubmittedLeaveSelection(body, startAt, endAt, original) };
}

function getLeaveSupervisorForEmployee(employee, routes = dbModule.getReviewSupervisors().rows()) {
  const route = routes.find((item) => item.employee_id === employee?.id && item.supervisor_id !== employee.id);
  return route?.supervisor_id || '';
}

function buildLeaveLookup(employees = dbModule.loadEmployees(), types = dbModule.loadLeaveTypes()) {
  return {
    employeeMap: new Map(employees.map((employee) => [employee.id, employee])),
    typeMap: new Map(types.map((type) => [type.id, type]))
  };
}

function formatLeaveRequestForDashboard(request, lookup = buildLeaveLookup(), options = {}) {
  const employee = lookup.employeeMap.get(request.employee_id) || {};
  const supervisor = lookup.employeeMap.get(request.supervisor_id) || {};
  const admin = lookup.employeeMap.get(request.admin_decision_by) || {};
  const type = lookup.typeMap.get(request.leave_type_id) || {};
  const paperDetails = request.approval_mode === 'admin_paper_approved'
    ? parsePaperApprovalComment(request.admin_comment || request.supervisor_comment)
    : {};
  return {
    ...request,
    ...(options.advanceNotices ? { advanceNotices: advanceNotices(dbModule, request, employee) } : {}),
    reviewPolicy: formatRequestReviewPolicy('leave', request, lookup),
    correctionSummary: dbModule.getApprovedCorrections().summary('leave', request.id),
    ...(request.status === 'cancelled' ? { voidSummary: dbModule.getApprovedRequestVoids().summary('leave', request.id) } : {}),
    employeeId: request.employee_id,
    employeeName: employee.name || '',
    employeeDepartment: employee.department || '',
    applicantId: request.applicant_id || request.employee_id,
    applicantName: lookup.employeeMap.get(request.applicant_id || request.employee_id)?.name || '',
    applicantRole: request.applicant_role || 'self',
    proxyReason: request.proxy_reason || '',
    leaveTypeId: request.leave_type_id,
    leaveTypeName: type.name || request.leave_type_id,
    dateSelectionMode: request.date_selection_mode || 'legacy_range',
    dailyHours: dbModule.getLeaveEntitlements().charges(request.id),
    leaveSegments: request.leave_segments || [],
    supervisorId: request.supervisor_id || '',
    supervisorName: supervisor.name || '',
    adminDecisionBy: request.admin_decision_by || '',
    adminName: admin.name || '',
    statusText: getLeaveStatusText(request.status),
    approvalModeText: getLeaveApprovalModeText(request.approval_mode),
    paperNo: request.paper_no == null ? (paperDetails.paperNo || '') : String(request.paper_no),
    paperApprovedBy: request.paper_approved_by == null ? (paperDetails.approvedBy || '') : String(request.paper_approved_by),
    paperComment: request.paper_comment == null ? (paperDetails.comment || '') : String(request.paper_comment),
    correctedFromRequestId: request.corrected_from_request_id == null
      ? (paperDetails.correctedFromRequestId || '')
      : String(request.corrected_from_request_id),
    startText: formatTaipeiDateTime(request.start_at),
    endText: formatTaipeiDateTime(request.end_at),
    createdText: formatDateTimeText(request.created_at),
    supervisorDecidedText: formatDateTimeText(request.supervisor_decided_at),
    adminDecidedText: formatDateTimeText(request.admin_decided_at)
  };
}

function getEmployeeLeaveState(employee) {
  const historyNow = Date.now();
  const employees = dbModule.loadEmployees();
  const leaveTypes = dbModule.loadLeaveTypes();
  const lookup = buildLeaveLookup(employees, leaveTypes);
  return {
    leaveTypes: leaveTypes.filter((type) => type.enabled),
    historyWindow: dbModule.getRequestHistory().window('leave', historyNow),
    supervisorQueueCount: dbModule.countLeaveRequests({ supervisorId: employee.id, status: 'pending_supervisor' }),
    myRequests: dbModule.queryLeaveRequests({ employeeId: employee.id, currentEmployeeOnly: true, ...dbModule.getRequestHistory().filters('leave', historyNow), limit: 50 })
      .map((request) => formatLeaveRequestForDashboard(request, lookup)),
    supervisorQueue: dbModule.queryLeaveRequests({
      supervisorId: employee.id,
      status: 'pending_supervisor',
      limit: 100
    }).map((request) => formatLeaveRequestForDashboard(request, lookup, {advanceNotices:true}))
  };
}

function isLeaveFullDaySegment(segment, durationHours) {
  const approvedHours = Number(durationHours) || 0;
  const rawHours = Number(segment?.rawHours) || 0;
  return approvedHours >= 7.5 || (!segment?.explicitDates && rawHours >= 7.5);
}

const LEAVE_PUNCH_TOLERANCE_MS = 20 * 60 * 1000;

function classifyLeaveAttendancePunch(timestamp, segments) {
  // A punch inside an actual segment belongs to that segment. Midnight splits
  // and touching rows are interior points of continuous leave, not grace edges.
  const containing = segments.find((segment) =>
    timestamp >= segment.segmentStartAt && timestamp < segment.segmentEndAt);
  let nearest = null;
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    for (const [boundary, boundaryAt] of [['開始', segment.segmentStartAt], ['結束', segment.segmentEndAt]]) {
      if (boundary === '開始' && segments[index - 1]?.segmentEndAt === boundaryAt) continue;
      if (boundary === '結束' && segments[index + 1]?.segmentStartAt === boundaryAt) continue;
      const distance = Math.abs(timestamp - boundaryAt);
      if (!nearest || distance < nearest.distance) nearest = { segment, boundary, boundaryAt, distance };
    }
  }
  if (!nearest || (!containing && nearest.distance > LEAVE_PUNCH_TOLERANCE_MS)) return null;
  return { ...nearest, segment: containing || nearest.segment, tolerance: nearest.distance <= LEAVE_PUNCH_TOLERANCE_MS };
}

function buildLeaveAttendanceAlerts({ employees = dbModule.loadEmployees(), rangeStartMs = null, rangeEndMs = null, limit = 200 } = {}) {
  const now = Date.now();
  const effectiveEndMs = rangeEndMs != null && Number.isFinite(Number(rangeEndMs)) ? Number(rangeEndMs) : now;
  const effectiveStartMs = rangeStartMs != null && Number.isFinite(Number(rangeStartMs))
    ? Number(rangeStartMs)
    : effectiveEndMs - (60 * 24 * 60 * 60 * 1000);
  const employeeMap = new Map(employees.map((employee) => [employee.id, employee]));
  const leaveTypes = dbModule.loadLeaveTypes();
  const typeMap = new Map(leaveTypes.map((type) => [type.id, type]));
  const approvedRequests = dbModule.queryLeaveRequests({
    status: 'approved',
    // The overlap query treats an end equal to its lower bound as outside.
    // Include that millisecond so exactly 20 minutes before the report starts
    // remains eligible for the inclusive boundary tolerance.
    overlapStartAt: effectiveStartMs - LEAVE_PUNCH_TOLERANCE_MS - 1,
    overlapEndAt: effectiveEndMs + LEAVE_PUNCH_TOLERANCE_MS,
    limit: null
  });
  const punchRecords = dbModule.loadPunchRecords()
    .filter((record) => record.timestamp >= effectiveStartMs && record.timestamp <= effectiveEndMs)
    .filter((record) => record.status !== '重複打卡')
    .filter((record) => record.type === 'in' || record.type === 'out');
  const alerts = [];

  approvedRequests.forEach((request) => {
    const employee = employeeMap.get(request.employee_id) || {};
    const leaveTypeName = typeMap.get(request.leave_type_id)?.name || request.leave_type_id;
    // Allocate the full request first, then filter dates; a narrow report must
    // never redistribute the entire request's hours onto the remaining dates.
    const allSegments = getActualLeaveAttendanceSegments(request);
    const segments = allSegments.filter((segment) =>
      segment.segmentEndAt > effectiveStartMs && segment.segmentStartAt <= effectiveEndMs);

    punchRecords.filter((record) => record.id === request.employee_id).forEach((record) => {
      const match = classifyLeaveAttendancePunch(record.timestamp, allSegments);
      if (!match) return;
      const { segment, tolerance, boundary, boundaryAt } = match;
      const formatted = formatPunchRecord(record);
      alerts.push({
        id: `leave_punch_${tolerance ? 'tolerance' : 'conflict'}_${request.id}_${record.timestamp}`,
        alertType: tolerance ? 'leave_boundary_tolerance' : 'leave_window_punch_conflict',
        alertText: tolerance ? '容許時間範圍' : '請假期間有打卡',
        severity: tolerance ? 'warning' : 'danger',
        employeeId: request.employee_id,
        employeeName: employee.name || '',
        department: employee.department || '',
        requestId: request.id,
        leaveTypeName,
        startAt: segment.segmentStartAt,
        endAt: segment.segmentEndAt,
        punchAt: record.timestamp,
        startText: formatTaipeiDateTime(segment.segmentStartAt),
        endText: formatTaipeiDateTime(segment.segmentEndAt),
        punchText: `${formatTaipeiDateTime(record.timestamp)} ${formatted.typeText}`,
        durationHours: segment.durationHours,
        detail: tolerance
          ? `${formatted.typeText}打卡落在核准請假${boundary}時間（${formatTaipeiDateTime(boundaryAt)}）前後 20 分鐘內（含邊界），列為容許時間範圍；不變更請假或打卡紀錄。`
          : `核准請假區間內出現${formatted.typeText}打卡，需確認是否銷假、誤打或審核資料需修正。`
      });
    });

    segments.forEach((segment) => {
      if (segment.segmentStartAt > now) return;
      const dayEndAt = segment.dayStartAt + (24 * 60 * 60 * 1000) - 1;
      const sameDayPunches = punchRecords.filter((record) =>
        record.id === request.employee_id &&
        record.timestamp >= segment.dayStartAt &&
        record.timestamp <= dayEndAt
      );
      const daySegments = request.date_selection_mode === 'explicit_segments'
        ? allSegments.filter((item) => item.dateText === segment.dateText) : [segment];
      const punchesOutsideLeave = sameDayPunches.filter((record) =>
        !daySegments.some((item) => record.timestamp >= item.segmentStartAt && record.timestamp < item.segmentEndAt)
      );

      if (daySegments[0] !== segment || daySegments.at(-1).segmentEndAt > now) return;
      const dailyDurationHours = roundAttendanceHours(daySegments.reduce((sum, item) => sum + item.durationHours, 0));
      const fullDayLeave = isLeaveFullDaySegment(segment, dailyDurationHours);
      if (fullDayLeave && punchesOutsideLeave.length) {
        alerts.push({
          id: `leave_full_day_with_attendance_${request.id}_${segment.dayStartAt}`,
          alertType: 'full_day_leave_with_attendance',
          alertText: '全天請假日仍有打卡',
          severity: 'warning',
          employeeId: request.employee_id,
          employeeName: employee.name || '',
          department: employee.department || '',
          requestId: request.id,
          leaveTypeName,
          startAt: segment.segmentStartAt,
          endAt: daySegments.at(-1).segmentEndAt,
          punchAt: punchesOutsideLeave[0]?.timestamp || '',
          startText: formatTaipeiDateTime(segment.segmentStartAt),
          endText: formatTaipeiDateTime(daySegments.at(-1).segmentEndAt),
          punchText: `${punchesOutsideLeave.length} 筆打卡`,
          durationHours: dailyDurationHours,
          detail: '這筆請假接近全天或全天，但同一天仍有請假區間外打卡，建議人工確認實際出勤與請假是否一致。'
        });
      }

      if (!fullDayLeave && !sameDayPunches.length) {
        alerts.push({
          id: `leave_partial_missing_attendance_${request.id}_${segment.dayStartAt}`,
          alertType: 'partial_leave_missing_attendance',
          alertText: '部分請假但當日無打卡',
          severity: 'warning',
          employeeId: request.employee_id,
          employeeName: employee.name || '',
          department: employee.department || '',
          requestId: request.id,
          leaveTypeName,
          startAt: segment.segmentStartAt,
          endAt: daySegments.at(-1).segmentEndAt,
          punchAt: '',
          startText: formatTaipeiDateTime(segment.segmentStartAt),
          endText: formatTaipeiDateTime(daySegments.at(-1).segmentEndAt),
          punchText: '-',
          durationHours: dailyDurationHours,
          detail: '這筆核准請假不是全天區間，但當天沒有任何上班或下班打卡，需確認是否另有出勤、補登或請假時數需調整。'
        });
      }
    });
  });

  alerts.sort((a, b) => Number(b.punchAt || b.startAt || 0) - Number(a.punchAt || a.startAt || 0));
  return limit == null ? alerts : alerts.slice(0, limit);
}

const LEAVE_AUDIT_ALERT_TYPES = [
  ['leave_boundary_tolerance', '容許時間範圍'],
  ['leave_window_punch_conflict', '請假期間有打卡'],
  ['full_day_leave_with_attendance', '全天請假日仍有打卡'],
  ['partial_leave_missing_attendance', '部分請假但當日無打卡']
];

function queryAdminLeaveAudit(input = {}, employees = dbModule.loadEmployees()) {
  const scalar = (name) => {
    if (input[name] == null || input[name] === '') return '';
    if (typeof input[name] !== 'string') throw createHttpError('查核篩選格式不正確。', 400);
    return input[name].trim();
  };
  const month = scalar('month') || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
  let range;
  try { range = leaveAuditMonthRange(month); } catch (error) { throw createHttpError(error.message, 400); }
  const filters = { month, employeeId: scalar('employeeId'), department: scalar('department'), alertType: scalar('alertType') };
  if (filters.alertType && !LEAVE_AUDIT_ALERT_TYPES.some(([id]) => id === filters.alertType)) throw createHttpError('請選擇有效的警示類型。', 400);
  if (filters.employeeId.length > 100 || filters.department.length > 200) throw createHttpError('查核篩選內容過長。', 400);
  const all = buildLeaveAttendanceAlerts({ employees, rangeStartMs: range.start, rangeEndMs: range.end - 1, limit: null });
  const records = all.filter((row) => (!filters.employeeId || row.employeeId === filters.employeeId) &&
    (!filters.department || row.department === filters.department) && (!filters.alertType || row.alertType === filters.alertType));
  const roster = new Map(employees.map(({ id, name, department }) => [id, { id, name, department: department || '' }]));
  all.forEach((row) => { if (!roster.has(row.employeeId)) roster.set(row.employeeId, { id: row.employeeId, name: row.employeeName, department: row.department }); });
  return { filters, records, totalCount: records.length,
    employees: [...roster.values()].sort((a, b) => a.id.localeCompare(b.id)),
    departments: [...new Set([...roster.values()].map((row) => row.department).filter(Boolean))].sort(),
    alertTypes: LEAVE_AUDIT_ALERT_TYPES.map(([id, label]) => ({ id, label })) };
}

function getAdminLeaveState(employees = dbModule.loadEmployees(), options = {}) {
  const canReview = options.canReview !== false;
  const canPaperCreate = options.canPaperCreate !== false;
  const canSettings = options.canSettings !== false;
  const leaveTypes = (canReview || canPaperCreate || canSettings) ? dbModule.loadLeaveTypes() : [];
  const lookup = buildLeaveLookup(employees, leaveTypes);
  // ★ [8] 首次載入只取第一頁 50 筆，總筆數由 COUNT 查詢取得，不再用 200 筆上限冒充全部資料。
  const requestsPage = canReview
    ? buildAdminLeaveRequestsPage({}, employees, leaveTypes, {advanceNotices:canReview})
    : { records: [], filters: {}, page: 1, pageSize: 50, totalCount: 0, totalPages: 1, snapshotCreatedAt: null, snapshotId: '' };
  const pendingAdminTotalCount = canReview ? dbModule.countLeaveRequests({ status: 'pending_admin' }) : 0;
  const pendingAdmin = canReview
    ? dbModule.queryLeaveRequests({ status: 'pending_admin', limit: 50, maxLimit: 50 })
      .map((request) => formatLeaveRequestForDashboard(request, lookup, {advanceNotices:true}))
    : [];
  const audit = canReview ? queryAdminLeaveAudit({}, employees) : null;
  return {
    leaveTypes,
    approvalRoutes: canSettings ? dbModule.getReviewSupervisors().rows() : [],
    requests: requestsPage.records,
    requestsPage,
    pendingAdmin,
    pendingAdminTotalCount,
    pendingChangeTotalCount: canReview ? dbModule.getApprovedChanges().pendingCount('leave') : 0,
    approvedTotalCount: canReview ? dbModule.countLeaveRequests({ status:'approved' }) : 0,
    alerts: audit?.records || [],
    audit
  };
}

const OVERTIME_STATUS_LABELS = {
  pending_supervisor: '主管審核中',
  pending_additional: '待額外複核',
  approved: '已核准',
  rejected: '已駁回',
  withdrawn: '已撤回',
  cancelled: '已取消'
};

const OVERTIME_APPROVAL_MODE_LABELS = {
  self_request: '本人申請',
  supervisor_proxy_auto_approved: '主管代申請自動核准',
  supervisor_proxy: '主管代申請（指定主管審核）',
  admin_paper_approved: '管理者紙本核准補登'
};

function getOvertimeStatusText(status) {
  return OVERTIME_STATUS_LABELS[status] || status || '-';
}

function getOvertimeApprovalModeText(mode) {
  return OVERTIME_APPROVAL_MODE_LABELS[mode] || mode || '-';
}

function buildOvertimeLookup(employees = dbModule.loadEmployees()) {
  return {
    employeeMap: new Map(employees.map((employee) => [employee.id, employee]))
  };
}

function formatRequestReviewPolicy(kind, request, lookup) {
  const policy = dbModule.getReviewWorkflow().state(kind, request.id);
  return policy ? { ...policy, reviewers: policy.reviewers.map((r) => ({ ...r, name: lookup.employeeMap.get(r.id)?.name || r.id })) } : null;
}

function formatOvertimeRequestForDashboard(request, lookup = buildOvertimeLookup()) {
  const employee = lookup.employeeMap.get(request.employee_id) || {};
  const applicant = lookup.employeeMap.get(request.applicant_id) || {};
  const supervisor = lookup.employeeMap.get(request.supervisor_id) || {};
  const paperDetails = request.approval_mode === 'admin_paper_approved'
    ? parsePaperApprovalComment(request.supervisor_comment)
    : {};
  return {
    ...request,
    reviewPolicy: formatRequestReviewPolicy('overtime', request, lookup),
    additionalReview: request.additionalReview ? { ...request.additionalReview,
      reviewers: request.additionalReview.reviewerIds.map(id => ({ id, name: lookup.employeeMap.get(id)?.name || '已移除員工' })) } : null,
    correctionSummary: dbModule.getApprovedCorrections().summary('overtime', request.id),
    voidSummary: request.status === 'cancelled' ? dbModule.getApprovedRequestVoids().summary('overtime', request.id) : null,
    breakMinutes: request.break_minutes == null ? null : Number(request.break_minutes),
    employeeId: request.employee_id,
    employeeName: employee.name || '',
    employeeDepartment: employee.department || '',
    applicantId: request.applicant_id || '',
    applicantName: applicant.name || '',
    supervisorId: request.supervisor_id || '',
    supervisorName: supervisor.name || '',
    statusText: getOvertimeStatusText(request.status),
    approvalModeText: getOvertimeApprovalModeText(request.approval_mode),
    paperNo: request.paper_no == null ? (paperDetails.paperNo || '') : String(request.paper_no),
    paperApprovedBy: request.paper_approved_by == null ? (paperDetails.approvedBy || '') : String(request.paper_approved_by),
    paperComment: request.paper_comment == null ? (paperDetails.comment || '') : String(request.paper_comment),
    correctedFromRequestId: request.corrected_from_request_id == null
      ? (paperDetails.correctedFromRequestId || '')
      : String(request.corrected_from_request_id),
    startText: formatDateTimeText(request.start_at),
    endText: formatDateTimeText(request.end_at),
    createdText: formatDateTimeText(request.created_at),
    supervisorDecidedText: formatDateTimeText(request.supervisor_decided_at)
  };
}

// ★ [10] 管理端請假／加班紀錄使用固定 50 筆伺服器端分頁，並共用員工、部門、狀態與日期區間篩選。
const ADMIN_REQUEST_PAGE_SIZE = 50;

function parseAdminRequestDateRange(input = {}) {
  const startDate = String(input.startDate || '').trim();
  const endDate = String(input.endDate || '').trim();
  if (Boolean(startDate) !== Boolean(endDate)) {
    throw createHttpError('開始日期與結束日期必須一起填寫。', 400);
  }
  if (!startDate && !endDate) {
    return { startDate: '', endDate: '', startAt: null, endAt: null };
  }
  const isStrictCalendarDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00+08:00`);
    return Number.isFinite(parsed.getTime()) && new Date(parsed.getTime() + 8 * 3600000).toISOString().slice(0, 10) === value;
  };
  if (!isStrictCalendarDate(startDate) || !isStrictCalendarDate(endDate)) {
    throw createHttpError('日期格式或日曆日期不正確，請重新選擇。', 400);
  }
  const startAt = new Date(`${startDate}T00:00:00+08:00`).getTime();
  const endAt = new Date(`${endDate}T23:59:59.999+08:00`).getTime();
  if (startAt > endAt) {
    throw createHttpError('開始日期不能晚於結束日期。', 400);
  }
  return { startDate, endDate, startAt, endAt };
}

function buildAdminRequestEmployeeFilters(input = {}, employees = []) {
  const employeeId = String(input.employeeId || '').trim();
  const department = String(input.department || '').trim();
  if (employeeId && !employees.some((employee) => employee.id === employeeId)) {
    throw createHttpError('找不到指定的員工資料。', 404);
  }
  const filters = {};
  if (employeeId) filters.employeeId = employeeId;
  if (department) {
    filters.employeeIds = employees
      .filter((employee) => String(employee.department || '').trim() === department)
      .map((employee) => employee.id);
  }
  return { employeeId, department, filters };
}

function buildAdminLeaveRequestQueryContext(input = {}, employees = dbModule.loadEmployees()) {
  const dateRange = parseAdminRequestDateRange(input);
  const employeeScope = buildAdminRequestEmployeeFilters(input, employees);
  const status = String(input.status || '').trim();
  const leaveTypeId = String(input.leaveTypeId || '').trim();
  if (status && !Object.prototype.hasOwnProperty.call(LEAVE_STATUS_LABELS, status)) {
    throw createHttpError('請假狀態篩選值不正確。', 400);
  }
  const dbFilters = {
    ...employeeScope.filters
  };
  if (status) dbFilters.status = status;
  if (leaveTypeId) dbFilters.leaveTypeId = leaveTypeId;
  if (dateRange.startAt !== null && dateRange.endAt !== null) {
    dbFilters.overlapStartAt = dateRange.startAt;
    dbFilters.overlapEndAt = dateRange.endAt;
  }
  return {
    dbFilters,
    filters: {
      employeeId: employeeScope.employeeId,
      department: employeeScope.department,
      status,
      leaveTypeId,
      startDate: dateRange.startDate,
      endDate: dateRange.endDate
    }
  };
}

function buildAdminOvertimeRequestQueryContext(input = {}, employees = dbModule.loadEmployees()) {
  const dateRange = parseAdminRequestDateRange(input);
  const employeeScope = buildAdminRequestEmployeeFilters(input, employees);
  const status = String(input.status || '').trim();
  if (status && !Object.prototype.hasOwnProperty.call(OVERTIME_STATUS_LABELS, status)) {
    throw createHttpError('加班狀態篩選值不正確。', 400);
  }
  const dbFilters = {
    ...employeeScope.filters
  };
  if (status) dbFilters.status = status;
  if (dateRange.startAt !== null && dateRange.endAt !== null) {
    dbFilters.overlapStartAt = dateRange.startAt;
    dbFilters.overlapEndAt = dateRange.endAt;
  }
  return {
    dbFilters,
    filters: {
      employeeId: employeeScope.employeeId,
      department: employeeScope.department,
      status,
      startDate: dateRange.startDate,
      endDate: dateRange.endDate
    }
  };
}

function buildAdminLeaveRequestsPage(input = {}, employees = dbModule.loadEmployees(), leaveTypes = dbModule.loadLeaveTypes(), options = {}) {
  const context = buildAdminLeaveRequestQueryContext(input, employees);
  const requestedSnapshotCreatedAt = Number(input.snapshotCreatedAt);
  const requestedSnapshotId = String(input.snapshotId || '').trim();
  const latestRequest = Number.isFinite(requestedSnapshotCreatedAt) && requestedSnapshotId
    ? null
    : dbModule.queryLeaveRequests({ ...context.dbFilters, limit: 1, maxLimit: 1 })[0] || null;
  const snapshotCreatedAt = latestRequest
    ? Number(latestRequest.created_at)
    : (Number.isFinite(requestedSnapshotCreatedAt) ? requestedSnapshotCreatedAt : null);
  const snapshotId = latestRequest?.id || requestedSnapshotId;
  const snapshotFilters = snapshotCreatedAt !== null && snapshotId
    ? { ...context.dbFilters, snapshotCreatedAt, snapshotId }
    : context.dbFilters;
  const totalCount = dbModule.countLeaveRequests(snapshotFilters);
  const totalPages = Math.max(1, Math.ceil(totalCount / ADMIN_REQUEST_PAGE_SIZE));
  const requestedPage = Math.max(1, Number.parseInt(input.page, 10) || 1);
  const page = Math.min(requestedPage, totalPages);
  const lookup = buildLeaveLookup(employees, leaveTypes);
  const records = dbModule.queryLeaveRequests({
    ...snapshotFilters,
    limit: ADMIN_REQUEST_PAGE_SIZE,
    maxLimit: ADMIN_REQUEST_PAGE_SIZE,
    offset: (page - 1) * ADMIN_REQUEST_PAGE_SIZE
  }).map((request) => formatLeaveRequestForDashboard(request, lookup, {advanceNotices:options.advanceNotices === true}));
  return {
    records,
    filters: context.filters,
    page,
    pageSize: ADMIN_REQUEST_PAGE_SIZE,
    totalCount,
    totalPages,
    snapshotCreatedAt,
    snapshotId
  };
}

function buildAdminOvertimeRequestsPage(input = {}, employees = dbModule.loadEmployees()) {
  const context = buildAdminOvertimeRequestQueryContext(input, employees);
  // ★ [10] 首頁建立查詢快照上界；翻頁時沿用，避免同時新增申請造成 OFFSET 跨頁重複或漏列。
  const requestedSnapshotCreatedAt = Number(input.snapshotCreatedAt);
  const requestedSnapshotId = String(input.snapshotId || '').trim();
  const latestRequest = Number.isFinite(requestedSnapshotCreatedAt) && requestedSnapshotId
    ? null
    : dbModule.queryOvertimeRequests({ ...context.dbFilters, limit: 1, maxLimit: 1 })[0] || null;
  const snapshotCreatedAt = latestRequest
    ? Number(latestRequest.created_at)
    : (Number.isFinite(requestedSnapshotCreatedAt) ? requestedSnapshotCreatedAt : null);
  const snapshotId = latestRequest?.id || requestedSnapshotId;
  const snapshotFilters = snapshotCreatedAt !== null && snapshotId
    ? { ...context.dbFilters, snapshotCreatedAt, snapshotId }
    : context.dbFilters;
  const totalCount = dbModule.countOvertimeRequests(snapshotFilters);
  const totalPages = Math.max(1, Math.ceil(totalCount / ADMIN_REQUEST_PAGE_SIZE));
  const requestedPage = Math.max(1, Number.parseInt(input.page, 10) || 1);
  const page = Math.min(requestedPage, totalPages);
  const lookup = buildOvertimeLookup(employees);
  const records = dbModule.queryOvertimeRequests({
    ...snapshotFilters,
    limit: ADMIN_REQUEST_PAGE_SIZE,
    maxLimit: ADMIN_REQUEST_PAGE_SIZE,
    offset: (page - 1) * ADMIN_REQUEST_PAGE_SIZE
  }).map((request) => formatOvertimeRequestForDashboard(request, lookup));
  return {
    records,
    filters: context.filters,
    page,
    pageSize: ADMIN_REQUEST_PAGE_SIZE,
    totalCount,
    totalPages,
    snapshotCreatedAt,
    snapshotId
  };
}
// ★ [10] 結束。

function parseExternalApiDate(value, endOfDay = false) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(`${text}T${endOfDay ? '23:59:59.999' : '00:00:00'}+08:00`);
    return Number.isFinite(date.getTime()) && new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10) === text ? date.getTime() : null;
  }
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

function toExternalIso(timestamp) {
  const numeric = Number(timestamp);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return new Date(numeric).toISOString();
}

function parseExternalApiDateRangeQuery(query = {}, { required = false } = {}) {
  const startText = String(query.start || query.startDate || query.from || '').trim();
  const endText = String(query.end || query.endDate || query.to || '').trim();

  if (!startText && !endText) {
    if (required) throw createHttpError('請提供 start 與 end 日期。', 400);
    return { startDate: '', endDate: '', startAt: null, endAt: null };
  }

  if (!startText || !endText) {
    throw createHttpError('日期區間需同時提供 start 與 end。', 400);
  }

  const startAt = parseExternalApiDate(startText, false);
  const endAt = parseExternalApiDate(endText, true);
  if (startAt === null || endAt === null) {
    throw createHttpError('日期格式不正確，請使用 YYYY-MM-DD、ISO 時間或毫秒時間戳。', 400);
  }
  if (startAt > endAt) {
    throw createHttpError('start 日期不能晚於 end 日期。', 400);
  }

  return { startDate: startText, endDate: endText, startAt, endAt };
}

function getExternalRequestContext(query = {}) {
  const statusText = String(query.status || '').trim();
  const statusValues = statusText.split(',').map((value) => value.trim()).filter(Boolean);
  const range = parseExternalApiDateRangeQuery(query);
  const limitText = String(query.limit || '').trim().toLowerCase();
  const limit = limitText === 'all'
    ? 'all'
    : Math.max(1, Math.min(Number(query.limit) || 500, 1000));
  const filters = {
    limit,
    maxLimit: 1000
  };

  if (statusValues.length) {
    filters.status = statusValues.length > 1 ? statusValues : statusValues[0];
  }
  if (range.startAt !== null && range.endAt !== null) {
    filters.overlapStartAt = range.startAt;
    filters.overlapEndAt = range.endAt;
  }
  if (query.employeeId || query.employee_id) {
    filters.employeeId = String(query.employeeId || query.employee_id).trim();
  }
  if (query.applicantId || query.applicant_id) {
    filters.applicantId = String(query.applicantId || query.applicant_id).trim();
  }

  return {
    filters,
    meta: {
      employeeId: filters.employeeId || '',
      applicantId: filters.applicantId || '',
      status: statusValues,
      startDate: range.startDate,
      endDate: range.endDate,
      limit
    }
  };
}

function getExternalRequestFilters(query = {}) {
  return getExternalRequestContext(query).filters;
}

function summarizeExternalStatusCounts(records = []) {
  return records.reduce((summary, record) => {
    const status = String(record.status || 'unknown').trim() || 'unknown';
    summary[status] = (summary[status] || 0) + 1;
    return summary;
  }, {});
}

function sendExternalApiError(response, error) {
  response.status(error.statusCode || 500).json({
    success: false,
    error: error.message || '外部 API 查詢失敗。'
  });
}

function formatLeaveTypeForExternal(type) {
  return {
    ...type,
    requiresAttachment: Number(type.requires_attachment) === 1,
    deductsBalance: Number(type.deducts_balance) === 1,
    ...normalizeLeavePay(type),
    enabled: Number(type.enabled) === 1,
    displayOrder: Number(type.display_order) || 0
  };
}

function formatLeaveRequestForExternal(request, lookup = buildLeaveLookup()) {
  const { voidSummary, ...formatted } = formatLeaveRequestForDashboard(request, lookup);
  return {
    ...formatted,
    externalId: request.id,
    employeeNo: request.employee_id,
    supervisorEmployeeNo: request.supervisor_id || '',
    adminEmployeeNo: request.admin_decision_by || '',
    startAtIso: toExternalIso(request.start_at),
    endAtIso: toExternalIso(request.end_at),
    createdAtIso: toExternalIso(request.created_at),
    updatedAtIso: toExternalIso(request.updated_at),
    supervisorDecidedAtIso: toExternalIso(request.supervisor_decided_at),
    adminDecidedAtIso: toExternalIso(request.admin_decided_at),
    withdrawnAtIso: toExternalIso(request.withdrawn_at),
    cancelledAtIso: toExternalIso(request.cancelled_at)
  };
}

function formatOvertimeRequestForExternal(request, lookup = buildOvertimeLookup()) {
  const { break_source, additionalReview, voidSummary, ...formatted } = formatOvertimeRequestForDashboard(request, lookup);
  return {
    ...formatted,
    ...(additionalReview ? { additionalReviewStatus: additionalReview.status, reconciliationRequired: Boolean(additionalReview.reconciliationRequired) } : {}),
    externalId: request.id,
    employeeNo: request.employee_id,
    applicantEmployeeNo: request.applicant_id || '',
    supervisorEmployeeNo: request.supervisor_id || '',
    startAtIso: toExternalIso(request.start_at),
    endAtIso: toExternalIso(request.end_at),
    createdAtIso: toExternalIso(request.created_at),
    updatedAtIso: toExternalIso(request.updated_at),
    supervisorDecidedAtIso: toExternalIso(request.supervisor_decided_at),
    withdrawnAtIso: toExternalIso(request.withdrawn_at),
    cancelledAtIso: toExternalIso(request.cancelled_at)
  };
}

function getEmployeeOvertimeState(employee) {
  const historyNow = Date.now();
  const employees = dbModule.loadEmployees();
  const lookup = buildOvertimeLookup(employees);
  return {
    eligibleEmployees: [employee].map((item) => ({
      id: item.id,
      name: item.name,
      department: item.department,
      job_title: item.job_title,
      isSelf: item.id === employee.id
    })),
    historyWindow: dbModule.getRequestHistory().window('overtime', historyNow),
    supervisorQueueCount: dbModule.countOvertimeRequests({ supervisorId: employee.id, status: 'pending_supervisor' }) + dbModule.countOvertimeRequests({ additionalReviewerId: employee.id, status: 'pending_additional' }),
    additionalQueueCount: dbModule.countOvertimeRequests({ additionalReviewerId: employee.id, status: 'pending_additional' }),
    additionalWaitingCount: dbModule.countOvertimeRequests({ additionalReviewerId: employee.id, includeWaitingSupervisor: true, status: 'pending_supervisor' }),
    additionalBackupCount: dbModule.countOvertimeRequests({ additionalReviewerId: employee.id, includeWaitingSupervisor: true, includeBackupReviewers: true }) -
      dbModule.countOvertimeRequests({ additionalReviewerId: employee.id, includeWaitingSupervisor: true }),
    myRequests: dbModule.queryOvertimeRequests({ employeeOrApplicantId: employee.id, ...dbModule.getRequestHistory().filters('overtime', historyNow), limit: 80 })
      .map((request) => formatOvertimeRequestForDashboard(request, lookup)),
    supervisorQueue: dbModule.queryOvertimeRequests({
      supervisorId: employee.id,
      status: 'pending_supervisor',
      limit: 100
    }).map((request) => formatOvertimeRequestForDashboard(request, lookup))
  };
}

function parseShiftTimeMinutes(timeText) {
  const [hours, minutes] = String(timeText || '00:00').split(':').map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return 0;
  return (hours * 60) + minutes;
}

function isTimestampInsideShift(timestamp, shift) {
  const date = new Date(timestamp);
  const currentMinutes = (date.getHours() * 60) + date.getMinutes();
  const startMinutes = parseShiftTimeMinutes(shift.start);
  const endMinutes = parseShiftTimeMinutes(shift.end);
  if (endMinutes < startMinutes) return currentMinutes >= startMinutes || currentMinutes <= endMinutes;
  return currentMinutes >= startMinutes && currentMinutes <= endMinutes;
}

function isPunchOutsideKnownShift(record, shifts = dbModule.loadShifts()) {
  if (shifts.length) return !shifts.some((shift) => isTimestampInsideShift(record.timestamp, shift));
  const hour = new Date(record.timestamp).getHours();
  return hour >= 18 || hour < 8;
}

function isTimestampCoveredByApprovedOvertime(timestamp, employeeId, approvedRequests = []) {
  return approvedRequests.some((request) =>
    request.employee_id === employeeId &&
    Number(request.start_at) <= timestamp &&
    Number(request.end_at) >= timestamp
  );
}

function buildOvertimeAttendanceAlerts({ employees = dbModule.loadEmployees(), rangeStartMs = null, rangeEndMs = null } = {}) {
  const now = Date.now();
  const effectiveEndMs = Number.isFinite(Number(rangeEndMs)) ? Number(rangeEndMs) : now;
  const effectiveStartMs = Number.isFinite(Number(rangeStartMs))
    ? Number(rangeStartMs)
    : effectiveEndMs - (60 * 24 * 60 * 60 * 1000);
  const employeeMap = new Map(employees.map((employee) => [employee.id, employee]));
  const shifts = dbModule.loadShifts();
  const approvedRequests = dbModule.queryOvertimeRequests({
    status: 'approved',
    overlapStartAt: effectiveStartMs,
    overlapEndAt: effectiveEndMs,
    limit: null
  });
  const punchRecords = dbModule.loadPunchRecords()
    .filter((record) => record.timestamp >= effectiveStartMs && record.timestamp <= effectiveEndMs)
    .filter((record) => record.status !== '重複打卡')
    .filter((record) => record.type === 'in' || record.type === 'out');
  const alerts = [];

  approvedRequests
    .filter((request) => Number(request.end_at) <= now)
    .forEach((request) => {
      const hasPunchInWindow = punchRecords.some((record) =>
        record.id === request.employee_id &&
        Number(record.timestamp) >= Number(request.start_at) &&
        Number(record.timestamp) <= Number(request.end_at)
      );
      if (hasPunchInWindow) return;
      const employee = employeeMap.get(request.employee_id) || {};
      alerts.push({
        id: `ot_no_attendance_${request.id}`,
        alertType: 'approved_without_attendance',
        alertText: '已核准加班但區間內沒有出勤打卡',
        severity: 'warning',
        employeeId: request.employee_id,
        employeeName: employee.name || '',
        department: employee.department || '',
        requestId: request.id,
        startAt: request.start_at,
        endAt: request.end_at,
        startText: formatDateTimeText(request.start_at),
        endText: formatDateTimeText(request.end_at),
        durationHours: request.duration_hours,
        detail: '加班單已核准，但加班起訖時間內找不到上班或下班打卡紀錄。'
      });
    });

  punchRecords
    .filter((record) => isPunchOutsideKnownShift(record, shifts))
    .filter((record) => !isTimestampCoveredByApprovedOvertime(record.timestamp, record.id, approvedRequests))
    .forEach((record) => {
      const employee = employeeMap.get(record.id) || {};
      const formatted = formatPunchRecord(record);
      alerts.push({
        id: `ot_attendance_without_request_${record.id}_${record.timestamp}`,
        alertType: 'attendance_without_approved_overtime',
        alertText: '疑似加班出勤但沒有核准加班單',
        severity: 'danger',
        employeeId: record.id,
        employeeName: employee.name || '',
        department: employee.department || '',
        requestId: '',
        startAt: record.timestamp,
        endAt: record.timestamp,
        startText: `${formatted.dateText} ${formatted.timeText}`,
        endText: `${formatted.dateText} ${formatted.timeText}`,
        durationHours: '',
        detail: `此筆${formatted.typeText}打卡落在已設定班別外，且未被任何已核准加班單覆蓋。`
      });
    });

  return alerts.sort((a, b) => Number(b.startAt || 0) - Number(a.startAt || 0)).slice(0, 200);
}

function getAdminOvertimeState(employees = dbModule.loadEmployees(), options = {}) {
  const canView = options.canView !== false;
  const lookup = buildOvertimeLookup(employees);
  // ★ [9] 首次載入只取第一頁 50 筆，並獨立計算全部加班單與待審數量。
  const requestsPage = canView
    ? buildAdminOvertimeRequestsPage({}, employees)
    : { records: [], filters: {}, page: 1, pageSize: 50, totalCount: 0, totalPages: 1, snapshotCreatedAt: null, snapshotId: '' };
  const pendingSupervisorTotalCount = canView ? dbModule.countOvertimeRequests({ status: 'pending_supervisor' }) : 0;
  const pendingSupervisor = canView
    ? dbModule.queryOvertimeRequests({ status: 'pending_supervisor', limit: 50, maxLimit: 50 })
      .map((request) => formatOvertimeRequestForDashboard(request, lookup))
    : [];
  const alerts = canView ? buildOvertimeAttendanceAlerts({ employees }) : [];
  const summaryMonth = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
  const summaryRange = leaveAuditMonthRange(summaryMonth);
  const monthTotalCount = canView ? dbModule.countOvertimeRequests({ overlapStartAt: summaryRange.start, overlapEndAt: summaryRange.end - 1 }) : 0;
  return {
    requests: requestsPage.records,
    requestsPage,
    alerts,
    summaryMonth,
    monthTotalCount,
    pendingSupervisor,
    pendingSupervisorTotalCount,
    pendingChangeTotalCount: canView ? dbModule.getApprovedChanges().pendingCount('overtime') : 0,
    approvedTotalCount: canView ? dbModule.countOvertimeRequests({ status:'approved' }) : 0,
    pendingAdditionalTotalCount: canView ? dbModule.countOvertimeRequests({ status: 'pending_additional' }) : 0,
    pendingAdditionalRequests: canView ? dbModule.queryOvertimeRequests({ status: 'pending_additional', limit: 50 }).map(row => formatOvertimeRequestForDashboard(row, lookup)) : []
  };
}

function buildPaperApprovalComment({ paperNo = '', approvedBy = '', comment = '' } = {}) {
  const parts = [];
  const normalizedPaperNo = String(paperNo || '').trim();
  const normalizedApprovedBy = String(approvedBy || '').trim();
  const normalizedComment = String(comment || '').trim();
  if (normalizedPaperNo) parts.push(`紙本單號：${normalizedPaperNo}`);
  if (normalizedApprovedBy) parts.push(`紙本核准人：${normalizedApprovedBy}`);
  if (normalizedComment) parts.push(`補登備註：${normalizedComment}`);
  return parts.join('；') || '管理者依紙本核准資料補登。';
}

function parsePaperApprovalComment(value = '') {
  const result = { paperNo: '', approvedBy: '', comment: '', correctedFromRequestId: '' };
  const text = String(value || '').trim();
  if (!text || text === '管理者依紙本核准資料補登。') return result;

  const commentParts = [];
  text.split('；').forEach((part) => {
    const normalized = String(part || '').trim();
    if (!normalized) return;
    if (normalized.startsWith('紙本單號：')) {
      result.paperNo = normalized.slice('紙本單號：'.length).trim();
      return;
    }
    if (normalized.startsWith('紙本核准人：')) {
      result.approvedBy = normalized.slice('紙本核准人：'.length).trim();
      return;
    }
    if (normalized.startsWith('補登備註：')) {
      commentParts.push(normalized.slice('補登備註：'.length).trim());
      return;
    }
    if (normalized.startsWith('修正原補登：')) {
      result.correctedFromRequestId = normalized.slice('修正原補登：'.length).trim();
      return;
    }
    commentParts.push(normalized);
  });
  result.comment = commentParts.filter(Boolean).join('；');
  return result;
}

function parsePaperApprovalEmployeeIds(body = {}) {
  const values = [];
  const source = body.employeeIds || body.employee_ids;
  if (Array.isArray(source)) values.push(...source);
  else if (typeof source === 'string') values.push(...source.split(','));
  values.push(body.employeeId || body.employee_id || '');
  return Array.from(new Set(
    values
      .map((value) => String(value || '').trim())
      .filter(Boolean)
  ));
}

function escapeCsvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function buildCsvFromColumns(rows = [], columns = []) {
  const header = columns.map((column) => escapeCsvCell(column.label)).join(',');
  const body = rows.map((row) => columns.map((column) => {
    const value = typeof column.value === 'function' ? column.value(row) : row[column.value];
    return escapeCsvCell(value);
  }).join(','));
  return [header, ...body].join('\r\n');
}

function buildOvertimeRequestsCsv(rows = []) {
  return buildCsvFromColumns(rows, [
    { label: '申請單號', value: 'id' },
    { label: '員工工號', value: 'employeeId' },
    { label: '員工姓名', value: 'employeeName' },
    { label: '部門', value: 'employeeDepartment' },
    { label: '申請人工號', value: 'applicantId' },
    { label: '申請人姓名', value: 'applicantName' },
    { label: '開始時間', value: 'startText' },
    { label: '結束時間', value: 'endText' },
    { label: '時數', value: 'duration_hours' },
    { label: '狀態', value: 'statusText' },
    { label: '流程', value: 'approvalModeText' },
    { label: '主管', value: (row) => `${row.supervisorId || ''} ${row.supervisorName || ''}`.trim() },
    { label: '原因', value: 'reason' },
    { label: '建立時間', value: 'createdText' }
  ]);
}

function buildLeaveAlertsCsv(rows = []) {
  return buildCsvFromColumns(rows, [
    { label: '警示類型', value: 'alertText' },
    { label: '嚴重度', value: 'severity' },
    { label: '員工工號', value: 'employeeId' },
    { label: '員工姓名', value: 'employeeName' },
    { label: '部門', value: 'department' },
    { label: '假別', value: 'leaveTypeName' },
    { label: '請假開始', value: 'startText' },
    { label: '請假結束', value: 'endText' },
    { label: '請假時數', value: 'durationHours' },
    { label: '打卡紀錄', value: 'punchText' },
    { label: '請假單號', value: 'requestId' },
    { label: '說明', value: 'detail' }
  ]);
}

function buildOvertimeAlertsCsv(rows = []) {
  return buildCsvFromColumns(rows, [
    { label: '警示類型', value: 'alertText' },
    { label: '嚴重度', value: 'severity' },
    { label: '員工工號', value: 'employeeId' },
    { label: '員工姓名', value: 'employeeName' },
    { label: '部門', value: 'department' },
    { label: '開始時間', value: 'startText' },
    { label: '結束時間', value: 'endText' },
    { label: '申請單號', value: 'requestId' },
    { label: '時數', value: 'durationHours' },
    { label: '說明', value: 'detail' }
  ]);
}

function getAdminSecurityDatasets(includeDeviceLoginDiagnostics = false) {
  const employees = dbModule.loadEmployees();
  const employeeMap = new Map(employees.map((employee) => [employee.id, employee]));
  const employeeDevices = dbModule.loadEmployeeDevices().map((device) => mapEmployeeDeviceForDashboard(device, employeeMap));
  const recentBrowserPunchRange = recentTaipeiDateRange();
  const deviceLoginDiagnostics = {
    records: includeDeviceLoginDiagnostics ? dbModule.queryAuditLogs({ targetType: 'device_login',
      startTimestamp: recentBrowserPunchRange.startAt, endTimestamp: recentBrowserPunchRange.endAt, limit: 200
    }).map(mapDeviceLoginDiagnostic) : [],
    range: recentBrowserPunchRange,
    limit: 200
  };
  const recentBrowserPunches = dbModule.loadPunchRecords()
    .filter((record) => record.source === 'browser' && record.timestamp >= recentBrowserPunchRange.startAt && record.timestamp < recentBrowserPunchRange.endAt)
    .map((record) => {
      const employee = employeeMap.get(record.id) || null;
      const formatted = formatPunchRecord(record);
      const riskFlags = Array.isArray(record.risk_flags) ? record.risk_flags : [];
      return {
        employeeId: record.id,
        employeeName: employee?.name || '已刪除員工',
        employeeMissing: !employee,
        department: employee?.department || '',
        timestamp: record.timestamp,
        timestampText: new Date(record.timestamp).toLocaleString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' }),
        type: record.type,
        typeText: formatted.typeText,
        status: record.status,
        source: record.source,
        sourceText: formatted.sourceText,
        deviceId: record.device_id || '',
        deviceName: record.device_name || '',
        gpsStatus: record.gps_status || '',
        gpsAccuracy: record.gps_accuracy == null ? null : Number(record.gps_accuracy),
        locationText: formatLocationSummary({
          latitude: record.gps_lat,
          longitude: record.gps_lng,
          accuracy: record.gps_accuracy
        }),
        riskFlags
      };
    });
  const boundEmployeeIds = new Set(employeeDevices.map((device) => device.employee_id));
  return {
    settings: getBrowserSecuritySettings(),
    summary: {
      totalDevices: employeeDevices.length,
      boundEmployeeCount: boundEmployeeIds.size,
      unboundEmployeeCount: employees.filter((employee) => !boundEmployeeIds.has(employee.id)).length,
      recentPunchCount: recentBrowserPunches.length,
      riskyPunchCount: recentBrowserPunches.filter((item) => item.riskFlags.length > 0).length
    },
    employeeDevices,
    deviceLoginDiagnostics,
    recentBrowserPunchRange,
    recentBrowserPunchEmployees: groupBrowserPunches(recentBrowserPunches),
    recentBrowserPunches
  };
}

function buildEmployeeSecurityState(employee, session = null) {
  const settings = getEmployeeBrowserSecuritySettings(employee.id);
  const devices = dbModule.loadEmployeeDevices(employee.id);
  const currentDevice = session?.deviceId
    ? devices.find((device) => device.device_id === session.deviceId) || null
    : null;
  return {
    settings,
    browserPunchAllowed: dbModule.getBrowserPunchPermissions().allowed(employee.id),
    deviceBindingEnabled: settings.deviceBindingEnabled,
    maxDevicesPerEmployee: settings.maxDevicesPerEmployee,
    gpsRequiredOnPunch: settings.gpsRequiredOnPunch,
    maxGpsAccuracyMeters: settings.maxGpsAccuracyMeters,
    boundDeviceCount: devices.length,
    currentDeviceTrusted: !settings.deviceBindingEnabled || Boolean(currentDevice),
    currentDeviceName: currentDevice ? formatDeviceDisplayName(currentDevice) : (session?.deviceName || ''),
    currentDeviceLastSeenText: currentDevice?.last_seen_at
      ? new Date(currentDevice.last_seen_at).toLocaleString('zh-TW', { hour12: false })
      : '尚未綁定',
    currentDeviceLastLocationText: currentDevice?.last_gps_at
      ? formatLocationSummary({
          latitude: currentDevice.last_gps_lat,
          longitude: currentDevice.last_gps_lng,
          accuracy: currentDevice.last_gps_accuracy
        })
      : '尚未記錄 GPS'
  };
}

function getSettingsSnapshot() {
  return {
    adminPassword: getSettingValue('adminPassword', DEFAULT_ADMIN_PASSWORD),
    systemPassword: getSettingValue('systemPassword', DEFAULT_SYSTEM_PASSWORD),
    mainTitle: getSettingValue('mainTitle', DEFAULT_MAIN_TITLE),
    subtitle: getSettingValue('subtitle', DEFAULT_SUBTITLE),
    heroDescription: getSettingValue('browserHeroDescription', DEFAULT_BROWSER_HERO_DESCRIPTION)
  };
}

function getBrowserDisplaySettings() {
  const settings = getSettingsSnapshot();
  return {
    mainTitle: settings.mainTitle,
    subtitle: settings.subtitle,
    heroDescription: settings.heroDescription
  };
}

function formatDuration(ms) {
  if (!ms || ms < 1000) return '剛啟動';

  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (days) parts.push(`${days}天`);
  if (hours) parts.push(`${hours}小時`);
  if (minutes) parts.push(`${minutes}分鐘`);
  if (!days && !hours && parts.length < 2) parts.push(`${seconds}秒`);
  return parts.join(' ') || '剛啟動';
}

function getDatabaseFilePath() {
  return path.join(getUserDataPath(), 'app_data.db');
}

function getSystemHealthSnapshot() {
  const automationTasks = dbModule.loadAutomationTasks();
  const automationLog = dbModule.loadAutomationLog();
  const auditLogCount = dbModule.countAuditLogs();
  const auditArchiveCount = dbModule.countAuditArchives();
  const auditArchiveSettings = getAuditArchiveSettings();
  const automationExportSettings = getAutomationExportDirectorySettings();
  const databaseBackupSettings = getDatabaseBackupSettings();
  const externalApiSettings = getExternalApiAccessSettings();
  const desktopWindowAttached = Boolean(mainWindowRef && !mainWindowRef.isDestroyed?.());
  const startedAt = serverStartedAt || Date.now();
  const uptimeMs = Math.max(0, Date.now() - startedAt);
  const lastAutomationLog = automationLog[0] || null;

  return {
    status: serverInstance ? 'ok' : 'offline',
    statusText: serverInstance ? '運行中' : '未啟動',
    port: PORT,
    appVersion: app.getVersion(),
    startedAt,
    startedAtText: new Date(startedAt).toLocaleString('zh-TW', { hour12: false }),
    uptimeMs,
    uptimeText: formatDuration(uptimeMs),
    desktopWindowAttached,
    desktopWindowText: desktopWindowAttached ? '已連線' : '未連線',
    browserSessionCount: browserSessions.size,
    databasePath: getDatabaseFilePath(),
    employeeCount: dbModule.loadEmployees().length,
    boundDeviceCount: dbModule.loadEmployeeDevices().length,
    punchRecordCount: dbModule.loadPunchRecords().length,
    bellScheduleCount: dbModule.loadBellSchedules().length,
    bellHistoryCount: dbModule.loadBellHistory().length,
    customSoundCount: dbModule.loadCustomSounds().length,
    customThemeCount: dbModule.loadCustomThemes().length,
    automationTaskCount: automationTasks.length,
    enabledAutomationTaskCount: automationTasks.filter((task) => task.enabled).length,
    automationLogCount: automationLog.length,
    auditLogCount,
    auditArchiveCount,
    auditLogRetentionDays: auditArchiveSettings.retentionDays,
    automationExportDirectory: automationExportSettings.defaultDirectory,
    automationExportFallbackDirectory: automationExportSettings.fallbackDirectory,
    automationExportEffectiveDirectory: automationExportSettings.effectiveDirectory,
    automationExportUsingFallback: automationExportSettings.usingFallback,
    databaseBackupDirectory: databaseBackupSettings.defaultDirectory,
    databaseBackupFallbackDirectory: databaseBackupSettings.fallbackDirectory,
    databaseBackupEffectiveDirectory: databaseBackupSettings.effectiveDirectory,
    databaseBackupUsingFallback: databaseBackupSettings.usingFallback,
    databaseBackupRetentionCount: databaseBackupSettings.retentionCount,
    databaseBackupRecentCount: databaseBackupSettings.recentBackups.length,
    databaseEmergencyBackupRecentCount: databaseBackupSettings.recentEmergencyBackups.length,
    externalApiEnabled: externalApiSettings.enabled,
    externalApiKeyConfigured: externalApiSettings.keyConfigured,
    externalApiKeyCount: externalApiSettings.keyCount,
    externalApiEnabledKeyCount: externalApiSettings.enabledKeyCount,
    externalApiAuthMode: externalApiSettings.enabled ? 'api_key' : 'disabled',
    apiCount: API_ROUTE_CATALOG.length,
    systemPasswordSet: Boolean(getSettingValue('systemPassword', DEFAULT_SYSTEM_PASSWORD)),
    lastAutomationLog: lastAutomationLog
      ? {
          timestamp: lastAutomationLog.timestamp,
          timestampText: new Date(lastAutomationLog.timestamp).toLocaleString('zh-TW', { hour12: false }),
          status: lastAutomationLog.status,
          message: lastAutomationLog.message
        }
      : null
  };
}

function getAdminDatasets(session = {}) {
  const settings = getSettingsSnapshot();
  const employees = dbModule.loadEmployees();
  const employeeMap = new Map(employees.map((employee) => [employee.id, employee]));
  const canPeople = hasAnyAdminPermission(session, ['admin.people.view', 'admin.people.edit', 'admin.people.delete']);
  const canSecurity = hasAnyAdminPermission(session, ['admin.security.view', 'admin.security.manage', 'admin.security.password']);
  const canShifts = hasAdminPermission(session, 'admin.shifts.manage');
  const canManualPunch = hasAdminPermission(session, 'admin.manualPunch.create');
  const canReports = hasAnyAdminPermission(session, ['admin.reports.view', 'admin.reports.export']);
  const canLeaveReview = hasAdminPermission(session, 'admin.leave.review');
  const canLeavePaperCreate = hasAdminPermission(session, 'admin.leave.paperCreate');
  const canLeaveSettings = hasAdminPermission(session, 'admin.leave.settings');
  const canLeave = canLeaveReview || canLeavePaperCreate || canLeaveSettings;
  const canOvertimeView = hasAdminPermission(session, 'admin.overtime.view');
  const canOvertimePaperCreate = hasAdminPermission(session, 'admin.overtime.paperCreate');
  const canOvertime = canOvertimeView || canOvertimePaperCreate;
  const canSystem = hasAdminPermission(session, 'admin.system.manage');
  const canBells = hasAdminPermission(session, 'admin.bells.manage');
  const canThemes = hasAdminPermission(session, 'admin.themes.manage');
  const needsEmployees = canPeople || canSecurity || canManualPunch || canReports || canLeave || canOvertime;
  const needsShifts = canShifts || canManualPunch || canReports;
  const departments = (canPeople || canSecurity || canManualPunch || canReports || canLeave || canOvertime)
    ? dbModule.loadDepartments()
    : [];
  const customSounds = canBells
    ? dbModule.loadCustomSounds().map((sound) => ({
      ...sound,
      browserUrl: getBrowserMediaUrl(sound.path)
    }))
    : [];
  const customThemes = canThemes
    ? dbModule.loadCustomThemes().map((theme) => ({
      ...theme,
      styles: {
        ...THEME_STYLE_DEFAULTS,
        ...theme.styles,
        browserPageBgImage: getBrowserMediaUrl(theme.styles.pageBgImage),
        browserTitleBgImage: getBrowserMediaUrl(theme.styles.titleBgImage),
        browserClockBgImage: getBrowserMediaUrl(theme.styles.clockBgImage)
      }
    }))
    : [];

  return {
    employees: needsEmployees ? employees : [],
    departments,
    shifts: needsShifts ? dbModule.loadShifts() : [],
    recentManualPunches: canManualPunch ? dbModule.loadPunchRecords()
      .filter((record) => record.source === 'manual').slice(0, 50)
      .map((record) => buildPunchAttendanceRecord(record, employeeMap)) : [],
    greetings: canSystem ? dbModule.loadGreetings() : [],
    bellSchedules: canBells ? dbModule.loadBellSchedules() : [],
    bellHistory: canBells ? dbModule.loadBellHistory().map((history) => ({
      ...history,
      soundName: String(history.sound || '').split(/[\\/]/).pop() || history.sound
    })) : [],
    customSounds,
    specialEffects: canThemes ? dbModule.loadSpecialEffects() : [],
    themeSchedules: canThemes ? dbModule.loadThemeSchedules() : [],
    customThemes,
    // ★ [14] 子權限只取得職責所需資料；補登或制度設定權限不再連帶收到全部申請、原因與查核資料。
    leave: canLeave ? getAdminLeaveState(employees, {
      canReview: canLeaveReview,
      canPaperCreate: canLeavePaperCreate,
      canSettings: canLeaveSettings
    }) : null,
    overtime: canOvertime ? getAdminOvertimeState(employees, {
      canView: canOvertimeView,
      canPaperCreate: canOvertimePaperCreate
    }) : null,
    security: canSecurity ? { ...getAdminSecurityDatasets(hasAdminPermission(session, 'admin.security.view')), browserPunchPermissions: dbModule.getBrowserPunchPermissions().state(), requestHistorySettings: dbModule.getRequestHistory().state(), employeeBrowserSettings: hasAnyAdminPermission(session, ['admin.security.view', 'admin.security.manage']) ? dbModule.getEmployeeBrowserSettings().state() : null } : null,
    accountAccess: null,
    meals: hasAdminPermission(session, 'admin.meals.view') ? dbModule.getMeals().calendar() : null,
    settings: {
      mainTitle: canSystem ? settings.mainTitle : '',
      subtitle: canSystem ? settings.subtitle : '',
      heroDescription: canSystem ? settings.heroDescription : ''
    }
  };
}

function getDeveloperDatasets(session = {}) {
  const settings = getSettingsSnapshot();
  const externalApiSettings = getExternalApiAccessSettings();
  const auditLogs = dbModule.queryAuditLogs({ limit: 100 });
  const auditArchiveSettings = getAuditArchiveSettings();
  return {
    automationTasks: dbModule.loadAutomationTasks(),
    automationLog: dbModule.loadAutomationLog(),
    auditLogs,
    auditLogSummary: {
      total: dbModule.countAuditLogs(),
      defaultLimit: 100
    },
    auditArchive: {
      ...auditArchiveSettings,
      recentArchives: dbModule.loadAuditArchives(20).map(mapAuditArchiveRecord)
    },
    settings: {
      systemPasswordSet: Boolean(getSettingValue('systemPassword', DEFAULT_SYSTEM_PASSWORD)),
      developerImpersonationEnabled: isDeveloperImpersonationEnabled(),
      mainTitle: settings.mainTitle,
      subtitle: settings.subtitle,
      heroDescription: settings.heroDescription,
      externalApiEnabled: externalApiSettings.enabled,
      externalApiKeyConfigured: externalApiSettings.keyConfigured,
      externalApiAuthMode: externalApiSettings.enabled ? 'api_key' : 'disabled',
      externalApiKeyCount: externalApiSettings.keyCount,
      externalApiEnabledKeyCount: externalApiSettings.enabledKeyCount,
      externalApiKeys: externalApiSettings.keys,
      externalApiPermissions: externalApiSettings.permissions
    },
    employees: dbModule.loadEmployees().map(sanitizeEmployeeForProfile),
    accountAccess: buildAccountAccessState(),
    workspaceNavOrder: buildWorkspaceNavOrderState(session, { includeDefinitions: true }),
    automationExport: getAutomationExportDirectorySettings(),
    databaseBackup: getDatabaseBackupSettings(),
    attendanceExport: getAttendanceExportSettings(),
    systemHealth: getSystemHealthSnapshot(),
    apiCatalog: API_ROUTE_CATALOG
  };
}

function buildEmployeeDashboard(employee, session = null) {
  const now = Date.now(), weekWindow = punchHistoryWindow('recent7', now);
  const historyWindow = punchHistoryWindow(dbModule.getEmployeeBrowserSettings().forEmployee(employee.id).punchHistoryMode, now);
  const recentRecords = getEmployeeRecentRecords(employee.id, historyWindow);
  const weekRecords = getEmployeeRecentRecords(employee.id, weekWindow);
  const todayStart = Date.parse(`${new Date(now + 8 * 3600000).toISOString().slice(0, 10)}T00:00:00+08:00`);
  const todayRecordCount = weekRecords.filter((record) => record.timestamp >= todayStart).length;
  const validRecordCount = weekRecords.filter((record) => record.status !== '重複打卡').length;
  const nextPunchType = determinePunchType(employee.id) === 'in' ? '上班' : '下班';
  const currentShift = findShiftForDate();
  const leave = getEmployeeLeaveState(employee), overtime = getEmployeeOvertimeState(employee);
  const reviewCount = leave.supervisorQueueCount + overtime.supervisorQueueCount;

  return {
    role: 'employee',
    user: sanitizeEmployeeForProfile(employee),
    displaySettings: getBrowserDisplaySettings(),
    workspaceNavOrder: buildWorkspaceNavOrderState(session),
    employeeWorkspaceNav: buildEmployeeWorkspaceNavState(employee.id, session),
    summary: {
      todayRecordCount,
      validRecordCount,
      weekRecordCount: weekRecords.length,
      currentShiftName: currentShift?.name || '未設定',
      nextPunchType,
      lastPunch: recentRecords[0] || null
    },
    security: buildEmployeeSecurityState(employee, session),
    punchAction: {
      label: `現在打卡（預計${nextPunchType}）`,
      suggestedType: determinePunchType(employee.id),
      latestValidPunch: getLastValidPunch(employee.id) ? { employeeId: employee.id, timestamp: getLastValidPunch(employee.id).timestamp, type: getLastValidPunch(employee.id).type } : null,
      enabled: dbModule.getBrowserPunchPermissions().allowed(employee.id) && !session?.impersonation?.active && (!session?.realEmployeeId || session.realEmployeeId === employee.id)
    },
    leave,
    overtime,
    supervisorReview: { count: reviewCount, leaveCount: leave.supervisorQueueCount, overtimeCount: overtime.supervisorQueueCount,
      canUse: reviewCount > 0 || overtime.additionalWaitingCount > 0 || overtime.additionalBackupCount > 0 ||
        dbModule.getReviewSupervisors().rows().some((row) => row.supervisor_id === employee.id) ||
        dbModule.getConditionalOvertimeReview().state().reviewerIds.includes(employee.id) ||
        dbModule.getApprovedChanges().canEnterReview(employee.id) },
    meals: dbModule.getMeals().calendar({ employeeId: employee.id }),
    supervisorProxy: { count: dbModule.getSupervisors().assignedEmployees(employee.id).length,
      canView: dbModule.getSupervisors().assignedEmployees(employee.id).length > 0 && (isSupervisorSimulation(session) ||
        (['card', 'web_password'].includes(session?.authMethod) && !session?.impersonation?.active && (!session?.realEmployeeId || session.realEmployeeId === employee.id))),
      canUse: ['card', 'web_password'].includes(session?.authMethod) && !session?.impersonation?.active &&
        (!session?.realEmployeeId || session.realEmployeeId === employee.id) },
    punchHistoryWindow: historyWindow,
    recentRecords
  };
}

function getDayStartTimestamp(date = new Date()) {
  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);
  return dayStart.getTime();
}

function getDayEndTimestamp(date = new Date()) {
  const dayEnd = new Date(date);
  dayEnd.setHours(23, 59, 59, 999);
  return dayEnd.getTime();
}

function getBellScheduleDaySet(schedule = {}) {
  const values = Array.isArray(schedule.days)
    ? schedule.days
    : String(schedule.days || '').split(',');
  const days = values
    .map((value) => Number(String(value).trim()))
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 6);
  return new Set(days);
}

function getBellScheduleCandidateTimestamp(schedule = {}, baseDate = new Date()) {
  const [hours, minutes] = String(schedule.time || '').split(':').map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;

  const daySet = getBellScheduleDaySet(schedule);
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = new Date(baseDate);
    candidate.setDate(baseDate.getDate() + offset);
    candidate.setHours(hours, minutes, 0, 0);
    if (daySet.size && !daySet.has(candidate.getDay())) continue;
    if (candidate.getTime() > baseDate.getTime()) {
      return candidate.getTime();
    }
  }
  return null;
}

function getNextBellSchedule(bellSchedules = [], now = new Date()) {
  return bellSchedules
    .filter((schedule) => schedule.enabled)
    .map((schedule) => ({
      ...schedule,
      nextTimestamp: getBellScheduleCandidateTimestamp(schedule, now)
    }))
    .filter((schedule) => Number.isFinite(schedule.nextTimestamp))
    .sort((a, b) => a.nextTimestamp - b.nextTimestamp)[0] || null;
}

function buildAdminDashboardInsights(datasets, allRecords) {
  const now = new Date();
  const todayStart = getDayStartTimestamp(now);
  const todayEnd = getDayEndTimestamp(now);
  const todayText = formatLocalDate(now);
  const employeeMap = new Map(datasets.employees.map((employee) => [employee.id, employee]));
  const currentShift = findShiftForDate(now);
  const todayRecords = allRecords
    .filter((record) => record.timestamp >= todayStart && record.timestamp <= todayEnd)
    .map((record) => {
      const employee = employeeMap.get(record.id) || {};
      return {
        ...formatPunchRecord(record),
        employeeName: employee.name || '',
        employeeDepartment: employee.department || '',
        isNormal: isNormalPunchRecord(record),
        isAbnormal: isAbnormalPunchRecord(record)
      };
    });
  const normalRecords = todayRecords.filter((record) => record.isNormal);
  const abnormalRecords = todayRecords.filter((record) => record.isAbnormal);
  const normalEmployeeIds = [...new Set(normalRecords.map((record) => record.id).filter(Boolean))];
  const abnormalEmployeeIds = [...new Set(abnormalRecords.map((record) => record.id).filter(Boolean))];
  const failureLogs = dbModule.queryAuditLogs({
    startDate: todayText,
    endDate: todayText,
    action: 'punch',
    targetType: 'punch_record',
    success: '0',
    limit: 200
  })
    .filter((log) => {
      const failureCode = String(log.after_data?.failure_code || '').trim();
      if (['P002', 'P004', 'P103'].includes(failureCode)) return false;
      if (!failureCode && String(log.summary || '').includes('重複打卡')) return false;
      return true;
    })
    .map((log) => ({
      id: log.id,
      timestamp: log.timestamp,
      timestampText: new Date(log.timestamp).toLocaleString('zh-TW', { hour12: false }),
      actorId: log.actor_id || '',
      actorName: log.actor_name || '',
      targetId: log.target_id || '',
      summary: log.summary || '',
      reason: log.after_data?.failure_reason || log.after_data?.error_message || log.summary || '',
      failureCode: log.after_data?.failure_code || ''
    }));
  const nextBellSchedule = getNextBellSchedule(datasets.bellSchedules, now);

  return {
    generatedAt: now.getTime(),
    today: todayText,
    shifts: {
      current: currentShift || null,
      items: datasets.shifts
    },
    todayAttendance: {
      records: todayRecords,
      normalRecords,
      abnormalRecords,
      normalEmployeeIds,
      abnormalEmployeeIds,
      failureLogs
    },
    bells: {
      totalCount: datasets.bellSchedules.length,
      enabledCount: datasets.bellSchedules.filter((schedule) => schedule.enabled).length,
      nextSchedule: nextBellSchedule
        ? {
          ...nextBellSchedule,
          nextDateText: formatLocalDate(new Date(nextBellSchedule.nextTimestamp)),
          nextTimeText: formatLocalTime(new Date(nextBellSchedule.nextTimestamp))
        }
        : null,
      schedules: datasets.bellSchedules
    },
    greetings: {
      totalCount: datasets.greetings.length,
      items: datasets.greetings
    },
    themes: {
      customThemeCount: datasets.customThemes.length,
      customThemes: datasets.customThemes,
      themeSchedules: datasets.themeSchedules,
      specialEffects: datasets.specialEffects
    }
  };
}

function buildManagerDashboard(employee, session = {}) {
  const datasets = getAdminDatasets(session);
  const allRecords = getAllPunchRecords();
  const todayStart = getDayStartTimestamp();
  const todayRecords = allRecords.filter((record) => record.timestamp >= todayStart);
  const todayPunchCount = todayRecords.filter(isNormalPunchRecord).length;
  const todayPunchFailureCount = dbModule.countPunchFailureAuditLogsSince(todayStart, ['P002', 'P004', 'P103']);
  const todayAbnormalPunchCount = todayRecords.filter(isAbnormalPunchRecord).length + todayPunchFailureCount;
  const insights = buildAdminDashboardInsights(datasets, allRecords);
  const adminPermissions = getAdminPermissionsForSession(session);
  const adminSections = getAdminSectionAccess(session);
  const canAttendance = hasAnyAdminPermission(session, ['admin.reports.view', 'admin.manualPunch.create']);
  if (!canAttendance) insights.todayAttendance = { records: [], normalRecords: [], abnormalRecords: [], normalEmployeeIds: [], abnormalEmployeeIds: [], failureLogs: [] };
  const dashboardMetrics = buildDashboardMetrics(dbModule, (p) =>
    (!p.startsWith('admin.salary_advances.') || !session.impersonation?.active) && hasAdminPermission(session, p), {
    todayPunchCount: insights.todayAttendance.normalEmployeeIds.length, todayAbnormalPunchCount: canAttendance ? todayAbnormalPunchCount : 0,
    shiftCount: datasets.shifts.length, bellScheduleCount: `${insights.bells.enabledCount}/${insights.bells.totalCount}`,
    greetingCount: datasets.greetings.length, customThemeCount: datasets.customThemes.length
  });
  Object.assign(dashboardMetrics, dbModule.getDashboardMetrics().preferences(session.employeeId, dashboardMetrics.catalog));

  return {
    role: 'admin',
    dashboardMetrics,
    user: sanitizeEmployeeForProfile(employee),
    displaySettings: getBrowserDisplaySettings(),
    workspaceNavOrder: buildWorkspaceNavOrderState(session),
    permissions: {
      admin: adminPermissions,
      sections: adminSections
    },
    permissionCatalog: buildPermissionCatalog(),
    summary: {
      employeeCount: datasets.employees.length,
      shiftCount: datasets.shifts.length,
      todayPunchCount: canAttendance ? todayPunchCount : 0,
      todayAbnormalPunchCount: canAttendance ? todayAbnormalPunchCount : 0,
      bellScheduleCount: datasets.bellSchedules.length,
      greetingCount: datasets.greetings.length,
      customThemeCount: datasets.customThemes.length
    },
    suggestions: [
      { title: '人員與班別', description: '已整合人員名冊、CSV 匯入匯出、班別設定與手動補登。' },
      { title: '作息與問候', description: '可直接維護響鈴場景、聲音庫、問候語與主畫面標題。' },
      { title: '主題與特效', description: '節日特效、主題排程與自訂主題編輯器都能在瀏覽器操作。' }
    ],
    insights,
    datasets
  };
}

function buildDeveloperDashboard(employee, session = {}) {
  const datasets = getDeveloperDatasets(session);
  const enabledTaskCount = datasets.automationTasks.filter((task) => task.enabled).length;

  return {
    role: 'developer',
    user: sanitizeEmployeeForProfile(employee),
    displaySettings: getBrowserDisplaySettings(),
    workspaceNavOrder: buildWorkspaceNavOrderState(session, { includeDefinitions: true }),
    summary: {
      automationTaskCount: datasets.automationTasks.length,
      enabledTaskCount,
      automationLogCount: datasets.automationLog.length,
      activeSessionCount: browserSessions.size
    },
    suggestions: [
      { title: '立即任務', description: '保留 AI 系統控制核心，可執行匯出與刪除型自動化任務。' },
      { title: '排程觀測', description: '可直接維護每日、每週、每月排程，並查看執行紀錄。' },
      { title: '安全維護', description: '系統密碼變更與 API 入口巡檢集中在同一個儀表板。' }
    ],
    datasets
  };
}

function buildSystemAdminDashboard() {
  const employees = dbModule.loadEmployees();
  const accountAccess = buildAccountAccessState(employees);
  const accounts = accountAccess.accounts || [];
  const credentials = getSystemAdminCredentials();

  return {
    role: SYSTEM_ADMIN_ROLE,
    user: {
      ...buildSystemAdminProfile(),
      id: credentials.username
    },
    displaySettings: getBrowserDisplaySettings(),
    permissions: {
      admin: FULL_ADMIN_PERMISSION_CODES,
      sections: [{ id: 'security', label: '帳號權限管理', permissions: [] }]
    },
    permissionCatalog: buildPermissionCatalog(),
    summary: {
      employeeCount: accounts.length,
      adminAccountCount: accounts.filter((account) => account.access?.allowed_roles?.includes('admin')).length,
      developerAccountCount: accounts.filter((account) => account.access?.allowed_roles?.includes('developer')).length,
      customAccessCount: accounts.filter((account) => account.access?.source === 'explicit').length
    },
    datasets: {
      systemAdminAccount: {
        username: credentials.username
      },
      accountAccess,
      browserPunchPermissions: dbModule.getBrowserPunchPermissions().state(),
      employeeBrowserSettings: dbModule.getEmployeeBrowserSettings().state(),
      requestHistorySettings: dbModule.getRequestHistory().state()
    }
  };
}

function appendImpersonationState(dashboard, session) {
  if (!dashboard || !session?.impersonation?.active) return dashboard;
  return {
    ...dashboard,
    impersonation: {
      active: true,
      realRole: session.realRole || 'developer',
      realEmployeeId: session.realEmployeeId || session.employeeId,
      realEmployeeName: session.realEmployeeName || '',
      activeRole: session.role,
      activeEmployeeId: session.employeeId,
      targetEmployeeId: session.impersonation.targetEmployeeId || '',
      targetEmployeeName: session.impersonation.targetEmployeeName || ''
    }
  };
}

function appendDashboardMetadata(dashboard) {
  return {
    ...dashboard,
    appVersion: app.getVersion()
  };
}

function buildDashboardForSession(session) {
  if (isSystemAdminSession(session)) {
    return appendDashboardMetadata(browserAccounts.decorateDashboard(buildSystemAdminDashboard(session), session));
  }

  const employee = getEmployeeById(session.employeeId);
  if (!employee) {
    const employeeMissingError = new Error('登入帳號對應的員工資料已不存在，請重新登入。');
    employeeMissingError.statusCode = 401;
    throw employeeMissingError;
  }

  let dashboard;
  if (['workspace', 'password_change'].includes(session.role)) dashboard = browserAccounts.pendingDashboard(session);
  else if (session.role === 'employee') dashboard = buildEmployeeDashboard(employee, session);
  else if (session.role === 'admin') dashboard = buildManagerDashboard(employee, session);
  else if (session.role === 'developer') dashboard = buildDeveloperDashboard(employee, session);
  else throw createHttpError('不支援的工作台。', 403);
  return appendDashboardMetadata(browserAccounts.decorateDashboard(appendImpersonationState(dashboard, session), session));
}

function createHttpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function hasSupportCode(message) {
  return /^\[[A-Z]\d{3}\]/.test(String(message || '').trim());
}

function extractSupportCode(message) {
  const match = String(message || '').match(/\[([A-Z]\d{3})\]/);
  return match ? match[1] : '';
}

function cleanSupportCodeMessage(message) {
  return String(message || '')
    .replace(/^\[[A-Z]\d{3}\]\s*/, '')
    .replace(/請把錯誤代碼\s+[A-Z]\d{3}\s+告知管理者。?$/, '')
    .trim();
}

function withSupportCode(code, message) {
  return `[${code}] ${message} 請把錯誤代碼 ${code} 告知管理者。`;
}

function formatGenericPunchFailure(error, code = 'P299') {
  const message = String(error?.message || '未知錯誤').trim();
  if (hasSupportCode(message)) return message;
  return withSupportCode(code, `打卡失敗，系統無法完成紀錄。系統訊息：${message}`);
}

function getCredentialAuditMeta(value) {
  const text = String(value || '').trim();
  return {
    credential_input: text,
    input_length: text.length,
    input_suffix: text.length <= 4 ? text : text.slice(-4)
  };
}

function hashCardIdentifier(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return crypto
    .createHash('sha256')
    .update(`card-id:${text}`)
    .digest('hex');
}

function writePunchFailureAuditLog({
  request = null,
  employee = null,
  channel = 'browser',
  code = 'P299',
  reason = '',
  credentialValue = '',
  targetId = null,
  extra = {}
} = {}) {
  const channelLabel = channel === 'api'
    ? '外部裝置'
    : channel === 'desktop'
      ? '桌面端'
      : '瀏覽器';
  const normalizedReason = cleanSupportCodeMessage(reason) || '未知打卡錯誤';
  const credentialMeta = credentialValue === '' ? {} : getCredentialAuditMeta(credentialValue);
  const cardHash = credentialValue === '' ? '' : hashCardIdentifier(credentialValue);
  const session = request?.browserSession || null;

  writeAuditLog({
    actor_id: employee?.id || session?.employeeId || (channel === 'api' ? 'api' : null),
    actor_name: employee?.name || (channel === 'api' ? '外部裝置' : null),
    role: channel === 'browser' ? 'employee' : 'system',
    channel,
    action: 'punch',
    target_type: 'punch_record',
    target_id: targetId || employee?.id || session?.employeeId || null,
    summary: `${channelLabel}打卡失敗（${code}）：${normalizedReason}`,
    after_data: sanitizeAuditSnapshot({
      failure_code: code,
      failure_reason: normalizedReason,
      ...credentialMeta,
      ...(cardHash ? { card_hash: cardHash } : {}),
      employee_id: employee?.id || session?.employeeId || '',
      employee_name: employee?.name || '',
      device_id: session?.deviceId || '',
      device_name: session?.deviceName || '',
      ...extra
    }),
    success: false,
    ip_address: request ? getRequestIpAddress(request) : null,
    session_token_suffix: getSessionTokenSuffix(session?.token)
  });
  notifyDesktop('auditLogs', request?.browserSession ? getBrowserSyncMeta(request) : { origin: channel });
}

function findLatestPunchFailureCredentialSince(startTimestamp) {
  const normalizedStart = Math.max(0, Number(startTimestamp) || 0);
  const logs = dbModule.queryAuditLogs({
    action: 'punch',
    targetType: 'punch_record',
    success: 'false',
    limit: 200
  });
  const matchedLog = logs.find((log) => {
    if (Number(log.timestamp) < normalizedStart) return false;
    return Boolean(String(log.after_data?.credential_input || '').trim());
  });

  if (!matchedLog) return null;
  const cardNumber = String(matchedLog.after_data?.credential_input || '').trim();
  return {
    auditLogId: matchedLog.id,
    timestamp: matchedLog.timestamp,
    timestampText: new Date(matchedLog.timestamp).toLocaleString('zh-TW', { hour12: false }),
    channel: matchedLog.channel || '',
    failureCode: matchedLog.after_data?.failure_code || '',
    failureReason: matchedLog.after_data?.failure_reason || matchedLog.summary || '',
    cardNumber
  };
}

function buildEmployeeDeviceRecord(employeeId, deviceInfo, request, existingDevice = null, options = {}) {
  const now = Date.now();
  const location = options.location || null;
  return {
    employee_id: employeeId,
    device_id: deviceInfo.deviceId,
    device_name: deviceInfo.deviceName || existingDevice?.device_name || buildDefaultDeviceName(deviceInfo),
    device_token_hash: options.deviceTokenHash || existingDevice?.device_token_hash || null,
    platform: deviceInfo.platform || existingDevice?.platform || null,
    user_agent: request.headers['user-agent'] || existingDevice?.user_agent || null,
    created_at: existingDevice?.created_at || now,
    last_seen_at: now,
    last_ip: getRequestIpAddress(request),
    last_gps_lat: location?.latitude ?? existingDevice?.last_gps_lat ?? null,
    last_gps_lng: location?.longitude ?? existingDevice?.last_gps_lng ?? null,
    last_gps_accuracy: location?.accuracy ?? existingDevice?.last_gps_accuracy ?? null,
    last_gps_at: location?.capturedAt ?? existingDevice?.last_gps_at ?? null,
    status: 'active'
  };
}

function getEmployeeBrowserSecuritySettings(employeeId) {
  const settings = getBrowserSecuritySettings();
  return employeeId ? { ...settings, maxDevicesPerEmployee: dbModule.getEmployeeBrowserSettings().forEmployee(employeeId).effectiveDeviceLimit } : settings;
}

function writeDeviceLoginDiagnostic(request, { stage, success, error, employee = null } = {}) {
  // Diagnostics must never turn a successful binding into a failed response that loses its token.
  try {
    const data = buildDeviceLoginDiagnostic({ request, employee, stage, success, error,
      settings: getEmployeeBrowserSecuritySettings(employee?.id),
      boundDeviceCount: employee ? dbModule.loadEmployeeDevices(employee.id).length : 0 });
    dbModule.addAuditLog({ timestamp: Date.now(), actor_id: data.employeeId || null,
      actor_name: data.employeeName || null, channel: 'browser', action: data.stage,
      target_type: 'device_login', target_id: data.employeeId || null,
      summary: success ? '裝置登入診斷：驗證成功。' : `裝置登入診斷：${data.failureCode}。`,
      after_data: data, success: success === true, ip_address: data.ipAddress || null });
  } catch {
    console.warn('[安全診斷] 無法寫入裝置登入紀錄；原登入結果不變。');
  }
}

function authorizeEmployeeDeviceForLogin(employee, request, deviceInfo = {}, options = {}) {
  const securitySettings = getEmployeeBrowserSecuritySettings(employee.id);
  const devices = dbModule.loadEmployeeDevices(employee.id);
  request.deviceAuthorization = { originalDeviceId: deviceInfo.deviceId || '', canonicalDeviceId: '',
    boundDeviceCountBefore: devices.length, boundDeviceCountAfter: devices.length, bindingOutcome: 'blocked',
    tokenVerification: 'not_required', tokenCandidateCount: tokenCandidates(deviceInfo).length };
  if (!securitySettings.deviceBindingEnabled) {
    request.deviceAuthorization.bindingOutcome = 'disabled';
    return { securitySettings, deviceRecord: null, issuedDeviceToken: null, boundDeviceCount: devices.length, newlyBound: false };
  }
  const proof = verifyDeviceProof(devices, deviceInfo);
  request.deviceAuthorization.tokenVerification = proof.verification;
  if (proof.verification === 'ambiguous') {
    throw createHttpError(withSupportCode('P217', '找到多個不同綁定的有效憑證，請由管理者確認要恢復的原裝置。'), 403);
  }
  if (proof.device) {
    const recovered = deviceInfo.deviceId !== proof.device.device_id || deviceInfo.deviceToken !== proof.token;
    deviceInfo.deviceId = proof.device.device_id;
    request.deviceIdentityRecovered = recovered;
    Object.assign(request.deviceAuthorization, { canonicalDeviceId: deviceInfo.deviceId, bindingOutcome: recovered ? 'recovered' : 'existing' });
    const updatedDevice = buildEmployeeDeviceRecord(employee.id, deviceInfo, request, proof.device);
    if (!options.dryRun) dbModule.saveEmployeeDevice(updatedDevice);
    return { securitySettings, deviceRecord: updatedDevice, issuedDeviceToken: null, verifiedDeviceToken: proof.token,
      identityRecovered: recovered, boundDeviceCount: devices.length, newlyBound: false };
  }
  if (!deviceInfo.deviceId) {
    throw createHttpError(withSupportCode('P211', '此帳號已啟用裝置綁定，請使用支援本地儲存的瀏覽器登入。'), 400);
  }
  if (devices.some((row) => row.device_id === deviceInfo.deviceId)) {
    throw createHttpError(withSupportCode('P212', '此裝置缺少有效綁定憑證，請使用原綁定裝置或申請管理者確認恢復原裝置。'), 403);
  }
  if (deviceInfo.localStorageStatus === 'unavailable' && deviceInfo.cookieStorageStatus === 'unavailable') {
    throw createHttpError(withSupportCode('P216', '無法保存裝置綁定資料，請允許此網站使用網站資料或 Cookie 後再登入。'), 400);
  }
  if (devices.length >= securitySettings.maxDevicesPerEmployee) {
    throw createHttpError(withSupportCode('P213', `此裝置尚未綁定，已達每人 ${securitySettings.maxDevicesPerEmployee} 台上限；請使用已綁定裝置，或申請管理者確認恢復原裝置。`), 403);
  }
  if (options.dryRun) return { securitySettings, deviceRecord: null, boundDeviceCount: devices.length, newlyBound: false };
  const issuedDeviceToken = crypto.randomBytes(32).toString('hex');
  const deviceRecord = buildEmployeeDeviceRecord(employee.id, deviceInfo, request, null, { deviceTokenHash: hashDeviceToken(issuedDeviceToken) });
  dbModule.saveEmployeeDevice(deviceRecord);
  Object.assign(request.deviceAuthorization, { canonicalDeviceId: deviceInfo.deviceId, bindingOutcome: 'new', boundDeviceCountAfter: devices.length + 1 });
  return { securitySettings, deviceRecord, issuedDeviceToken, boundDeviceCount: devices.length + 1, newlyBound: true };
}

// Sensitive employee actions must not continue on a removed binding or create a replacement binding.
function validateBoundEmployeeDevice(session) {
  if (!getBrowserSecuritySettings().deviceBindingEnabled) return;
  const employeeId = session?.realEmployeeId || session?.employeeId;
  if (!session?.deviceId || !dbModule.getEmployeeDevice(employeeId, session.deviceId)) {
    throw createHttpError(withSupportCode('P215', '此登入的綁定裝置已不存在，請重新登入。'), 403);
  }
}

function validateEmployeeSessionDevice(session, request) {
  const securitySettings = getBrowserSecuritySettings();
  if (!securitySettings.deviceBindingEnabled || session?.role !== 'employee') {
    return { securitySettings, deviceRecord: null };
  }
  if (session?.impersonation?.active && session?.realRole === 'developer') {
    return { securitySettings, deviceRecord: null };
  }

  if (!session?.deviceId) {
    throw createHttpError(withSupportCode('P214', '目前 Session 缺少綁定裝置資訊，請重新登入。'), 401);
  }

  const deviceRecord = dbModule.getEmployeeDevice(session.employeeId, session.deviceId);
  if (!deviceRecord) {
    throw createHttpError(withSupportCode('P215', '此帳號的綁定裝置已被解除，請重新登入。'), 403);
  }

  const updatedDevice = buildEmployeeDeviceRecord(session.employeeId, {
    deviceId: session.deviceId,
    deviceName: session.deviceName,
    platform: session.devicePlatform,
    browserName: session.deviceBrowserName
  }, request, deviceRecord);
  dbModule.saveEmployeeDevice(updatedDevice);

  return {
    securitySettings,
    deviceRecord: updatedDevice
  };
}

function validatePunchLocationPayload(locationPayload, securitySettings) {
  const normalizedLocation = normalizeBrowserLocation(locationPayload);
  if (!securitySettings.gpsRequiredOnPunch && !normalizedLocation) {
    return {
      normalizedLocation: null,
      gpsStatus: 'optional'
    };
  }

  if (!normalizedLocation) {
    throw createHttpError(withSupportCode('P221', '遠端打卡需要可用的 GPS 定位資訊，請開啟定位權限後再試一次。'), 400);
  }

  const locationAgeMs = Math.max(0, Date.now() - normalizedLocation.capturedAt);
  if (locationAgeMs > 2 * 60 * 1000) {
    throw createHttpError(withSupportCode('P222', 'GPS 定位已過期，請重新取得定位後再打卡。'), 400);
  }

  if (normalizedLocation.accuracy > securitySettings.maxGpsAccuracyMeters) {
    throw createHttpError(withSupportCode('P223', `目前 GPS 精度約 ±${Math.round(normalizedLocation.accuracy)} 公尺，超過系統允許的 ±${securitySettings.maxGpsAccuracyMeters} 公尺，請移動到收訊較好的地方後再試。`), 400);
  }

  const riskFlags = [];
  if (normalizedLocation.accuracy > securitySettings.maxGpsAccuracyMeters * 0.75) {
    riskFlags.push('gps_accuracy_warning');
  }

  return {
    normalizedLocation,
    gpsStatus: 'captured',
    riskFlags
  };
}

function updateEmployeeDeviceLocation(employeeId, deviceRecord, request, location = null) {
  if (!deviceRecord) return null;
  const updatedDevice = buildEmployeeDeviceRecord(employeeId, {
    deviceId: deviceRecord.device_id,
    deviceName: deviceRecord.device_name,
    platform: deviceRecord.platform
  }, request, deviceRecord, { location });
  dbModule.saveEmployeeDevice(updatedDevice);
  return updatedDevice;
}

function createBrowserSession(role, employeeId, metadata = {}) {
  for (const [existingToken, session] of browserSessions) {
    if (Date.now() - (session.authenticatedAt || session.createdAt) > 12 * 60 * 60 * 1000) browserAccounts.revoke(existingToken);
  }
  const token = crypto.randomBytes(24).toString('hex');
  const realRole = metadata.realRole || role;
  const realEmployeeId = metadata.realEmployeeId || employeeId;
  browserSessions.set(token, {
    token,
    syncSource: Symbol('browser sync source'),
    role,
    employeeId,
    realRole,
    realEmployeeId,
    realEmployeeName: metadata.realEmployeeName || '',
    impersonation: metadata.impersonation || null,
    authMethod: metadata.authMethod,
    credentialRevision: metadata.credentialRevision,
    cardSignature: metadata.cardSignature,
    systemSignature: metadata.systemSignature,
    createdAt: Date.now(),
    authenticatedAt: metadata.authenticatedAt || Date.now(),
    deviceId: metadata.deviceId || null,
    deviceName: metadata.deviceName || null,
    devicePlatform: metadata.devicePlatform || null,
    deviceBrowserName: metadata.deviceBrowserName || null,
    ipAddress: metadata.ipAddress || null,
    userAgent: metadata.userAgent || null
  });
  return token;
}

function getBrowserSessionFromRequest(request) {
  const authHeader = request.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return null;
  return browserSessions.get(token) || null;
}

function extractExternalApiKey(request) {
  const directHeaderKey = String(request.headers['x-api-key'] || '').trim();
  if (directHeaderKey) return directHeaderKey;

  const authHeader = String(request.headers.authorization || '').trim();
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }

  const queryKey = String(request.query?.apiKey || request.query?.api_key || '').trim();
  if (queryKey) return queryKey;

  return String(request.body?.apiKey || request.body?.api_key || '').trim();
}

function getExternalApiPermissionForRequest(request) {
  const pathText = request.route?.path;
  if (typeof pathText !== 'string') return '';
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  if (method === 'GET' && businessReader.routes.some(route => route.path === pathText)) return businessReader.SCOPE;
  if (method === 'POST' && pathText === '/api/employees/upsert') return 'employees.write';
  if (method === 'GET' && (pathText === '/api/employees' || pathText === '/api/employees/:id')) return 'employees';
  if (method === 'GET' && (
    pathText === '/api/records' ||
    pathText === '/api/records/range' ||
    pathText === '/api/records/employee/:id' ||
    pathText === '/api/attendance/report'
  )) return 'attendance';
  if (method === 'GET' && (
    pathText === '/api/leave-types' ||
    pathText === '/api/leave-requests' ||
    pathText === '/api/leave/requests'
  )) return 'leave';
  if (method === 'GET' && (
    pathText === '/api/overtime-requests' ||
    pathText === '/api/overtime/requests'
  )) return 'overtime';
  if (method === 'POST' && pathText === '/api/punch') return 'punch';
  if (method === 'GET' && pathText === '/api/salary-advance-requests') return 'salary_advances';
  return '';
}

function requireExternalApiAccess(request, response, next) {
  response.setHeader('Cache-Control', 'no-store');
  const settings = getExternalApiAccessSettings();
  if (!settings.enabled) {
    response.status(403).json({ success: false, error: withSupportCode('P091', '外部 API 功能目前已停用。') });
    return;
  }

  if (!settings.keyConfigured) {
    response.status(503).json({ success: false, error: withSupportCode('P092', '外部 API 已啟用，但尚未設定 API 金鑰。') });
    return;
  }

  const providedKey = extractExternalApiKey(request);
  const apiKeyRecord = providedKey
    ? dbModule.getExternalApiKeyByHash(hashExternalApiKey(providedKey))
    : null;
  if (!providedKey || !apiKeyRecord) {
    response.setHeader('WWW-Authenticate', 'Bearer realm="TanChin External API"');
    response.status(401).json({ success: false, error: withSupportCode('P093', 'API 金鑰無效，或尚未提供 API 金鑰。') });
    return;
  }
  if (!apiKeyRecord.enabled) {
    response.status(403).json({ success: false, error: withSupportCode('P094', '這組 API Key 目前已停用。') });
    return;
  }

  const requiredPermission = getExternalApiPermissionForRequest(request);
  const permissions = normalizeExternalApiPermissions(apiKeyRecord.permissions);
  if (!requiredPermission || businessReader.incompatible(permissions) || !permissions.includes(requiredPermission)) {
    const permissionLabel = EXTERNAL_API_PERMISSION_DEFINITIONS.find((item) => item.code === requiredPermission)?.label || requiredPermission;
    response.status(403).json({ success: false, error: withSupportCode('P095', `這組 API Key 未開放「${permissionLabel}」權限。`) });
    return;
  }

  dbModule.updateExternalApiKeyUsage({
    keyId: apiKeyRecord.id,
    usedAt: Date.now(),
    ipAddress: getRequestIpAddress(request)
  });
  request.externalApiKey = formatExternalApiKeyForDashboard(apiKeyRecord);

  next();
}

function requireBrowserSession(request, response, next) {
  return browserAccounts.requireSession(request, response, next);
}

function requireBrowserRole(...roles) {
  return (request, response, next) => {
    const session = request.browserSession;
    if (!session || !roles.includes(session.role)) {
      response.status(403).json({ success: false, error: withSupportCode('P231', '目前登入角色沒有這個操作權限。') });
      return;
    }
    next();
  };
}

function requireAdminPermission(...permissionCodes) {
  return (request, response, next) => {
    const session = request.browserSession;
    if (!session || session.role !== 'admin') {
      response.status(403).json({ success: false, error: withSupportCode('P231', '目前登入角色沒有這個操作權限。') });
      return;
    }
    if (permissionCodes.length && !permissionCodes.every((code) => hasAdminPermission(session, code))) {
      response.status(403).json({ success: false, error: withSupportCode('P232', '這個管理者帳號尚未被授權使用此功能。') });
      return;
    }
    next();
  };
}

function requireAnyAdminPermission(...permissionCodes) {
  return (request, response, next) => {
    const session = request.browserSession;
    if (!session || session.role !== 'admin') {
      response.status(403).json({ success: false, error: withSupportCode('P231', '目前登入角色沒有這個操作權限。') });
      return;
    }
    if (permissionCodes.length && !hasAnyAdminPermission(session, permissionCodes)) {
      response.status(403).json({ success: false, error: withSupportCode('P232', '這個管理者帳號尚未被授權使用此功能。') });
      return;
    }
    next();
  };
}

function requireAccountAccessManagement(request, response, next) {
  const session = request.browserSession;
  if (!session) {
    response.status(401).json({ success: false, error: withSupportCode('P230', '請先登入瀏覽器入口後再操作。') });
    return;
  }
  if (isSystemAdminSession(session)) {
    next();
    return;
  }
  if ((session.realRole || session.role) === 'developer') {
    next();
    return;
  }
  response.status(403).json({ success: false, error: withSupportCode('P232', '只有系統管理者或開發人員可以操作帳號權限管理。') });
}

function requireDeveloperIdentity(request, response, next) {
  const session = request.browserSession;
  if (!session || (session.realRole || session.role) !== 'developer') {
    response.status(403).json({ success: false, error: '只有開發人員登入狀態可以使用開發人員身份切換。' });
    return;
  }
  next();
}

function broadcastBrowserDataUpdate(type, meta = {}, recipient = null) {
  // Only a per-connection echo flag leaves the server. Never forward request metadata.
  const event = { type, timestamp: Date.now(), origin: syncOrigin(meta) };

  browserEventClients.forEach((client, clientId) => {
    const session = browserSessions.get(client.token);
    // Check the fixed login lifetime before every delivery, without repeating
    // credential/role database reads. Heartbeats retain their full validation.
    if (session && browserAccounts.sessionExpired(session, event.timestamp)) {
      browserAccounts.revoke(client.token);
      return;
    }
    if (!browserSessions.has(client.token)) {
      clearInterval(client.heartbeat);
      browserEventClients.delete(clientId);
      try { client.response.end(); } catch (error) { /* noop */ }
      return;
    }
    if (recipient && session.employeeId !== recipient) return;

    try {
      const payload = JSON.stringify({ ...event, self: Boolean(meta.source && client.source === meta.source) });
      client.response.write(`data: ${payload}\n\n`);
    } catch (error) {
      clearInterval(client.heartbeat);
      browserEventClients.delete(clientId);
      try { client.response.end(); } catch (closeError) { /* noop */ }
    }
  });
}

function syncOrigin(meta) {
  return ['browser', 'desktop', 'system'].includes(meta.origin) ? meta.origin : 'system';
}

function notifyDesktop(type, meta = {}) {
  if (mainWindowRef) {
    mainWindowRef.webContents.send('data-updated', { type, origin: syncOrigin(meta) });
  }
  broadcastBrowserDataUpdate(type, meta);
  // Leave/calendar edits can reopen the independent overtime review in the same transaction.
  if (type === 'leaveRequests' || type === 'attendanceCalendar') {
    broadcastBrowserDataUpdate('overtimeRequests', meta);
    if (mainWindowRef) mainWindowRef.webContents.send('data-updated', { type: 'overtimeRequests', origin: syncOrigin(meta) });
  }
}

function getBrowserSyncMeta(request) {
  return {
    origin: 'browser',
    source: request?.browserSession?.syncSource
  };
}

function isValidDateObject(value) {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function sanitizeFileNameSegment(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildExportFileName(prefix, startDate, endDate, rangeLabel = '') {
  const exportDate = formatLocalDate(new Date());
  if (isValidDateObject(startDate) && isValidDateObject(endDate)) {
    const dataRange = `${formatLocalDate(startDate)}~${formatLocalDate(endDate)}`;
    return `${prefix}_資料(${dataRange})_匯出日期${exportDate}.csv`;
  }

  const safeRangeLabel = sanitizeFileNameSegment(rangeLabel || '全部資料');
  return `${prefix}_${safeRangeLabel}_匯出日期${exportDate}.csv`;
}

function normalizeEmployee(employee) {
  return {
    id: String(employee.id || '').trim(),
    name: String(employee.name || '').trim(),
    gender: String(employee.gender || '').trim(),
    nationality: String(employee.nationality || '').trim(),
    department: String(employee.department || '').trim(),
    job_title: String(employee.job_title || '').trim(),
    card: String(employee.card || '').trim(),
    password: String(employee.password || '').trim(),
    national_id: String(employee.national_id || '').trim(),
    birth_date: String(employee.birth_date || '').trim(),
    hire_date: String(employee.hire_date || '').trim(),
    termination_date: String(employee.termination_date || '').trim(),
    notes: String(employee.notes || '').trim(),
    bank_account: String(employee.bank_account || '').trim(),
    mobile_phone: String(employee.mobile_phone || '').trim(),
    emergency_contact: String(employee.emergency_contact || '').trim(),
    emergency_phone: String(employee.emergency_phone || '').trim(),
    contact_address: String(employee.contact_address || '').trim(),
    registered_address: String(employee.registered_address || '').trim(),
    family_status: String(employee.family_status || '').trim()
  };
}

// ★ [ERP-SYNC] 外部人員同步：把 ERP 送來的單筆資料正規化成「有送才算」的欄位集合。
// 只接受 employees 資料表既有欄位（含 camelCase 別名）；沒送或送 null 的欄位不變更。
function normalizeExternalEmployeeUpsertItem(raw = {}) {
  const providedFields = {};
  for (const definition of EXTERNAL_EMPLOYEE_FIELD_DEFINITIONS) {
    const candidateKeys = [definition.key, ...(definition.alias || [])];
    const matchedKey = candidateKeys.find(
      (key) => Object.prototype.hasOwnProperty.call(raw, key) && raw[key] != null
    );
    if (matchedKey === undefined) continue;
    providedFields[definition.key] = String(raw[matchedKey] ?? '').trim();
  }
  return providedFields;
}

function normalizeDepartmentPayload(department = {}, index = 0) {
  return {
    id: String(department.id || '').trim(),
    name: String(department.name || '').trim(),
    description: String(department.description || '').trim(),
    enabled: department.enabled !== false && department.enabled !== 0 && department.enabled !== '0' && department.enabled !== 'false',
    display_order: Number(department.display_order ?? department.displayOrder ?? index * 10) || 0
  };
}

function getEnabledDepartmentNameSet(departments = dbModule.loadDepartments()) {
  return new Set((departments || [])
    .filter((department) => department.enabled !== false)
    .map((department) => String(department.name || '').trim())
    .filter(Boolean));
}

function isDefaultRouteDepartment(department) {
  return ['*', '全部', '預設'].includes(String(department || '').trim());
}

function validateDepartmentNamesForEmployees(employees = [], departments = dbModule.loadDepartments()) {
  const enabledDepartmentNames = getEnabledDepartmentNameSet(departments);
  if (!enabledDepartmentNames.size) {
    throw createHttpError('請先在人員資料的「部門設定」建立並啟用至少一個部門。', 400);
  }
  const invalidEmployees = (employees || []).filter((employee) => {
    const department = String(employee.department || '').trim();
    return !department || !enabledDepartmentNames.has(department);
  });
  if (invalidEmployees.length) {
    const names = invalidEmployees
      .slice(0, 8)
      .map((employee) => `${employee.id || '-'} ${employee.name || ''}：${employee.department || '未設定部門'}`.trim())
      .join('、');
    throw createHttpError(`員工部門必須來自已啟用的部門設定，請先修正：${names}`, 400);
  }
}

function normalizeGreeting(greeting) {
  return {
    id: String(greeting.id || `greeting_${Date.now()}`),
    type: greeting.type === 'out' ? 'out' : 'in',
    message: String(greeting.message || '').trim(),
    employee_id: greeting.employee_id ? String(greeting.employee_id).trim() : null
  };
}

function normalizeBellSchedule(schedule) {
  const activeDays = Array.isArray(schedule.days)
    ? schedule.days
    : String(schedule.days || '').split(',').map((value) => value.trim()).filter(Boolean);

  return {
    id: String(schedule.id || `schedule_${Date.now()}`),
    title: String(schedule.title || '').trim(),
    time: String(schedule.time || '').trim(),
    days: activeDays.join(','),
    sound: String(schedule.sound || '').trim(),
    duration: Number(schedule.duration) || 5,
    enabled: normalizeBoolean(schedule.enabled)
  };
}

function normalizeSpecialEffect(effect) {
  return {
    id: String(effect.id || `effect_${Date.now()}`),
    name: String(effect.name || '').trim(),
    prefix: String(effect.prefix || '').trim(),
    suffix: String(effect.suffix || '').trim(),
    start_date: String(effect.start_date || '').trim(),
    end_date: String(effect.end_date || '').trim(),
    enabled: normalizeBoolean(effect.enabled)
  };
}

function normalizeThemeSchedule(schedule) {
  return {
    id: String(schedule.id || `theme_schedule_${Date.now()}`),
    name: String(schedule.name || '').trim(),
    theme_name: String(schedule.theme_name || 'default').trim() || 'default',
    start_date: String(schedule.start_date || '').trim(),
    end_date: String(schedule.end_date || '').trim(),
    enabled: normalizeBoolean(schedule.enabled)
  };
}

function normalizeThemeStyles(styles = {}) {
  const nextStyles = { ...THEME_STYLE_DEFAULTS, ...styles };
  delete nextStyles.browserPageBgImage;
  delete nextStyles.browserTitleBgImage;
  delete nextStyles.browserClockBgImage;
  nextStyles.blinkEnabled = normalizeBoolean(nextStyles.blinkEnabled);
  nextStyles.pageBgImage = nextStyles.pageBgImage || '';
  nextStyles.titleBgImage = nextStyles.titleBgImage || '';
  nextStyles.clockBgImage = nextStyles.clockBgImage || '';
  return nextStyles;
}

function normalizeCustomTheme(theme) {
  return {
    id: String(theme.id || `custom_${Date.now()}`),
    name: String(theme.name || '').trim(),
    styles: normalizeThemeStyles(theme.styles)
  };
}

function normalizeAutomationTask(task) {
  const requestedTaskType = String(task.task_type || 'export');
  const taskType = ['export', 'delete', 'backup'].includes(requestedTaskType) ? requestedTaskType : 'export';
  const target = taskType === 'backup' ? 'database_full' : String(task.target || 'last_week_records');
  const normalizedExportTemplate = normalizeAttendanceExportTemplateId(task.export_template);
  return {
    id: String(task.id || `auto_task_${Date.now()}`),
    frequency: String(task.frequency || 'immediate'),
    day: String(task.day || ''),
    time: String(task.time || ''),
    task_type: taskType,
    target,
    export_template: isAttendanceExportTarget(target) && taskType === 'export'
      // ★ [15] 手動報表專用的加班明細不可繞過 UI 存成自動化模板，以免欄位存在但自動任務沒有加班資料列。
      ? (AUTOMATION_ATTENDANCE_EXPORT_TEMPLATE_IDS.has(normalizedExportTemplate)
        ? normalizedExportTemplate
        : DEFAULT_ATTENDANCE_EXPORT_TEMPLATE_ID)
      : DEFAULT_ATTENDANCE_EXPORT_TEMPLATE_ID,
    export_directory: ['export', 'backup'].includes(taskType)
      ? String(task.export_directory || '').trim()
      : '',
    enabled: normalizeBoolean(task.enabled)
  };
}

const AUDIT_MASKED_KEYS = new Set([
  'password',
  'newPassword',
  'currentPassword',
  'currentSystemPassword',
  'secret',
  'card',
  'device_token_hash',
  'bank_account',
  'national_id',
  'mobile_phone',
  'emergency_phone'
]);

function maskAuditValue(key, value) {
  if (value == null) return value;
  if (!AUDIT_MASKED_KEYS.has(key)) return value;
  const text = String(value).trim();
  if (!text) return '';
  if (key.toLowerCase().includes('password') || key === 'secret') return '[已遮罩]';
  if (text.length <= 4) return '[已遮罩]';
  return `${text.slice(0, 2)}***${text.slice(-2)}`;
}

function sanitizeAuditSnapshot(value, key = '') {
  if (value == null) return value;
  if (Array.isArray(value)) {
    if (value.length > 10) {
      return {
        count: value.length,
        preview: value.slice(0, 10).map((item) => sanitizeAuditSnapshot(item, key)),
        truncated: true
      };
    }
    return value.map((item) => sanitizeAuditSnapshot(item, key));
  }
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [entryKey, sanitizeAuditSnapshot(entryValue, entryKey)])
    );
  }
  return maskAuditValue(key, value);
}

function getRequestIpAddress(request) {
  const forwarded = String(request.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || request.socket?.remoteAddress || null;
}

function getSessionTokenSuffix(token) {
  const value = String(token || '').trim();
  return value ? value.slice(-8) : null;
}

function writeAuditLog(entry) {
  try {
    dbModule.addAuditLog({
      timestamp: Date.now(),
      ...entry
    });
  } catch (error) {
    console.error('[稽核] 寫入操作稽核紀錄失敗:', error.message);
  }
}

function buildBrowserAuditLogEntry(request, entry) {
  const session = request?.browserSession || null;
  const actorId = session?.realEmployeeId || session?.employeeId || null;
  const actor = actorId ? getEmployeeById(actorId) : null;
  const role = session?.impersonation?.active
    ? `${session.realRole || 'developer'}:${session.role}`
    : session?.role;
  return {
    batchId: Array.isArray(request?.body?.employeeIds) && request.body.employeeIds.length > 1
      ? (request.notificationBatchId ||= crypto.randomUUID()) : null,
    timestamp: Date.now(),
    actor_id: entry.actor_id ?? actorId,
    actor_name: entry.actor_name ?? actor?.name ?? session?.realEmployeeName ?? null,
    role: entry.role ?? role ?? null,
    channel: entry.channel ?? 'browser',
    action: entry.action || 'update',
    target_type: entry.target_type || null,
    target_id: entry.target_id || null,
    summary: entry.summary || '',
    before_data: sanitizeAuditSnapshot(entry.before_data),
    after_data: sanitizeAuditSnapshot(entry.after_data),
    success: entry.success !== false,
    ip_address: entry.ip_address ?? getRequestIpAddress(request),
    session_token_suffix: entry.session_token_suffix ?? getSessionTokenSuffix(session?.token)
  };
}

function writeBrowserAuditLog(request, entry) {
  writeAuditLog(buildBrowserAuditLogEntry(request, entry));
  if (request) {
    notifyDesktop('auditLogs', getBrowserSyncMeta(request));
  }
}

function buildAuditArchiveFilePayload(logs = []) {
  const normalizedLogs = Array.isArray(logs) ? logs : [];
  const lines = normalizedLogs.map((log) => JSON.stringify({
    id: log.id,
    timestamp: log.timestamp,
    actor_id: log.actor_id,
    actor_name: log.actor_name,
    role: log.role,
    channel: log.channel,
    action: log.action,
    target_type: log.target_type,
    target_id: log.target_id,
    summary: log.summary,
    before_data: log.before_data,
    after_data: log.after_data,
    success: log.success,
    ip_address: log.ip_address,
    session_token_suffix: log.session_token_suffix
  }));
  const content = lines.length ? `${lines.join('\n')}\n` : '';
  const checksum = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  return { content, checksum };
}

function archiveAuditLogGroup(logs, settings, createdAt, batchId) {
  const firstLog = logs[0];
  const lastLog = logs[logs.length - 1];
  const archiveMonth = formatLocalDate(new Date(firstLog.timestamp), 'YYYY-MM');
  const archiveYear = archiveMonth.slice(0, 4);
  const baseDirectory = ensureDirectory(settings.effectiveDirectory);
  const targetDirectory = ensureDirectory(path.join(baseDirectory, archiveYear));
  const fileName = `${archiveMonth}-${batchId}.audit.jsonl`;
  const filePath = path.join(targetDirectory, fileName);
  const tempPath = `${filePath}.tmp`;
  const { content, checksum } = buildAuditArchiveFilePayload(logs);

  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, filePath);
  try {
    dbModule.addAuditArchive({
      created_at: createdAt,
      archive_batch_id: batchId,
      source_table: 'audit_logs',
      archive_month: archiveMonth,
      start_timestamp: firstLog.timestamp,
      end_timestamp: lastLog.timestamp,
      record_count: logs.length,
      file_path: filePath,
      checksum,
      retention_days: settings.retentionDays
    });
  } catch (error) {
    try { fs.unlinkSync(filePath); } catch (cleanupError) { /* noop */ }
    throw error;
  }

  return {
    archiveMonth,
    filePath,
    checksum,
    recordCount: logs.length,
    startTimestamp: firstLog.timestamp,
    endTimestamp: lastLog.timestamp
  };
}

function archiveExpiredAuditLogs({ force = false, reason = 'manual' } = {}) {
  if (auditArchiveInProgress) {
    return {
      success: false,
      skipped: true,
      archivedCount: 0,
      deletedCount: 0,
      archiveFiles: [],
      message: '稽核封存正在執行中，請稍後再試。'
    };
  }

  auditArchiveInProgress = true;
  try {
    const settings = getAuditArchiveSettings();
    const cutoffTimestamp = Date.now() - (settings.retentionDays * 24 * 60 * 60 * 1000);
    const createdAt = Date.now();
    let archivedCount = 0;
    let deletedCount = 0;
    const archiveFiles = [];

    while (true) {
      const candidates = dbModule.getAuditLogsForArchive(cutoffTimestamp, AUDIT_ARCHIVE_BATCH_SIZE);
      if (!candidates.length) break;

      const groupedLogs = candidates.reduce((groups, log) => {
        const archiveMonth = formatLocalDate(new Date(log.timestamp), 'YYYY-MM');
        if (!groups.has(archiveMonth)) groups.set(archiveMonth, []);
        groups.get(archiveMonth).push(log);
        return groups;
      }, new Map());

      const archivedIds = [];
      for (const [archiveMonth, logs] of groupedLogs.entries()) {
        const batchId = `${archiveMonth}-${createdAt}-${crypto.randomUUID()}`;
        const archiveResult = archiveAuditLogGroup(logs, settings, createdAt, batchId);
        archiveFiles.push(archiveResult);
        archivedCount += logs.length;
        archivedIds.push(...logs.map((log) => log.id));
      }

      const deleteResult = dbModule.deleteAuditLogsByIds(archivedIds);
      const deletedChanges = Number(deleteResult?.changes || 0);
      if (deletedChanges !== archivedIds.length) {
        throw new Error(`稽核封存刪除熱資料筆數不一致，預期 ${archivedIds.length} 筆，實際 ${deletedChanges} 筆。`);
      }
      deletedCount += deletedChanges;

      if (!force || candidates.length < AUDIT_ARCHIVE_BATCH_SIZE) break;
    }

    const result = {
      success: true,
      skipped: false,
      reason,
      retentionDays: settings.retentionDays,
      cutoffTimestamp,
      archiveDirectory: settings.effectiveDirectory,
      archivedCount,
      deletedCount,
      archiveFiles,
      message: archivedCount
        ? `已封存 ${archivedCount} 筆稽核紀錄，共建立 ${archiveFiles.length} 個封存檔。`
        : '目前沒有超過保留天數的稽核紀錄。'
    };

    if (archivedCount > 0 && reason !== 'manual') {
      writeAuditLog({
        actor_id: 'system',
        actor_name: '系統排程',
        role: 'system',
        channel: 'system',
        action: 'archive',
        target_type: 'audit_log',
        target_id: 'expired',
        summary: result.message,
        after_data: {
          retentionDays: result.retentionDays,
          deletedCount: result.deletedCount,
          files: result.archiveFiles.map((item) => ({
            archiveMonth: item.archiveMonth,
            recordCount: item.recordCount,
            filePath: item.filePath
          }))
        }
      });
      notifyDesktop('auditLogs', { origin: 'system' });
      notifyDesktop('auditArchiveSettings', { origin: 'system' });
    }

    return result;
  } finally {
    auditArchiveInProgress = false;
  }
}

function scheduleAuditArchiveJob() {
  if (auditArchiveInterval) clearInterval(auditArchiveInterval);

  setTimeout(() => {
    try {
      archiveExpiredAuditLogs({ force: true, reason: 'startup' });
    } catch (error) {
      console.error('[稽核封存] 啟動封存失敗：', error.message);
    }
  }, 1500);

  auditArchiveInterval = setInterval(() => {
    try {
      archiveExpiredAuditLogs({ force: true, reason: 'scheduled' });
    } catch (error) {
      console.error('[稽核封存] 排程封存失敗：', error.message);
    }
  }, AUDIT_ARCHIVE_INTERVAL_MS);
}

function decodeDataUrl(dataUrl) {
  const match = String(dataUrl || '').match(/^data:(.+?);base64,(.+)$/);
  if (!match) {
    throw new Error('檔案內容格式不正確。');
  }
  return {
    mimeType: match[1],
    buffer: Buffer.from(match[2], 'base64')
  };
}

function sanitizeFileName(fileName, fallbackExtension) {
  const safeName = path.basename(fileName || `upload.${fallbackExtension}`).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
  if (path.extname(safeName)) return `${Date.now()}_${safeName}`;
  return `${Date.now()}_${safeName}.${fallbackExtension}`;
}

function saveUploadedSound(dataUrl, fileName) {
  const { mimeType, buffer } = decodeDataUrl(dataUrl);
  const extension = mimeType.split('/')[1] || 'mp3';
  const destinationName = sanitizeFileName(fileName, extension);
  const destinationPath = path.join(getCustomSoundsDirectory(), destinationName);
  fs.writeFileSync(destinationPath, buffer);
  return {
    id: `sound_${Date.now()}`,
    name: fileName || destinationName,
    path: destinationPath,
    browserUrl: getBrowserMediaUrl(destinationPath)
  };
}

function saveUploadedThemeImage(dataUrl, fileName) {
  const { mimeType, buffer } = decodeDataUrl(dataUrl);
  const extension = mimeType.split('/')[1] || 'png';
  const destinationName = sanitizeFileName(fileName, extension);
  const destinationPath = path.join(getThemeImagesDirectory(), destinationName);
  fs.writeFileSync(destinationPath, buffer);
  return {
    path: toFileUri(destinationPath),
    browserUrl: getBrowserMediaUrl(destinationPath),
    name: fileName || destinationName
  };
}

async function executeAutomationTask(task) {
  let message = '';
  let status = 'info';
  let notificationType = null;
  let startTime = null;
  let endTime = null;
  let descriptiveDateRange = '';
  const today = new Date();
  const todayString = formatLocalDate(today);

  switch (task.target) {
    case 'last_week_records': {
      const dayOfWeek = today.getDay() === 0 ? 7 : today.getDay();
      endTime = new Date(today);
      endTime.setDate(today.getDate() - dayOfWeek);
      endTime.setHours(23, 59, 59, 999);
      startTime = new Date(endTime);
      startTime.setDate(endTime.getDate() - 6);
      startTime.setHours(0, 0, 0, 0);
      descriptiveDateRange = `上週 (${formatLocalDate(startTime)} ~ ${formatLocalDate(endTime)})`;
      break;
    }
    case 'last_month_records':
      startTime = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      endTime = new Date(today.getFullYear(), today.getMonth(), 0);
      startTime.setHours(0, 0, 0, 0);
      endTime.setHours(23, 59, 59, 999);
      descriptiveDateRange = `上月 (${formatLocalDate(startTime, 'YYYY-MM')})`;
      break;
    case 'manual_records':
      descriptiveDateRange = '手動補登紀錄';
      break;
    case 'all_records':
      descriptiveDateRange = '全部打卡紀錄';
      break;
    case 'all_employees':
      descriptiveDateRange = '全部員工資料';
      break;
    case 'all_bell_records':
      descriptiveDateRange = '全部響鈴紀錄';
      break;
    case 'log':
      descriptiveDateRange = '系統日誌';
      break;
    case 'database_full':
      descriptiveDateRange = '完整資料庫備份';
      break;
    default:
      descriptiveDateRange = task.target;
      break;
  }

  if (task.task_type === 'export') {
    const exportDirectoryInfo = getAutomationExportDirectoryInfo(task);
    const exportBasePath = exportDirectoryInfo.directoryPath;
    const bom = Buffer.from('\uFEFF', 'utf8');
    let csvContent = '';
    let fileName = '';

    if (task.target === 'all_employees') {
      const employees = dbModule.loadEmployees();
      if (!employees.length) {
        message = '目前沒有員工資料可匯出。';
      } else {
        const headers = ['id', 'name', 'gender', 'department', 'job_title', 'card', 'password', 'nationality', 'national_id', 'birth_date', 'hire_date', 'termination_date', 'notes'];
        const headersTw = ['工號', '姓名', '性別', '部門', '職稱', '卡號', '密碼', '國籍', '身分證字號', '生日', '到職日', '離職日', '備註'];
        csvContent = `${headersTw.join(',')}\r\n`;
        employees.forEach((employee) => {
          const row = headers.map((header) => `"${String(employee[header] || '').replace(/"/g, '""')}"`);
          csvContent += `${row.join(',')}\r\n`;
        });
        fileName = `員工資料_(匯出日期${todayString}).csv`;
        fs.writeFileSync(path.join(exportBasePath, fileName), Buffer.concat([bom, Buffer.from(csvContent)]));
        message = `已匯出 ${employees.length} 筆員工資料至 ${exportDirectoryInfo.sourceLabel}：${exportBasePath}`;
        status = 'success';
      }
    } else if (task.target === 'log') {
      const logs = dbModule.loadAutomationLog().sort((a, b) => a.timestamp - b.timestamp);
      if (!logs.length) {
        message = '目前沒有系統日誌可匯出。';
      } else {
        const rows = logs.map((logEntry) => [
          `"${new Date(logEntry.timestamp).toLocaleString('zh-TW', { hour12: false })}"`,
          `"${logEntry.status}"`,
          `"${String(logEntry.message).replace(/"/g, '""')}"`
        ].join(','));
        csvContent = `時間,狀態,訊息\r\n${rows.join('\r\n')}`;
        fileName = `系統日誌_(匯出日期${todayString}).csv`;
        fs.writeFileSync(path.join(exportBasePath, fileName), Buffer.concat([bom, Buffer.from(csvContent)]));
        message = `已匯出 ${logs.length} 筆系統日誌至 ${exportDirectoryInfo.sourceLabel}：${exportBasePath}`;
        status = 'success';
      }
    } else if (task.target === 'all_bell_records') {
      const bellHistory = dbModule.loadBellHistory().sort((a, b) => a.timestamp - b.timestamp);
      if (!bellHistory.length) {
        message = '目前沒有響鈴紀錄可匯出。';
      } else {
        const rows = bellHistory.map((history) => [
          `"${new Date(history.timestamp).toLocaleString('zh-TW', { hour12: false })}"`,
          `"${history.scheduleId}"`,
          `"${history.time}"`,
          `"${String(history.sound || '').split(/[\\/]/).pop()}"`
        ].join(','));
        csvContent = `時間,場景ID,排程時間,聲音\r\n${rows.join('\r\n')}`;
        fileName = `響鈴紀錄_(匯出日期${todayString}).csv`;
        fs.writeFileSync(path.join(exportBasePath, fileName), Buffer.concat([bom, Buffer.from(csvContent)]));
        message = `已匯出 ${bellHistory.length} 筆響鈴紀錄至 ${exportDirectoryInfo.sourceLabel}：${exportBasePath}`;
        status = 'success';
      }
    } else {
      const allRecords = dbModule.loadPunchRecords();
      const employees = dbModule.loadEmployees();
      let recordsToExport = [];

      if (task.target === 'last_week_records' || task.target === 'last_month_records') {
        recordsToExport = buildAttendanceRecordsWithApprovedLeave({
          employees,
          punchRecords: allRecords,
          rangeStartMs: startTime.getTime(),
          rangeEndMs: endTime.getTime()
        });
      } else if (task.target === 'manual_records') {
        recordsToExport = buildAttendanceRecordsWithApprovedLeave({
          employees,
          punchRecords: allRecords,
          sourceFilter: 'manual',
          includeLeave: false
        });
      } else if (task.target === 'all_records') {
        recordsToExport = buildAttendanceRecordsWithApprovedLeave({
          employees,
          punchRecords: allRecords
        });
      }

      if (!recordsToExport.length) {
        message = `目前沒有符合「${descriptiveDateRange}」的考勤紀錄可匯出。`;
      } else {
        recordsToExport.sort((a, b) => a.timestamp - b.timestamp);
        csvContent = buildAttendanceExportCsv(recordsToExport, employees, {
          templateId: task.export_template,
          customFieldIds: getAttendanceExportCustomFields()
        });
        fileName = buildExportFileName('考勤報表', startTime, endTime, descriptiveDateRange);
        fs.writeFileSync(path.join(exportBasePath, fileName), Buffer.concat([bom, Buffer.from(csvContent)]));
        message = `已匯出 ${recordsToExport.length} 筆 ${descriptiveDateRange} 至 ${exportDirectoryInfo.sourceLabel}：${exportBasePath}`;
        status = 'success';
      }
    }
  } else if (task.task_type === 'backup') {
    if (task.target !== 'database_full') {
      message = `不支援的備份任務目標：${task.target}`;
      status = 'error';
    } else {
      const backupSettings = getDatabaseBackupSettings();
      const backupResult = await createDatabaseBackup({
        reason: 'automation',
        actor: 'automation',
        directoryPath: task.export_directory || backupSettings.effectiveDirectory,
        retentionCount: backupSettings.retentionCount,
        metadata: {
          taskId: task.id,
          taskFrequency: task.frequency
        }
      });
      message = `完整資料庫備份已建立：${backupResult.filePath}${backupResult.retentionWarning ? `；${backupResult.retentionWarning}` : ''}`;
      status = 'success';
      notificationType = 'databaseBackup';
    }
  } else if (task.task_type === 'delete') {
    let result;
    switch (task.target) {
      case 'last_week_records':
      case 'last_month_records':
        result = dbModule.deletePunchRecordsByDateRange(startTime.getTime(), endTime.getTime());
        message = `已刪除 ${result.changes} 筆 ${descriptiveDateRange}。`;
        notificationType = 'punchRecords';
        status = 'success';
        break;
      case 'manual_records':
        result = dbModule.deletePunchRecordsBySource('manual');
        message = `已刪除 ${result.changes} 筆手動補登紀錄。`;
        notificationType = 'punchRecords';
        status = 'success';
        break;
      case 'all_records':
        result = dbModule.deletePunchRecordsByDateRange(0, Date.now());
        message = `已刪除全部 ${result.changes} 筆打卡紀錄。`;
        notificationType = 'punchRecords';
        status = 'success';
        break;
      case 'all_employees':
        result = dbModule.deleteAllEmployees();
        message = `已刪除全部 ${result.changes} 筆員工資料。`;
        notificationType = 'employees';
        status = 'success';
        break;
      case 'all_bell_records':
        result = dbModule.clearBellHistory();
        message = `已刪除全部 ${result.changes} 筆響鈴紀錄。`;
        notificationType = 'bellHistory';
        status = 'success';
        break;
      case 'log':
        result = dbModule.clearAutomationLog();
        message = `已清空 ${result.changes} 筆自動化日誌。`;
        notificationType = 'automationLog';
        status = 'success';
        break;
      default:
        message = `不支援的任務目標：${task.target}`;
        status = 'error';
        break;
    }
  }

  dbModule.addAutomationLog({
    taskId: task.id,
    timestamp: Date.now(),
    message,
    status
  });

  notifyDesktop(notificationType || 'automationLog');
  return { notificationType, message, status };
}

function attachExternalApiRoutes(server) {
  businessReader.attach(server, dbModule, requireExternalApiAccess);
  server.get('/api/employees', requireExternalApiAccess, (request, response) => {
    response.json({
      success: true,
      fields: EXTERNAL_EMPLOYEE_FIELD_DEFINITIONS,
      data: dbModule.loadEmployees().map(formatEmployeeForExternal)
    });
  });

  server.get('/api/employees/:id', requireExternalApiAccess, (request, response) => {
    const employee = getEmployeeById(request.params.id);
    if (!employee) {
      response.status(404).json({ success: false, error: '找不到指定員工。' });
      return;
    }
    response.json({
      success: true,
      fields: EXTERNAL_EMPLOYEE_FIELD_DEFINITIONS,
      data: formatEmployeeForExternal(employee)
    });
  });

  // ★ [ERP-SYNC] ERP → 考勤系統人員資料同步（單筆或批次 upsert，以工號為鍵）。
  // 卡號/密碼有提供就覆寫；未提供、null 或空字串不變更、不清空。
  // 新建時未提供卡號/密碼則以工號代入；任一筆驗證失敗時整批不寫入。
  server.post('/api/employees/upsert', requireExternalApiAccess, (request, response) => {
    try {
      const body = request.body || {};
      const rawItems = Array.isArray(body.employees)
        ? body.employees
        : (body.employee && typeof body.employee === 'object' ? [body.employee] : []);
      if (!rawItems.length) {
        response.status(400).json({ success: false, error: withSupportCode('P111', '請提供 employee（單筆物件）或 employees（陣列）。') });
        return;
      }
      if (rawItems.length > 500) {
        response.status(400).json({ success: false, error: withSupportCode('P112', '單次人員同步最多 500 筆，請分批送出。') });
        return;
      }
      const allowCreate = body.allowCreate !== false;
      const autoCreateDepartments = body.autoCreateDepartments !== false;

      const existingEmployees = dbModule.loadEmployees();
      const departments = dbModule.loadDepartments();
      const enabledDepartmentNames = getEnabledDepartmentNameSet(departments);
      const knownDepartmentNames = new Set(
        departments.map((department) => String(department.name || '').trim()).filter(Boolean)
      );
      const canonicalDepartmentNames = new Map();
      departments.forEach((department) => {
        const name = String(department.name || '').trim();
        const key = name.toLowerCase();
        if (name && !canonicalDepartmentNames.has(key)) {
          canonicalDepartmentNames.set(key, name);
        }
      });
      const employeesById = new Map(existingEmployees.map((employee) => [String(employee.id), employee]));

      // 必填欄位及卡號/密碼送空字串時，一律視為不變更。
      const protectedEmptyFields = new Set(['id', 'name', 'department', 'card', 'password']);
      const problems = [];
      const plannedById = new Map();
      const requiredDepartmentNames = new Set();

      rawItems.forEach((raw, index) => {
        const rowLabel = `第 ${index + 1} 筆`;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          problems.push(`${rowLabel}不是有效的員工物件。`);
          return;
        }
        const provided = normalizeExternalEmployeeUpsertItem(raw);
        const employeeId = String(provided.id || '').trim();
        if (!employeeId) {
          problems.push(`${rowLabel}缺少工號（id / employeeNo）。`);
          return;
        }
        if (plannedById.has(employeeId)) {
          problems.push(`${rowLabel}工號 ${employeeId} 在本批重複出現。`);
          return;
        }
        const previous = employeesById.get(employeeId) || null;
        if (!previous && !allowCreate) {
          plannedById.set(employeeId, { action: 'skipped', employee: null, previous: null });
          return;
        }

        const mergedSource = previous ? { ...previous } : {};
        for (const [field, value] of Object.entries(provided)) {
          if (value === '' && protectedEmptyFields.has(field)) continue;
          mergedSource[field] = value;
        }
        mergedSource.id = employeeId;
        if (!previous) {
          if (!String(mergedSource.card || '').trim()) mergedSource.card = employeeId;
          if (!String(mergedSource.password || '').trim()) mergedSource.password = employeeId;
        }
        const requestedDepartmentName = String(mergedSource.department || '').trim();
        if (requestedDepartmentName) {
          const departmentKey = requestedDepartmentName.toLowerCase();
          if (!canonicalDepartmentNames.has(departmentKey)) {
            canonicalDepartmentNames.set(departmentKey, requestedDepartmentName);
          }
          mergedSource.department = canonicalDepartmentNames.get(departmentKey);
        }
        const employee = normalizeEmployee(mergedSource);
        if (!employee.name) {
          problems.push(`${rowLabel}（工號 ${employeeId}）缺少姓名。`);
          return;
        }
        if (!employee.department) {
          problems.push(`${rowLabel}（工號 ${employeeId}）缺少部門。`);
          return;
        }
        requiredDepartmentNames.add(employee.department);
        plannedById.set(employeeId, { action: previous ? 'updated' : 'created', employee, previous });
      });

      // 卡號與資料庫其他員工、以及本批之間都不可重複。
      const cardOwners = new Map();
      existingEmployees.forEach((employee) => {
        const card = String(employee.card || '').trim();
        if (card && !plannedById.has(String(employee.id))) {
          cardOwners.set(card, String(employee.id));
        }
      });
      plannedById.forEach((planned, employeeId) => {
        if (!planned.employee) return;
        const card = String(planned.employee.card || '').trim();
        if (!card) return;
        const owner = cardOwners.get(card);
        if (owner && owner !== employeeId) {
          problems.push(`工號 ${employeeId} 的卡號 ${card} 與員工 ${owner} 重複。`);
          return;
        }
        cardOwners.set(card, employeeId);
      });

      // 已停用部門一律擋下；不存在時依 autoCreateDepartments 自動建立或擋下。
      const missingDepartments = [];
      requiredDepartmentNames.forEach((name) => {
        if (enabledDepartmentNames.has(name)) return;
        if (knownDepartmentNames.has(name)) {
          problems.push(`部門「${name}」目前已停用，請先在人員資料的部門設定啟用。`);
          return;
        }
        missingDepartments.push(name);
      });
      if (missingDepartments.length && !autoCreateDepartments) {
        problems.push(`部門不存在：${missingDepartments.join('、')}（請先建立部門，或送出 autoCreateDepartments: true）。`);
      }

      if (problems.length) {
        response.status(400).json({
          success: false,
          error: withSupportCode('P113', `人員同步整批未寫入，共 ${problems.length} 個問題。`),
          details: problems.slice(0, 20)
        });
        return;
      }

      const departmentsCreated = [];
      if (missingDepartments.length) {
        const now = Date.now();
        const maxOrder = departments.reduce(
          (max, department) => Math.max(max, Number(department.displayOrder ?? department.display_order ?? 0) || 0),
          0
        );
        dbModule.saveDepartments([
          ...departments,
          ...missingDepartments.map((name, index) => ({
            id: `dept_erp_${now}_${index}`,
            name,
            description: '由 ERP 人員同步自動建立。',
            enabled: true,
            display_order: maxOrder + (index + 1) * 10
          }))
        ]);
        departmentsCreated.push(...missingDepartments);
      }

      const created = [];
      const updated = [];
      const skipped = [];
      plannedById.forEach((planned, employeeId) => {
        if (planned.action === 'created') created.push(employeeId);
        else if (planned.action === 'updated') updated.push(employeeId);
        else skipped.push(employeeId);
      });

      if (created.length || updated.length) {
        const nextEmployees = existingEmployees
          .filter((employee) => {
            const planned = plannedById.get(String(employee.id));
            return !planned || !planned.employee;
          })
          .concat([...plannedById.values()].filter((planned) => planned.employee).map((planned) => planned.employee));
        nextEmployees.sort((a, b) => String(a.id).localeCompare(String(b.id)));
        dbModule.saveEmployees(nextEmployees);
      }

      const keyName = request.externalApiKey?.name || '外部 API';
      writeAuditLog({
        actor_id: null,
        actor_name: keyName,
        role: 'external_api',
        channel: 'external_api',
        action: created.length && !updated.length ? 'create' : 'upsert',
        target_type: 'employee_sync',
        target_id: created.length + updated.length === 1 ? (created[0] || updated[0]) : `batch_${rawItems.length}`,
        summary: `外部人員同步（${keyName}）：新增 ${created.length} 筆、更新 ${updated.length} 筆、略過 ${skipped.length} 筆${departmentsCreated.length ? `、自動建立部門 ${departmentsCreated.length} 個` : ''}`,
        after_data: { created, updated, skipped, departmentsCreated },
        ip_address: getRequestIpAddress(request)
      });
      if (created.length || updated.length) {
        notifyDesktop('employees');
        if (departmentsCreated.length) notifyDesktop('departments');
      }

      response.json({
        success: true,
        message: `人員同步完成：新增 ${created.length} 筆、更新 ${updated.length} 筆、略過 ${skipped.length} 筆。`,
        data: {
          createdCount: created.length,
          updatedCount: updated.length,
          skippedCount: skipped.length,
          created,
          updated,
          skipped,
          departmentsCreated
        }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({
        success: false,
        error: withSupportCode('P114', `人員同步失敗：${error.message}`)
      });
    }
  });

  server.get('/api/records', requireExternalApiAccess, (request, response) => {
    response.json({ success: true, data: dbModule.loadPunchRecords().map(formatPunchRecord) });
  });

  server.get('/api/records/range', requireExternalApiAccess, (request, response) => {
    const { start, end } = request.query;
    if (!start || !end) {
      response.status(400).json({ success: false, error: '請提供 start 與 end 日期。' });
      return;
    }

    const startDate = new Date(`${start}T00:00:00`);
    const endDate = new Date(`${end}T23:59:59.999`);
    const records = dbModule.loadPunchRecords()
      .filter((record) => record.timestamp >= startDate.getTime() && record.timestamp <= endDate.getTime())
      .map(formatPunchRecord);

    response.json({ success: true, data: records });
  });

  server.get('/api/records/employee/:id', requireExternalApiAccess, (request, response) => {
    const employeeId = request.params.id;
    const records = dbModule.loadPunchRecords()
      .filter((record) => record.id === employeeId)
      .sort((a, b) => b.timestamp - a.timestamp)
      .map(formatPunchRecord);

    response.json({ success: true, data: records });
  });

  server.get('/api/attendance/report', requireExternalApiAccess, (request, response) => {
    try {
      const range = parseExternalApiDateRangeQuery(request.query, { required: true });
      const employeeId = String(request.query.employeeId || request.query.employee_id || '').trim();
      const report = buildAdminAttendanceReport({
        employeeId,
        startDate: range.startDate,
        endDate: range.endDate
      });
      response.json({ success: true, data: report });
    } catch (error) {
      sendExternalApiError(response, error);
    }
  });

  server.get('/api/leave-types', requireExternalApiAccess, (request, response) => {
    response.json({
      success: true,
      data: dbModule.loadLeaveTypes().map(formatLeaveTypeForExternal)
    });
  });

  server.get('/api/leave-requests', requireExternalApiAccess, (request, response) => {
    try {
      const employees = dbModule.loadEmployees();
      const leaveTypes = dbModule.loadLeaveTypes();
      const lookup = buildLeaveLookup(employees, leaveTypes);
      const rows = dbModule
        .queryLeaveRequests(getExternalRequestFilters(request.query))
        .map((row) => formatLeaveRequestForExternal(row, lookup));

      response.json({ success: true, data: rows });
    } catch (error) {
      sendExternalApiError(response, error);
    }
  });

  server.get('/api/overtime-requests', requireExternalApiAccess, (request, response) => {
    try {
      const employees = dbModule.loadEmployees();
      const lookup = buildOvertimeLookup(employees);
      const rows = dbModule
        .queryOvertimeRequests(getExternalRequestFilters(request.query))
        .map((row) => formatOvertimeRequestForExternal(row, lookup));

      response.json({ success: true, data: rows });
    } catch (error) {
      sendExternalApiError(response, error);
    }
  });

  server.get('/api/leave/requests', requireExternalApiAccess, (request, response) => {
    try {
      const context = getExternalRequestContext(request.query);
      const employees = dbModule.loadEmployees();
      const leaveTypes = dbModule.loadLeaveTypes();
      const lookup = buildLeaveLookup(employees, leaveTypes);
      const records = dbModule
        .queryLeaveRequests(context.filters)
        .map((row) => formatLeaveRequestForExternal(row, lookup));

      response.json({
        success: true,
        data: {
          filters: context.meta,
          summary: {
            recordCount: records.length,
            statusCounts: summarizeExternalStatusCounts(records)
          },
          records
        }
      });
    } catch (error) {
      sendExternalApiError(response, error);
    }
  });

  server.get('/api/overtime/requests', requireExternalApiAccess, (request, response) => {
    try {
      const context = getExternalRequestContext(request.query);
      const employees = dbModule.loadEmployees();
      const lookup = buildOvertimeLookup(employees);
      const records = dbModule
        .queryOvertimeRequests(context.filters)
        .map((row) => formatOvertimeRequestForExternal(row, lookup));

      response.json({
        success: true,
        data: {
          filters: context.meta,
          summary: {
            recordCount: records.length,
            statusCounts: summarizeExternalStatusCounts(records)
          },
          records
        }
      });
    } catch (error) {
      sendExternalApiError(response, error);
    }
  });

  server.post('/api/punch', requireExternalApiAccess, (request, response) => {
    let employee = null;
    let normalizedCardId = '';
    try {
      const { cardId } = request.body || {};
      normalizedCardId = String(cardId || '').trim();
      if (!normalizedCardId) {
        const errorMessage = withSupportCode('P101', '外部裝置沒有送出 cardId 欄位。');
        writePunchFailureAuditLog({
          request,
          channel: 'api',
          code: 'P101',
          reason: errorMessage
        });
        response.status(400).json({ success: false, error: errorMessage });
        return;
      }

      employee = getEmployeeByCard(normalizedCardId);
      if (!employee) {
        const errorMessage = withSupportCode('P102', `找不到外部裝置送出的卡號（後 4 碼：${normalizedCardId.slice(-4) || '空白'}）。`);
        writePunchFailureAuditLog({
          request,
          channel: 'api',
          code: 'P102',
          reason: errorMessage,
          credentialValue: normalizedCardId
        });
        response.status(404).json({ success: false, error: errorMessage });
        return;
      }

      const punchResult = createPunchRecord(employee, {
        source: 'api',
        shift: '外部裝置',
        allowDuplicateRecord: false
      });

      notifyDesktop('punchRecords');
      response.json({
        success: true,
        message: 'Punch record created successfully',
        data: {
          employeeName: employee.name,
          punchType: punchResult.record.type,
          timestamp: punchResult.record.timestamp
        }
      });
    } catch (error) {
      const errorMessage = formatGenericPunchFailure(error, 'P199');
      writePunchFailureAuditLog({
        request,
        employee,
        channel: 'api',
        code: extractSupportCode(errorMessage) || 'P199',
        reason: errorMessage,
        credentialValue: normalizedCardId
      });
      response.status(error.statusCode || 500).json({ success: false, error: errorMessage });
    }
  });
}

function attachBrowserRoutes(server) {
  browserAccounts.attachRoutes(server);
  server.get('/api/browser/health', (request, response) => {
    response.json({
      success: true,
      data: getSystemHealthSnapshot()
    });
  });

  server.get('/api/browser/public-settings', (request, response) => {
    response.json({
      success: true,
      data: {
        appVersion: app.getVersion(),
        displaySettings: getBrowserDisplaySettings()
      }
    });
  });

  server.get('/api/browser/events', (request, response) => {
    const session = getBrowserSessionFromRequest(request);
    const token = session?.token;
    if (!browserAccounts.validSession(session) || ['workspace', 'password_change'].includes(session?.role)) {
      response.status(401).json({ success: false, error: '無效的同步 Token。' });
      return;
    }

    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.flushHeaders?.();

    const clientId = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const heartbeat = setInterval(() => {
      if (!browserAccounts.validSession(session)) {
        browserAccounts.revoke(token);
        return;
      }
      try {
        response.write(': heartbeat\n\n');
      } catch (error) {
        clearInterval(heartbeat);
      }
    }, 25000);

    browserEventClients.set(clientId, {
      token,
      source: session.syncSource,
      response,
      heartbeat
    });

    response.write(`data: ${JSON.stringify({ type: 'connected', timestamp: Date.now() })}\n\n`);

    request.on('close', () => {
      clearInterval(heartbeat);
      browserEventClients.delete(clientId);
    });
  });


  server.get('/api/browser/dashboard', requireBrowserSession, (request, response) => {
    try {
      response.json({ success: true, dashboard: buildDashboardForSession(request.browserSession) });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/punch', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    let employee = null;
    try {
      employee = getEmployeeById(request.browserSession.employeeId);
      if (!employee) {
        const errorMessage = withSupportCode('P240', '登入帳號對應的員工資料已不存在，請重新登入。');
        writePunchFailureAuditLog({
          request,
          channel: 'browser',
          code: 'P240',
          reason: errorMessage
        });
        response.status(401).json({ success: false, error: errorMessage });
        return;
      }
      if (request.browserSession.impersonation?.active || (request.browserSession.realEmployeeId && request.browserSession.realEmployeeId !== employee.id) || !['card', 'web_password'].includes(request.browserSession.authMethod)) {
        throw createHttpError('身份模擬不能打卡；請使用本人卡號或個人網頁密碼登入。', 403);
      }
      const manualType = request.body?.forceType;
      if (manualType !== undefined && !['in', 'out'].includes(manualType)) throw createHttpError('下一次打卡動作僅可為上班或下班。', 400);
      if (!dbModule.getBrowserPunchPermissions().allowed(employee.id)) {
        throw createHttpError(withSupportCode('P241', '此員工未開放網頁線上打卡，請使用實體打卡鐘。'), 403);
      }
      const { securitySettings, deviceRecord } = validateEmployeeSessionDevice(request.browserSession, request);
      const locationValidation = validatePunchLocationPayload(request.body?.location, securitySettings);
      const latest = getLastValidPunch(employee.id);
      const lastEvent = getAllPunchRecords().filter((record) => record.id === employee.id).sort((a, b) => b.timestamp - a.timestamp)[0] || null;
      const expectedLatest = latest ? { employeeId: employee.id, timestamp: latest.timestamp, type: latest.type, lastEventTimestamp: lastEvent?.timestamp || null, lastEventStatus: lastEvent?.status || null } : null;
      const suggestedType = determinePunchType(employee.id);
      const requiresConfirmation = manualType !== undefined && (manualType === latest?.type || manualType !== suggestedType);
      let confirmedManual = false;
      if (requiresConfirmation || (manualType !== undefined && request.body.confirmationToken)) {
        const pending = request.browserSession.manualPunchConfirmation;
        const confirmed = pending && pending.token === request.body.confirmationToken && pending.type === manualType && pending.expiresAt > Date.now()
          && JSON.stringify(pending.expectedLatest) === JSON.stringify(expectedLatest) && JSON.stringify(request.body.expectedLatest) === JSON.stringify(expectedLatest);
        if (!confirmed) {
          const token = crypto.randomBytes(24).toString('hex');
          request.browserSession.manualPunchConfirmation = { token, type: manualType, expectedLatest, expiresAt: Date.now() + 2 * 60 * 1000 };
          response.json({ success: true, confirmationRequired: true, confirmation: { token, expectedLatest, selectedType: manualType, suggestedType } });
          return;
        }
        delete request.browserSession.manualPunchConfirmation;
        confirmedManual = true;
      }
      const updatedDevice = updateEmployeeDeviceLocation(
        employee.id,
        deviceRecord,
        request,
        locationValidation.normalizedLocation
      );
      const punchResult = createPunchRecord(employee, {
        source: 'browser',
        type: manualType,
        allowDuplicateRecord: true,
        ip_address: getRequestIpAddress(request),
        user_agent: request.headers['user-agent'] || null,
        device_id: request.browserSession.deviceId || updatedDevice?.device_id || null,
        device_name: request.browserSession.deviceName || updatedDevice?.device_name || null,
        gps_lat: locationValidation.normalizedLocation?.latitude ?? null,
        gps_lng: locationValidation.normalizedLocation?.longitude ?? null,
        gps_accuracy: locationValidation.normalizedLocation?.accuracy ?? null,
        gps_captured_at: locationValidation.normalizedLocation?.capturedAt ?? null,
        gps_status: locationValidation.gpsStatus,
        risk_flags: locationValidation.riskFlags
      });
      notifyDesktop('punchRecords');

      const message = punchResult.record.status === '重複打卡'
        ? `1 分鐘內已打過${punchResult.record.type === 'in' ? '上班' : '下班'}卡，系統已記錄為重複打卡。`
        : `${employee.name} 打卡成功（${punchResult.record.type === 'in' ? '上班' : '下班'}）`;

      writeBrowserAuditLog(request, {
        action: 'punch',
        target_type: 'punch_record',
        target_id: `${employee.id}_${punchResult.record.timestamp}`,
        summary: `${employee.id} ${employee.name} 於瀏覽器${punchResult.record.type === 'in' ? '上班' : '下班'}打卡`,
        after_data: {
          employee_id: employee.id,
          manual_type: manualType || null,
          actor_employee_id: request.browserSession.realEmployeeId || employee.id,
          manual_reason: manualType ? (confirmedManual ? '使用者確認手動指定下一次打卡動作' : '使用者手動選擇系統建議動作') : null,
          confirmed_latest: confirmedManual ? expectedLatest : null,
          type: punchResult.record.type,
          status: punchResult.record.status,
          source: punchResult.record.source,
          device_id: punchResult.record.device_id,
          device_name: punchResult.record.device_name,
          gps_status: punchResult.record.gps_status,
          gps_accuracy: punchResult.record.gps_accuracy,
          risk_flags: punchResult.record.risk_flags
        }
      });

      response.json({
        success: true,
        message,
        data: {
          dashboard: buildDashboardForSession(request.browserSession)
        }
      });
    } catch (error) {
      const errorMessage = formatGenericPunchFailure(error);
      if (['P214', 'P215'].includes(extractSupportCode(errorMessage))) {
        writeDeviceLoginDiagnostic(request, { stage: 'punch', success: false, error, employee });
      }
      writePunchFailureAuditLog({
        request,
        employee,
        channel: 'browser',
        code: extractSupportCode(errorMessage) || 'P299',
        reason: errorMessage
      });
      response.status(error.statusCode || 500).json({ success: false, error: errorMessage });
    }
  });

  server.post('/api/browser/employee/leave/meal-options', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    try {
      const employee = getEmployeeById(request.browserSession.employeeId);
      if (!employee) throw createHttpError('登入帳號對應的員工資料已不存在，請重新登入。', 401);
      const { startAt, endAt, selection } = resolveSubmittedLeavePeriod(request.body);
      response.json({ success: true, options: dbModule.getMeals().getLeaveMealOptions([employee.id], getLeaveDateSegments({ ...selection, start_at: startAt, end_at: endAt })) });
    } catch (error) { response.status(error.statusCode || error.status || 500).json({ success: false, error: error.message }); }
  });

  server.post('/api/browser/employee/leave/request', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能送出請假申請。', 403);
      const employee = getEmployeeById(request.browserSession.employeeId);
      if (!employee) throw createHttpError('登入帳號對應的員工資料已不存在，請重新登入。', 401);
      const reason = normalizeRequestReason('leave', request.body?.reason);

      const leaveTypes = dbModule.loadLeaveTypes();
      const leaveTypeId = String(request.body?.leaveTypeId || request.body?.leave_type_id || '').trim();
      const leaveType = leaveTypes.find((type) => type.id === leaveTypeId && type.enabled);
      if (!leaveType) throw createHttpError('請選擇有效的假別。', 400);

      const { startAt, endAt, selection } = resolveSubmittedLeavePeriod(request.body);
      const durationHours = selection.duration_hours;
      if (durationHours <= 0) throw createHttpError('請輸入有效的請假時數。', 400);
      if (dbModule.hasOverlappingLeaveRequest(employee.id, startAt, endAt, '', selection)) {
        throw createHttpError('這段時間已經有待審或已核准的請假申請。', 409);
      }

      const supervisorId = getLeaveSupervisorForEmployee(employee);
      if (!supervisorId) {
        throw createHttpError(`尚未指定 ${employee.id} ${employee.name} 的請假／加班審核主管，請先聯絡管理者。`, 400);
      }
      if (supervisorId === employee.id) throw createHttpError('不能由本人審核自己的請假，請聯絡管理者指定其他主管。', 400);
      if (!getEmployeeById(supervisorId)) {
        throw createHttpError('指定的審核主管不存在，請先聯絡管理者修正。', 400);
      }

      const now = Date.now();
      const leaveRequest = {
        id: `leave_${now}_${crypto.randomBytes(4).toString('hex')}`,
        requestDepartmentId: request.body.requestDepartmentId,
        employee_id: employee.id,
        leave_type_id: leaveType.id,
        start_at: startAt,
        end_at: endAt,
        ...selection,
        reason,
        status: 'pending_supervisor',
        supervisor_id: supervisorId,
        review_policy: dbModule.getReviewSupervisors().policy(employee.id),
        created_at: now,
        updated_at: now
      };
      dbModule.getSupervisors().transaction(() => {
      const savedLeaveRequest = dbModule.createLeaveRequest(leaveRequest);
      if (request.body.mealOptOuts !== undefined) {
        if (request.body.mealOptOuts?.length && request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能修改午餐安排。', 403);
        if (!Array.isArray(request.body.mealOptOuts) || request.body.mealOptOuts.some((item) => !item || item.employeeId !== employee.id)) throw createHttpError('只能設定本人這次請假日期的不用餐選項。', 403);
        dbModule.getMeals().applyLeaveMealOptOut({ employeeIds: [employee.id], periods: getLeaveDateSegments(leaveRequest),
          selections: request.body.mealOptOuts, requestId: leaveRequest.id },
          { actorId: employee.id, label: '員工請假並取消午餐', audit: (entry) => buildBrowserAuditLogEntry(request, entry) }, now);
      }
      dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
        action: 'create',
        target_type: 'leave_request',
        target_id: leaveRequest.id,
        summary: `${employee.id} ${employee.name} 送出請假申請：${leaveType.name}`,
        after_data: savedLeaveRequest
      }));
      });
      notifyDesktop('leaveRequests', getBrowserSyncMeta(request));
      if (request.body.mealOptOuts?.length) notifyDesktop('meals', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '請假申請已送出，等待主管審核。',
        data: { dashboard: buildDashboardForSession(request.browserSession) }
      });
    } catch (error) {
      response.status(error.statusCode || error.status || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/employee/leave/withdraw', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能撤回請假申請。', 403);
      const requestId = String(request.body?.requestId || '').trim();
      const leaveRequest = dbModule.getLeaveRequestById(requestId);
      if (!leaveRequest) throw createHttpError('找不到指定的請假申請。', 404);
      if (!dbModule.getReviewWorkflow().canAccessPersonal('leave', requestId, request.browserSession.employeeId)) {
        throw createHttpError('只能撤回自己的請假申請。', 403);
      }
      if (!['pending_supervisor', 'pending_admin'].includes(leaveRequest.status)) {
        throw createHttpError('只有尚未終審的請假申請可以撤回。', 400);
      }
      dbModule.getSupervisors().transaction(() => {
      dbModule.withdrawLeaveRequest({ requestId, withdrawnAt: Date.now() });
      dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
        action: 'withdraw',
        target_type: 'leave_request',
        target_id: requestId,
        summary: `撤回請假申請 ${requestId}`,
        before_data: leaveRequest
      }));
      });
      notifyDesktop('leaveRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '請假申請已撤回。',
        data: { dashboard: buildDashboardForSession(request.browserSession) }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/employee/leave/supervisor-decision', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    try {
      const requestId = String(request.body?.requestId || '').trim();
      const decision = String(request.body?.decision || '').trim();
      if (!['approved', 'rejected'].includes(decision)) throw createHttpError('請選擇有效審核結果。', 400);
      const previewResult = dbModule.getSupervisors().transaction(() => {
        const leaveRequest = dbModule.getLeaveRequestById(requestId);
        if (!leaveRequest) throw createHttpError('找不到指定的請假申請。', 404);
        if (request.browserSession.impersonation?.active || !dbModule.getReviewWorkflow().canReview('leave', leaveRequest, request.browserSession.employeeId)) {
          throw createHttpError('只有指定主管可以審核這張請假申請。', 403);
        }
        if (leaveRequest.status !== 'pending_supervisor') {
          throw createHttpError('這張請假申請目前不在主管審核階段。', 400);
        }
        const comment = typeof request.body?.comment === 'string' ? request.body.comment.trim() : '';
        if (decision === 'rejected' && !comment) throw createHttpError('駁回請填寫原因。', 400);
        const preview = decisionPreview(dbModule, request.browserSession, 'leave', leaveRequest, 'supervisor', decision, comment);
        if (request.body.previewDecision === true) return {
          success: true, ...preview, employeeId: leaveRequest.employee_id,
          employeeName: getEmployeeById(leaveRequest.employee_id)?.name || '',
          startAt: formatTaipeiDateTime(leaveRequest.start_at), endAt: formatTaipeiDateTime(leaveRequest.end_at)
        };
        requireConfirmation(request.body.decisionConfirmation, preview.decisionConfirmation);
        dbModule.updateLeaveRequestSupervisorDecision({
          requestId,
          decision,
          comment,
          decidedAt: Date.now(), reviewerId: request.browserSession.employeeId
        });
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: decision === 'approved' ? 'approve' : 'reject',
          target_type: 'leave_request',
          target_id: requestId,
          summary: `主管${decision === 'approved' ? (dbModule.getLeaveRequestById(requestId).status === 'pending_supervisor' ? '核准；等待其他必審主管' : '核准並送管理部複核') : '駁回'}請假申請 ${requestId}`,
          before_data: leaveRequest,
          after_data: { decision, comment, departmentReview: decisionAudit(preview.departmentNotice, decision), reviewPolicy: dbModule.getReviewWorkflow().state('leave', requestId) }
        }));
      });
      if (previewResult) return response.json(previewResult);
      notifyDesktop('leaveRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: dbModule.getLeaveRequestById(requestId).status === 'pending_supervisor' ? '已記錄您的核准，等待指定必審主管。' : decision === 'approved' ? '已送交管理部複核。' : '請假申請已由主管駁回。',
        data: { dashboard: buildDashboardForSession(request.browserSession) }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/employee/overtime/request', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    try {
      const applicant = getEmployeeById(request.browserSession.employeeId);
      if (!applicant) throw createHttpError('登入帳號對應的員工資料已不存在，請重新登入。', 401);

      for (const key of ['employeeId', 'employee_id']) {
        const value = request.body?.[key];
        if (value !== undefined && (typeof value !== 'string' || value.trim() !== applicant.id)) {
          throw createHttpError('加班申請僅限本人；替員工申請請使用「主管代辦」並取得代辦授權。', 403);
        }
      }
      if (request.body?.employeeIds !== undefined) throw createHttpError('本人申請不能批量送件；請使用「主管代辦」。', 403);
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能送出加班申請。', 403);
      const reason = normalizeRequestReason('overtime', request.body?.reason);
      const targetEmployee = applicant;
      const employees = dbModule.loadEmployees();
      const supervisorId = getLeaveSupervisorForEmployee(targetEmployee);
      if (!supervisorId) {
        throw createHttpError(`尚未指定 ${targetEmployee.id} ${targetEmployee.name} 的請假／加班審核主管，請先聯絡管理者。`, 400);
      }
      if (supervisorId === applicant.id) {
        throw createHttpError('主管本人提出加班申請時仍需上層主管審核，請先在主管審核路徑中指定上層主管。', 400);
      }
      if (!employees.some((employee) => employee.id === supervisorId)) {
        throw createHttpError('指定的審核主管不存在，請先聯絡管理者修正。', 400);
      }

      const startAt = parseLeaveDateTime(request.body?.startDate, request.body?.startTime, '18:00');
      const endAt = parseLeaveDateTime(request.body?.endDate, request.body?.endTime, '20:00');
      if (endAt <= startAt) throw createHttpError('加班結束時間必須晚於開始時間。', 400);

      const { duration_hours: durationHours, break_minutes: breakMinutes } = calculateOvertimePeriod(startAt, endAt, request.body || {}, { rejectLegacyHoursMismatch: true });
      const breakSource = resolveOvertimeBreakSource(startAt, endAt, breakMinutes, request.body?.breakSource);
      if (durationHours <= 0) throw createHttpError('請輸入有效的加班時數。', 400);
      const now = Date.now();
      const overtimeRequest = {
        id: `overtime_${now}_${crypto.randomBytes(4).toString('hex')}`,
        requestDepartmentId: request.body.requestDepartmentId,
        employee_id: targetEmployee.id,
        applicant_id: applicant.id,
        applicant_role: 'self',
        start_at: startAt,
        end_at: endAt,
        duration_hours: durationHours,
        break_minutes: breakMinutes,
        break_source: breakSource,
        conditional_review_fingerprint: request.body?.conditionalReviewFingerprints?.[applicant.id],
        reason,
        status: 'pending_supervisor',
        supervisor_id: supervisorId,
        review_policy: dbModule.getReviewSupervisors().policy(applicant.id),
        supervisor_decision: null,
        supervisor_comment: null,
        supervisor_decided_at: null,
        approval_mode: 'self_request',
        created_at: now,
        updated_at: now
      };
      dbModule.getSupervisors().transaction(() => {
        if (dbModule.hasOverlappingOvertimeRequest(targetEmployee.id, startAt, endAt)) {
          throw createHttpError('這段時間已經有待審或已核准的加班申請。', 409);
        }
        dbModule.createOvertimeRequest(overtimeRequest);
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: 'create',
          target_type: 'overtime_request',
          target_id: overtimeRequest.id,
          summary: `${applicant.id} ${applicant.name} 送出本人加班申請`,
          after_data: overtimeRequest
        }));
      });
      notifyDesktop('overtimeRequests', getBrowserSyncMeta(request));
      notifyDesktop('auditLogs', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '本人加班申請已送出，等待指定主管審核。',
        data: { dashboard: buildDashboardForSession(request.browserSession) }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.statusCode ? error.message : '本人加班申請儲存失敗，未建立紀錄，請稍後重試。' });
    }
  });

  server.post('/api/browser/employee/overtime/withdraw', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active || request.browserSession.realEmployeeId && request.browserSession.realEmployeeId !== request.browserSession.employeeId) {
        throw createHttpError('請以本人身份登入後撤回加班申請，身份模擬不能撤回。', 403);
      }
      const requestId = String(request.body?.requestId || '').trim();
      const overtimeRequest = dbModule.getOvertimeRequestById(requestId);
      if (!overtimeRequest) throw createHttpError('找不到指定的加班申請。', 404);
      const actorId = request.browserSession.employeeId;
      if (!dbModule.getReviewWorkflow().canAccessPersonal('overtime', requestId, actorId)) {
        throw createHttpError('只能撤回自己相關的加班申請。', 403);
      }
      if (!['pending_supervisor', 'pending_additional'].includes(overtimeRequest.status)) {
        throw createHttpError('只有尚未完成核准的加班申請可以撤回。', 400);
      }
      dbModule.getSupervisors().transaction(() => {
      const result = dbModule.withdrawOvertimeRequest({ requestId, withdrawnAt: Date.now(), actorId });
      if (result.changes !== 1) throw createHttpError('加班狀態已變更，請重新整理後再試。', 409);
      dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
        action: 'withdraw',
        target_type: 'overtime_request',
        target_id: requestId,
        summary: `撤回加班申請 ${requestId}`,
        before_data: overtimeRequest,
        after_data: dbModule.getOvertimeRequestById(requestId)
      }));
      });
      notifyDesktop('overtimeRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '加班申請已撤回。',
        data: { dashboard: buildDashboardForSession(request.browserSession) }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/employee/overtime/supervisor-decision', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    try {
      const requestId = String(request.body?.requestId || '').trim();
      const decision = String(request.body?.decision || '').trim();
      if (!['approved', 'rejected'].includes(decision)) throw createHttpError('請選擇有效審核結果。', 400);
      const previewResult = dbModule.getSupervisors().transaction(() => {
        const overtimeRequest = dbModule.getOvertimeRequestById(requestId);
        if (!overtimeRequest) throw createHttpError('找不到指定的加班申請。', 404);
        if (request.browserSession.impersonation?.active || !dbModule.getReviewWorkflow().canReview('overtime', overtimeRequest, request.browserSession.employeeId)) {
          throw createHttpError('只有指定主管可以審核這張加班申請。', 403);
        }
        if (overtimeRequest.status !== 'pending_supervisor') {
          throw createHttpError('這張加班申請目前不在主管審核階段。', 400);
        }
        const comment = typeof request.body?.comment === 'string' ? request.body.comment.trim() : '';
        if (decision === 'rejected' && !comment) throw createHttpError('駁回請填寫原因。', 400);
        const preview = decisionPreview(dbModule, request.browserSession, 'overtime', overtimeRequest, 'supervisor', decision, comment);
        if (request.body.previewDecision === true) return {
          success: true, ...preview, employeeId: overtimeRequest.employee_id,
          employeeName: getEmployeeById(overtimeRequest.employee_id)?.name || '',
          startAt: formatTaipeiDateTime(overtimeRequest.start_at), endAt: formatTaipeiDateTime(overtimeRequest.end_at)
        };
        requireConfirmation(request.body.decisionConfirmation, preview.decisionConfirmation);
        dbModule.updateOvertimeRequestSupervisorDecision({
          requestId,
          decision,
          comment,
          decidedAt: Date.now(), reviewerId: request.browserSession.employeeId
        });
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: decision === 'approved' ? 'approve' : 'reject',
          target_type: 'overtime_request',
          target_id: requestId,
          summary: `主管${decision === 'approved' ? (dbModule.getOvertimeRequestById(requestId).status === 'pending_supervisor' ? '核准；等待其他必審主管' : '核准') : '駁回'}加班申請 ${requestId}`,
          before_data: overtimeRequest,
          after_data: { decision, comment, departmentReview: decisionAudit(preview.departmentNotice, decision), reviewPolicy: dbModule.getReviewWorkflow().state('overtime', requestId) }
        }));
      });
      if (previewResult) return response.json(previewResult);
      notifyDesktop('overtimeRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: dbModule.getOvertimeRequestById(requestId).status === 'pending_supervisor' ? '已記錄您的核准，等待指定必審主管。' : dbModule.getOvertimeRequestById(requestId).status === 'pending_additional' ? '主管階段已完成，等待週六加班額外複核。' : decision === 'approved' ? '加班申請已核准。' : '加班申請已由主管駁回。',
        data: { dashboard: buildDashboardForSession(request.browserSession) }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/logout', requireBrowserSession, (request, response) => {
    writeBrowserAuditLog(request, {
      action: 'logout',
      target_type: 'session',
      target_id: request.browserSession.employeeId,
      summary: `瀏覽器${request.browserSession.role}登出`
    });
    browserAccounts.revoke(request.browserSession.token);
    response.json({ success: true });
  });

  server.post('/api/browser/admin/employees/save', requireBrowserSession, requireAdminPermission('admin.people.edit'), (request, response) => {
    try {
      const previousEmployees = dbModule.loadEmployees();
      const departments = dbModule.loadDepartments();
      const employees = Array.isArray(request.body?.employees) ? request.body.employees.map(normalizeEmployee) : [];
      validateDepartmentNamesForEmployees(employees, departments);
      dbModule.saveEmployees(employees);
      const retainedIds = new Set(employees.map((employee) => employee.id));
      previousEmployees
        .filter((employee) => !retainedIds.has(employee.id))
        .forEach((employee) => {
          dbModule.deleteEmployeeDevicesByEmployee(employee.id);
          dbModule.deleteAccountAccessByEmployee(employee.id);
        });
      writeBrowserAuditLog(request, {
        action: 'save',
        target_type: 'employee_batch',
        target_id: 'all',
        summary: `整批覆寫員工資料，共 ${employees.length} 筆`,
        before_data: { count: previousEmployees.length },
        after_data: { count: employees.length }
      });
      notifyDesktop('employees', getBrowserSyncMeta(request));
      response.json({ success: true, message: '員工資料已儲存。' });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/employee/save', requireBrowserSession, requireAdminPermission('admin.people.edit'), (request, response) => {
    try {
      const originalId = String(request.body?.originalId || '').trim();
      const employee = normalizeEmployee(request.body?.employee || {});

      if (!employee.id || !employee.name || !employee.department || !employee.card || !employee.password) {
        response.status(400).json({ success: false, error: '工號、姓名、部門、卡號與密碼為必填。' });
        return;
      }
      validateDepartmentNamesForEmployees([employee]);

      const employees = dbModule.loadEmployees();
      const compareId = originalId || employee.id;
      const previousEmployee = employees.find((item) => item.id === compareId || item.id === employee.id) || null;
      const duplicateCard = employees.some((item) => item.card === employee.card && item.id !== compareId);
      if (duplicateCard) {
        response.status(400).json({ success: false, error: '卡號不可與其他員工重複。' });
        return;
      }

      const filteredEmployees = employees.filter((item) => item.id !== compareId && item.id !== employee.id);
      filteredEmployees.push(employee);
      filteredEmployees.sort((a, b) => String(a.id).localeCompare(String(b.id)));

      dbModule.saveEmployees(filteredEmployees);
      if (previousEmployee && compareId && compareId !== employee.id) {
        const previousAccess = dbModule.getAccountAccessRecord(compareId);
        dbModule.deleteEmployeeDevicesByEmployee(compareId);
        dbModule.deleteAccountAccessByEmployee(compareId);
        if (previousAccess) {
          dbModule.saveAccountAccessRecord({
            ...previousAccess,
            employee_id: employee.id,
            updated_at: Date.now(),
            updated_by: request.browserSession?.realEmployeeId || request.browserSession?.employeeId || ''
          });
        }
      }
      writeBrowserAuditLog(request, {
        action: previousEmployee ? 'update' : 'create',
        target_type: 'employee',
        target_id: employee.id,
        summary: `${previousEmployee ? '更新' : '新增'}員工 ${employee.id} ${employee.name}`,
        before_data: previousEmployee,
        after_data: employee
      });
      notifyDesktop('employees', getBrowserSyncMeta(request));
      response.json({ success: true, message: '員工資料已儲存。' });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/departments/save', requireBrowserSession, requireAdminPermission('admin.people.edit'), (request, response) => {
    try {
      const previousDepartments = dbModule.loadDepartments();
      const departments = Array.isArray(request.body?.departments)
        ? request.body.departments.map(normalizeDepartmentPayload).filter((department) => department.name)
        : [];
      const names = departments.map((department) => department.name.toLowerCase());
      if (new Set(names).size !== names.length) {
        throw createHttpError('部門名稱不可重複。', 400);
      }
      if (!departments.some((department) => department.enabled !== false)) {
        throw createHttpError('請至少保留一個啟用中的部門。', 400);
      }
      dbModule.saveDepartments(departments);
      writeBrowserAuditLog(request, {
        action: 'save',
        target_type: 'department_setting',
        target_id: 'all',
        summary: `儲存部門設定，共 ${departments.length} 組`,
        before_data: { count: previousDepartments.length },
        after_data: { count: departments.length }
      });
      notifyDesktop('departments', getBrowserSyncMeta(request));
      response.json({ success: true, message: '部門設定已儲存。' });
    } catch (error) {
      response.status(error.statusCode || 400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/card-reader-capture/latest', requireBrowserSession, requireAdminPermission('admin.people.edit'), (request, response) => {
    const requestedSince = Number(request.body?.since || 0);
    const since = Number.isFinite(requestedSince) && requestedSince > 0
      ? requestedSince
      : Date.now() - 15000;
    const latest = findLatestPunchFailureCredentialSince(since);

    response.json({
      success: true,
      data: latest
        ? { found: true, ...latest }
        : { found: false }
    });
  });

  server.post('/api/browser/admin/card-reader-test-log', requireBrowserSession, requireAdminPermission('admin.people.edit'), (request, response) => {
    const success = request.body?.success !== false && String(request.body?.success || 'true') !== 'false';
    const failureCode = String(request.body?.failureCode || '').trim();
    const failureReason = String(request.body?.failureReason || '').trim();
    const warningCode = String(request.body?.warningCode || '').trim();
    const warningReason = String(request.body?.warningReason || '').trim();
    const credentialInput = String(request.body?.credentialInput || '').trim();
    const inputLength = Number(request.body?.inputLength || 0);
    const inputSuffix = String(request.body?.inputSuffix || '').trim();
    const cardHash = String(request.body?.cardHash || '').trim();
    const duplicateEmployeeId = String(request.body?.duplicateEmployeeId || '').trim();
    const duplicateEmployeeName = String(request.body?.duplicateEmployeeName || '').trim();
    const summary = success
      ? (warningCode
        ? `讀卡測試成功，但需要注意：${warningCode} ${warningReason || ''}`.trim()
        : '讀卡測試成功。')
      : `讀卡測試失敗：${failureCode || 'R000'} ${failureReason || ''}`.trim();

    writeBrowserAuditLog(request, {
      action: 'execute',
      target_type: 'card_reader_test',
      target_id: duplicateEmployeeId || null,
      summary,
      after_data: {
        diagnostic_type: 'card_reader_test',
        ...(failureCode ? { failure_code: failureCode } : {}),
        ...(failureReason ? { failure_reason: failureReason } : {}),
        ...(warningCode ? { warning_code: warningCode } : {}),
        ...(warningReason ? { warning_reason: warningReason } : {}),
        ...(credentialInput ? { credential_input: credentialInput } : {}),
        input_length: inputLength,
        input_suffix: inputSuffix,
        ...(cardHash ? { card_hash: cardHash } : {}),
        ...(duplicateEmployeeId ? { duplicate_employee_id: duplicateEmployeeId } : {}),
        ...(duplicateEmployeeName ? { duplicate_employee_name: duplicateEmployeeName } : {})
      },
      success
    });
    response.json({ success: true, message: '讀卡診斷已記錄。' });
  });

  server.post('/api/browser/admin/employee/delete', requireBrowserSession, requireAdminPermission('admin.people.delete'), (request, response) => {
    const employeeId = String(request.body?.employeeId || '').trim();
    if (!employeeId) {
      response.status(400).json({ success: false, error: '缺少 employeeId。' });
      return;
    }

    const employees = dbModule.loadEmployees();
    const deletedEmployee = employees.find((item) => item.id === employeeId) || null;
    const updatedEmployees = employees.filter((item) => item.id !== employeeId);
    dbModule.saveEmployees(updatedEmployees);
    browserAccounts.revokeEmployee(employeeId);
    dbModule.deleteEmployeeDevicesByEmployee(employeeId);
    dbModule.deleteAccountAccessByEmployee(employeeId);
    writeBrowserAuditLog(request, {
      action: 'delete',
      target_type: 'employee',
      target_id: employeeId,
      summary: `刪除員工 ${employeeId}`,
      before_data: deletedEmployee
    });
    notifyDesktop('employees', getBrowserSyncMeta(request));
    response.json({ success: true, message: '員工資料已刪除。' });
  });

  const requireEmployeeBrowserSettingsAccess = (write) => (request, response, next) => {
    if (write && request.browserSession.impersonation?.active) return response.status(403).json({ success: false, error: '身份模擬不能修改員工個別設定。' });
    if (request.browserSession.role === 'system_admin') return next();
    if (!write && request.browserSession.role === 'admin' && hasAdminPermission(request.browserSession, 'admin.security.manage')) return next();
    return requireAdminPermission(write ? 'admin.security.manage' : 'admin.security.view')(request, response, next);
  };
  server.get('/api/browser/employee-browser-settings', requireBrowserSession, requireEmployeeBrowserSettingsAccess(false), (request, response) => {
    response.json({ success: true, settings: dbModule.getEmployeeBrowserSettings().state() });
  });
  server.post('/api/browser/employee-browser-settings', requireBrowserSession, requireEmployeeBrowserSettingsAccess(true), (request, response) => {
    try {
      const settings = dbModule.getEmployeeBrowserSettings().save(request.body || {}, (entry) => buildBrowserAuditLogEntry(request, entry));
      notifyDesktop('securitySettings', getBrowserSyncMeta(request));
      response.json({ success: true, settings, message: '員工打卡查詢範圍與裝置上限已更新。' });
    } catch (error) {
      response.status(error.status || 500).json({ success: false, error: error.status ? error.message : '員工個別設定儲存失敗，未儲存異動。' });
    }
  });

  server.post('/api/browser/admin/browser-punch-permissions', requireBrowserSession, (request, response, next) => {
    if (request.browserSession.impersonation?.active) return response.status(403).json({ success: false, error: '身份模擬不能修改打卡權限。' });
    if (request.browserSession.role === 'system_admin') return next();
    return requireAdminPermission('admin.security.manage')(request, response, next);
  }, (request, response) => {
    try {
      dbModule.getBrowserPunchPermissions().save(request.body || {}, (entry) => buildBrowserAuditLogEntry(request, entry));
      notifyDesktop('securitySettings', getBrowserSyncMeta(request));
      response.json({ success: true, message: '員工網頁打卡權限已更新。' });
    } catch (error) {
      response.status(error.status || 500).json({ success: false, error: error.status ? error.message : '打卡權限儲存失敗，未儲存異動。' });
    }
  });

  server.post('/api/browser/admin/security-settings/save', requireBrowserSession, requireAdminPermission('admin.security.manage'), (request, response) => {
    try {
      const previousSettings = getBrowserSecuritySettings();
      const body = request.body || {};
      if (Object.hasOwn(body, 'maxDevicesPerEmployee')) {
        const value = body.maxDevicesPerEmployee;
        if (!['number', 'string'].includes(typeof value) || !Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > 4) {
          throw createHttpError('每人裝置綁定上限必須為 1 至 4 的整數。', 400);
        }
      }
      const nextSettings = normalizeBrowserSecuritySettings({ ...body,
        maxDevicesPerEmployee: body.maxDevicesPerEmployee ?? previousSettings.maxDevicesPerEmployee });
      dbModule.setSetting('browserSecuritySettings', nextSettings);
      writeBrowserAuditLog(request, {
        action: 'update',
        target_type: 'browser_security_setting',
        target_id: 'browserSecuritySettings',
        summary: '更新遠端打卡安全設定',
        before_data: previousSettings,
        after_data: nextSettings
      });
      notifyDesktop('securitySettings', getBrowserSyncMeta(request));
      response.json({ success: true, message: '遠端打卡安全設定已更新。' });
    } catch (error) {
      response.status(error.statusCode || 400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/employee-device/delete', requireBrowserSession, requireAdminPermission('admin.security.manage'), (request, response) => {
    const employeeId = String(request.body?.employeeId || '').trim();
    const deviceId = String(request.body?.deviceId || '').trim();
    if (!employeeId || !deviceId) {
      response.status(400).json({ success: false, error: '缺少 employeeId 或 deviceId。' });
      return;
    }

    const device = dbModule.getEmployeeDevice(employeeId, deviceId);
    if (!device) {
      response.status(404).json({ success: false, error: '找不到指定的綁定裝置。' });
      return;
    }

    try {
      dbModule.getSupervisors().transaction(() => {
        dbModule.deleteEmployeeDevice(employeeId, deviceId);
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: 'delete', target_type: 'employee_device', target_id: `${employeeId}:${deviceId}`,
          summary: `解除 ${employeeId} 的綁定裝置`, before_data: device
        }));
      });
    } catch (error) {
      response.status(500).json({ success: false, error: '解除裝置失敗，綁定未變更，請稍後再試。' });
      return;
    }
    notifyDesktop('employeeDevices', getBrowserSyncMeta(request));
    notifyDesktop('auditLogs', getBrowserSyncMeta(request));
    response.json({ success: true, message: '裝置綁定已解除。' });
  });

  server.post('/api/browser/admin/employee-devices/clear', requireBrowserSession, requireAdminPermission('admin.security.manage'), (request, response) => {
    const employeeId = String(request.body?.employeeId || '').trim();
    if (!employeeId) {
      response.status(400).json({ success: false, error: '缺少 employeeId。' });
      return;
    }

    const devices = dbModule.loadEmployeeDevices(employeeId);
    const confirmationError = confirmedDeviceClear(request.body, devices);
    if (confirmationError) {
      response.status(confirmationError.status).json({ success: false, error: confirmationError.error });
      return;
    }
    try {
      dbModule.getSupervisors().transaction(() => {
        dbModule.deleteEmployeeDevicesByEmployee(employeeId);
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: 'clear', target_type: 'employee_device', target_id: employeeId,
          summary: `解除 ${employeeId} 的全部 ${devices.length} 台綁定裝置（工號及影響範圍已確認）`,
          before_data: devices
        }));
      });
    } catch (error) {
      response.status(500).json({ success: false, error: '解除裝置失敗，綁定未變更，請稍後再試。' });
      return;
    }
    notifyDesktop('employeeDevices', getBrowserSyncMeta(request));
    notifyDesktop('auditLogs', getBrowserSyncMeta(request));
    response.json({ success: true, message: `已解除 ${employeeId} 的 ${devices.length} 台裝置綁定；其他員工不受影響。` });
  });

  server.post('/api/browser/admin/account-access/save', requireBrowserSession, requireAccountAccessManagement, (request, response) => {
    try {
      const previousRecords = dbModule.loadAccountAccessRecords();
      const records = validateAccountAccessSave(request.body?.accounts || [], request);
      dbModule.saveAccountAccessRecords(records);
      writeBrowserAuditLog(request, {
        action: 'save',
        target_type: 'account_access',
        target_id: 'all',
        summary: `更新帳號權限設定，共 ${records.length} 筆`,
        before_data: { count: previousRecords.length },
        after_data: { count: records.length }
      });
      notifyDesktop('accountAccess', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '帳號權限設定已更新。',
        dashboard: buildDashboardForSession(request.browserSession)
      });
    } catch (error) {
      response.status(error.statusCode || 400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/system-admin/credentials/save', requireBrowserSession, requireBrowserRole(SYSTEM_ADMIN_ROLE), (request, response) => {
    try {
      const current = getSystemAdminCredentials();
      const currentPassword = String(request.body?.currentPassword || '').trim();
      const username = String(request.body?.username || '').trim();
      const newPassword = String(request.body?.newPassword || '').trim();
      const confirmPassword = String(request.body?.confirmPassword || '').trim();

      if (currentPassword !== current.password) {
        throw createHttpError('目前系統管理者密碼不正確。', 401);
      }
      if (!username) {
        throw createHttpError('系統管理者帳號不可空白。', 400);
      }
      if (newPassword || confirmPassword) {
        if (newPassword.length < 6) {
          throw createHttpError('新的系統管理者密碼至少需要 6 個字元。', 400);
        }
        if (newPassword !== confirmPassword) {
          throw createHttpError('新密碼與確認密碼不一致。', 400);
        }
      }

      dbModule.setSetting('systemAdminUsername', username);
      if (newPassword) {
        dbModule.setSetting('systemAdminPassword', newPassword);
      }

      writeAuditLog({
        actor_id: SYSTEM_ADMIN_SESSION_ID,
        actor_name: '系統管理者',
        role: SYSTEM_ADMIN_ROLE,
        channel: 'browser',
        action: 'update',
        target_type: 'system_admin_account',
        target_id: username,
        summary: '更新網頁端系統管理者帳號。',
        before_data: {
          username: current.username
        },
        after_data: {
          username,
          password_changed: Boolean(newPassword)
        },
        success: true,
        ip_address: getRequestIpAddress(request),
        session_token_suffix: getSessionTokenSuffix(request.browserSession.token)
      });

      browserAccounts.revokeSystemAdmins();
      response.json({ success: true, requiresLogin: true, message: '系統管理者帳號設定已更新，請重新登入。' });
    } catch (error) {
      response.status(error.statusCode || 400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/shifts/save', requireBrowserSession, requireAdminPermission('admin.shifts.manage'), (request, response) => {
    const previousShifts = dbModule.loadShifts();
    const shifts = Array.isArray(request.body?.shifts)
      ? request.body.shifts.map((shift) => ({
        name: String(shift.name || '').trim(),
        start: String(shift.start || '').trim(),
        end: String(shift.end || '').trim()
      }))
      : [];
    dbModule.saveShifts(shifts);
    writeBrowserAuditLog(request, {
      action: 'save',
      target_type: 'shift_batch',
      target_id: 'all',
      summary: `儲存班別設定，共 ${shifts.length} 組`,
      before_data: { count: previousShifts.length },
      after_data: { count: shifts.length }
    });
    notifyDesktop('shifts', getBrowserSyncMeta(request));
    response.json({ success: true, message: '班別設定已更新。' });
  });

  server.post('/api/browser/admin/manual-punch', requireBrowserSession, requireAdminPermission('admin.manualPunch.create'), (request, response) => {
    const { employeeQuery, date, time, shift, status } = request.body || {};
    const employee = getEmployeeByAnyCredential(String(employeeQuery || '').trim());
    if (!employee) {
      response.status(404).json({ success: false, error: '找不到員工，請確認工號、卡號或密碼。' });
      return;
    }
    if (!date || !time) {
      response.status(400).json({ success: false, error: '請輸入補登日期與時間。' });
      return;
    }

    const timestamp = new Date(`${date}T${time}`).getTime();
    dbModule.addPunchRecord({
      id: employee.id,
      timestamp,
      type: status === 'out' ? 'out' : 'in',
      shift: String(shift || '').trim() || '手動補登',
      status: '正常',
      source: 'manual'
    });
    writeBrowserAuditLog(request, {
      action: 'punch',
      target_type: 'manual_punch',
      target_id: `${employee.id}_${timestamp}`,
      summary: `為 ${employee.id} ${employee.name} 建立手動補登`,
      after_data: {
        employee_id: employee.id,
        type: status === 'out' ? 'out' : 'in',
        shift: String(shift || '').trim() || '手動補登',
        date,
        time
      }
    });
    notifyDesktop('punchRecords', getBrowserSyncMeta(request));
    response.json({ success: true, message: `已為 ${employee.name} 補登打卡。` });
  });

  server.post('/api/browser/admin/reports/query', requireBrowserSession, requireAdminPermission('admin.reports.view'), (request, response) => {
    try {
      const report = buildAdminAttendanceReport(request.body || {});
      response.json({
        success: true,
        message: '考勤報表查詢完成。',
        data: report
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  // ★ [11] 管理端紀錄查詢端點回傳篩選後總筆數與固定 50 筆頁面，不再依賴 dashboard 的截斷陣列。
  server.post('/api/browser/admin/leave/requests/query', requireBrowserSession, requireAdminPermission('admin.leave.review'), (request, response) => {
    try {
      const page = buildAdminLeaveRequestsPage(request.body || {}, undefined, undefined, {advanceNotices:true});
      response.json({
        success: true,
        message: `請假紀錄查詢完成，共 ${page.totalCount} 筆。`,
        data: page
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/overtime/requests/query', requireBrowserSession, requireAdminPermission('admin.overtime.view'), (request, response) => {
    try {
      const page = buildAdminOvertimeRequestsPage(request.body || {});
      response.json({
        success: true,
        message: `加班申請紀錄查詢完成，共 ${page.totalCount} 筆。`,
        data: page
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });
  // ★ [11] 結束。

  server.post('/api/browser/admin/reports/export', requireBrowserSession, requireAdminPermission('admin.reports.export'), (request, response) => {
    try {
      // ★ [12] 新版詳細模板才納入已核准加班；既有 payroll 與 payroll_leave 模板維持原列集合與欄位相容性。
      const templateId = normalizeAttendanceExportTemplateId(request.body?.templateId || 'payroll');
      const includeOvertime = templateId === 'payroll_leave_overtime';
      const report = buildAdminAttendanceReport(request.body || {}, { includeOvertime, exporting: true });
      const startDate = new Date(`${report.filters.startDate}T00:00:00`);
      const endDate = new Date(`${report.filters.endDate}T23:59:59.999`);
      const exportPrefix = templateId === 'payroll_leave_overtime'
        ? '考勤薪資請假加班明細'
        : templateId === 'payroll_leave'
          ? '考勤薪資請假明細'
          : '考勤報表';
      const overtimeRecords = report.records.filter((record) => record.recordKind === 'overtime');
      const overtimeRequestCount = new Set(overtimeRecords.map((record) => record.overtimeRequestId).filter(Boolean)).size;
      const overtimeHours = roundAttendanceHours(overtimeRecords.reduce((total, record) => total + Number(record.overtimeDurationHours || 0), 0));
      writeBrowserAuditLog(request, {
        action: 'export',
        target_type: 'attendance_report',
        target_id: `${report.filters.startDate}_${report.filters.endDate}`,
        summary: `匯出${exportPrefix}，共 ${report.records.length} 筆`,
        after_data: {
          employee_id: report.filters.employeeId || '',
          start_date: report.filters.startDate,
          end_date: report.filters.endDate,
          template_id: templateId,
          category: report.filters.category || 'all',
          record_count: report.records.length,
          overtime_request_count: overtimeRequestCount,
          approved_overtime_hours: overtimeHours
        }
      });

      response.json({
        success: true,
        message: includeOvertime
          ? `薪資請假／加班明細已產生，含 ${overtimeRequestCount} 張核准加班單、${overtimeHours} 小時。`
          : '考勤報表匯出內容已產生。',
        data: {
          fileName: buildExportFileName(exportPrefix, startDate, endDate),
          csvContent: buildAttendanceExportCsv(report.records, [], {
            templateId,
            customFieldIds: getAttendanceExportCustomFields()
          })
        }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.get('/api/browser/admin/leave-audit', requireBrowserSession, requireAdminPermission('admin.leave.review'), (request, response) => {
    try {
      response.json({ success: true, data: queryAdminLeaveAudit(request.query || {}) });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/leave-audit/export', requireBrowserSession, requireAdminPermission('admin.leave.review'), (request, response) => {
    try {
      const audit = queryAdminLeaveAudit(request.body || {});
      writeBrowserAuditLog(request, {
        action: 'export',
        target_type: 'leave_audit_alerts',
        target_id: 'leave_attendance_audit',
        summary: `匯出 ${audit.filters.month} 請假出勤查核，共 ${audit.records.length} 筆`,
        after_data: { record_count: audit.records.length, filters: audit.filters }
      });
      response.json({
        success: true,
        message: '已依目前篩選產生請假出勤查核 CSV。',
        data: {
          fileName: `請假出勤查核_${audit.filters.month}.csv`,
          csvContent: buildLeaveAlertsCsv(audit.records),
          totalCount: audit.records.length,
          filters: audit.filters
        }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/leave/paper-approved', requireBrowserSession, requireAdminPermission('admin.leave.paperCreate'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能儲存紙本請假補登。', 403);
      const employees = dbModule.loadEmployees();
      const leaveTypes = dbModule.loadLeaveTypes();
      const employeeIds = parsePaperApprovalEmployeeIds(request.body);
      if (!employeeIds.length) throw createHttpError('請至少選擇一位請假員工。', 400);

      const selectedEmployees = employeeIds
        .map((employeeId) => employees.find((item) => item.id === employeeId))
        .filter(Boolean);
      const selectedEmployeeIds = new Set(selectedEmployees.map((employee) => employee.id));
      const missingEmployeeIds = employeeIds.filter((employeeId) => !selectedEmployeeIds.has(employeeId));
      if (missingEmployeeIds.length) {
        throw createHttpError(`找不到有效的請假員工：${missingEmployeeIds.join('、')}`, 404);
      }
      const requestReasons = employeeRequestReasons('leave', request.body, employeeIds, { paper:true });

      const leaveTypeId = String(request.body?.leaveTypeId || request.body?.leave_type_id || '').trim();
      const leaveType = leaveTypes.find((type) => type.id === leaveTypeId && type.enabled);
      if (!leaveType) throw createHttpError('請選擇有效的假別。', 400);

      const { startAt, endAt, selection } = resolveSubmittedLeavePeriod(request.body);
      const durationHours = selection.duration_hours;
      if (durationHours <= 0) throw createHttpError('請輸入有效的請假時數。', 400);
      const overlappingEmployees = selectedEmployees.filter((employee) => dbModule.hasOverlappingLeaveRequest(employee.id, startAt, endAt, '', selection));
      if (overlappingEmployees.length) {
        const names = overlappingEmployees.map((employee) => `${employee.id} ${employee.name || ''}`.trim()).join('、');
        throw createHttpError(`下列員工在此時段已有待審或已核准的請假申請：${names}`, 409);
      }

      const now = Date.now();
      const paperNo = String(request.body?.paperNo || '').trim();
      const paperApprovedBy = String(request.body?.approvedBy || '').trim();
      const paperNote = String(request.body?.comment || '').trim();
      const paperComment = buildPaperApprovalComment({
        paperNo,
        approvedBy: paperApprovedBy,
        comment: paperNote
      });
      const createdRequests = dbModule.getSupervisors().transaction(() => selectedEmployees.map((employee, index) => {
        const supervisorId = getLeaveSupervisorForEmployee(employee) || '';
        const leaveRequest = {
          id: `leave_paper_${now}_${index}_${crypto.randomBytes(4).toString('hex')}`,
          employee_id: employee.id,
          leave_type_id: leaveType.id,
          start_at: startAt,
          end_at: endAt,
          ...selection,
          reason: requestReasons.get(employee.id),
          status: 'approved',
          supervisor_id: supervisorId,
          supervisor_decision: 'approved',
          supervisor_comment: paperComment,
          supervisor_decided_at: now,
          admin_decision_by: request.browserSession.employeeId,
          admin_comment: paperComment,
          admin_decided_at: now,
          approval_mode: 'admin_paper_approved',
          paper_no: paperNo,
          paper_approved_by: paperApprovedBy,
          paper_comment: paperNote,
          corrected_from_request_id: null,
          created_at: now,
          updated_at: now
        };
        const savedLeaveRequest = dbModule.createLeaveRequest(leaveRequest);
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: 'create',
          target_type: 'leave_request',
          target_id: leaveRequest.id,
          summary: `管理者紙本補登 ${employee.id} ${employee.name} 已核准請假：${leaveType.name}`,
          after_data: {
            ...savedLeaveRequest,
            paper_no: paperNo,
            paper_approved_by: paperApprovedBy,
            batch_employee_ids: employeeIds
          }
        }));
        return leaveRequest;
      }));
      notifyDesktop('leaveRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: `已為 ${createdRequests.length} 位員工建立紙本核准請假紀錄。`,
        data: {
          createdCount: createdRequests.length,
          dashboard: buildDashboardForSession(request.browserSession)
        }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/leave/paper-approved/correct', requireBrowserSession, requireAdminPermission('admin.leave.paperCreate'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能修正紙本請假補登。', 403);
      const requestId = String(request.body?.requestId || '').trim();
      const original = dbModule.getLeaveRequestById(requestId);
      if (!original) throw createHttpError('找不到要修正的請假補登紀錄。', 404);
      if (original.approval_mode !== 'admin_paper_approved') {
        throw createHttpError('只能修正管理者建立的紙本請假補登。', 403);
      }
      if (original.status !== 'approved') {
        throw createHttpError('只有仍為已核准狀態的紙本請假補登可以修正。', 400);
      }

      const employees = dbModule.loadEmployees();
      const employeeIds = parsePaperApprovalEmployeeIds(request.body);
      if (employeeIds.length !== 1) throw createHttpError('修正補登時請選擇一位請假員工。', 400);
      const employee = employees.find((item) => item.id === employeeIds[0]);
      if (!employee) throw createHttpError('找不到有效的請假員工。', 404);

      const leaveTypes = dbModule.loadLeaveTypes();
      const leaveTypeId = String(request.body?.leaveTypeId || request.body?.leave_type_id || '').trim();
      const leaveType = leaveTypes.find((type) => type.id === leaveTypeId && (type.enabled || type.id === original.leave_type_id));
      if (!leaveType) throw createHttpError('請選擇有效的假別。', 400);

      const { startAt, endAt, selection } = resolveSubmittedLeavePeriod(request.body, original);
      const durationHours = selection.duration_hours;
      if (durationHours <= 0) throw createHttpError('請輸入有效的請假時數。', 400);
      if (dbModule.hasOverlappingLeaveRequest(employee.id, startAt, endAt, original.id, selection)) {
        throw createHttpError(`${employee.id} ${employee.name || ''} 在此時段已有其他待審或已核准的請假申請。`, 409);
      }

      const now = Date.now();
      const paperNo = String(request.body?.paperNo || '').trim();
      const paperApprovedBy = String(request.body?.approvedBy || '').trim();
      const paperNote = String(request.body?.comment || '').trim();
      const paperComment = buildPaperApprovalComment({
        paperNo,
        approvedBy: paperApprovedBy,
        comment: paperNote
      });
      const updates = {
        employee_id: employee.id,
        leave_type_id: leaveType.id,
        start_at: startAt,
        end_at: endAt,
        ...selection,
        reason: String(request.body?.reason || '').trim(),
        supervisor_id: original.supervisor_id || getLeaveSupervisorForEmployee(employee) || '',
        supervisor_decision: 'approved',
        supervisor_comment: paperComment,
        supervisor_decided_at: original.supervisor_decided_at || now,
        admin_decision_by: original.admin_decision_by || request.browserSession.employeeId,
        admin_comment: paperComment,
        admin_decided_at: original.admin_decided_at || now,
        paper_no: paperNo,
        paper_approved_by: paperApprovedBy,
        paper_comment: paperNote,
        updated_at: now
      };
      const auditLog = buildBrowserAuditLogEntry(request, {
        action: 'correct',
        target_type: 'leave_request',
        target_id: original.id,
        summary: `修正紙本請假補登 ${original.id}`,
        before_data: original,
        after_data: {
          ...original,
          ...updates
        }
      });
      const updatedRequest = dbModule.updatePaperLeaveRequest({ requestId: original.id, updates, auditLog });
      notifyDesktop('auditLogs', getBrowserSyncMeta(request));
      notifyDesktop('leaveRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '紙本請假補登已直接修正，補登編號維持不變。',
        data: {
          requestId: updatedRequest.id,
          dashboard: buildDashboardForSession(request.browserSession)
        }
      });
    } catch (error) {
      response.status(error.code === 'PAPER_REQUEST_STATE_CHANGED' ? 409 : (error.statusCode || 500))
        .json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/leave/paper-approved/cancel', requireBrowserSession, requireAdminPermission('admin.leave.paperCreate'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能作廢紙本請假補登。', 403);
      const requestId = String(request.body?.requestId || '').trim();
      const original = dbModule.getLeaveRequestById(requestId);
      if (!original) throw createHttpError('找不到要作廢的請假補登紀錄。', 404);
      if (original.approval_mode !== 'admin_paper_approved') {
        throw createHttpError('只能作廢管理者建立的紙本請假補登。', 403);
      }
      if (original.status !== 'approved') {
        throw createHttpError('只有仍為已核准狀態的紙本請假補登可以作廢。', 400);
      }
      const cancelledAt = Date.now();
      const auditLog = buildBrowserAuditLogEntry(request, {
        action: 'cancel',
        target_type: 'leave_request',
        target_id: requestId,
        summary: `作廢紙本請假補登 ${requestId}`,
        before_data: original,
        after_data: { status: 'cancelled', cancelled_at: cancelledAt }
      });
      const result = dbModule.cancelPaperLeaveRequest({ requestId, cancelledAt, auditLog });
      if (result.changes !== 1) throw createHttpError('補登狀態已變更，請重新整理後再試。', 409);
      notifyDesktop('auditLogs', getBrowserSyncMeta(request));
      notifyDesktop('leaveRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '紙本請假補登已作廢，紀錄仍會保留供查核。',
        data: { dashboard: buildDashboardForSession(request.browserSession) }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/overtime/export', requireBrowserSession, requireAdminPermission('admin.overtime.view'), (request, response) => {
    try {
      const employees = dbModule.loadEmployees();
      const reportType = String(request.body?.reportType || 'alerts').trim() === 'requests' ? 'requests' : 'alerts';
      // ★ [13] 申請 CSV 依目前篩選匯出「全部符合資料」，不受畫面每頁 50 筆或舊 300 筆上限影響。
      const queryContext = reportType === 'requests'
        ? buildAdminOvertimeRequestQueryContext(request.body || {}, employees)
        : null;
      const overtimeLookup = buildOvertimeLookup(employees);
      const rows = reportType === 'requests'
        ? dbModule.queryOvertimeRequests({ ...queryContext.dbFilters, limit: null })
          .map((item) => formatOvertimeRequestForDashboard(item, overtimeLookup))
        : buildOvertimeAttendanceAlerts({ employees });
      const csvContent = reportType === 'requests'
        ? buildOvertimeRequestsCsv(rows)
        : buildOvertimeAlertsCsv(rows);
      const today = new Date();
      const prefix = reportType === 'requests' ? '加班申請紀錄' : '加班出勤查核';

      writeBrowserAuditLog(request, {
        action: 'export',
        target_type: reportType === 'requests' ? 'overtime_requests' : 'overtime_audit_alerts',
        target_id: reportType,
        summary: `匯出${prefix}，共 ${rows.length} 筆`,
        after_data: {
          report_type: reportType,
          record_count: rows.length,
          filters: queryContext?.filters || {}
        }
      });

      response.json({
        success: true,
        message: `${prefix}匯出內容已產生。`,
        data: {
          fileName: buildExportFileName(prefix, today, today),
          csvContent
        }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/overtime/paper-approved', requireBrowserSession, requireAdminPermission('admin.overtime.paperCreate'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能儲存紙本加班補登。', 403);
      const employees = dbModule.loadEmployees();
      const employeeIds = parsePaperApprovalEmployeeIds(request.body);
      if (!employeeIds.length) throw createHttpError('請至少選擇一位加班員工。', 400);

      const selectedEmployees = employeeIds
        .map((employeeId) => employees.find((item) => item.id === employeeId))
        .filter(Boolean);
      const selectedEmployeeIds = new Set(selectedEmployees.map((employee) => employee.id));
      const missingEmployeeIds = employeeIds.filter((employeeId) => !selectedEmployeeIds.has(employeeId));
      if (missingEmployeeIds.length) {
        throw createHttpError(`找不到有效的加班員工：${missingEmployeeIds.join('、')}`, 404);
      }
      const requestReasons = employeeRequestReasons('overtime', request.body, employeeIds, { paper:true });

      const startAt = parseLeaveDateTime(request.body?.startDate, request.body?.startTime, '18:00');
      const endAt = parseLeaveDateTime(request.body?.endDate, request.body?.endTime, '20:00');
      if (endAt <= startAt) throw createHttpError('加班結束時間必須晚於開始時間。', 400);

      const period = calculateOvertimePeriod(startAt, endAt, request.body || {}, { rejectLegacyHoursMismatch: true });
      const breakSource = resolveOvertimeBreakSource(startAt, endAt, period.break_minutes, request.body?.breakSource);
      const durationHours = period.duration_hours;
      if (durationHours <= 0) throw createHttpError('請輸入有效的加班時數。', 400);
      const overlappingEmployees = selectedEmployees.filter((employee) => dbModule.hasOverlappingOvertimeRequest(employee.id, startAt, endAt));
      if (overlappingEmployees.length) {
        const names = overlappingEmployees.map((employee) => `${employee.id} ${employee.name || ''}`.trim()).join('、');
        throw createHttpError(`下列員工在此時段已有待審或已核准的加班申請：${names}`, 409);
      }

      const now = Date.now();
      const paperNo = String(request.body?.paperNo || '').trim();
      const paperApprovedBy = String(request.body?.approvedBy || '').trim();
      const paperNote = String(request.body?.comment || '').trim();
      const paperComment = buildPaperApprovalComment({
        paperNo,
        approvedBy: paperApprovedBy,
        comment: paperNote
      });
      const createdRequests = dbModule.getSupervisors().transaction(() => selectedEmployees.map((employee, index) => {
        const overtimeRequest = {
          id: `overtime_paper_${now}_${index}_${crypto.randomBytes(4).toString('hex')}`,
          employee_id: employee.id,
          applicant_id: request.browserSession.employeeId,
          applicant_role: 'admin_paper_proxy',
          start_at: startAt,
          end_at: endAt,
          duration_hours: durationHours,
          break_minutes: period.break_minutes,
          break_source: breakSource,
          conditional_review_fingerprint: request.body?.conditionalReviewFingerprints?.[employee.id],
          reason: requestReasons.get(employee.id),
          status: 'approved',
          supervisor_id: request.browserSession.employeeId,
          supervisor_decision: 'approved',
          supervisor_comment: paperComment,
          supervisor_decided_at: now,
          approval_mode: 'admin_paper_approved',
          paper_no: paperNo,
          paper_approved_by: paperApprovedBy,
          paper_comment: paperNote,
          corrected_from_request_id: null,
          created_at: now,
          updated_at: now
        };
        dbModule.createOvertimeRequest(overtimeRequest);
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: 'create',
          target_type: 'overtime_request',
          target_id: overtimeRequest.id,
          summary: `管理者紙本補登 ${employee.id} ${employee.name} 加班（${getOvertimeStatusText(dbModule.getOvertimeRequestById(overtimeRequest.id).status)}）`,
          after_data: {
            ...dbModule.getOvertimeRequestById(overtimeRequest.id),
            paper_no: paperNo,
            paper_approved_by: paperApprovedBy,
            batch_employee_ids: employeeIds
          }
        }));
        return dbModule.getOvertimeRequestById(overtimeRequest.id);
      }));
      notifyDesktop('auditLogs', getBrowserSyncMeta(request));
      notifyDesktop('overtimeRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: `已為 ${createdRequests.length} 位員工建立紙本加班紀錄${createdRequests.some(row => row.status === 'pending_additional') ? '；符合條件者待額外複核後才完成核准' : ''}。`,
        data: {
          createdCount: createdRequests.length,
          dashboard: buildDashboardForSession(request.browserSession)
        }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/overtime/paper-approved/correct', requireBrowserSession, requireAdminPermission('admin.overtime.paperCreate'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能儲存紙本加班補登。', 403);
      const requestId = String(request.body?.requestId || '').trim();
      const original = dbModule.getOvertimeRequestById(requestId);
      if (!original) throw createHttpError('找不到要修正的加班補登紀錄。', 404);
      if (original.approval_mode !== 'admin_paper_approved') {
        throw createHttpError('只能修正管理者建立的紙本加班補登。', 403);
      }
      if (original.status !== 'approved') {
        throw createHttpError('只有仍為已核准狀態的紙本加班補登可以修正。', 400);
      }

      const employees = dbModule.loadEmployees();
      const employeeIds = parsePaperApprovalEmployeeIds(request.body);
      if (employeeIds.length !== 1) throw createHttpError('修正補登時請選擇一位加班員工。', 400);
      const employee = employees.find((item) => item.id === employeeIds[0]);
      if (!employee) throw createHttpError('找不到有效的加班員工。', 404);

      const startAt = parseLeaveDateTime(request.body?.startDate, request.body?.startTime, '18:00');
      const endAt = parseLeaveDateTime(request.body?.endDate, request.body?.endTime, '20:00');
      if (endAt <= startAt) throw createHttpError('加班結束時間必須晚於開始時間。', 400);
      if (!Object.hasOwn(request.body || {}, 'breakMinutes') && !Object.hasOwn(request.body || {}, 'break_minutes')) throw createHttpError('修正紙本加班時請明確填寫休息分鐘。', 400);
      if (original.break_minutes == null && request.body?.confirmLegacyBreak !== true) throw createHttpError('舊紙本加班未記錄休息，請核對休息分鐘與重算時數並確認後再儲存。', 400);
      const period = calculateOvertimePeriod(startAt, endAt, request.body || {}, { rejectLegacyHoursMismatch: true });
      const durationHours = period.duration_hours;
      if (durationHours <= 0) throw createHttpError('請輸入有效的加班時數。', 400);
      if (dbModule.hasOverlappingOvertimeRequest(employee.id, startAt, endAt, original.id)) {
        throw createHttpError(`${employee.id} ${employee.name || ''} 在此時段已有其他待審或已核准的加班申請。`, 409);
      }

      const now = Date.now();
      const paperNo = String(request.body?.paperNo || '').trim();
      const paperApprovedBy = String(request.body?.approvedBy || '').trim();
      const paperNote = String(request.body?.comment || '').trim();
      const paperComment = buildPaperApprovalComment({
        paperNo,
        approvedBy: paperApprovedBy,
        comment: paperNote
      });
      const updates = {
        employee_id: employee.id,
        applicant_id: original.applicant_id || request.browserSession.employeeId,
        applicant_role: original.applicant_role || 'admin_paper_proxy',
        start_at: startAt,
        end_at: endAt,
        duration_hours: durationHours,
        break_minutes: period.break_minutes,
        reason: String(request.body?.reason || '').trim(),
        supervisor_id: original.supervisor_id || request.browserSession.employeeId,
        supervisor_decision: 'approved',
        supervisor_comment: paperComment,
        supervisor_decided_at: original.supervisor_decided_at || now,
        paper_no: paperNo,
        paper_approved_by: paperApprovedBy,
        paper_comment: paperNote,
        updated_at: now
      };
      const auditLog = buildBrowserAuditLogEntry(request, {
        action: 'correct',
        target_type: 'overtime_request',
        target_id: original.id,
        summary: `修正紙本加班補登 ${original.id}`,
        before_data: original,
        after_data: {
          ...original,
          ...updates
        }
      });
      const updatedRequest = dbModule.updatePaperOvertimeRequest({ requestId: original.id, updates, auditLog });
      notifyDesktop('auditLogs', getBrowserSyncMeta(request));
      notifyDesktop('overtimeRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '紙本加班補登已直接修正，補登編號維持不變。',
        data: {
          requestId: updatedRequest.id,
          dashboard: buildDashboardForSession(request.browserSession)
        }
      });
    } catch (error) {
      response.status(error.code === 'PAPER_REQUEST_STATE_CHANGED' ? 409 : (error.statusCode || 500))
        .json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/overtime/paper-approved/cancel', requireBrowserSession, requireAdminPermission('admin.overtime.paperCreate'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能作廢紙本加班補登。', 403);
      const requestId = String(request.body?.requestId || '').trim();
      const original = dbModule.getOvertimeRequestById(requestId);
      if (!original) throw createHttpError('找不到要作廢的加班補登紀錄。', 404);
      if (original.approval_mode !== 'admin_paper_approved') {
        throw createHttpError('只能作廢管理者建立的紙本加班補登。', 403);
      }
      if (!['approved', 'pending_additional'].includes(original.status)) {
        throw createHttpError('只有已核准或待額外複核的紙本加班補登可以作廢。', 400);
      }
      const cancelledAt = Date.now();
      const auditLog = buildBrowserAuditLogEntry(request, {
        action: 'cancel',
        target_type: 'overtime_request',
        target_id: requestId,
        summary: `作廢紙本加班補登 ${requestId}`,
        before_data: original,
        after_data: { status: 'cancelled', cancelled_at: cancelledAt }
      });
      const result = dbModule.cancelPaperOvertimeRequest({ requestId, cancelledAt, auditLog });
      if (result.changes !== 1) throw createHttpError('補登狀態已變更，請重新整理後再試。', 409);
      notifyDesktop('auditLogs', getBrowserSyncMeta(request));
      notifyDesktop('overtimeRequests', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '紙本加班補登已作廢，紀錄仍會保留供查核。',
        data: { dashboard: buildDashboardForSession(request.browserSession) }
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/leave/final-decision', requireBrowserSession, requireAdminPermission('admin.leave.review'), (request, response) => {
    try {
      if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能終審請假申請。', 403);
      const requestId = String(request.body?.requestId || '').trim();
      const decision = String(request.body?.decision || '').trim();
      if (!['approved', 'rejected'].includes(decision)) throw createHttpError('請選擇有效審核結果。', 400);
      const previewResult = dbModule.getSupervisors().transaction(() => {
        const leaveRequest = dbModule.getLeaveRequestById(requestId);
        if (!leaveRequest) throw createHttpError('找不到指定的請假申請。', 404);
        if (leaveRequest.status !== 'pending_admin') {
          throw createHttpError('這張請假申請目前不在管理部複核階段。', 400);
        }
        const comment = typeof request.body?.comment === 'string' ? request.body.comment.trim() : '';
        if (decision === 'rejected' && !comment) throw createHttpError('駁回請填寫原因。', 400);
        const preview = decisionPreview(dbModule, request.browserSession, 'leave', leaveRequest, 'admin', decision, comment);
        if (request.body.previewDecision === true) return {
          success: true, ...preview, employeeId: leaveRequest.employee_id,
          employeeName: getEmployeeById(leaveRequest.employee_id)?.name || '',
          startAt: formatTaipeiDateTime(leaveRequest.start_at), endAt: formatTaipeiDateTime(leaveRequest.end_at)
        };
        requireConfirmation(request.body.decisionConfirmation, preview.decisionConfirmation);
        dbModule.updateLeaveRequestAdminDecision({
          requestId,
          decision,
          adminId: request.browserSession.employeeId,
          comment,
          decidedAt: Date.now()
        });
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: decision === 'approved' ? 'approve' : 'reject',
          target_type: 'leave_request',
          target_id: requestId,
          summary: `管理部${decision === 'approved' ? '終審核准' : '終審駁回'}請假申請 ${requestId}`,
          before_data: leaveRequest,
          after_data: { decision, comment, departmentReview: decisionAudit(preview.departmentNotice, decision) }
        }));
      });
      if (previewResult) return response.json(previewResult);
      notifyDesktop('leaveRequests', getBrowserSyncMeta(request));
      response.json({ success: true, message: decision === 'approved' ? '請假申請已核准生效。' : '請假申請已由管理部駁回。' });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/leave-types/save', requireBrowserSession, requireAdminPermission('admin.leave.settings'), (request, response) => {
    try {
      const types = Array.isArray(request.body?.leaveTypes)
        ? request.body.leaveTypes.map(normalizeLeaveTypePayload)
        : [];
      if (!types.some((type) => type.id && type.name)) {
        throw createHttpError('至少需要保留一個有效假別。', 400);
      }
      dbModule.getSupervisors().transaction(() => {
        const previousTypes = dbModule.loadLeaveTypes();
        dbModule.saveLeaveTypes(types);
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: 'save', target_type: 'leave_type', target_id: 'all',
          summary: `儲存請假假別設定，共 ${types.length} 組`,
          before_data: previousTypes, after_data: dbModule.loadLeaveTypes()
        }));
      });
      notifyDesktop('leaveSettings', getBrowserSyncMeta(request));
      notifyDesktop('auditLogs', getBrowserSyncMeta(request));
      response.json({ success: true, message: '請假假別設定已更新。' });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  const requireSupervisorRoutes = (request, response, next) => {
    if (request.browserSession.impersonation?.active) return response.status(403).json({ success: false, error: '身份模擬不能修改主管設定。' });
    if (request.browserSession.role === 'system_admin') return next();
    return requireAdminPermission('admin.leave.settings')(request, response, next);
  };
  server.get('/api/browser/review-departments/options', requireBrowserSession, requireBrowserRole('employee'), (_request, response) => {
    response.json({ success: true, departments: dbModule.reviewDepartments.options() });
  });
  const reviewDepartmentState = () => ({
    departments: dbModule.reviewDepartments.list(),
    employees: dbModule.loadEmployees().filter(e => !e.termination_date || e.termination_date > formatTaipeiDateTime(Date.now()).slice(0, 10))
      .map(({ id, name, department }) => ({ id, name, department }))
  });
  server.get('/api/browser/review-departments', requireBrowserSession, requireSupervisorRoutes, (_request, response) => {
    response.json({ success: true, ...reviewDepartmentState() });
  });
  server.post('/api/browser/review-departments', requireBrowserSession, requireSupervisorRoutes, (request, response) => {
    try {
      dbModule.reviewDepartments.save(request.body || {}, request.browserSession.employeeId || '__system_admin__',
        entry => buildBrowserAuditLogEntry(request, entry));
      notifyDesktop('leaveSettings', getBrowserSyncMeta(request));
      notifyDesktop('auditLogs', getBrowserSyncMeta(request));
      response.json({ success: true, ...reviewDepartmentState(), message: '部門主管提醒已更新。' });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.statusCode ? error.message : '部門主管提醒設定失敗。' });
    }
  });
  const supervisorRoutesState = () => {
    const data = { approvalRoutes: dbModule.loadLeaveApprovalRoutes(),
      employees: dbModule.loadEmployees().map(({ id, name, department }) => ({ id, name, department })), departments: dbModule.loadDepartments(),
      employeeReviews: dbModule.getReviewSupervisors().state(), customized: dbModule.getReviewSupervisors().customized() };
    return { ...data, revision: crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex') };
  };
  server.get('/api/browser/supervisors/routes', requireBrowserSession, requireSupervisorRoutes, (request, response) => {
    response.json({ success: true, routes: supervisorRoutesState() });
  });
  server.get('/api/browser/supervisors/reviewers', requireBrowserSession, requireSupervisorRoutes, (_request, response) => {
    response.json({ success: true, routes: dbModule.getReviewSupervisors().state() });
  });
  server.post('/api/browser/supervisors/reviewers/batch', requireBrowserSession, requireSupervisorRoutes, (request, response) => {
    try {
      const result = dbModule.getReviewSupervisors().saveBatch(request.body || {}, (entry) => buildBrowserAuditLogEntry(request, entry));
      notifyDesktop('leaveSettings', getBrowserSyncMeta(request));
      response.json({ success: true, ...result, message: `${result.updatedCount} 位員工的請假／加班審核主管已儲存。`, routes: dbModule.getReviewSupervisors().state() });
    } catch (error) {
      response.status(error.status || 500).json({ success: false, error: error.status ? error.message : '審核主管設定失敗，整批未儲存。' });
    }
  });
  server.post(['/api/browser/admin/leave-routes/save', '/api/browser/supervisors/routes'], requireBrowserSession, requireSupervisorRoutes, (request, response) => {
    try {
      if (dbModule.getReviewSupervisors().customized()) throw createHttpError('已改用個別員工指定審核主管，舊部門設定不能覆蓋；請重新載入主管審核頁面。', 409);
      if (request.path === '/api/browser/supervisors/routes' && request.body?.revision !== supervisorRoutesState().revision) {
        throw createHttpError('共用審核路徑或員工名單已變更，請重新整理後再儲存。', 409);
      }
      const employees = dbModule.loadEmployees();
      const employeeIds = new Set(employees.map((employee) => employee.id));
      const routes = Array.isArray(request.body?.approvalRoutes)
        ? request.body.approvalRoutes.map(normalizeLeaveRoutePayload).filter((route) => route.department && route.supervisor_id)
        : [];
      const missingSupervisor = routes.find((route) => !employeeIds.has(route.supervisor_id));
      if (missingSupervisor) {
        throw createHttpError(`找不到主管員工：${missingSupervisor.supervisor_id}`, 400);
      }
      const enabledDepartmentNames = getEnabledDepartmentNameSet();
      const invalidDepartmentRoute = routes.find((route) => !isDefaultRouteDepartment(route.department) && !enabledDepartmentNames.has(route.department));
      if (invalidDepartmentRoute) {
        throw createHttpError(`請先在人員資料的「部門設定」建立並啟用部門：${invalidDepartmentRoute.department}`, 400);
      }
      dbModule.getSupervisors().transaction(() => {
        const before = dbModule.loadLeaveApprovalRoutes();
        dbModule.saveLeaveApprovalRoutes(routes);
        dbModule.addAuditLog(buildBrowserAuditLogEntry(request, {
          action: 'save',
          target_type: 'leave_approval_route',
          target_id: 'all',
          summary: `儲存請假／加班共用審核路徑，共 ${routes.length} 組`,
          before_data: before,
          after_data: { legacyRoutes: dbModule.loadLeaveApprovalRoutes(), employeeReviews: dbModule.getReviewSupervisors().rows() }
        }));
      });
      notifyDesktop('leaveSettings', getBrowserSyncMeta(request));
      response.json({ success: true, message: '請假／加班共用審核路徑已更新。' });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/data-settings', requireBrowserSession, requireAdminPermission('admin.system.manage'), (request, response) => {
    const mainTitle = String(request.body?.mainTitle || '').trim();
    const subtitle = String(request.body?.subtitle || '').trim();
    const heroDescription = String(request.body?.heroDescription || '').trim();
    const previousSettings = getSettingsSnapshot();
    if (!mainTitle) {
      response.status(400).json({ success: false, error: '請輸入主標題。' });
      return;
    }
    dbModule.setSetting('mainTitle', mainTitle);
    dbModule.setSetting('subtitle', subtitle);
    dbModule.setSetting('browserHeroDescription', heroDescription);
    writeBrowserAuditLog(request, {
      action: 'update',
      target_type: 'display_settings',
      target_id: 'browser_home',
      summary: '更新主畫面顯示設定',
      before_data: previousSettings,
      after_data: getSettingsSnapshot()
    });
    notifyDesktop('displaySettings', getBrowserSyncMeta(request));
    response.json({ success: true, message: '主畫面標題已更新。' });
  });

  server.post('/api/browser/admin/change-admin-password', requireBrowserSession, requireAdminPermission('admin.security.password'), (request, response) => {
    const currentSystemPassword = String(request.body?.currentSystemPassword || '');
    const newPassword = String(request.body?.newPassword || '');
    if (currentSystemPassword !== getSettingValue('systemPassword', DEFAULT_SYSTEM_PASSWORD)) {
      response.status(400).json({ success: false, error: '系統密碼驗證失敗。' });
      return;
    }
    if (!newPassword) {
      response.status(400).json({ success: false, error: '請輸入新的管理者密碼。' });
      return;
    }
    dbModule.setSetting('adminPassword', newPassword);
    writeBrowserAuditLog(request, {
      action: 'change_password',
      target_type: 'admin_password',
      target_id: 'adminPassword',
      summary: '更新管理者密碼'
    });
    notifyDesktop('adminPassword', getBrowserSyncMeta(request));
    response.json({ success: true, message: '管理者密碼已更新。' });
  });

  server.post('/api/browser/admin/greetings/save', requireBrowserSession, requireAdminPermission('admin.system.manage'), (request, response) => {
    const previousGreetings = dbModule.loadGreetings();
    const greetings = Array.isArray(request.body?.greetings) ? request.body.greetings.map(normalizeGreeting) : [];
    dbModule.saveGreetings(greetings);
    writeBrowserAuditLog(request, {
      action: 'save',
      target_type: 'greeting_batch',
      target_id: 'all',
      summary: `儲存問候語設定，共 ${greetings.length} 則`,
      before_data: { count: previousGreetings.length },
      after_data: { count: greetings.length }
    });
    notifyDesktop('greetings', getBrowserSyncMeta(request));
    response.json({ success: true, message: '問候語設定已更新。' });
  });

  server.post('/api/browser/admin/bell-schedules/save', requireBrowserSession, requireAdminPermission('admin.bells.manage'), (request, response) => {
    const previousBellSchedules = dbModule.loadBellSchedules();
    const bellSchedules = Array.isArray(request.body?.bellSchedules)
      ? request.body.bellSchedules.map(normalizeBellSchedule)
      : [];
    dbModule.saveBellSchedules(bellSchedules);
    writeBrowserAuditLog(request, {
      action: 'save',
      target_type: 'bell_schedule_batch',
      target_id: 'all',
      summary: `儲存響鈴排程，共 ${bellSchedules.length} 組`,
      before_data: { count: previousBellSchedules.length },
      after_data: { count: bellSchedules.length }
    });
    notifyDesktop('bellSchedules', getBrowserSyncMeta(request));
    response.json({ success: true, message: '響鈴排程已更新。' });
  });

  server.post('/api/browser/admin/custom-sounds/save', requireBrowserSession, requireAdminPermission('admin.bells.manage'), (request, response) => {
    const previousSounds = dbModule.loadCustomSounds();
    const customSounds = Array.isArray(request.body?.customSounds)
      ? request.body.customSounds.map((sound) => ({
          id: String(sound.id || `sound_${Date.now()}`),
          name: String(sound.name || '').trim(),
        path: String(sound.path || '').trim()
        }))
      : [];
    dbModule.saveCustomSounds(customSounds);
    writeBrowserAuditLog(request, {
      action: 'save',
      target_type: 'custom_sound_batch',
      target_id: 'all',
      summary: `儲存自訂聲音清單，共 ${customSounds.length} 筆`,
      before_data: { count: previousSounds.length },
      after_data: { count: customSounds.length }
    });
    notifyDesktop('customSounds', getBrowserSyncMeta(request));
    response.json({ success: true, message: '自訂聲音清單已更新。' });
  });

  server.post('/api/browser/admin/custom-sounds/upload', requireBrowserSession, requireAdminPermission('admin.bells.manage'), (request, response) => {
    try {
      const sound = saveUploadedSound(request.body?.dataUrl, request.body?.fileName);
      const updatedSounds = [...dbModule.loadCustomSounds(), { id: sound.id, name: sound.name, path: sound.path }];
      dbModule.saveCustomSounds(updatedSounds);
      writeBrowserAuditLog(request, {
        action: 'upload',
        target_type: 'custom_sound',
        target_id: sound.id,
        summary: `上傳自訂聲音 ${sound.name}`,
        after_data: sound
      });
      notifyDesktop('customSounds', getBrowserSyncMeta(request));
      response.json({ success: true, message: '聲音檔已上傳。', data: sound });
    } catch (error) {
      response.status(400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/admin/bell-history/clear', requireBrowserSession, requireAdminPermission('admin.bells.manage'), (request, response) => {
    const historyCount = dbModule.loadBellHistory().length;
    dbModule.clearBellHistory();
    writeBrowserAuditLog(request, {
      action: 'clear',
      target_type: 'bell_history',
      target_id: 'all',
      summary: `清空響鈴歷史，共 ${historyCount} 筆`,
      before_data: { count: historyCount },
      after_data: { count: 0 }
    });
    notifyDesktop('bellHistory', getBrowserSyncMeta(request));
    response.json({ success: true, message: '響鈴歷史已清空。' });
  });

  server.post('/api/browser/admin/special-effects/save', requireBrowserSession, requireAdminPermission('admin.themes.manage'), (request, response) => {
    const previousEffects = dbModule.loadSpecialEffects();
    const specialEffects = Array.isArray(request.body?.specialEffects)
      ? request.body.specialEffects.map(normalizeSpecialEffect)
      : [];
    dbModule.saveSpecialEffects(specialEffects);
    writeBrowserAuditLog(request, {
      action: 'save',
      target_type: 'special_effect_batch',
      target_id: 'all',
      summary: `儲存節日特效，共 ${specialEffects.length} 筆`,
      before_data: { count: previousEffects.length },
      after_data: { count: specialEffects.length }
    });
    notifyDesktop('specialEffects', getBrowserSyncMeta(request));
    response.json({ success: true, message: '節日特效設定已更新。' });
  });

  server.post('/api/browser/admin/theme-schedules/save', requireBrowserSession, requireAdminPermission('admin.themes.manage'), (request, response) => {
    const previousThemeSchedules = dbModule.loadThemeSchedules();
    const themeSchedules = Array.isArray(request.body?.themeSchedules)
      ? request.body.themeSchedules.map(normalizeThemeSchedule)
      : [];
    dbModule.saveThemeSchedules(themeSchedules);
    writeBrowserAuditLog(request, {
      action: 'save',
      target_type: 'theme_schedule_batch',
      target_id: 'all',
      summary: `儲存主題排程，共 ${themeSchedules.length} 筆`,
      before_data: { count: previousThemeSchedules.length },
      after_data: { count: themeSchedules.length }
    });
    notifyDesktop('themeSchedules', getBrowserSyncMeta(request));
    response.json({ success: true, message: '主題排程已更新。' });
  });

  server.post('/api/browser/admin/custom-themes/save', requireBrowserSession, requireAdminPermission('admin.themes.manage'), (request, response) => {
    const previousThemes = dbModule.loadCustomThemes();
    const customThemes = Array.isArray(request.body?.customThemes)
      ? request.body.customThemes.map(normalizeCustomTheme)
      : [];
    dbModule.saveCustomThemes(customThemes);
    writeBrowserAuditLog(request, {
      action: 'save',
      target_type: 'custom_theme_batch',
      target_id: 'all',
      summary: `儲存自訂主題，共 ${customThemes.length} 筆`,
      before_data: { count: previousThemes.length },
      after_data: { count: customThemes.length }
    });
    notifyDesktop('customThemes', getBrowserSyncMeta(request));
    response.json({ success: true, message: '自訂主題已更新。' });
  });

  server.post('/api/browser/admin/custom-themes/upload-image', requireBrowserSession, requireAdminPermission('admin.themes.manage'), (request, response) => {
    try {
      const image = saveUploadedThemeImage(request.body?.dataUrl, request.body?.fileName);
      writeBrowserAuditLog(request, {
        action: 'upload',
        target_type: 'theme_image',
        target_id: image.id,
        summary: `上傳主題圖片 ${image.name}`,
        after_data: image
      });
      response.json({ success: true, message: '主題背景圖已上傳。', data: image });
    } catch (error) {
      response.status(400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/automation-tasks/save', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    const previousTasks = dbModule.loadAutomationTasks();
    const tasks = Array.isArray(request.body?.automationTasks)
      ? request.body.automationTasks.map(normalizeAutomationTask)
      : [];
    dbModule.saveAutomationTasks(tasks);
    writeBrowserAuditLog(request, {
      action: 'save',
      target_type: 'automation_task_batch',
      target_id: 'all',
      summary: `儲存自動化任務，共 ${tasks.length} 筆`,
      before_data: { count: previousTasks.length },
      after_data: { count: tasks.length }
    });
    notifyDesktop('automationTasks', getBrowserSyncMeta(request));
    response.json({ success: true, message: '自動化任務已更新。' });
  });

  server.post('/api/browser/developer/automation-tasks/execute', requireBrowserSession, requireBrowserRole('developer'), async (request, response) => {
    try {
      const task = normalizeAutomationTask({
        ...request.body,
        id: request.body?.id || `immediate_${Date.now()}`,
        enabled: true
      });
      const result = await executeAutomationTask(task).catch(error => {
        dbModule.addAutomationLog({ timestamp:Date.now(), taskId:task.id, status:'error', message:'手動執行自動化任務失敗' });
        notifyDesktop('automationLog', getBrowserSyncMeta(request));
        throw error;
      });
      writeBrowserAuditLog(request, {
        action: 'execute',
        target_type: 'automation_task',
        target_id: task.id,
        summary: `立即執行自動化任務 ${task.task_type} / ${task.target}`,
        after_data: {
          task_type: task.task_type,
          target: task.target,
          message: result.message || '立即任務已執行。'
        }
      });
      response.json({
        success: true,
        message: result.message || '立即任務已執行。',
        data: result
      });
    } catch (error) {
      response.status(500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/audit-logs/query', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    const filters = {
      startDate: String(request.body?.startDate || '').trim(),
      endDate: String(request.body?.endDate || '').trim(),
      actorId: String(request.body?.actorId || '').trim(),
      role: String(request.body?.role || '').trim(),
      action: String(request.body?.action || '').trim(),
      targetType: String(request.body?.targetType || '').trim(),
      success: String(request.body?.success || '').trim(),
      query: String(request.body?.query || '').trim(),
      limit: Number(request.body?.limit) || 100
    };
    const logs = dbModule.queryAuditLogs(filters);
    const total = dbModule.countAuditLogs(filters);
    response.json({
      success: true,
      message: `已查詢到 ${logs.length} 筆操作稽核紀錄。`,
      data: {
        filters,
        logs,
        total
      }
    });
  });

  server.post('/api/browser/developer/audit-archive-directory/select', requireBrowserSession, requireBrowserRole('developer'), async (request, response) => {
    try {
      const pickerResult = await openDirectoryPicker(request.body?.defaultPath);
      if (!pickerResult.success) {
        response.status(400).json({ success: false, error: pickerResult.message || '未選擇封存資料夾。' });
        return;
      }
      response.json({
        success: true,
        message: '已選擇稽核封存資料夾。',
        data: {
          path: pickerResult.path
        }
      });
    } catch (error) {
      response.status(500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/audit-archive-settings/save', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    try {
      const previousSettings = getAuditArchiveSettings();
      const retentionDays = normalizeRetentionDays(request.body?.retentionDays, DEFAULT_AUDIT_LOG_RETENTION_DAYS);
      const archiveDirectory = normalizeArchiveDirectoryPath(request.body?.archiveDirectory);
      dbModule.setSetting('auditLogRetentionDays', retentionDays);
      dbModule.setSetting('auditArchiveDirectory', archiveDirectory);
      writeBrowserAuditLog(request, {
        action: 'update',
        target_type: 'audit_archive_setting',
        target_id: 'auditArchiveSettings',
        summary: '更新稽核封存設定',
        before_data: {
          retentionDays: previousSettings.retentionDays,
          archiveDirectory: previousSettings.defaultDirectory
        },
        after_data: {
          retentionDays,
          archiveDirectory
        }
      });
      notifyDesktop('auditArchiveSettings', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '稽核封存設定已更新。'
      });
    } catch (error) {
      response.status(400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/audit-archive/run', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    try {
      const result = archiveExpiredAuditLogs({ force: true, reason: 'manual' });
      if (!result.success) {
        writeBrowserAuditLog(request, {
          action: 'archive',
          target_type: 'audit_log',
          target_id: 'expired',
          summary: result.message,
          after_data: result,
          success: false
        });
        response.status(409).json({ success: false, error: result.message });
        return;
      }
      writeBrowserAuditLog(request, {
        action: 'archive',
        target_type: 'audit_log',
        target_id: 'expired',
        summary: result.message,
        after_data: {
          retentionDays: result.retentionDays,
          archivedCount: result.archivedCount,
          deletedCount: result.deletedCount,
          archiveFiles: result.archiveFiles.map((item) => ({
            archiveMonth: item.archiveMonth,
            recordCount: item.recordCount,
            filePath: item.filePath
          }))
        }
      });
      notifyDesktop('auditArchiveSettings', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: result.message,
        data: result
      });
    } catch (error) {
      response.status(500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/automation-export-directory/select', requireBrowserSession, requireBrowserRole('developer'), async (request, response) => {
    try {
      const pickerResult = await openDirectoryPicker(request.body?.defaultPath);
      if (!pickerResult.success) {
        response.status(400).json({ success: false, error: pickerResult.message || '未選取資料夾。' });
        return;
      }
      response.json({
        success: true,
        message: '已選取匯出資料夾。',
        data: {
          path: pickerResult.path
        }
      });
    } catch (error) {
      response.status(500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/automation-export-directory/save', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    try {
      const directory = normalizeExportDirectoryPath(request.body?.defaultDirectory);
      const previousDirectory = getSettingValue('automationExportDirectory', '');
      dbModule.setSetting('automationExportDirectory', directory);
      writeBrowserAuditLog(request, {
        action: 'update',
        target_type: 'automation_export_directory',
        target_id: 'automationExportDirectory',
        summary: directory ? '更新預設匯出資料夾' : '清空預設匯出資料夾',
        before_data: { directory: previousDirectory },
        after_data: { directory }
      });
      notifyDesktop('automationExportDirectory', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: directory ? '預設匯出資料夾已更新。' : '已改回使用桌面資料夾作為預設匯出位置。'
      });
    } catch (error) {
      response.status(400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/database-backup-directory/select', requireBrowserSession, requireBrowserRole('developer'), async (request, response) => {
    try {
      const pickerResult = await openDirectoryPicker(request.body?.defaultPath);
      if (!pickerResult.success) {
        response.status(400).json({ success: false, error: pickerResult.message || '已取消選擇資料庫備份資料夾。' });
        return;
      }
      response.json({
        success: true,
        message: '已選擇資料庫備份資料夾。',
        data: { path: pickerResult.path }
      });
    } catch (error) {
      response.status(500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/database-restore-file/select', requireBrowserSession, requireBrowserRole('developer'), async (request, response) => {
    try {
      const pickerResult = await openDatabaseBackupFilePicker(request.body?.defaultPath);
      if (!pickerResult.success) {
        response.status(400).json({ success: false, error: pickerResult.message || '已取消選擇資料庫備份檔。' });
        return;
      }
      databaseBackup.validateRestoreSourceFile(pickerResult.path);
      dbModule.validateBackupDatabaseFile(pickerResult.path);
      response.json({
        success: true,
        message: '備份檔已通過基本檢查。',
        data: { path: pickerResult.path }
      });
    } catch (error) {
      response.status(400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/database-restore/run', requireBrowserSession, requireBrowserRole('developer'), async (request, response) => {
    try {
      const confirmText = String(request.body?.confirmText || '').trim();
      if (confirmText !== '還原資料庫') {
        response.status(400).json({ success: false, error: '請輸入「還原資料庫」後才能執行還原。' });
        return;
      }
      const settings = getDatabaseBackupSettings();
      const result = await databaseBackup.restoreDatabaseFromBackup({
        dbModule,
        sourceFilePath: request.body?.sourceFilePath,
        emergencyDirectoryPath: settings.effectiveDirectory,
        fallbackDirectory: settings.fallbackDirectory,
        emergencyRetentionCount: settings.retentionCount,
        actor: request.browserSession.employeeId || request.browserSession.role || 'developer',
        metadata: {
          triggeredFrom: 'browser_developer_workspace'
        }
      });
      const message = `資料庫已由備份還原：${result.sourceFilePath}`;
      dbModule.addAutomationLog({ timestamp: Date.now(), message, status: 'success' });
      writeBrowserAuditLog(request, {
        action: 'restore',
        target_type: 'database',
        target_id: 'app_data.db',
        summary: message,
        after_data: {
          sourceFilePath: result.sourceFilePath,
          restoredPath: result.restoredPath,
          emergencyBackupPath: result.emergencyBackup?.filePath || '',
          emergencyManifestPath: result.emergencyBackup?.manifestPath || ''
        }
      });
      ['databaseBackup', 'automationLog', 'employees', 'punchRecords', 'shifts', 'bellSchedules', 'bellHistory', 'customThemes', 'displaySettings', 'systemHealth'].forEach((type) => {
        notifyDesktop(type, getBrowserSyncMeta(request));
      });
      response.json({
        success: true,
        message,
        data: result,
        dashboard: buildDashboardForSession(request.browserSession)
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/attendance-export-settings/save', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    const previousCustomFields = getAttendanceExportCustomFields();
    const customFields = normalizeAttendanceExportCustomFields(request.body?.customFields);
    dbModule.setSetting('attendanceExportCustomFields', customFields);
    writeBrowserAuditLog(request, {
      action: 'save',
      target_type: 'attendance_export_settings',
      target_id: 'attendanceExportCustomFields',
      summary: `更新考勤報表匯出欄位，共 ${customFields.length} 項`,
      before_data: { customFields: previousCustomFields },
      after_data: { customFields }
    });
    notifyDesktop('attendanceExportSettings', getBrowserSyncMeta(request));
    response.json({ success: true, message: '考勤報表匯出欄位設定已更新。' });
  });

  server.post('/api/browser/developer/external-api-settings/save', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    const previousSettings = getExternalApiAccessSettings();
    const enabled = normalizeBoolean(request.body?.externalApiEnabled);
    dbModule.setSetting('externalApiEnabled', enabled ? 'true' : 'false');

    const nextSettings = getExternalApiAccessSettings();
    writeBrowserAuditLog(request, {
      action: 'update',
      target_type: 'setting',
      target_id: 'externalApiSettings',
      summary: `外部 API 已${nextSettings.enabled ? '啟用' : '停用'}，啟用 Key ${nextSettings.enabledKeyCount} 組`,
      before_data: {
        enabled: previousSettings.enabled,
        enabledKeyCount: previousSettings.enabledKeyCount
      },
      after_data: {
        enabled: nextSettings.enabled,
        enabledKeyCount: nextSettings.enabledKeyCount
      }
    });
    notifyDesktop('externalApiSettings', getBrowserSyncMeta(request));
    response.json({
      success: true,
      message: `外部 API 已${nextSettings.enabled ? '啟用' : '停用'}。`,
      data: {
        externalApiEnabled: nextSettings.enabled,
        externalApiKeyConfigured: nextSettings.keyConfigured,
        externalApiAuthMode: nextSettings.enabled ? 'api_key' : 'disabled',
        externalApiKeyCount: nextSettings.keyCount,
        externalApiEnabledKeyCount: nextSettings.enabledKeyCount
      }
    });
  });

  server.post('/api/browser/developer/external-api-keys/save', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    try {
      const keyId = String(request.body?.keyId || request.body?.id || '').trim();
      const existing = keyId ? dbModule.getExternalApiKeyById(keyId) : null;
      if (keyId && !existing) throw createHttpError('找不到指定的外部 API Key。', 404);
      const name = String(request.body?.name || existing?.name || '').trim();
      const submittedApiKey = String(request.body?.apiKey || request.body?.externalApiKey || '').trim();
      const permissions = normalizeExternalApiPermissions(request.body?.permissions);
      if (businessReader.incompatible(permissions)) {
        throw createHttpError('營運紀錄唯讀不可同時開放完整員工名冊、人員資料同步寫入或外部打卡。', 400);
      }
      const enabled = request.body?.enabled === false || request.body?.enabled === 0 || request.body?.enabled === '0' || request.body?.enabled === 'false' ? false : true;
      const notes = String(request.body?.notes || '').trim();
      if (!name) throw createHttpError('請輸入 API Key 名稱。', 400);
      if (!permissions.length) throw createHttpError('請至少選擇一個可呼叫的外部 API 範圍。', 400);
      if (!existing && !submittedApiKey) throw createHttpError('新增 API Key 時請輸入金鑰內容。', 400);

      const now = Date.now();
      const keyHash = submittedApiKey ? hashExternalApiKey(submittedApiKey) : existing.keyHash;
      const duplicate = dbModule.getExternalApiKeyByHash(keyHash);
      if (duplicate && duplicate.id !== (existing?.id || keyId)) {
        throw createHttpError('這組 API Key 已存在，請改用另一組金鑰。', 409);
      }

      const savedKey = dbModule.saveExternalApiKey({
        id: existing?.id || `external_api_${now}_${crypto.randomBytes(4).toString('hex')}`,
        name,
        keyHash,
        keySuffix: submittedApiKey ? getExternalApiKeySuffix(submittedApiKey) : existing.keySuffix,
        permissions,
        enabled,
        notes,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        lastUsedAt: existing?.lastUsedAt || 0,
        lastUsedIp: existing?.lastUsedIp || ''
      });
      const formattedKey = formatExternalApiKeyForDashboard(savedKey);

      writeBrowserAuditLog(request, {
        action: existing ? 'update' : 'create',
        target_type: 'external_api_key',
        target_id: formattedKey.id,
        summary: `${existing ? '更新' : '新增'}外部 API Key：${formattedKey.name}`,
        before_data: existing ? {
          name: existing.name,
          keySuffix: existing.keySuffix,
          permissions: existing.permissions,
          enabled: existing.enabled,
          notes: existing.notes
        } : null,
        after_data: {
          name: formattedKey.name,
          keySuffix: formattedKey.keySuffix,
          permissions: formattedKey.permissions,
          enabled: formattedKey.enabled,
          notes: formattedKey.notes
        }
      });
      notifyDesktop('externalApiSettings', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: existing ? '外部 API Key 已更新。' : '外部 API Key 已新增，完整金鑰不會再次顯示。',
        data: formattedKey
      });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/external-api-keys/delete', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    try {
      const keyId = String(request.body?.keyId || request.body?.id || '').trim();
      const existing = dbModule.getExternalApiKeyById(keyId);
      if (!existing) throw createHttpError('找不到指定的外部 API Key。', 404);
      dbModule.deleteExternalApiKey(keyId);
      writeBrowserAuditLog(request, {
        action: 'delete',
        target_type: 'external_api_key',
        target_id: keyId,
        summary: `刪除外部 API Key：${existing.name}`,
        before_data: {
          name: existing.name,
          keySuffix: existing.keySuffix,
          permissions: existing.permissions,
          enabled: existing.enabled,
          notes: existing.notes
        }
      });
      notifyDesktop('externalApiSettings', getBrowserSyncMeta(request));
      response.json({ success: true, message: '外部 API Key 已刪除。' });
    } catch (error) {
      response.status(error.statusCode || 500).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/automation-log/clear', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    const automationLogCount = dbModule.loadAutomationLog().length;
    dbModule.clearAutomationLog();
    writeBrowserAuditLog(request, {
      action: 'clear',
      target_type: 'automation_log',
      target_id: 'all',
      summary: `清空自動化日誌，共 ${automationLogCount} 筆`,
      before_data: { count: automationLogCount },
      after_data: { count: 0 }
    });
    notifyDesktop('automationLog', getBrowserSyncMeta(request));
    response.json({ success: true, message: '自動化日誌已清空。' });
  });

  server.post('/api/browser/developer/hero-description/save', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    const heroDescription = String(request.body?.heroDescription || '').trim();
    const previousDescription = getSettingValue('browserHeroDescription', DEFAULT_DISPLAY_SETTINGS.heroDescription);
    dbModule.setSetting('browserHeroDescription', heroDescription);
    writeBrowserAuditLog(request, {
      action: 'update',
      target_type: 'hero_description',
      target_id: 'browserHeroDescription',
      summary: '更新頁首頁說明文字',
      before_data: { heroDescription: previousDescription },
      after_data: { heroDescription }
    });
    notifyDesktop('displaySettings', getBrowserSyncMeta(request));
    response.json({ success: true, message: '頁首頁說明已更新。' });
  });

  server.post('/api/browser/developer/impersonation/settings', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    const currentPassword = String(request.body?.currentPassword || '');
    const enabled = normalizeBoolean(request.body?.enabled);
    if (currentPassword !== getSettingValue('systemPassword', DEFAULT_SYSTEM_PASSWORD)) {
      response.status(400).json({ success: false, error: '系統密碼錯誤，無法更新開發人員身份切換。' });
      return;
    }
    dbModule.setSetting('developerImpersonationEnabled', enabled);
    writeBrowserAuditLog(request, {
      action: 'update',
      target_type: 'setting',
      target_id: 'developerImpersonationEnabled',
      summary: `開發人員身份切換已${enabled ? '啟用' : '停用'}`,
      after_data: { enabled }
    });
    response.json({
      success: true,
      message: `開發人員身份切換已${enabled ? '啟用' : '停用'}。`,
      dashboard: buildDashboardForSession(request.browserSession)
    });
  });

  server.post('/api/browser/developer/impersonation/start', requireBrowserSession, requireDeveloperIdentity, (request, response) => {
    const session = request.browserSession;
    const targetRole = String(request.body?.targetRole || '').trim();
    const targetEmployeeId = String(request.body?.targetEmployeeId || '').trim();
    const systemPassword = String(request.body?.systemPassword || '');

    if (session.role !== 'developer') {
      response.status(400).json({ success: false, error: '請先返回開發人員頁面，再切換新的測試身份。' });
      return;
    }
    if (!isDeveloperImpersonationEnabled()) {
      response.status(403).json({ success: false, error: '開發人員身份切換尚未啟用。' });
      return;
    }
    if (systemPassword !== getSettingValue('systemPassword', DEFAULT_SYSTEM_PASSWORD)) {
      response.status(401).json({ success: false, error: '系統密碼錯誤，無法切換身份。' });
      return;
    }
    if (!['admin', 'employee'].includes(targetRole)) {
      response.status(400).json({ success: false, error: '請選擇要切換的身份。' });
      return;
    }

    const realEmployee = getEmployeeById(session.realEmployeeId || session.employeeId);
    const targetEmployee = targetRole === 'employee'
      ? getEmployeeById(targetEmployeeId)
      : realEmployee;

    if (!targetEmployee) {
      response.status(404).json({ success: false, error: '找不到要模擬的員工資料。' });
      return;
    }

    session.role = targetRole;
    session.employeeId = targetEmployee.id;
    session.realRole = 'developer';
    session.realEmployeeId = realEmployee?.id || session.realEmployeeId || session.employeeId;
    session.realEmployeeName = realEmployee?.name || session.realEmployeeName || '';
    session.impersonation = {
      active: true,
      startedAt: Date.now(),
      targetRole,
      targetEmployeeId: targetRole === 'employee' ? targetEmployee.id : '',
      targetEmployeeName: targetRole === 'employee' ? targetEmployee.name || '' : ''
    };

    writeBrowserAuditLog(request, {
      action: 'impersonate',
      target_type: 'session',
      target_id: targetRole === 'employee' ? targetEmployee.id : 'admin',
      summary: `開發人員身份切換：${targetRole === 'admin' ? '管理者' : `員工 ${targetEmployee.id}`}`,
      after_data: {
        targetRole,
        targetEmployeeId: session.impersonation.targetEmployeeId,
        targetEmployeeName: session.impersonation.targetEmployeeName
      }
    });

    response.json({
      success: true,
      message: targetRole === 'admin'
        ? '已切換到管理者測試身份。'
        : `已切換到員工 ${targetEmployee.id} ${targetEmployee.name || ''} 測試身份。`,
      dashboard: buildDashboardForSession(session)
    });
  });

  server.post('/api/browser/developer/impersonation/stop', requireBrowserSession, requireDeveloperIdentity, (request, response) => {
    const session = request.browserSession;
    const realEmployeeId = session.realEmployeeId || session.employeeId;
    const realEmployee = getEmployeeById(realEmployeeId);
    if (!realEmployee) {
      response.status(401).json({ success: false, error: '找不到原本的開發人員登入資料，請重新登入。' });
      return;
    }

    const previousImpersonation = session.impersonation || null;
    session.role = 'developer';
    session.employeeId = realEmployee.id;
    session.realRole = 'developer';
    session.realEmployeeId = realEmployee.id;
    session.realEmployeeName = realEmployee.name || '';
    session.impersonation = null;

    writeBrowserAuditLog(request, {
      action: 'stop_impersonation',
      target_type: 'session',
      target_id: realEmployee.id,
      summary: '開發人員身份切換已返回開發人員頁面',
      before_data: previousImpersonation
    });

    response.json({
      success: true,
      message: '已返回開發人員頁面。',
      dashboard: buildDashboardForSession(session)
    });
  });

  server.get('/api/browser/employee/workspace-nav-order', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    response.json({ success: true, employeeWorkspaceNav: buildEmployeeWorkspaceNavState(request.browserSession.employeeId, request.browserSession) });
  });

  server.post('/api/browser/employee/workspace-nav-order/save', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    try {
      const employeeId = validateEmployeeWorkspaceNavOwner(request);
      const order = validateEmployeeWorkspaceNavOrder(request.body?.order);
      const before = buildEmployeeWorkspaceNavState(employeeId, request.browserSession);
      dbModule.saveWorkspaceNavOrderRecord({ role: 'employee', nav_type: 'main', scope: 'personal', employee_id: employeeId,
        order, updated_at: Date.now(), updated_by: employeeId });
      writeBrowserAuditLog(request, {
        action: 'save', target_type: 'employee_workspace_nav_order', target_id: employeeId,
        summary: '儲存員工個人工作台功能順序', before_data: { order: before.order, source: before.source }, after_data: { order }
      });
      response.json({ success: true, message: '個人功能順序已儲存，下次登入與其他裝置也會使用此順序。', dashboard: buildDashboardForSession(request.browserSession) });
    } catch (error) {
      response.status(error.statusCode || 400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/employee/workspace-nav-order/reset', requireBrowserSession, requireBrowserRole('employee'), (request, response) => {
    try {
      const employeeId = validateEmployeeWorkspaceNavOwner(request);
      const before = buildEmployeeWorkspaceNavState(employeeId, request.browserSession);
      dbModule.deleteWorkspaceNavOrderRecord('employee', 'main', 'personal', employeeId);
      writeBrowserAuditLog(request, {
        action: 'reset', target_type: 'employee_workspace_nav_order', target_id: employeeId,
        summary: '還原員工個人工作台預設功能順序', before_data: { order: before.order, source: before.source },
        after_data: { order: [...EMPLOYEE_WORKSPACE_NAV_DEFAULT_ORDER], source: 'default' }
      });
      response.json({ success: true, message: '個人功能順序已還原預設。', dashboard: buildDashboardForSession(request.browserSession) });
    } catch (error) {
      response.status(error.statusCode || 400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/workspace-nav-order/save', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    try {
      const record = validateWorkspaceNavOrderInput(request.body || {}, request);
      const previousRecord = dbModule.getWorkspaceNavOrderRecord(record.role, record.nav_type, record.scope, record.employee_id);
      dbModule.saveWorkspaceNavOrderRecord(record);
      writeBrowserAuditLog(request, {
        action: 'save',
        target_type: 'workspace_nav_order',
        target_id: record.role,
        summary: `儲存 ${WORKSPACE_NAV_ROLE_DEFINITIONS[record.role]?.label || record.role} 主功能頁籤排序`,
        before_data: previousRecord ? { order: previousRecord.order } : { order: getWorkspaceNavDefaultOrder(record.role), source: 'default' },
        after_data: { order: record.order }
      });
      notifyDesktop('workspaceNavOrder', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '主功能頁籤排序已儲存。',
        dashboard: buildDashboardForSession(request.browserSession)
      });
    } catch (error) {
      response.status(error.statusCode || 400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/workspace-nav-order/reset', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    try {
      const role = String(request.body?.role || '').trim();
      if (!WORKSPACE_NAV_ROLE_DEFINITIONS[role]) {
        throw createHttpError('主功能頁籤排序角色不正確。', 400);
      }
      const previousRecord = dbModule.getWorkspaceNavOrderRecord(role, 'main', 'global', '');
      dbModule.deleteWorkspaceNavOrderRecord(role, 'main', 'global', '');
      writeBrowserAuditLog(request, {
        action: 'reset',
        target_type: 'workspace_nav_order',
        target_id: role,
        summary: `還原 ${WORKSPACE_NAV_ROLE_DEFINITIONS[role]?.label || role} 主功能頁籤預設排序`,
        before_data: previousRecord ? { order: previousRecord.order } : null,
        after_data: { order: getWorkspaceNavDefaultOrder(role), source: 'default' }
      });
      notifyDesktop('workspaceNavOrder', getBrowserSyncMeta(request));
      response.json({
        success: true,
        message: '主功能頁籤排序已還原預設。',
        dashboard: buildDashboardForSession(request.browserSession)
      });
    } catch (error) {
      response.status(error.statusCode || 400).json({ success: false, error: error.message });
    }
  });

  server.post('/api/browser/developer/change-system-password', requireBrowserSession, requireBrowserRole('developer'), (request, response) => {
    const currentPassword = String(request.body?.currentPassword || '');
    const newPassword = String(request.body?.newPassword || '');
    if (currentPassword !== getSettingValue('systemPassword', DEFAULT_SYSTEM_PASSWORD)) {
      response.status(400).json({ success: false, error: '目前系統密碼不正確。' });
      return;
    }
    if (!newPassword) {
      response.status(400).json({ success: false, error: '請輸入新的系統密碼。' });
      return;
    }
    dbModule.setSetting('systemPassword', newPassword);
    writeBrowserAuditLog(request, {
      action: 'change_password',
      target_type: 'system_password',
      target_id: 'systemPassword',
      summary: '更新系統密碼'
    });
    notifyDesktop('systemPassword', getBrowserSyncMeta(request));
    response.json({ success: true, message: '系統密碼已更新。' });
  });
}

function handleServerListenError(error) {
  const baseMessage = error?.code === 'EADDRINUSE'
    ? `Port ${PORT} is already in use. Please close the existing TanChin window or any other program using port ${PORT}, then start again.`
    : `The local browser server could not start.${error?.message ? ` ${error.message}` : ''}`;

  console.error(`[信使驛站] ${baseMessage}`);
  try {
    dialog.showErrorBox('TanChin-Time-Clock-SQLite3 startup failed', baseMessage);
  } catch (dialogError) {
    console.error('[信使驛站] Unable to show startup error dialog:', dialogError);
  }
  app.quit();
}

function createServerApp() {
  const server = express();
  server.use(express.json({ limit: '30mb' }));
  server.use('/api/browser', (request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  server.get('/favicon.ico', (request, response) => response.sendFile(path.join(__dirname, 'icon.ico')));

  try {
    attachBrowserAssets(server, BROWSER_CLIENT_DIR);
  } catch (error) {
    console.error('Using original browser assets without bundling:', error.message);
  }
  server.use('/browser', express.static(BROWSER_CLIENT_DIR));
  server.use('/user-media/sounds', express.static(getCustomSoundsDirectory()));
  server.use('/user-media/themes', express.static(getThemeImagesDirectory()));

  server.get('/', (request, response) => {
    response.redirect('/browser/');
  });

  server.get('/browser', (request, response) => {
    response.redirect('/browser/');
  });

  attachExternalApiRoutes(server);
  attachBrowserRoutes(server);
  attachReportSummaryOrderRoutes(server, { db: dbModule, requireSession: requireBrowserSession,
    requirePermission: requireAdminPermission, auditEntry: buildBrowserAuditLogEntry });
  attachConditionalOvertimeRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, hasPermission: hasAdminPermission,
    auditEntry: buildBrowserAuditLogEntry, formatRecord: formatOvertimeRequestForDashboard,
    parseDateTime: parseLeaveDateTime, validateBoundDevice: validateBoundEmployeeDevice,
    notify: request => { for (const type of ['overtimeRequests', 'conditionalOvertime', 'auditLogs']) notifyDesktop(type, getBrowserSyncMeta(request)); }
  });
  attachEmployeeAttendanceRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession,
    requireEmployee: requireBrowserRole('employee'),
    requireCalendarPermission: requireAdminPermission('admin.shifts.manage'),
    auditEntry: buildBrowserAuditLogEntry,
    notify: (request) => {
      const meta = getBrowserSyncMeta(request);
      notifyDesktop('attendanceCalendar', meta);
      notifyDesktop('auditLogs', meta);
    }
  });
  attachDeviceRecoveryRoutes(server, {
    db: dbModule, accounts: browserAccounts, getEmployee: getEmployeeById,
    normalizeDeviceInfo: normalizeClientDeviceInfo, authorizeDevice: authorizeEmployeeDeviceForLogin,
    getSettings: getBrowserSecuritySettings, buildDevice: buildEmployeeDeviceRecord,
    requireSession: requireBrowserSession, requirePermission: requireAdminPermission,
    auditEntry: buildBrowserAuditLogEntry, mapDevice: mapEmployeeDeviceForDashboard,
    recordDiagnostic: writeDeviceLoginDiagnostic, mapDiagnostic: mapDeviceLoginDiagnostic,
    notify: (request) => { notifyDesktop('employeeDevices', getBrowserSyncMeta(request)); notifyDesktop('auditLogs', getBrowserSyncMeta(request)); }
  });
  const backupRoutes = attachDatabaseBackupRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, requireRole: requireBrowserRole,
    getSettings: getDatabaseBackupSettings, createBackup: createDatabaseBackup,
    auditEntry: buildBrowserAuditLogEntry, buildDashboard: buildDashboardForSession,
    getTempDirectory: () => app.getPath('temp'),
    notify: (request, types) => {
      for (const type of [...types, 'auditLogs']) notifyDesktop(type, getBrowserSyncMeta(request));
    }
  });
  server.locals.disposeDatabaseBackupRoutes = backupRoutes.dispose;
  attachRequestHistoryRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, requirePermission: requireAdminPermission,
    auditEntry: buildBrowserAuditLogEntry,
    notify: (request) => { notifyDesktop('requestHistorySettings', getBrowserSyncMeta(request)); notifyDesktop('auditLogs', getBrowserSyncMeta(request)); }
  });
  attachLeaveEntitlementRoutes(server, {
    validateBoundDevice: validateBoundEmployeeDevice,
    db: dbModule, requireSession: requireBrowserSession, requirePermission: requireAdminPermission,
    hasPermission: hasAdminPermission,
    auditEntry: buildBrowserAuditLogEntry,
    notify: (request) => { notifyDesktop('leaveEntitlements', getBrowserSyncMeta(request)); notifyDesktop('auditLogs', getBrowserSyncMeta(request)); }
  });
  attachLeaveUsageRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, requirePermission: requireAdminPermission,
    formatRecord: (row) => formatLeaveRequestForDashboard(row)
  });
  attachAnnualLeaveRoutes(server, {
    validateBoundDevice: validateBoundEmployeeDevice,
    db: dbModule, requireSession: requireBrowserSession, hasPermission: hasAdminPermission,
    auditEntry: buildBrowserAuditLogEntry,
    notify: (request, rosterChanged) => { if(rosterChanged) notifyDesktop('employees', getBrowserSyncMeta(request)); notifyDesktop('leaveEntitlements', getBrowserSyncMeta(request)); notifyDesktop('auditLogs', getBrowserSyncMeta(request)); }
  });
  attachDashboardMetricRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, requireAdmin: requireBrowserRole('admin'), can: hasAdminPermission, auditEntry: buildBrowserAuditLogEntry,
    notify: (request) => { notifyDesktop('dashboardMetrics', getBrowserSyncMeta(request)); notifyDesktop('auditLogs', getBrowserSyncMeta(request)); },
    formatRecord: (kind, row) => kind === 'leave' ? formatLeaveRequestForDashboard(row) : formatOvertimeRequestForDashboard(row)
  });
  const changeStore = () => dbModule.getApprovedChanges();
  const employeeChangesPath = '/api/browser/employee/supervisor/approved-changes';
  const adminChangesPath = '/api/browser/admin/approved-changes';
  const changeView = (session, kind) => ['leave','overtime'].includes(kind) &&
    hasAdminPermission(session, kind === 'leave' ? 'admin.leave.review' : 'admin.overtime.view');
  const changeManage = (session, kind, action) => !session.impersonation?.active && changeView(session,kind) &&
    hasAdminPermission(session,`admin.${kind}.${action === 'correction' ? 'approvedCorrect' : 'approvedVoid'}`);
  const changeFilters = ({ kind, status, query, page }) => ({ kind, status, query, page:Number(page || 1) });
  const changeFormat = (kind, record) => kind === 'leave' ? formatLeaveRequestForDashboard(record) : formatOvertimeRequestForDashboard(record);
  const changeAudit = request => entry => buildBrowserAuditLogEntry(request, entry);
  const notifyChanges = request => {
    notifyDesktop('approvedChangeRequests', getBrowserSyncMeta(request));
    notifyDesktop('auditLogs', getBrowserSyncMeta(request));
  };
  const changeHandler = handler => (request,response) => {
    try { response.json({ success:true, ...handler(request) }); }
    catch (error) {
      const status = error.statusCode || error.status;
      response.status(status || 500).json({ success:false, error:status ? error.message : '無法處理已核准申請的異動需求。' });
    }
  };
  const changeBody = (body, keys) => {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !keys.includes(key))) {
      throw createHttpError('異動需求資料格式不正確。',400);
    }
    return body;
  };
  server.get(employeeChangesPath, requireBrowserSession, requireBrowserRole('employee'), changeHandler(request => {
    const session = request.browserSession;
    if (!isSupervisorSimulation(session)) {
      requirePersonalSupervisor(session);
      validateBoundEmployeeDevice(session);
    }
    const { kind, requestId, id } = request.query;
    if (id !== undefined) return { changeRequest:changeStore().ownDetail(id,session.employeeId,kind) };
    if (requestId !== undefined) {
      const value = changeStore().preview(kind,requestId,session.employeeId);
      return { changeRequest:{ ...value, record:changeFormat(kind,value.record), canRequest:value.canRequest && !session.impersonation?.active } };
    }
    return changeStore().listOwn(session.employeeId,changeFilters(request.query));
  }));
  server.post(employeeChangesPath, requireBrowserSession, requireBrowserRole('employee'), changeHandler(request => {
    const session = request.browserSession;
    requirePersonalSupervisor(session);
    validateBoundEmployeeDevice(session);
    const body = changeBody(request.body,['kind','requestId','action','revision','reason','proposal','confirm']);
    const value = changeStore().submit(body,session.employeeId,changeAudit(request));
    notifyChanges(request);
    return { changeRequest:value };
  }));
  server.get(adminChangesPath, requireBrowserSession, requireBrowserRole('admin'), changeHandler(request => {
    const session = request.browserSession;
    const { kind, id } = request.query;
    const canManage = (itemKind,action) => changeManage(session,itemKind,action);
    if (id !== undefined) return { changeRequest:changeStore().adminDetail(id,itemKind => changeView(session,itemKind),canManage) };
    if (!changeView(session,kind)) throw createHttpError('沒有查看這類異動需求的權限。',403);
    return changeStore().listAdmin(kind,changeFilters(request.query),canManage);
  }));
  server.post(adminChangesPath + '/resolve', requireBrowserSession, requireBrowserRole('admin'), changeHandler(request => {
    const session = request.browserSession;
    if (session.impersonation?.active) throw createHttpError('身份模擬不能處理異動需求。',403);
    const body = changeBody(request.body,['id','revision','decision','reason','confirm']);
    const value = changeStore().resolve(body,session.employeeId,(kind,action) => changeManage(session,kind,action),changeAudit(request));
    notifyChanges(request);
    return { changeRequest:value };
  }));
  for (const kind of ['leave', 'overtime']) {
    const permission = requireAdminPermission(`admin.${kind}.approvedCorrect`);
    const view = requireAdminPermission(kind === 'leave' ? 'admin.leave.review' : 'admin.overtime.view');
    const correctionResult = (value, session) => ({ ...value, canCorrect: value.record.status === 'approved' && !session.impersonation?.active && hasAdminPermission(session, `admin.${kind}.approvedCorrect`), record: kind === 'leave' ? formatLeaveRequestForDashboard(value.record) : formatOvertimeRequestForDashboard(value.record) });
    server.get(`/api/browser/admin/${kind}/approved-correction`, requireBrowserSession, view, (request, response) => {
      try {
        response.set('Cache-Control', 'no-store');
        response.json({ success: true, correction: correctionResult(dbModule.getApprovedCorrections().state(kind, String(request.query.requestId || ''), false, true), request.browserSession) });
      } catch (error) { response.status(error.statusCode || error.status || 500).json({ success: false, error: error.message }); }
    });
    server.post(`/api/browser/admin/${kind}/approved-correction`, requireBrowserSession, view, permission, (request, response) => {
      try {
        if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能修正已核准申請。', 403);
        const body = request.body || {};
        const common = ['requestId','revision','correctionReason','confirm','startDate','startTime','endDate','endTime','reason','durationHours','changeRequestId'];
        const allowed = new Set([...common, ...(kind === 'leave' ? ['leaveTypeId','dateSelectionMode','dailyHours','leaveSegments'] : ['breakMinutes','confirmLegacyBreak'])]);
        if (Object.keys(body).some(key => !allowed.has(key))) throw createHttpError('包含不可修正的申請欄位。', 400);
        // Validation and mutation share the transaction so overlap and CAS cannot race.
        const value = changeStore().complete(body.changeRequestId,kind,body.requestId,'correction',request.browserSession.employeeId,
          body.correctionReason,changeAudit(request),() => {
          const original = dbModule.getApprovedCorrections().state(kind, body.requestId).record;
          let updates;
          if (body.reason != null && (typeof body.reason !== 'string' || body.reason.length > 5000)) throw createHttpError('申請事由格式不正確。', 400);
          if (kind === 'leave') {
            const leaveTypeId = body.leaveTypeId ?? original.leave_type_id;
            if (!dbModule.loadLeaveTypes().some(type => type.id === leaveTypeId && (type.enabled || type.id === original.leave_type_id))) throw createHttpError('請選擇有效假別。', 400);
            const timing = ['startDate','startTime','endDate','endTime','dateSelectionMode','dailyHours','leaveSegments','durationHours'].some(key => Object.hasOwn(body,key));
            const period = timing ? resolveSubmittedLeavePeriod(body, original) : { startAt: original.start_at, endAt: original.end_at, selection: {} };
            updates = { leave_type_id: leaveTypeId, start_at: period.startAt, end_at: period.endAt, ...period.selection, reason: body.reason ?? original.reason };
            if (dbModule.hasOverlappingLeaveRequest(original.employee_id, updates.start_at, updates.end_at, original.id, { ...original, ...updates })) throw createHttpError('修正時段與其他待審或核准請假重疊。', 409);
          } else {
            const timing = ['startDate','startTime','endDate','endTime'].some(key => Object.hasOwn(body,key));
            const startAt = timing ? parseLeaveDateTime(body.startDate, body.startTime, '18:00') : original.start_at;
            const endAt = timing ? parseLeaveDateTime(body.endDate, body.endTime, '20:00') : original.end_at;
            const hasBreak = Object.hasOwn(body,'breakMinutes');
            if (original.break_minutes == null && (timing || hasBreak) && (!hasBreak || body.confirmLegacyBreak !== true)) throw createHttpError('舊加班休息未記錄，請明填休息分鐘並確認重算時數。', 400);
            const period = timing || hasBreak ? calculateOvertimePeriod(startAt,endAt,{ breakMinutes: hasBreak ? body.breakMinutes : original.break_minutes }) : { duration_hours:original.duration_hours, break_minutes:original.break_minutes };
            updates = { start_at:startAt,end_at:endAt,...period,reason:body.reason ?? original.reason };
            if (dbModule.hasOverlappingOvertimeRequest(original.employee_id,startAt,endAt,original.id)) throw createHttpError('修正時段與其他待審或核准加班重疊。',409);
          }
          return dbModule.getApprovedCorrections().correct(kind,body,updates,request.browserSession.employeeId,entry => buildBrowserAuditLogEntry(request,entry));
        });
        notifyDesktop(kind === 'leave' ? 'leaveRequests' : 'overtimeRequests', getBrowserSyncMeta(request));
        notifyDesktop('auditLogs', getBrowserSyncMeta(request));
        const { completedChange, ...correction } = value;
        if (completedChange) notifyDesktop('approvedChangeRequests',getBrowserSyncMeta(request));
        response.json({success:true,correction:correctionResult(correction, request.browserSession), ...(completedChange ? { changeRequest:completedChange } : {})});
      } catch (error) { response.status(error.statusCode || error.status || 500).json({success:false,error:error.message}); }
    });
  }
  for (const kind of ['leave', 'overtime']) {
    const path = '/api/browser/admin/' + kind + '/approved-void';
    const label = kind === 'leave' ? '請假' : '加班';
    const permission = 'admin.' + kind + '.approvedVoid';
    const voidView = requireAdminPermission(kind === 'leave' ? 'admin.leave.review' : 'admin.overtime.view');
    const voidPermission = requireAdminPermission(permission);
    const voidResult = (value, session) => ({
      revision: value.revision,
      record: kind === 'leave' ? formatLeaveRequestForDashboard(value.record) : formatOvertimeRequestForDashboard(value.record),
      history: value.history,
      canVoid: value.record.status === 'approved' && !session.impersonation?.active && hasAdminPermission(session, permission)
    });
    server.get(path, requireBrowserSession, voidView, (request, response) => {
      try {
        const value = dbModule.getApprovedRequestVoids().state(kind, request.query.requestId);
        response.json({ success: true, voiding: voidResult(value, request.browserSession) });
      } catch (error) {
        response.status(error.statusCode || 500).json({ success: false, error: error.statusCode ? error.message : '無法讀取' + label + '作廢資料。' });
      }
    });
    server.post(path, requireBrowserSession, voidView, voidPermission, (request, response) => {
      try {
        if (request.browserSession.impersonation?.active) throw createHttpError('身份模擬不能作廢已核准線上' + label + '。', 403);
        const body = request.body;
        if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).some(key => !['requestId','revision','reason','confirm','changeRequestId'].includes(key))) {
          throw createHttpError('作廢資料格式不正確。', 400);
        }
        const value = changeStore().complete(body.changeRequestId,kind,body.requestId,'void',request.browserSession.employeeId,body.reason,
          changeAudit(request),() => dbModule.getApprovedRequestVoids().voidRequest(kind, body, request.browserSession.employeeId,changeAudit(request)));
        notifyDesktop(kind === 'leave' ? 'leaveRequests' : 'overtimeRequests', getBrowserSyncMeta(request));
        notifyDesktop('auditLogs', getBrowserSyncMeta(request));
        if (value.completedChange) notifyDesktop('approvedChangeRequests',getBrowserSyncMeta(request));
        response.json({ success: true, voiding: voidResult(value, request.browserSession), ...(value.completedChange ? { changeRequest:value.completedChange } : {}) });
      } catch (error) {
        response.status(error.statusCode || 500).json({ success: false, error: error.statusCode ? error.message : '無法完成' + label + '作廢。' });
      }
    });
  }
  attachRequestCalendarRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, requireRole: requireBrowserRole,
    requirePermission: requireAdminPermission,
    buildLookup: (kind) => kind === 'leave' ? buildLeaveLookup() : buildOvertimeLookup(),
    formatRecord: (kind, row, lookup, options) => kind === 'leave' ? formatLeaveRequestForDashboard(row, lookup, options) : formatOvertimeRequestForDashboard(row, lookup)
  });
  attachMealRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, requireRole: requireBrowserRole,
    requirePermission: requireAdminPermission, auditEntry: buildBrowserAuditLogEntry,
    notify: (request) => { notifyDesktop('meals', getBrowserSyncMeta(request)); notifyDesktop('auditLogs', getBrowserSyncMeta(request)); }
  });
  require('./notifications').attachNotificationRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, validateDevice: validateBoundEmployeeDevice,
    permissions: getAdminPermissionsForSession, notify: request => {
      // Read state belongs to this user, not to other connected accounts.
      broadcastBrowserDataUpdate('notifications', getBrowserSyncMeta(request), request.browserSession.employeeId);
    }
  });
  attachSalaryAdvanceRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, hasPermission: hasAdminPermission,
    auditEntry: buildBrowserAuditLogEntry, validateBoundDevice: validateBoundEmployeeDevice, requireExternalApiAccess,
    notify: (request, type) => { notifyDesktop(type || 'salaryAdvances', getBrowserSyncMeta(request)); notifyDesktop('auditLogs', getBrowserSyncMeta(request)); }
  });
  attachSupervisorRoutes(server, {
    db: dbModule, requireSession: requireBrowserSession, requireRole: requireBrowserRole,
    validateBoundDevice: validateBoundEmployeeDevice,
    requirePermission: requireAdminPermission, auditEntry: buildBrowserAuditLogEntry,
    buildLookup: (kind) => kind === 'leave' ? buildLeaveLookup() : buildOvertimeLookup(),
    formatRecord: (kind, row, lookup) => kind === 'leave' ? formatLeaveRequestForDashboard(row, lookup) : formatOvertimeRequestForDashboard(row, lookup),
    notify: (request, type) => { notifyDesktop(type, getBrowserSyncMeta(request)); notifyDesktop('auditLogs', getBrowserSyncMeta(request)); }
  });
  return server;
}

function startServer(mainWindow) {
  if (serverInstance) {
    mainWindowRef = mainWindow;
    return serverInstance;
  }
  mainWindowRef = mainWindow;
  const server = createServerApp();

  serverInstance = server.listen(PORT, () => {
    serverStartedAt = Date.now();
    console.log(`[信使驛站] 傳送門已在頻道 ${PORT} 開啟，等待遠方的訊息...`);
  });
  serverInstance.on('error', handleServerListenError);
  serverInstance.once('close', server.locals.disposeDatabaseBackupRoutes);
  app.once('will-quit', server.locals.disposeDatabaseBackupRoutes);

  scheduleAuditArchiveJob();
  return serverInstance;
}

module.exports = {
  createServerApp,
  startServer,
  broadcastDataUpdate: broadcastBrowserDataUpdate
};
