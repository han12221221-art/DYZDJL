const SETTINGS_KEY = 'douyinJieliuUiSettings'
const PEER_STATS_KEY = 'douyinJieliuPeerCheckStats'
const DEFAULT_SEARCH_KEYWORDS = ["铝合金雨棚", "铝合金窗棚", "铝合金露台棚", "庭院雨棚", "阳台雨棚", "入户门雨棚", "别墅雨棚", "铝合金车棚", "L形直棚", "R形弯弧雨棚", "立柱款雨棚", "吊拉款雨棚", "横梁款雨棚", "加强款雨棚", "雨棚定制", "雨棚安装", "雨棚上门测量", "雨棚尺寸怎么量", "雨棚设计方案", "雨棚报价", "雨棚多少钱一平方", "雨棚面积怎么算", "雨棚转角怎么做", "雨棚立柱怎么选", "雨棚板材厚度", "雨棚排水水槽", "雨棚漏水维修", "雨棚更换板材", "雨棚安装费用", "雨棚质保范围"]
const SORT_OPTIONS = ['综合排序', '最新发布', '最多点赞', '随机']
const SEARCH_SCOPE_OPTIONS = ['不限', '还未看过', '随机']
const PUBLISH_TIME_OPTIONS = ['不限', '一天内', '一周内', '半年内', '随机']
const fields = {
  phase: document.getElementById('phase'), message: document.getElementById('message'), versionInfo: document.getElementById('versionInfo'), deviceMark: document.getElementById('deviceMark'), backendBaseUrl: document.getElementById('backendBaseUrl'), douyinJieliuToken: document.getElementById('douyinJieliuToken'), commentAgeDays: document.getElementById('commentAgeDays'), searchKeywords: document.getElementById('searchKeywords'), sortOrder: document.getElementById('sortOrder'), searchScope: document.getElementById('searchScope'), publishTime: document.getElementById('publishTime'), intentThreshold: document.getElementById('intentThreshold'), peerLikeThreshold: document.getElementById('peerLikeThreshold'), workStartHour: document.getElementById('workStartHour'), workEndHour: document.getElementById('workEndHour'), autoLoop: document.getElementById('autoLoop'), workBatchMin: document.getElementById('workBatchMin'), workBatchMax: document.getElementById('workBatchMax'), loopIntervalMinMinutes: document.getElementById('loopIntervalMinMinutes'), loopIntervalMaxMinutes: document.getElementById('loopIntervalMaxMinutes'), stayProbLow: document.getElementById('stayProbLow'), stayProbMid: document.getElementById('stayProbMid'), discoveredWorkCount: document.getElementById('discoveredWorkCount'), processedWorkCount: document.getElementById('processedWorkCount'), commentCount: document.getElementById('commentCount'), duplicateCommentCount: document.getElementById('duplicateCommentCount'), adSkippedCount: document.getElementById('adSkippedCount'), unchangedSkipCount: document.getElementById('unchangedSkipCount'), currentWorkTitle: document.getElementById('currentWorkTitle'), errorCount: document.getElementById('errorCount'), analysisPhase: document.getElementById('analysisPhase'), receivedCommentCount: document.getElementById('receivedCommentCount'), invalidCommentCount: document.getElementById('invalidCommentCount'), analyzedCommentCount: document.getElementById('analyzedCommentCount'), intentUserCount: document.getElementById('intentUserCount'), peerCheckInfo: document.getElementById('peerCheckInfo'), pendingUserCount: document.getElementById('pendingUserCount'), pendingUsers: document.getElementById('pendingUsers'), retryAnalysis: document.getElementById('retryAnalysis')
}
const EDITABLE_WHEN_NOT_LOOPING = ['deviceMark', 'backendBaseUrl', 'douyinJieliuToken', 'commentAgeDays', 'searchKeywords', 'sortOrder', 'searchScope', 'publishTime', 'intentThreshold', 'peerLikeThreshold', 'workStartHour', 'workEndHour', 'autoLoop']
// 运行中仍允许修改的配置：任务每轮搜索前会拉取最新值，“随机”等筛选调整无需停止重启任务。
const RUNTIME_EDITABLE_WHEN_RUNNING = ['sortOrder', 'searchScope', 'publishTime']
const buttons = { start: document.getElementById('start'), stop: document.getElementById('stop') }
let state = null
let pendingUsersSignature = ''

buttons.start.addEventListener('click', startCollection)
buttons.stop.addEventListener('click', stopCollection)
fields.retryAnalysis.addEventListener('click', retryAnalysis)
fields.autoLoop.addEventListener('change', updateDisabledState)
document.querySelectorAll('input,select,textarea').forEach((element) => element.addEventListener('change', saveSettings))
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'DOUYIN_JIELIU_STATUS') renderState(message.payload)
  if (message.type === 'DOUYIN_JIELIU_VERSION_INFO') renderVersionInfo(message.payload)
  if (message.type === 'DOUYIN_JIELIU_PEER_STATS') renderPeerCheckInfo(message.payload)
})

/** 初始化配置和后台任务状态。 */
async function initialize() {
  const stored = await chrome.storage.local.get([SETTINGS_KEY, PEER_STATS_KEY, 'douyinJieliuBackendUrl', 'douyinJieliuToken', 'douyinJieliuDeviceMark', 'douyinJieliuVersionInfo'])
  const settings = stored[SETTINGS_KEY] || {}
  Object.keys(settings).forEach((key) => {
    if (!fields[key]) return
    if (fields[key].type === 'checkbox') fields[key].checked = settings[key] === true
    else fields[key].value = Array.isArray(settings[key]) ? settings[key].join(',') : settings[key]
  })
  if (stored.douyinJieliuBackendUrl) fields.backendBaseUrl.value = stored.douyinJieliuBackendUrl
  if (stored.douyinJieliuToken) fields.douyinJieliuToken.value = stored.douyinJieliuToken
  if (stored.douyinJieliuDeviceMark) fields.deviceMark.value = stored.douyinJieliuDeviceMark
  else { const markResult = await chrome.runtime.sendMessage({ type: 'GET_DOUYIN_JIELIU_DEVICE_MARK' }); if (markResult?.deviceMark) fields.deviceMark.value = markResult.deviceMark }
  renderVersionInfo(stored.douyinJieliuVersionInfo)
  renderPeerCheckInfo(stored[PEER_STATS_KEY])
  updateDisabledState()
  const nextState = await chrome.runtime.sendMessage({ type: 'GET_DOUYIN_JIELIU_STATUS' })
  if (!nextState?.error) renderState(nextState)
}

/** 校验当前页后把采集配置提交给后台脚本。 */
async function startCollection() {
  try {
    const tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
    if (!tab?.id || !isDouyinSearchUrl(tab.url || '')) throw new Error('请先打开抖音搜索结果页')
    const payload = readSettings()
    await saveSettings()
    buttons.start.disabled = true
    fields.message.textContent = '正在启动采集'
    const nextState = await chrome.runtime.sendMessage({ type: 'START_DOUYIN_JIELIU', payload: { ...payload, tabId: tab.id, runId: createRunId() } })
    if (nextState?.error) throw new Error(nextState.error)
    renderState(nextState)
  } catch (error) {
    fields.message.textContent = error.message || '启动失败'
    buttons.start.disabled = false
  }
}

/** 手动停止后立即取消循环等待并提交当前轮次。 */
async function stopCollection() {
  if (!state?.runId) return
  try {
    buttons.stop.disabled = true
    const nextState = await chrome.runtime.sendMessage({ type: 'STOP_DOUYIN_JIELIU', payload: { runId: state.runId } })
    if (nextState?.error) throw new Error(nextState.error)
    renderState(nextState)
  } catch (error) { fields.message.textContent = error.message || '停止失败' }
}

function readSettings() {
  return {
    deviceMark: fields.deviceMark.value.trim().slice(0, 100),
    backendBaseUrl: fields.backendBaseUrl.value.trim(), douyinJieliuToken: fields.douyinJieliuToken.value.trim(), commentAgeDays: Number(fields.commentAgeDays.value),
    searchKeywords: parseKeywords(fields.searchKeywords.value), sortOrder: SORT_OPTIONS.includes(fields.sortOrder.value) ? fields.sortOrder.value : '最新发布', searchScope: SEARCH_SCOPE_OPTIONS.includes(fields.searchScope.value) ? fields.searchScope.value : '不限', publishTime: PUBLISH_TIME_OPTIONS.includes(fields.publishTime.value) ? fields.publishTime.value : '不限',
    intentThreshold: normalizeNumber(fields.intentThreshold.value, 0, 100, 80), peerLikeThreshold: normalizeNumber(fields.peerLikeThreshold.value, 1, 1000000, 100), workStartHour: normalizeNumber(fields.workStartHour.value, 0, 23, 8), workEndHour: normalizeNumber(fields.workEndHour.value, 1, 24, 24),
    autoLoop: fields.autoLoop.checked,
    workBatchMin: normalizeNumber(fields.workBatchMin.value, 10, 30, 10), workBatchMax: normalizeNumber(fields.workBatchMax.value, 10, 30, 30),
    loopIntervalMinMinutes: normalizeNumber(fields.loopIntervalMinMinutes.value, 60, 120, 60), loopIntervalMaxMinutes: normalizeNumber(fields.loopIntervalMaxMinutes.value, 60, 120, 120),
    stayProbLow: normalizeNumber(fields.stayProbLow.value, 0, 100, 70), stayProbMid: normalizeNumber(fields.stayProbMid.value, 0, 100, 20)
  }
}

/** 解析关键词输入：支持逗号、中文逗号、顿号和换行分隔，去重并限制数量。 */
function parseKeywords(value) {
  const keywords = String(value || '').split(/[,，、\n]/).map((item) => item.trim()).filter(Boolean)
  const unique = Array.from(new Set(keywords)).slice(0, 60)
  return unique.length ? unique : DEFAULT_SEARCH_KEYWORDS.slice()
}

/** 保存不含评论正文的界面配置，设备标记同步写入独立键供后台心跳读取。 */
async function saveSettings() {
  const settings = readSettings()
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings, douyinJieliuBackendUrl: settings.backendBaseUrl, douyinJieliuToken: settings.douyinJieliuToken, douyinJieliuDeviceMark: settings.deviceMark })
}

/** 渲染版本升级提示，发现新版本时提醒，更新由服务器update-agent自动完成。 */
function renderVersionInfo(info) {
  if (!info?.latestVersion) { fields.versionInfo.hidden = true; return }
  const current = chrome.runtime.getManifest().version
  if (compareVersions(info.latestVersion, current) <= 0) { fields.versionInfo.hidden = true; return }
  fields.versionInfo.hidden = false
  fields.versionInfo.textContent = (Number(info.forceUpgrade) === 1 ? '重要更新 v' : '发现新版本 v') + info.latestVersion + '（当前 v' + current + '），服务器更新器将自动完成升级'
}

/** 比较语义化版本号，返回正数表示left更新。 */
function compareVersions(left, right) {
  const parse = (value) => String(value || '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  const leftParts = parse(left); const rightParts = parse(right)
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) { const diff = (leftParts[index] || 0) - (rightParts[index] || 0); if (diff) return diff }
  return 0
}

/** 渲染任务统计，界面不主动重绘列表，避免周期性闪烁。 */
function renderState(nextState) {
  if (!nextState || typeof nextState !== 'object') return
  state = nextState
  fields.phase.textContent = ({ running: '采集中', stopping: '停止中', completed: '已完成', stopped: '已停止', error: '异常结束', idle: '未开始' }[state.phase] || '未开始')
  fields.phase.className = 'phase ' + (state.phase || 'idle')
  fields.message.textContent = state.message || '等待开始采集'
  ;['discoveredWorkCount', 'processedWorkCount', 'commentCount', 'duplicateCommentCount', 'adSkippedCount', 'unchangedSkipCount', 'receivedCommentCount', 'invalidCommentCount', 'analyzedCommentCount', 'intentUserCount'].forEach((key) => { fields[key].textContent = Number(state[key] || 0) })
  fields.currentWorkTitle.textContent = state.currentWorkTitle || '暂无'
  fields.errorCount.textContent = '失败作品：' + Number(state.errorCount || 0) + ' · 上传失败：' + Number(state.uploadErrorCount || 0)
  fields.analysisPhase.textContent = ({ idle: '未分析', running: '分析中', completed: '已完成', error: '分析异常' }[state.analysisPhase] || '未分析')
  fields.retryAnalysis.hidden = !Array.isArray(state.analysisErrorRoundIds) || state.analysisErrorRoundIds.length === 0
  fields.retryAnalysis.disabled = state.analysisPhase === 'running'
  const pendingUsers = Array.isArray(state.pendingUsers) ? state.pendingUsers : []
  fields.pendingUserCount.textContent = String(Number(state.pendingUserCount ?? pendingUsers.length) || 0)
  const nextPendingUsersSignature = pendingUsers.map((user) => [user.userKey, user.commenterProfileUrl, user.commenterName, user.maxIntentScore, user.latestIntentScore, user.latestIntentCategory, user.latestCommentTime, user.latestIntentCommentContent, user.latestIntentVideoTitle, user.privateMessageScript].map((value) => String(value || '')).join('\u001f')).join('\u001e')
  if (nextPendingUsersSignature !== pendingUsersSignature) { pendingUsersSignature = nextPendingUsersSignature; renderPendingUsers(pendingUsers) }
  const busy = state.phase === 'running' || state.phase === 'stopping'
  buttons.start.disabled = busy; buttons.stop.disabled = !busy || state.phase === 'stopping'
  document.querySelectorAll('.setting input,.setting select,.setting textarea').forEach((element) => { element.disabled = (busy && !RUNTIME_EDITABLE_WHEN_RUNNING.includes(element.id)) || (!fields.autoLoop.checked && !EDITABLE_WHEN_NOT_LOOPING.includes(element.id)) })
}

/** 重新提交当前任务中分析失败的轮次，仅重试失败评论。 */
async function retryAnalysis() {
  try {
    fields.retryAnalysis.disabled = true
    const nextState = await chrome.runtime.sendMessage({ type: 'DOUYIN_JIELIU_RETRY_ANALYSIS', payload: { runId: state?.runId } })
    if (nextState?.error) throw new Error(nextState.error)
    renderState(nextState)
  } catch (error) { fields.message.textContent = error.message || '重新分析失败'; fields.retryAnalysis.disabled = false }
}

/** 渲染同行分析累计统计：已完成、判定同行、正常与跳过分布。 */
function renderPeerCheckInfo(stats) {
  if (!fields.peerCheckInfo) return
  const data = stats && typeof stats === 'object' ? stats : {}
  fields.peerCheckInfo.textContent = '同行分析：已完成 ' + (Number(data.total) || 0) + ' · 判同行 ' + (Number(data.peer) || 0) + ' · 正常 ' + (Number(data.normal) || 0) + ' · 跳过 ' + (Number(data.skip) || 0)
}

/** 渲染后台返回的待人工判断用户，文本内容全部通过textContent写入。 */
function renderPendingUsers(users) {
  fields.pendingUsers.replaceChildren()
  if (!users.length) { const empty = document.createElement('p'); empty.className = 'empty-text'; empty.textContent = '暂无待人工判断用户'; fields.pendingUsers.appendChild(empty); return }
  users.forEach((user) => {
    const card = document.createElement('article'); card.className = 'pending-user-card'
    const header = document.createElement('div'); header.className = 'pending-user-head'
    const name = document.createElement('strong'); name.className = 'pending-user-name'; name.textContent = user.commenterName || '未命名用户'
    const score = document.createElement('span'); score.className = 'pending-user-score'; score.textContent = '最新 ' + (Number(user.latestIntentScore) || 0) + ' · 最高 ' + (Number(user.maxIntentScore) || 0)
    header.append(name, score); card.appendChild(header)
    const meta = document.createElement('div'); meta.className = 'pending-user-meta'; meta.textContent = (user.latestIntentCategory || '待分析') + ' · ' + (user.latestCommentTime || '时间未知'); card.appendChild(meta)
    const content = document.createElement('p'); content.className = 'pending-user-content'; content.textContent = user.latestIntentCommentContent || '暂无命中评论正文'; card.appendChild(content)
    if (user.latestIntentVideoTitle) { const title = document.createElement('small'); title.className = 'pending-user-title'; title.textContent = '作品：' + user.latestIntentVideoTitle; card.appendChild(title) }
    if (user.privateMessageScript) { const script = document.createElement('p'); script.className = 'pending-user-script'; script.textContent = '私信话术：' + user.privateMessageScript; card.appendChild(script) }
    const profileUrl = normalizeProfileUrl(user.commenterProfileUrl)
    if (profileUrl) { const actions = document.createElement('div'); actions.className = 'pending-user-actions'; const open = document.createElement('button'); open.className = 'small-button'; open.type = 'button'; open.textContent = '打开主页'; open.addEventListener('click', () => { chrome.tabs.create({ url: profileUrl }).catch(() => {}) }); actions.appendChild(open); card.appendChild(actions) }
    fields.pendingUsers.appendChild(card)
  })
}

/** 仅允许打开抖音用户主页，避免后台返回异常地址。 */
function normalizeProfileUrl(value) {
  try {
    const url = new URL(String(value || '').trim())
    if (!/(^|\.)douyin\.com$/.test(url.hostname) || !/^\/user\/[^/]+$/.test(url.pathname)) return ''
    return 'https://www.douyin.com' + url.pathname
  } catch (error) { return '' }
}

function updateDisabledState() { const busy = state?.phase === 'running' || state?.phase === 'stopping'; document.querySelectorAll('.setting input,.setting select,.setting textarea').forEach((element) => { element.disabled = (busy && !RUNTIME_EDITABLE_WHEN_RUNNING.includes(element.id)) || (!fields.autoLoop.checked && !EDITABLE_WHEN_NOT_LOOPING.includes(element.id)) }) }
function normalizeNumber(value, min, max, fallback) { const number = Number(value); return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback }
function createRunId() { return 'douyin-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10) }
function isDouyinSearchUrl(url) { try { const parsed = new URL(url); return /(^|\.)douyin\.com$/.test(parsed.hostname) && /^\/(jingxuan\/)?search\//.test(parsed.pathname) } catch (error) { return false } }

initialize().catch((error) => { fields.message.textContent = error.message || '插件初始化失败' })

document.getElementById('syncKeywords').onclick=async()=>{try{if(state&&['running','stopping'].includes(state.phase))throw Error('请先暂停采集，再同步关键词');const base=fields.backendBaseUrl.value.trim().replace(/\/+$/,'');const u=new URL(base);if((u.hostname==='workbench.invalid' && u.protocol!=='https:')||!['workbench.invalid','127.0.0.1','localhost'].includes(u.hostname))throw Error('仅支持雨棚工作台');const response=await fetch(base+'/api/plugin/keywords',{method:'POST',headers:{'Content-Type':'application/json','X-Douyin-Jieliu-Token':fields.douyinJieliuToken.value.trim()},body:'{}',signal:AbortSignal.timeout(15000)});const result=await response.json();if(!response.ok||result.code!==0)throw Error(result.message||'同步失败');fields.searchKeywords.value=result.data.keywords.join(',');await saveSettings();fields.message.textContent='已同步 '+result.data.keywords.length+' 个关键词，下次开始采集生效'}catch(e){fields.message.textContent=e.message}};
