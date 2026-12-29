const TASK_STATE_STORAGE_KEY = 'douyinJieliuTaskState'
const BACKEND_URL_STORAGE_KEY = 'douyinJieliuBackendUrl'
const DEFAULT_BACKEND_BASE = 'https://workbench.invalid'
const COMMENT_AGE_OPTIONS = [1, 3, 7, 30, 90, 180, 365]
const WORK_BATCH_MIN_LIMIT = 10
const WORK_BATCH_MAX_LIMIT = 30
const LOOP_INTERVAL_MIN_LIMIT = 60 * 60
const LOOP_INTERVAL_MAX_LIMIT = 120 * 60
const DEFAULT_WORK_START_HOUR = 8
const DEFAULT_WORK_END_HOUR = 24
const DEFAULT_SEARCH_KEYWORDS = ["铝合金雨棚", "铝合金窗棚", "铝合金露台棚", "庭院雨棚", "阳台雨棚", "入户门雨棚", "别墅雨棚", "铝合金车棚", "L形直棚", "R形弯弧雨棚", "立柱款雨棚", "吊拉款雨棚", "横梁款雨棚", "加强款雨棚", "雨棚定制", "雨棚安装", "雨棚上门测量", "雨棚尺寸怎么量", "雨棚设计方案", "雨棚报价", "雨棚多少钱一平方", "雨棚面积怎么算", "雨棚转角怎么做", "雨棚立柱怎么选", "雨棚板材厚度", "雨棚排水水槽", "雨棚漏水维修", "雨棚更换板材", "雨棚安装费用", "雨棚质保范围"]
const SORT_OPTIONS = ['综合排序', '最新发布', '最多点赞', '随机']
const SEARCH_SCOPE_OPTIONS = ['不限', '还未看过', '随机']
const PUBLISH_TIME_OPTIONS = ['不限', '一天内', '一周内', '半年内', '随机']
const UI_SETTINGS_STORAGE_KEY = 'douyinJieliuUiSettings'
const DEFAULT_INTENT_THRESHOLD = 80
const DAILY_RESUME_ALARM = 'douyinJieliuDailyResume'
const HEARTBEAT_ALARM = 'douyinJieliuHeartbeat'
const HEARTBEAT_PERIOD_MINUTES = 5
const PEER_CHECK_ALARM = 'douyinJieliuPeerCheck'
const PEER_CHECK_PERIOD_MINUTES = 5
const PEER_STATS_KEY = 'douyinJieliuPeerCheckStats'
const DEFAULT_PEER_LIKE_THRESHOLD = 100
const MONITOR_STATS_KEY = 'douyinJieliuMonitorStats'
const DEVICE_MARK_KEY = 'douyinJieliuDeviceMark'
const INSTANCE_ID_KEY = 'douyinJieliuInstanceId'
const VERSION_INFO_KEY = 'douyinJieliuVersionInfo'
const STATE_VERSION_KEY = 'douyinJieliuStateVersion'
const PEER_DONE_KEYS_KEY = 'douyinJieliuPeerDoneUserKeys'

let taskState = null
let taskQueue = Promise.resolve()
let statusPollTimer = null
let peerDoneUserKeys = null
const attachedDebuggerTabs = new Set()
const mousePositions = new Map()
const pluginErrorReportTimes = new Map()
let peerCheckRunning = false
let peerCheckTabId = null

loadTaskState().catch(() => {})
// service worker每次唤醒都确保心跳闹钟存在并补发一次心跳，浏览器启动后即可被后台监控到。
ensureHeartbeatAlarm().catch(() => {})
// 同行分析闹钟常驻：轮次分析完成即时触发一次，闹钟兜底捕获漏网待办。
ensurePeerCheckAlarm().catch(() => {})
sendHeartbeat().catch(() => {})

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})
  loadTaskState().catch(() => {})
})
chrome.runtime.onStartup.addListener(() => loadTaskState().catch(() => {}))
// 午夜自动结束的任务由闹钟在次日配置的开始时间恢复，避免依赖页面长时间定时器。
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === HEARTBEAT_ALARM) { sendHeartbeat().catch(() => {}); return }
  // 同行分析独立于采集任务执行，不进taskQueue避免长时间阻塞采集启停消息。
  if (alarm?.name === PEER_CHECK_ALARM) { runPeerCheckTask().catch(() => {}); return }
  if (alarm?.name !== DAILY_RESUME_ALARM) return
  taskQueue = taskQueue.then(() => resumeDailyTask()).catch(() => {})
})

/** 串行处理消息，避免同一轮评论统计发生竞态。 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  taskQueue = taskQueue.then(() => handleMessage(message || {}, sender || {})).then((result) => {
    sendResponse(result)
    return result
  }).catch((error) => {
    sendResponse({ error: error.message || '插件处理失败' })
    return null
  })
  return true
})

async function handleMessage(message, sender) {
  switch (message.type) {
    case 'START_DOUYIN_JIELIU': return startTask(message.payload || {})
    case 'STOP_DOUYIN_JIELIU': return stopTask(message.payload || {})
    case 'GET_DOUYIN_JIELIU_STATUS': return getTaskState()
    case 'GET_DOUYIN_JIELIU_FILTERS': return getLatestFilterSettings()
    case 'DOUYIN_JIELIU_RECORD': return appendRecord(message.payload || {}, sender)
    case 'DOUYIN_JIELIU_PROGRESS': return updateProgress(message.payload || {}, sender)
    case 'DOUYIN_JIELIU_FLUSH': return completeRoundAndPrepareNext(message.payload || {})
    case 'DOUYIN_JIELIU_DONE': return finishTask(message.payload || {}, 'completed')
    case 'DOUYIN_JIELIU_STOPPED': return finishTask(message.payload || {}, 'stopped')
    case 'DOUYIN_JIELIU_ERROR': return finishTask(message.payload || {}, 'error')
    case 'DOUYIN_JIELIU_CAPTCHA': return handleCaptchaHit(message.payload || {}, sender)
    case 'DOUYIN_JIELIU_RETRY_ANALYSIS': return retryAnalysis(message.payload || {})
    case 'DOUYIN_JIELIU_REAL_INPUT': return handleRealInput(message.payload || {}, sender)
    case 'DOUYIN_JIELIU_CLOSE_AD_TABS': return closeAdTabs()
    case 'GET_DOUYIN_JIELIU_DEVICE_MARK': return { deviceMark: await getDeviceMark() }
    default: return {}
  }
}

/** 创建任务，仅保存不包含评论正文的任务统计。 */
async function startTask(payload) {
  const tabId = Number(payload.tabId)
  const runId = cleanText(payload.runId)
  if (!Number.isInteger(tabId) || !runId) throw new Error('启动参数不完整')
  const keywords = normalizeSearchKeywords(payload.searchKeywords)
  const sortOrder = SORT_OPTIONS.includes(cleanText(payload.sortOrder)) ? cleanText(payload.sortOrder) : '最新发布'
  const searchScope = SEARCH_SCOPE_OPTIONS.includes(cleanText(payload.searchScope)) ? cleanText(payload.searchScope) : '不限'
  const publishTime = PUBLISH_TIME_OPTIONS.includes(cleanText(payload.publishTime)) ? cleanText(payload.publishTime) : '不限'
  const intentThreshold = normalizeRange(payload.intentThreshold, 0, 100, DEFAULT_INTENT_THRESHOLD)
  const workHours = normalizeWorkHours(payload.workStartHour, payload.workEndHour)
  if (!isAllowedCollectionTime(new Date(), workHours.start, workHours.end)) throw new Error('采集任务仅允许在每天' + formatHour(workHours.start) + '至' + formatHour(workHours.end) + '运行')
  const tab = await chrome.tabs.get(tabId)
  if (!isDouyinSearchUrl(tab.url || '')) throw new Error('请先打开抖音搜索结果页')
  const previous = await getTaskState()
  await chrome.alarms.clear(DAILY_RESUME_ALARM).catch(() => {})
  if (previous.phase === 'running' || previous.phase === 'stopping') {
    await chrome.tabs.sendMessage(previous.tabId, { type: 'STOP_DOUYIN_JIELIU', payload: { runId: previous.runId } }).catch(() => {})
    await finishTask({ runId: previous.runId, message: '已停止上一任务' }, 'stopped')
  }
  const backendBaseUrl = normalizeBackendBase(payload.backendBaseUrl || previous.backendBaseUrl || await getStoredBackendUrl())
  const ranges = normalizeSettings(payload)
  taskState = {
    runId, tabId, backendBaseUrl, deviceId: await getDeviceId(), uploadToken: cleanText(payload.douyinJieliuToken || previous.uploadToken), phase: 'running',
    message: '正在连接后台数据中心', sourceUrl: cleanText(tab.url || ''), roundId: runId + '-1', roundNo: 1,
    searchKeywords: keywords, sortOrder, searchScope, publishTime, intentThreshold, workStartHour: workHours.start, workEndHour: workHours.end,
    commentAgeDays: normalizeCommentAgeDays(payload.commentAgeDays), autoLoop: payload.autoLoop === true,
    workBatchMin: ranges.workBatchMin, workBatchMax: ranges.workBatchMax,
    loopIntervalMinSeconds: ranges.loopIntervalMinSeconds, loopIntervalMaxSeconds: ranges.loopIntervalMaxSeconds,
    workBatchSize: randomBetween(ranges.workBatchMin, ranges.workBatchMax), loopIntervalSeconds: randomBetween(ranges.loopIntervalMinSeconds, ranges.loopIntervalMaxSeconds),
    stayProbLow: normalizeProbability(payload.stayProbLow, 70), stayProbMid: normalizeProbability(payload.stayProbMid, 20),
    autoResumePending: false,
    discoveredWorkCount: 0, processedWorkCount: 0, commentCount: 0, receivedCommentCount: 0,
    duplicateCommentCount: 0, invalidCommentCount: 0, analyzedCommentCount: 0, intentUserCount: 0,
    errorCount: 0, uploadErrorCount: 0, currentWorkTitle: '', analysisPhase: 'idle', lastRoundStats: {},
    analysisRoundIds: [], analysisErrorRoundIds: [], analysisRoundStats: {}, pendingUsers: [], pendingUserCount: 0, startedAt: Date.now()
  }
  await persistTaskState()
  await broadcastTaskState()
  try {
    await postBackend('/cwApi/douyin/jieliu/round/start', { roundId: taskState.roundId, deviceId: taskState.deviceId, searchKeyword: keywords.join(','), commentAgeDays: taskState.commentAgeDays, intentThreshold: taskState.intentThreshold })
    bumpMonitorStats({ rounds: 1 }).catch(() => {})
  } catch (error) {
    taskState.phase = 'error'
    taskState.message = '后台连接失败：' + (error.message || '无法创建采集轮次')
    await persistTaskState()
    await broadcastTaskState()
    reportPluginError(taskState.message, { stage: 'round/start', runId, sourceUrl: taskState.sourceUrl })
    throw error
  }
  try {
    await sendStartMessage(tabId, { runId, commentAgeDays: taskState.commentAgeDays, autoLoop: taskState.autoLoop, workBatchMin: taskState.workBatchMin, workBatchMax: taskState.workBatchMax, loopIntervalMinSeconds: taskState.loopIntervalMinSeconds, loopIntervalMaxSeconds: taskState.loopIntervalMaxSeconds, stayProbLow: taskState.stayProbLow, stayProbMid: taskState.stayProbMid, searchKeywords: keywords, sortOrder, searchScope, publishTime, workStartHour: workHours.start, workEndHour: workHours.end })
  } catch (error) {
    taskState.phase = 'error'; taskState.message = '未能连接抖音页面，请刷新搜索页后重试'; await persistTaskState(); await broadcastTaskState(); throw error
  }
  scheduleStatusPoll()
  taskState.message = '采集已开始，评论将上传到后台并自动去重'
  await persistTaskState(); await broadcastTaskState()
  return taskState
}

/** 页面脚本未注入时补充注入并重试连接。 */
async function sendStartMessage(tabId, payload) {
  let response
  try { response = await chrome.tabs.sendMessage(tabId, { type: 'START_DOUYIN_JIELIU', payload }) } catch (error) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content.js'] }); await delay(180)
    let lastError = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try { response = await chrome.tabs.sendMessage(tabId, { type: 'START_DOUYIN_JIELIU', payload }); lastError = null; break } catch (retryError) { lastError = retryError; await delay(220) }
    }
    if (lastError) throw lastError
  }
  if (response?.error) throw new Error(response.error)
}

/** 页面或用户发起停止后立即结束后台等待，并确认当前轮次。 */
async function stopTask(payload) {
  const state = await getTaskState()
  if (!isCurrentRun(state, payload.runId)) return state
  if (state.phase !== 'running' && state.phase !== 'stopping') return state
  state.phase = 'stopping'; state.message = '正在停止并提交当前轮次'; await persistTaskState(); await broadcastTaskState()
  try {
    const response = await chrome.tabs.sendMessage(state.tabId, { type: 'STOP_DOUYIN_JIELIU', payload: { runId: state.runId } })
    if (response?.matched === false) await finishTask({ runId: state.runId, message: '已手动停止' }, 'stopped')
    else setTimeout(() => { taskQueue = taskQueue.then(async () => { const current = await getTaskState(); if (isCurrentRun(current, state.runId) && current.phase === 'stopping') await finishTask({ runId: state.runId, message: '已手动停止' }, 'stopped') }).catch(() => {}) }, 5000)
  } catch (error) { await finishTask({ runId: state.runId, message: '页面已离开，已提交当前数据' }, 'stopped') }
  return state
}

/** 接收单条评论并立即提交后台，后台返回插入或重复结果。 */
async function appendRecord(payload, sender) {
  const state = await getTaskState()
  if (!isTrustedContentRun(state, payload.runId, sender)) return state
  const record = normalizeRecord(payload.record)
  if (!record) return { ...state, recordAccepted: false }
  let response
  try { response = await postBackend('/cwApi/douyin/jieliu/comment/batch', { roundId: state.roundId, deviceId: state.deviceId, commentAgeDays: state.commentAgeDays, comments: [record] }) } catch (error) {
    state.uploadErrorCount += 1; state.message = '评论上传失败：' + (error.message || '后台不可用'); await persistTaskState(); await broadcastTaskState(); reportPluginError(state.message, { stage: 'comment/batch', roundId: state.roundId }); throw error
  }
  const data = response.data || {}
  if (Number(data.inserted || 0) > 0) bumpMonitorStats({ comments: 1 }).catch(() => {})
  state.receivedCommentCount += 1; state.commentCount += Number(data.inserted || 0); state.duplicateCommentCount += Number(data.duplicate || 0); state.invalidCommentCount += Number(data.invalid || 0)
  await persistTaskState(); await broadcastTaskState()
  const realtime=data.realtime&&typeof data.realtime==='object'?{enabled:data.realtime.enabled===true,created:Math.max(0,Number(data.realtime.created)||0),queued:Math.max(0,Number(data.realtime.queued)||0),qualificationPending:Math.max(0,Number(data.realtime.qualificationPending)||0)}:null
  return { ...state, recordAccepted: Number(data.inserted || 0) > 0, duplicate: Number(data.duplicate || 0) > 0, ...(realtime?{realtime}:{}) }
}

/** 接收页面进度，仅持久化数字和当前作品标题。 */
async function updateProgress(payload, sender) {
  const state = await getTaskState(); if (!isTrustedContentRun(state, payload.runId, sender)) return state
  const progress = payload.progress || {}
  ;['discoveredWorkCount', 'processedWorkCount', 'commentCount', 'errorCount', 'adSkippedCount', 'commentAgeDays', 'workBatchMin', 'workBatchMax', 'loopIntervalMinSeconds', 'loopIntervalMaxSeconds', 'workBatchSize', 'loopIntervalSeconds'].forEach((key) => { if (progress[key] !== undefined) state[key] = progress[key] })
  if (progress.currentWorkTitle !== undefined) state.currentWorkTitle = cleanText(progress.currentWorkTitle).slice(0, 300)
  if (progress.message) state.message = cleanText(progress.message).slice(0, 500)
  await persistTaskState(); await broadcastTaskState(); return state
}

/** 完成一轮后通知后台分析，再创建下一轮。 */
async function completeRoundAndPrepareNext(payload) {
  const state = await getTaskState(); if (!isCurrentRun(state, payload.runId)) return state
  await completeRemoteRound(state)
  if (!state.autoLoop || state.phase !== 'running') return state
  state.roundNo += 1; state.roundId = state.runId + '-' + state.roundNo; state.analysisPhase = 'running'
  await postBackend('/cwApi/douyin/jieliu/round/start', { roundId: state.roundId, deviceId: state.deviceId, searchKeyword: (state.searchKeywords || []).join(','), commentAgeDays: state.commentAgeDays, intentThreshold: state.intentThreshold })
  bumpMonitorStats({ rounds: 1 }).catch(() => {})
  await persistTaskState(); await broadcastTaskState(); return state
}

/**
 * 命中抖音安全验证（滑块/拼图）：任务原地暂停等人工处理，立即双通道告警——
 * 1) 上报后台ERROR日志（reportPluginError内部5分钟同摘要去重，页面每轮只报一次不会刷屏）；
 * 2) 调后台fomo告警接口，由后台转发钉钉群"fomo:评论采集需要人工验证"，人工过完验证页面自动继续采集。
 */
async function handleCaptchaHit(payload, sender) {
  const state = await getTaskState()
  if (!isTrustedContentRun(state, payload.runId, sender)) return state
  state.message = '抖音要求安全验证，任务已暂停，请人工完成滑块验证后自动继续'
  state.currentWorkTitle = ''
  await persistTaskState(); await broadcastTaskState()
  reportPluginError(state.message, { stage: 'captcha', runId: state.runId, url: cleanText(payload.url) }).catch(() => {})
  try { await postBackend('/cwApi/plugin/captcha-alert', { instanceId: await getInstanceId(), deviceMark: await getDeviceMark(), pluginType: 'jieliu', browserType: detectBrowserType(), errorDetail: JSON.stringify({ url: cleanText(payload.url), runId: state.runId }) }) } catch (error) { /* 后台暂不可达，错误日志已上报，待下次再触发 */ }
  return state
}

/** 任务结束时提交当前轮次，后台继续完成异步模型分析。 */
async function finishTask(payload, phase) {
  const state = await getTaskState(); if (!isCurrentRun(state, payload.runId)) return state
  if (state.phase === 'completed' || state.phase === 'stopped' || state.phase === 'error') return state
  await completeRemoteRound(state).catch((error) => { state.message = '轮次提交失败：' + (error.message || '后台不可用') })
  const stopMessage = cleanText(payload.message)
  const dailyLimitReached = phase === 'stopped' && state.autoLoop && /已到每日采集时间上限/.test(stopMessage)
  state.phase = phase; state.message = stopMessage || (phase === 'completed' ? '采集完成，后台正在分析新评论' : phase === 'error' ? '采集异常结束，后台已保存已上传数据' : '已手动停止，后台已保存已上传数据'); state.currentWorkTitle = ''
  state.autoResumePending = dailyLimitReached
  bumpMonitorStats({ lastTaskTime: Date.now() }).catch(() => {})
  if (phase === 'error') reportPluginError(state.message, { stage: 'task-finish', runId: state.runId })
  if (dailyLimitReached) await scheduleDailyResume()
  await persistTaskState(); await broadcastTaskState(); scheduleStatusPoll(); return state
}

async function completeRemoteRound(state) {
  if (!state?.roundId) return
  const completedRoundId = state.roundId
  const result = await postBackend('/cwApi/douyin/jieliu/round/complete', { roundId: completedRoundId, deviceId: state.deviceId });
  state.lastRoundStats = result.data || {}; state.analysisPhase = 'running';
  if (!Array.isArray(state.analysisRoundIds)) state.analysisRoundIds = []
  if (!state.analysisRoundIds.includes(completedRoundId)) state.analysisRoundIds.push(completedRoundId)
  // 显式触发分析，后台自身也会在轮次提交后触发，接口具备幂等保护；阈值随插件配置传递。
  await postBackend('/cwApi/douyin/jieliu/round/analyze', { roundId: completedRoundId, intentThreshold: state.intentThreshold }).then(async (analysisResult) => {
    const data = analysisResult.data || {}
    if (Array.isArray(data.pendingUsers)) await mergePendingUsers(state, data.pendingUsers)
  }).catch(() => {})
  await persistTaskState()
}

/** 重试失败轮次的后台分析，已成功评论不会重复调用模型。 */
async function retryAnalysis(payload) {
  const state = await getTaskState(); normalizeAnalysisState(state)
  const roundIds = state.analysisErrorRoundIds.slice()
  if (!roundIds.length) throw new Error('当前没有可重试的分析轮次')
  const retryIds = []
  for (const roundId of roundIds) {
    try {
      await postBackend('/cwApi/douyin/jieliu/round/retry', { roundId })
      retryIds.push(roundId)
    } catch (error) { state.message = '重新分析提交失败：' + (error.message || '后台不可用') }
  }
  state.analysisErrorRoundIds = state.analysisErrorRoundIds.filter((id) => !retryIds.includes(id))
  retryIds.forEach((id) => { if (!state.analysisRoundIds.includes(id)) state.analysisRoundIds.push(id) })
  if (retryIds.length) { state.analysisPhase = 'running'; state.message = '已提交失败评论重新分析'; await persistTaskState(); await broadcastTaskState(); scheduleStatusPoll() }
  return state
}

/** 定时读取所有已完成轮次统计，并合并后台返回的待人工判断用户。 */
function scheduleStatusPoll() {
  clearStatusPoll()
  const poll = async () => {
    const state = await getTaskState(); normalizeAnalysisState(state)
    const busy = state.phase === 'running' || state.phase === 'stopping'
    const completedIds = state.analysisRoundIds.slice()
    if (!state.runId || (!busy && completedIds.length === 0)) { clearStatusPoll(); return }
    let changed = false; let hasRunningAnalysis = false; let hasFinishedAnalysis = false; let hasAnalysisError = false
    const queryIds = completedIds.slice()
    if (busy && state.roundId && !queryIds.includes(state.roundId)) queryIds.push(state.roundId)
    for (const roundId of queryIds) {
      try {
        const result = await postBackend('/cwApi/douyin/jieliu/round/status', { roundId, intentThreshold: state.intentThreshold }); const data = result.data || {}
        const status = Number(data.status || 0)
        const nextStats = { analyzed: Number(data.totalAnalyzed || 0), intent: Number(data.totalIntent || 0), status }
        const previousStats = state.analysisRoundStats[roundId] || {}
        if (previousStats.analyzed !== nextStats.analyzed || previousStats.intent !== nextStats.intent || previousStats.status !== nextStats.status) changed = true
        state.analysisRoundStats[roundId] = nextStats
        if (completedIds.includes(roundId) && status >= 2 && status < 4) hasRunningAnalysis = true
        if (completedIds.includes(roundId) && status >= 4) {
          hasFinishedAnalysis = true
          if (status === 5) hasAnalysisError = true
          const previousUsers = JSON.stringify(state.pendingUsers)
          if (Array.isArray(data.pendingUsers)) await mergePendingUsers(state, data.pendingUsers)
          if (previousUsers !== JSON.stringify(state.pendingUsers)) changed = true
          state.analysisRoundIds = state.analysisRoundIds.filter((item) => item !== roundId)
          if (status === 5 && !state.analysisErrorRoundIds.includes(roundId)) state.analysisErrorRoundIds.push(roundId)
          if (state.analysisRoundIds.length !== completedIds.length - 1) changed = true
          // 轮次正常分析完成后立即触发同行分析，等待闹钟兜底捕获其余待办。
          if (status === 4) runPeerCheckTask().catch(() => {})
        }
      } catch (error) { /* 后台短暂不可用时保留当前状态，下次继续尝试。 */ }
    }
    const stats = Object.keys(state.analysisRoundStats).reduce((sum, key) => {
      const item = state.analysisRoundStats[key] || {}; return { analyzed: sum.analyzed + Number(item.analyzed || 0), intent: sum.intent + Number(item.intent || 0) }
    }, { analyzed: 0, intent: 0 })
    if (state.analyzedCommentCount !== stats.analyzed) { state.analyzedCommentCount = stats.analyzed; changed = true }
    const pendingCount = state.pendingUsers.length
    if (state.pendingUserCount !== pendingCount) { state.pendingUserCount = pendingCount; changed = true }
    const nextIntentCount = pendingCount || stats.intent
    if (state.intentUserCount !== nextIntentCount) { state.intentUserCount = nextIntentCount; changed = true }
    const nextPhase = hasRunningAnalysis || state.analysisRoundIds.length > 0 ? 'running' : (hasAnalysisError || state.analysisErrorRoundIds.length > 0 ? 'error' : (hasFinishedAnalysis || state.analysisPhase === 'running' ? 'completed' : state.analysisPhase))
    if (state.analysisPhase !== nextPhase) { state.analysisPhase = nextPhase; changed = true }
    if (changed) { await persistTaskState(); await broadcastTaskState() }
    if (busy || state.analysisRoundIds.length > 0) statusPollTimer = setTimeout(poll, 5000)
  }
  statusPollTimer = setTimeout(poll, 5000)
}
function clearStatusPoll() { if (statusPollTimer) clearTimeout(statusPollTimer); statusPollTimer = null }

/** 统一调用后台接口，校验业务返回码并限制响应体大小。 */
async function postBackend(path, body) {
  const state = taskState || await getTaskState(); const base = normalizeBackendBase(state.backendBaseUrl || await getStoredBackendUrl())
  const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Douyin-Jieliu-Token': state.uploadToken || await getStoredUploadToken(), 'X-Douyin-Jieliu-Device': state.deviceId || '' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); const text = await response.text()
  if (!response.ok) throw new Error('后台接口HTTP ' + response.status); if (text.length > 1024 * 1024) throw new Error('后台响应过大')
  let json; try { json = JSON.parse(text) } catch (error) { throw new Error('后台响应格式错误') }; if (Number(json.code) !== 0) throw new Error(json.message || '后台接口返回失败'); return json
}

/** 附加调试器并用CDP派发真实鼠标和滚轮输入。 */
async function handleRealInput(payload, sender) { const tabId = Number(payload.tabId || sender?.tab?.id); if (!Number.isInteger(tabId)) throw new Error('真实输入缺少标签页'); if (!(await ensureDebuggerAttached(tabId))) throw new Error('调试器不可用'); const action = cleanText(payload.action); if (action === 'click') return realInputClick(tabId, payload); if (action === 'hover') return realInputHover(tabId, payload); if (action === 'wheel') return realInputWheel(tabId, payload); if (action === 'key') return realInputKey(tabId, payload); throw new Error('未知真实输入动作') }
async function ensureDebuggerAttached(tabId) { if (attachedDebuggerTabs.has(tabId)) return true; try { await new Promise((resolve, reject) => chrome.debugger.attach({ tabId }, '1.3', () => { const error = chrome.runtime.lastError; if (error) reject(new Error(error.message || '调试器附加失败')); else resolve() })); attachedDebuggerTabs.add(tabId); return true } catch (error) { if (/already attached/i.test(error.message || '')) { attachedDebuggerTabs.add(tabId); return true }; return false } }
function cdpCommand(tabId, method, params) { return new Promise((resolve, reject) => chrome.debugger.sendCommand({ tabId }, method, params || {}, (result) => { const error = chrome.runtime.lastError; if (error) reject(new Error(error.message || 'CDP命令执行失败')); else resolve(result) })) }
async function realInputClick(tabId, payload) { const x = Number(payload.x); const y = Number(payload.y); if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('点击坐标不合法'); await moveMouseAlongCurve(tabId, x, y); await cdpCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await delay(randomBetween(45, 130)); await cdpCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); return { ok: true } }
async function realInputHover(tabId, payload) { const x = Number(payload.x); const y = Number(payload.y); if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('悬停坐标不合法'); await moveMouseAlongCurve(tabId, x, y); return { ok: true } }
async function realInputWheel(tabId, payload) { const x = Number(payload.x); const y = Number(payload.y); const deltaY = Number(payload.deltaY); if (![x, y, deltaY].every(Number.isFinite)) throw new Error('滚动参数不合法'); await moveMouseAlongCurve(tabId, x, y); await cdpCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: Math.round(deltaY) }); return { ok: true } }
async function realInputKey(tabId, payload) { if (cleanText(payload.key) !== 'Escape') throw new Error('不支持的按键'); const base = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }; await cdpCommand(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'rawKeyDown' }); await delay(40); await cdpCommand(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' }); return { ok: true } }
async function moveMouseAlongCurve(tabId, targetX, targetY) { const start = mousePositions.get(tabId) || { x: Math.max(1, targetX - randomBetween(120, 320)), y: Math.max(1, targetY - randomBetween(80, 240)) }; const controlX = (start.x + targetX) / 2 + randomBetween(-90, 90); const controlY = (start.y + targetY) / 2 + randomBetween(-60, 60); const steps = randomBetween(10, 18); for (let index = 1; index <= steps; index += 1) { const t = index / steps; const inverse = 1 - t; const x = inverse * inverse * start.x + 2 * inverse * t * controlX + t * t * targetX; const y = inverse * inverse * start.y + 2 * inverse * t * controlY + t * t * targetY; await cdpCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(x), y: Math.round(y) }); await delay(randomBetween(4, 14)) }; mousePositions.set(tabId, { x: targetX, y: targetY }) }

/**
 * 清理误点广告（及其它异常跳转）新开的标签页：专机浏览器只应存在抖音页面与浏览器/扩展内部页，
 * 其余http(s)页面一律视为广告外链残留（快懂百科等落地页）关闭。搜索页任务标签、同行分析页、
 * 私信插件任务页均在抖音域名内不受影响；内容脚本无tabs权限，由页面脚本逐作品处理结束后调用。
 */
async function closeAdTabs() {
  const tabs = await chrome.tabs.query({}).catch(() => [])
  // 后台管理页与插件下载页等白名单排除：专机上用户可能开着后台页面，不能当广告误关
  let backendBase = ''
  try { backendBase = normalizeBackendBase(taskState?.backendBaseUrl || await getStoredBackendUrl()) } catch (error) { backendBase = '' }
  const allowedPrefixes = [backendBase].filter(Boolean)
  const adTabs = tabs.filter((tab) => {
    const url = String(tab.url || '')
    if (!/^https?:\/\//i.test(url)) return false
    if (/^https?:\/\/([\w-]+\.)*douyin\.com\//i.test(url)) return false
    return !allowedPrefixes.some((prefix) => url.startsWith(prefix))
  })
  for (const tab of adTabs) await chrome.tabs.remove(tab.id).catch(() => {})
  return { closed: adTabs.length }
}

async function loadTaskState() {
  const result = await chrome.storage.local.get([TASK_STATE_STORAGE_KEY, STATE_VERSION_KEY]); taskState = result[TASK_STATE_STORAGE_KEY] || createIdleState(); normalizeAnalysisState(taskState)
  // 插件版本升级时清空历史待分析列表：存量用户可能已在后台完成同行分析（含批量标记场景），避免旧数据残留展示，列表由新一轮分析重新填充
  const manifestVersion = chrome.runtime.getManifest().version
  if (result[STATE_VERSION_KEY] !== manifestVersion) { taskState.pendingUsers = []; taskState.pendingUserCount = 0; await chrome.storage.local.set({ [STATE_VERSION_KEY]: manifestVersion }) }
  if (taskState.autoResumePending) { if (isAllowedCollectionTime(new Date(), taskState.workStartHour, taskState.workEndHour)) setTimeout(() => { taskQueue = taskQueue.then(() => resumeDailyTask()).catch(() => {}) }, 0); else await scheduleDailyResume() } if (taskState.phase === 'running' || taskState.phase === 'stopping' || taskState.analysisRoundIds.length > 0) scheduleStatusPoll(); return taskState }
async function getTaskState() { if (!taskState) await loadTaskState(); normalizeAnalysisState(taskState); return taskState || createIdleState() }
async function persistTaskState() { await chrome.storage.local.set({ [TASK_STATE_STORAGE_KEY]: taskState || createIdleState() }) }
async function broadcastTaskState() { await chrome.runtime.sendMessage({ type: 'DOUYIN_JIELIU_STATUS', payload: taskState || createIdleState() }).catch(() => {}) }
function createIdleState() { return { phase: 'idle', message: '等待开始采集', commentCount: 0, receivedCommentCount: 0, duplicateCommentCount: 0, analyzedCommentCount: 0, intentUserCount: 0, discoveredWorkCount: 0, processedWorkCount: 0, errorCount: 0, uploadErrorCount: 0, currentWorkTitle: '', analysisPhase: 'idle', analysisRoundIds: [], analysisErrorRoundIds: [], analysisRoundStats: {}, pendingUsers: [], pendingUserCount: 0, autoResumePending: false } }
function normalizeAnalysisState(state) {
  if (!state || typeof state !== 'object') return state
  if (!Array.isArray(state.analysisRoundIds)) state.analysisRoundIds = []
  if (!Array.isArray(state.analysisErrorRoundIds)) state.analysisErrorRoundIds = []
  if (!state.analysisRoundStats || typeof state.analysisRoundStats !== 'object' || Array.isArray(state.analysisRoundStats)) state.analysisRoundStats = {}
  if (!Array.isArray(state.pendingUsers)) state.pendingUsers = []
  if (state.autoResumePending !== true) state.autoResumePending = false
  state.pendingUserCount = state.pendingUsers.length
  return state
}
/** 合并多轮返回的同一用户，避免侧边栏重复展示；已完成同行分析的用户不再加回列表。 */
async function mergePendingUsers(state, users) {
  const doneKeys = await loadPeerDoneKeys()
  const merged = new Map()
  state.pendingUsers.forEach((item) => { const key = userDisplayKey(item); if (key && !doneKeys.has(key)) merged.set(key, item) })
  users.forEach((item) => {
    if (!item || typeof item !== 'object') return
    const key = userDisplayKey(item); if (!key || doneKeys.has(key)) return
    const previous = merged.get(key)
    if (!previous || userScore(item) >= userScore(previous) || String(item.latestCommentTime || '') > String(previous.latestCommentTime || '')) merged.set(key, item)
  })
  state.pendingUsers = Array.from(merged.values()).sort((left, right) => userScore(right) - userScore(left)).slice(0, 100)
  state.pendingUserCount = state.pendingUsers.length
}
/** 读取已完成同行分析的用户键集合，服务worker重启后从storage恢复。 */
async function loadPeerDoneKeys() {
  if (peerDoneUserKeys) return peerDoneUserKeys
  const stored = await chrome.storage.local.get(PEER_DONE_KEYS_KEY)
  peerDoneUserKeys = new Set(Array.isArray(stored[PEER_DONE_KEYS_KEY]) ? stored[PEER_DONE_KEYS_KEY] : [])
  return peerDoneUserKeys
}
function userDisplayKey(user) { return cleanText(user?.userKey || user?.commenterProfileUrl || user?.commenterName) }
function userScore(user) { return Number(user?.maxIntentScore ?? user?.latestIntentScore ?? user?.latestIntentCommentScore ?? 0) || 0 }
function isCurrentRun(state, runId) { return !!state && !!runId && state.runId === runId }
function isTrustedContentRun(state, runId, sender) { return isCurrentRun(state, runId) && sender.tab && sender.tab.id === state.tabId && (state.phase === 'running' || state.phase === 'stopping') }
function normalizeRecord(record) { if (!record || typeof record !== 'object') return null; const normalized = { videoId: cleanText(record.videoId).slice(0, 100), videoTitle: cleanText(record.videoTitle).slice(0, 1000), videoAuthor: cleanText(record.videoAuthor).slice(0, 300), commenterName: cleanText(record.commenterName).slice(0, 300), commenterProfileUrl: normalizeProfileUrl(record.commenterProfileUrl), commentContent: cleanText(record.commentContent).slice(0, 5000), commentTimeText: cleanText(record.commentTimeText).slice(0, 100), commentTime: cleanText(record.commentTime).slice(0, 30), commentLikeCount: safeCount(record.commentLikeCount) }; return normalized.videoId && normalized.commenterName && normalized.commentContent && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(normalized.commentTime) ? normalized : null }
function normalizeProfileUrl(value) { try { const url = new URL(cleanText(value)); if (!/(^|\.)douyin\.com$/.test(url.hostname) || !/^\/user\//.test(url.pathname)) return ''; return 'https://www.douyin.com' + url.pathname } catch (error) { return '' } }
function normalizeBackendBase(value) { const text = cleanText(value || DEFAULT_BACKEND_BASE).replace(/\/+$/, ''); let url; try { url = new URL(text) } catch (error) { throw new Error('后台地址格式不正确') }; if (!['workbench.invalid','127.0.0.1','localhost'].includes(url.hostname)) throw new Error('仅允许连接雨棚工作台或本机测试服务'); if (url.hostname==='workbench.invalid' && url.protocol!=='https:') throw Error('线上工作台必须使用 HTTPS'); if (!/^https?:$/.test(url.protocol)) throw new Error('后台地址仅支持HTTP或HTTPS'); return text }
function normalizeSettings(payload) { let min = normalizeRange(payload.workBatchMin, WORK_BATCH_MIN_LIMIT, WORK_BATCH_MAX_LIMIT, 10); let max = normalizeRange(payload.workBatchMax, WORK_BATCH_MIN_LIMIT, WORK_BATCH_MAX_LIMIT, 30); if (min > max) [min, max] = [max, min]; let intervalMin = normalizeRange(payload.loopIntervalMinMinutes, 60, 120, 60) * 60; let intervalMax = normalizeRange(payload.loopIntervalMaxMinutes, 60, 120, 120) * 60; if (intervalMin > intervalMax) [intervalMin, intervalMax] = [intervalMax, intervalMin]; return { workBatchMin: min, workBatchMax: max, loopIntervalMinSeconds: intervalMin, loopIntervalMaxSeconds: intervalMax } }
function normalizeRange(value, lower, upper, fallback) { const number = Number(value); return Number.isFinite(number) ? Math.min(upper, Math.max(lower, Math.round(number))) : fallback }

/** 读取侧边栏最新保存的筛选配置（排序/发布时间/搜索范围），未配置或非法时回退当前任务快照，保证任务始终跟随用户最新设置。 */
async function getLatestFilterSettings() {
  const stored = await chrome.storage.local.get(UI_SETTINGS_STORAGE_KEY).catch(() => ({}))
  const ui = stored[UI_SETTINGS_STORAGE_KEY] || {}
  const state = await getTaskState()
  return {
    sortOrder: SORT_OPTIONS.includes(cleanText(ui.sortOrder)) ? cleanText(ui.sortOrder) : state.sortOrder,
    searchScope: SEARCH_SCOPE_OPTIONS.includes(cleanText(ui.searchScope)) ? cleanText(ui.searchScope) : state.searchScope,
    publishTime: PUBLISH_TIME_OPTIONS.includes(cleanText(ui.publishTime)) ? cleanText(ui.publishTime) : state.publishTime
  }
}
function normalizeProbability(value, fallback) { const number = Number(value); return Number.isFinite(number) ? Math.min(100, Math.max(0, Math.round(number))) : fallback }
function normalizeCommentAgeDays(value) { const number = Number(value); return COMMENT_AGE_OPTIONS.includes(number) ? number : 1 }
async function getStoredBackendUrl() { const result = await chrome.storage.local.get(BACKEND_URL_STORAGE_KEY); return result[BACKEND_URL_STORAGE_KEY] || DEFAULT_BACKEND_BASE }
async function getDeviceId() { const key = 'douyinJieliuDeviceId'; const result = await chrome.storage.local.get(key); if (result[key]) return result[key]; const value = 'device-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); await chrome.storage.local.set({ [key]: value }); return value }
function safeCount(value) { const number = Number(value); return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0 }
function randomBetween(min, max) { return Math.floor(min + Math.random() * (max - min + 1)) }
function delay(milliseconds) { return new Promise((resolve) => setTimeout(resolve, milliseconds)) }
function cleanText(value) { return String(value || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim() }
function isDouyinSearchUrl(url) { try { const parsed = new URL(url); return /(^|\.)douyin\.com$/.test(parsed.hostname) && /^\/(jingxuan\/)?search\//.test(parsed.pathname) } catch (error) { return false } }
function isAllowedCollectionTime(date = new Date(), startHour = DEFAULT_WORK_START_HOUR, endHour = DEFAULT_WORK_END_HOUR) { const hour = date.getHours(); return hour >= startHour && hour < endHour }
/** 规范每日采集起止时间，结束时间必须大于开始时间。 */
function normalizeWorkHours(startValue, endValue) {
  const start = normalizeRange(startValue, 0, 23, DEFAULT_WORK_START_HOUR)
  const end = normalizeRange(endValue, 1, 24, DEFAULT_WORK_END_HOUR)
  if (end <= start) throw new Error('每日结束时间必须大于开始时间')
  return { start, end }
}
/** 规范搜索关键词列表：清理空白、去重并限制数量，为空时回退默认关键词。 */
function normalizeSearchKeywords(value) {
  const source = Array.isArray(value) ? value : []
  const keywords = Array.from(new Set(source.map((item) => cleanText(item)).filter(Boolean))).slice(0, 60)
  return keywords.length ? keywords : DEFAULT_SEARCH_KEYWORDS.slice()
}
/** 将小时数值转换为 HH:00 可读文案，24点输出 24:00。 */
function formatHour(hour) { return hour >= 24 ? '24:00' : String(hour).padStart(2, '0') + ':00' }

/** 计算下一次每日恢复时间（按配置开始时间），并持久化闹钟标记。 */
async function scheduleDailyResume() {
  const state = await getTaskState()
  if (!state.autoLoop || !state.autoResumePending) return
  const startHour = normalizeRange(state.workStartHour, 0, 23, DEFAULT_WORK_START_HOUR)
  const next = new Date()
  if (next.getHours() < startHour) next.setHours(startHour, 0, 0, 0)
  else { next.setDate(next.getDate() + 1); next.setHours(startHour, 0, 0, 0) }
  state.autoResumeAt = next.getTime()
  await chrome.alarms.create(DAILY_RESUME_ALARM, { when: state.autoResumeAt })
  await persistTaskState()
  await broadcastTaskState()
}

/** 在允许时间窗口开始时恢复午夜自动结束的任务，配置以侧边栏最新保存值为准，统计保持不变。 */
async function resumeDailyTask() {
  const state = await getTaskState()
  // 任务快照停留在上次启动时刻：用户之后在侧边栏改的排序/发布时间/搜索范围/关键词等若不覆盖，自动恢复会永远沿用旧值（如一直“不限”）。
  const ui = (await chrome.storage.local.get(UI_SETTINGS_STORAGE_KEY).catch(() => ({})))[UI_SETTINGS_STORAGE_KEY] || {}
  if (SORT_OPTIONS.includes(cleanText(ui.sortOrder))) state.sortOrder = cleanText(ui.sortOrder)
  if (SEARCH_SCOPE_OPTIONS.includes(cleanText(ui.searchScope))) state.searchScope = cleanText(ui.searchScope)
  if (PUBLISH_TIME_OPTIONS.includes(cleanText(ui.publishTime))) state.publishTime = cleanText(ui.publishTime)
  if (Array.isArray(ui.searchKeywords) && ui.searchKeywords.length) state.searchKeywords = normalizeSearchKeywords(ui.searchKeywords.join(','))
  state.commentAgeDays = normalizeCommentAgeDays(ui.commentAgeDays)
  state.intentThreshold = normalizeRange(ui.intentThreshold, 0, 100, state.intentThreshold)
  const uiHours = normalizeWorkHours(ui.workStartHour, ui.workEndHour)
  state.workStartHour = uiHours.start; state.workEndHour = uiHours.end
  const ranges = normalizeSettings(ui)
  state.workBatchMin = ranges.workBatchMin; state.workBatchMax = ranges.workBatchMax
  state.loopIntervalMinSeconds = ranges.loopIntervalMinSeconds; state.loopIntervalMaxSeconds = ranges.loopIntervalMaxSeconds
  state.stayProbLow = normalizeProbability(ui.stayProbLow, state.stayProbLow)
  state.stayProbMid = normalizeProbability(ui.stayProbMid, state.stayProbMid)
  const startHour = normalizeRange(state.workStartHour, 0, 23, DEFAULT_WORK_START_HOUR)
  const endHour = normalizeRange(state.workEndHour, 1, 24, DEFAULT_WORK_END_HOUR)
  if (!state.autoResumePending || !state.autoLoop || !isAllowedCollectionTime(new Date(), startHour, endHour)) { if (state.autoResumePending) await scheduleDailyResume(); return state }
  let tab
  try { tab = await chrome.tabs.get(state.tabId) } catch (error) { state.message = '自动恢复失败：抖音标签页已关闭，将在下个采集日重试'; await persistTaskState(); await broadcastTaskState(); await scheduleDailyResume(); return state }
  if (!isDouyinSearchUrl(tab.url || '')) { state.message = '自动恢复失败：当前标签页不是抖音搜索页，将在下个采集日重试'; await persistTaskState(); await broadcastTaskState(); await scheduleDailyResume(); return state }
  const runId = 'douyin-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10)
  state.runId = runId; state.roundNo = 1; state.roundId = runId + '-1'; state.phase = 'running'; state.message = '已到' + formatHour(startHour) + '，自动恢复采集'; state.currentWorkTitle = ''; state.autoResumePending = false; state.autoResumeAt = 0
  state.workBatchSize = randomBetween(state.workBatchMin, state.workBatchMax); state.loopIntervalSeconds = randomBetween(state.loopIntervalMinSeconds, state.loopIntervalMaxSeconds)
  await persistTaskState(); await broadcastTaskState()
  try {
    await postBackend('/cwApi/douyin/jieliu/round/start', { roundId: state.roundId, deviceId: state.deviceId, searchKeyword: (state.searchKeywords || []).join(','), commentAgeDays: state.commentAgeDays, intentThreshold: state.intentThreshold })
    bumpMonitorStats({ rounds: 1 }).catch(() => {})
    await sendStartMessage(state.tabId, { runId: state.runId, commentAgeDays: state.commentAgeDays, autoLoop: true, workBatchMin: state.workBatchMin, workBatchMax: state.workBatchMax, loopIntervalMinSeconds: state.loopIntervalMinSeconds, loopIntervalMaxSeconds: state.loopIntervalMaxSeconds, stayProbLow: state.stayProbLow, stayProbMid: state.stayProbMid, searchKeywords: state.searchKeywords || [], sortOrder: state.sortOrder || '最新发布', searchScope: state.searchScope || '不限', publishTime: state.publishTime || '不限', workStartHour: startHour, workEndHour: endHour })
    await persistTaskState(); await broadcastTaskState(); scheduleStatusPoll()
  } catch (error) { state.phase = 'error'; state.autoResumePending = true; state.message = '自动恢复失败：' + (error.message || '无法启动抖音页面') + '，将下个采集日重试'; await persistTaskState(); await broadcastTaskState(); reportPluginError(state.message, { stage: 'daily-resume', runId: state.runId }); await scheduleDailyResume() }
  return state
}

/** ================= 同行分析：主页遍历判定获赞与私密状态 ================= */

/** 确保同行分析闹钟存在，分析完成即时触发外由周期闹钟兜底。 */
async function ensurePeerCheckAlarm() { if (!await chrome.alarms.get(PEER_CHECK_ALARM)) await chrome.alarms.create(PEER_CHECK_ALARM, { periodInMinutes: PEER_CHECK_PERIOD_MINUTES }) }

/** 单次按需核验；统一插件调度在每人之间释放页面锁，不在此处循环或固定停留。 */
async function runPeerCheckOne({ account = '' } = {}, guard = () => {}) {
  const result = { processed: 0, normal: 0, peer: 0, skipped: 0, pending: 0, reason: '' }
  if (peerCheckRunning) return { ...result, busy: true, reason: '主页核验正在执行' }
  peerCheckRunning = true
  try {
    guard()
    const state = await getTaskState()
    guard()
    const deviceId = state.deviceId || await getDeviceId()
    guard()
    const response = await postBackend('/cwApi/douyin/jieliu/peer/users', { deviceId, account, limit: 1 })
    guard()
    const data = response?.data || {}, users = Array.isArray(data.users) ? data.users : []
    if (Number.isInteger(data.pending) && data.pending >= 0) result.pending = data.pending
    if (!users.length) return { ...result, reason: typeof data.reason === 'string' ? data.reason.slice(0, 200) : '没有待核验主页', ...(typeof data.retryAt === 'string' ? { retryAt: data.retryAt } : {}) }
    const user = { ...users[0], account }, likeThreshold = await getPeerLikeThreshold()
    guard()
    const verdict = await checkOnePeerUser(user, likeThreshold, guard, true)
    result.processed = 1
    result[verdict.result === 'normal' ? 'normal' : verdict.result === 'peer' ? 'peer' : 'skipped'] = 1
    result.status = verdict.qualificationStatus || (verdict.result === 'normal' || verdict.result === 'peer' ? verdict.result : 'error')
    result.lastReason = verdict.qualificationReason || ({ private: '主页为私密状态，暂不能完成核验', 'homepage-timeout': '主页加载超时，等待冷却后重试', 'identity-mismatch': '主页身份不一致，暂不能完成核验', 'profile-missing': '未识别到本人主页资料', captcha: '主页出现验证码，请处理后重新启动', error: '主页读取异常，等待重试' }[verdict.reason]) || '主页尚未完成核验'
    result.reason = cleanText(verdict.reason || verdict.schedulerReason || data.reason).slice(0, 200)
    if (Number.isInteger(verdict.pending) && verdict.pending >= 0) result.pending = verdict.pending
    if (typeof verdict.retryAt === 'string') result.retryAt = verdict.retryAt
    if (verdict.reason === 'captcha') { result.captcha = true; result.blocked = true }
    await bumpPeerCheckStats(verdict)
    return result
  } finally {
    // Keep the ownership until tab cleanup; a stopped generation may refuse a
    // close, in which case the owned tab ID remains available for later cleanup.
    await closePeerCheckTab().catch(() => {})
    peerCheckRunning = false
  }
}

/** 同行分析主流程：拉取待分析用户，逐个在独立标签页打开主页判定并回传结论；与采集任务互不干扰。 */
async function runPeerCheckTask(guard = () => {}) {
  if (peerCheckRunning) return
  peerCheckRunning = true
  try {
    guard()
    const state = await getTaskState()
    const response = await postBackend('/cwApi/douyin/jieliu/peer/users', { deviceId: state.deviceId || await getDeviceId() })
    const users = Array.isArray(response?.data?.users) ? response.data.users : []
    guard()
    if (!users.length) { await closePeerCheckTab(); return }
    const likeThreshold = await getPeerLikeThreshold()
    for (const user of users) {
      guard()
      if (!user || typeof user !== 'object') continue
      const verdict = await checkOnePeerUser(user, likeThreshold, guard)
      await bumpPeerCheckStats(verdict)
      // 用户间随机停留，降低连续快速访问主页的风控特征。
      await delay(randomBetween(2000, 5000))
    }
    await closePeerCheckTab()
  } catch (error) {
    reportPluginError('同行分析任务失败：' + (error.message || '未知错误'), { stage: 'peer-check' }).catch(() => {})
  } finally {
    peerCheckRunning = false
  }
}

/** 单个用户的同行判定：无主页地址直接跳过，否则导航判定标签页打开主页读取获赞、私密与归属信息。 */
async function checkOnePeerUser(user, likeThreshold, guard = () => {}, strictReport = false) {
  const userKey = cleanText(user.userKey)
  if (!userKey) return { result: 'skip', reason: 'no-userKey' }
  const profileUrl = normalizePeerProfileUrl(user.commenterProfileUrl)
  if (!profileUrl) return { result: 'skip', reason: 'no-profile' }
  try {
    guard()
    const tabId = await ensurePeerCheckTab(profileUrl, guard)
    guard()
    const verdict = await sendPeerCheckMessage(tabId, { profileUrl, commenterName: user.commenterName }, guard)
    guard()
    const qualification = await reportPeerResult(userKey, verdict, user, profileUrl)
    return { ...verdict, ...qualification?.scheduler, qualificationStatus: qualification?.status, qualificationReason: verdict.result === 'profile' ? qualification?.reason : '', result: qualification?.status === 'peer' ? 'peer' : qualification?.status === 'normal' ? 'normal' : 'skip' }
  } catch (error) {
    // 主页打不开或判定失败：回传跳过结论避免该用户永远挂起，人工状态交由后台判断。
    guard()
    const reported = reportPeerResult(userKey, { result: 'skip', reason: 'error' }, user, profileUrl)
    const qualification = strictReport ? await reported : await reported.catch(() => {})
    return { result: qualification?.status === 'peer' ? 'peer' : qualification?.status === 'normal' ? 'normal' : 'skip', qualificationStatus: qualification?.status, reason: 'error', ...qualification?.scheduler }
  }
}

/** 复用或新建后台同行判定标签页，等待页面加载完成后返回标签页ID。 */
async function ensurePeerCheckTab(profileUrl, guard = () => {}) {
  guard()
  if (Number.isInteger(peerCheckTabId)) {
    const existing = await chrome.tabs.get(peerCheckTabId).catch(() => null)
    guard()
    if (!existing) peerCheckTabId = null
  }
  if (!Number.isInteger(peerCheckTabId)) {
    const tab = await chrome.tabs.create({ url: profileUrl, active: false })
    peerCheckTabId = tab.id
    guard()
    // 防止Chrome内存优化丢弃后台标签页导致内容脚本失联。
    await chrome.tabs.update(peerCheckTabId, { autoDiscardable: false }).catch(() => {})
  } else {
    guard()
    await chrome.tabs.update(peerCheckTabId, { url: profileUrl })
  }
  await waitForTabComplete(peerCheckTabId, 30000, guard)
  guard()
  return peerCheckTabId
}

/** 等待标签页加载完成，超时或标签页被关时抛错由上层回传跳过结论。 */
async function waitForTabComplete(tabId, timeout, guard = () => {}) {
  const endAt = Date.now() + timeout
  while (Date.now() < endAt) {
    guard()
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    guard()
    if (!tab) throw new Error('同行判定标签页已关闭')
    if (tab.status === 'complete') return
    await delay(400)
  }
  throw new Error('用户主页加载超时')
}

/** 向判定标签页发送主页判定指令，脚本未注入时补注入后重试。 */
async function sendPeerCheckMessage(tabId, payload, guard = () => {}) {
  guard()
  let response
  try { response = await chrome.tabs.sendMessage(tabId, { type: 'PEER_CHECK_RUN', payload }) } catch (error) {
    guard()
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content.js'] }); await delay(300)
    let lastError = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      guard()
      try { response = await chrome.tabs.sendMessage(tabId, { type: 'PEER_CHECK_RUN', payload }); lastError = null; break } catch (retryError) { lastError = retryError; await delay(400) }
    }
    if (lastError) throw lastError
  }
  if (response?.error) throw new Error(response.error)
  if (!response || !['profile', 'skip'].includes(response.result)) throw new Error('主页判定结果无效')
  return response
}

/** 回传单用户同行判定结论到后台，后台按“待插件分析同行”状态幂等更新；回传成功后记录完成键并从插件列表剔除该用户。 */
async function reportPeerResult(userKey, verdict, user, profileUrl) {
  const result = await postBackend('/cwApi/douyin/jieliu/peer/report', {
    deviceId: await getDeviceId(), userKey, result: verdict.result,
    checkId: user.checkId, account: user.account || undefined, profileUrl, profile: verdict.profile, reason: verdict.reason
  })
  const status = result?.data?.qualification?.status
  if (!['normal', 'peer', 'pending', 'needs_review', 'error'].includes(status)) throw new Error('后台未确认主页核验回执')
  if (status === 'peer' || status === 'normal') { await markPeerDone(userKey); await removePendingUser(userKey) }
  return { ...result?.data?.qualification, scheduler: { pending: result?.data?.pending, retryAt: result?.data?.retryAt, schedulerReason: result?.data?.reason } }
}

/** 记录已完成同行分析的用户键并持久化（保留最近500条防止无限膨胀），轮询合并时据此过滤防止旧后台重复加回。 */
async function markPeerDone(userKey) {
  const keys = await loadPeerDoneKeys()
  keys.add(userKey)
  const list = Array.from(keys).slice(-500)
  peerDoneUserKeys = new Set(list)
  await chrome.storage.local.set({ [PEER_DONE_KEYS_KEY]: list })
}

/** 同行分析完成后从侧边栏待分析列表剔除该用户并广播刷新；列表无此人时跳过避免无效写入。 */
async function removePendingUser(userKey) {
  const state = await getTaskState()
  const next = state.pendingUsers.filter((item) => userDisplayKey(item) !== userKey)
  if (next.length === state.pendingUsers.length) return
  state.pendingUsers = next
  state.pendingUserCount = next.length
  await persistTaskState()
  await broadcastTaskState()
}

/** 同行判定标签页用完即关，避免残留标签页干扰采集任务判断。 */
async function closePeerCheckTab() {
  if (!Number.isInteger(peerCheckTabId)) return
  const tabId = peerCheckTabId
  await chrome.tabs.remove(tabId)
  if (peerCheckTabId === tabId) peerCheckTabId = null
}

/** 校验同行判定主页地址，仅允许抖音用户主页路径，防异常地址注入。 */
function normalizePeerProfileUrl(value) {
  try {
    const url = new URL(cleanText(value))
    if (!/(^|\.)douyin\.com$/.test(url.hostname) || !/^\/user\/[^/]+$/.test(url.pathname)) return ''
    return 'https://www.douyin.com' + url.pathname
  } catch (error) { return '' }
}

/** 读取同行判定获赞阈值，侧边栏可配置，默认100。 */
async function getPeerLikeThreshold() {
  const result = await chrome.storage.local.get('douyinJieliuUiSettings')
  const value = Number(result?.douyinJieliuUiSettings?.peerLikeThreshold)
  return Number.isFinite(value) && value >= 1 ? Math.min(10000000, Math.round(value)) : DEFAULT_PEER_LIKE_THRESHOLD
}

/** 累计同行分析统计（含结论分布）并广播给侧边栏展示。 */
async function bumpPeerCheckStats(verdict) {
  const stats = await loadPeerCheckStats()
  stats.total += 1
  if (verdict?.result === 'peer') stats.peer += 1
  if (verdict?.result === 'normal') stats.normal += 1
  if (verdict?.result === 'skip') stats.skip += 1
  stats.lastTime = Date.now()
  await chrome.storage.local.set({ [PEER_STATS_KEY]: stats })
  await broadcastPeerCheckStats()
}

/** 读取累计同行分析统计。 */
async function loadPeerCheckStats() {
  const result = await chrome.storage.local.get(PEER_STATS_KEY)
  const stats = result[PEER_STATS_KEY]
  return { total: safeCount(stats?.total), peer: safeCount(stats?.peer), normal: safeCount(stats?.normal), skip: safeCount(stats?.skip), lastTime: Number(stats?.lastTime) || 0 }
}

/** 广播同行分析统计给侧边栏。 */
async function broadcastPeerCheckStats() { await chrome.runtime.sendMessage({ type: 'DOUYIN_JIELIU_PEER_STATS', payload: await loadPeerCheckStats() }).catch(() => {}) }

/** ================= 插件监控：心跳、错误上报与版本检查 ================= */

/** 确保心跳闹钟存在，浏览器启动或插件装载后即开始周期上报。 */
async function ensureHeartbeatAlarm() { if (!await chrome.alarms.get(HEARTBEAT_ALARM)) await chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: HEARTBEAT_PERIOD_MINUTES }) }

/** 发送心跳快照并缓存后台返回的最新版本信息，周期减一分钟内防抖避免service worker频繁唤醒重复上报。 */
async function sendHeartbeat() {
  const guard = await chrome.storage.local.get('douyinJieliuLastHeartbeatAt')
  if (Date.now() - Number(guard['douyinJieliuLastHeartbeatAt'] || 0) < (HEARTBEAT_PERIOD_MINUTES - 1) * 60 * 1000) return
  const state = await getTaskState()
  const stats = await loadMonitorStats()
  const body = {
    instanceId: await getInstanceId(), deviceMark: await getDeviceMark(), pluginType: 'jieliu', browserType: detectBrowserType(),
    pluginVersion: chrome.runtime.getManifest().version, accountNickname: '', instanceState: computeInstanceState(state),
    todayRounds: stats.rounds, todayComments: stats.comments, todaySixin: 0, lastTaskTime: stats.lastTaskTime || null,
    workStartHour: normalizeRange(state.workStartHour, 0, 23, DEFAULT_WORK_START_HOUR), workEndHour: normalizeRange(state.workEndHour, 1, 24, DEFAULT_WORK_END_HOUR)
  }
  await chrome.storage.local.set({ douyinJieliuLastHeartbeatAt: Date.now() })
  const response = await postBackend('/cwApi/plugin/heartbeat', body)
  const data = response.data || {}
  if (cleanText(data.latestVersion)) {
    await chrome.storage.local.set({ [VERSION_INFO_KEY]: { latestVersion: cleanText(data.latestVersion), crxUrl: cleanText(data.crxUrl), forceUpgrade: Number(data.forceUpgrade) || 0, checkedAt: Date.now() } })
    await broadcastVersionInfo()
  }
}

/** 广播最新版本信息给侧边栏展示升级提示。 */
async function broadcastVersionInfo() { const result = await chrome.storage.local.get(VERSION_INFO_KEY); await chrome.runtime.sendMessage({ type: 'DOUYIN_JIELIU_VERSION_INFO', payload: result[VERSION_INFO_KEY] || null }).catch(() => {}) }

/** 上报ERROR级错误日志到后台，同一摘要5分钟内去重避免刷屏，后台不可达时静默。 */
async function reportPluginError(message, detail) {
  const summary = cleanText(message).slice(0, 500)
  if (!summary) return
  if (Date.now() - (pluginErrorReportTimes.get(summary) || 0) < 5 * 60 * 1000) return
  pluginErrorReportTimes.set(summary, Date.now())
  try { await postBackend('/cwApi/plugin/error', { instanceId: await getInstanceId(), deviceMark: await getDeviceMark(), pluginType: 'jieliu', browserType: detectBrowserType(), errorMessage: summary, errorDetail: JSON.stringify(detail || {}).slice(0, 4000) }) } catch (error) { /* 后台暂不可达，待下次错误再尝试 */ }
}

/** 将插件任务状态映射为后台监控实例状态：采集中/空闲/下班/停止/异常。 */
function computeInstanceState(state) {
  if (state.phase === 'running' || state.phase === 'stopping') return 'collecting'
  if (state.phase === 'error') return 'error'
  if (state.autoLoop) {
    const startHour = normalizeRange(state.workStartHour, 0, 23, DEFAULT_WORK_START_HOUR)
    const endHour = normalizeRange(state.workEndHour, 1, 24, DEFAULT_WORK_END_HOUR)
    return isAllowedCollectionTime(new Date(), startHour, endHour) ? 'idleFree' : 'offWork'
  }
  return 'stopped'
}

/** 读取当日监控统计，跨天自动清零。 */
async function loadMonitorStats() {
  const result = await chrome.storage.local.get(MONITOR_STATS_KEY)
  const stats = result[MONITOR_STATS_KEY]
  const today = formatLocalDate()
  if (!stats || stats.date !== today) return { date: today, rounds: 0, comments: 0, lastTaskTime: 0 }
  return { date: today, rounds: safeCount(stats.rounds), comments: safeCount(stats.comments), lastTaskTime: Number(stats.lastTaskTime) || 0 }
}

/** 累加当日监控统计并记录最近任务时间。 */
async function bumpMonitorStats(patch) {
  const stats = await loadMonitorStats()
  if (patch.rounds) stats.rounds += patch.rounds
  if (patch.comments) stats.comments += patch.comments
  if (patch.lastTaskTime) stats.lastTaskTime = patch.lastTaskTime
  await chrome.storage.local.set({ [MONITOR_STATS_KEY]: stats })
}

/** 获取设备标记，未配置时自动生成“电脑+三位数字”便于后台识别。 */
async function getDeviceMark() {
  const result = await chrome.storage.local.get(DEVICE_MARK_KEY)
  const value = cleanText(result[DEVICE_MARK_KEY]).slice(0, 100)
  if (value) return value
  const generated = '电脑' + randomBetween(100, 999)
  await chrome.storage.local.set({ [DEVICE_MARK_KEY]: generated })
  return generated
}

/** 获取插件实例标识，重装插件后生成新实例便于后台区分。 */
async function getInstanceId() {
  const result = await chrome.storage.local.get(INSTANCE_ID_KEY)
  if (result[INSTANCE_ID_KEY]) return result[INSTANCE_ID_KEY]
  const value = 'jieliu-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
  await chrome.storage.local.set({ [INSTANCE_ID_KEY]: value })
  return value
}

/** 依据UA识别浏览器类型，区分Chrome与Edge。 */
function detectBrowserType() { return /Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome' }

/** 读取侧边栏保存的上传令牌，任务未启动时心跳等调用也可鉴权。 */
async function getStoredUploadToken() { const result = await chrome.storage.local.get('douyinJieliuToken'); return cleanText(result['douyinJieliuToken']) }

/** 本地日期字符串，监控统计按本地自然日清零。 */
function formatLocalDate(date = new Date()) { return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0') }
