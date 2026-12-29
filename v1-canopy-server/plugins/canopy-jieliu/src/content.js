const DOUYIN_JIELIU_CONTENT_VERSION = '4.0.0'
const COMMENT_SCROLL_LIMIT = 10
const EMPTY_SEARCH_ROUND_LIMIT = 3
const ONE_DAY_MILLISECONDS = 24 * 60 * 60 * 1000
const COMMENT_AGE_OPTIONS = [1, 3, 7, 30, 90, 180, 365]
const WORK_BATCH_MIN_LIMIT = 10
const WORK_BATCH_MAX_LIMIT = 30
const LOOP_INTERVAL_MIN_LIMIT = 3600
const LOOP_INTERVAL_MAX_LIMIT = 7200
const DEFAULT_WORK_BATCH_MIN = 10
const DEFAULT_WORK_BATCH_MAX = 30
const DEFAULT_LOOP_INTERVAL_MIN = 3600
const DEFAULT_LOOP_INTERVAL_MAX = 7200
const DEFAULT_SEARCH_KEYWORDS = ["铝合金雨棚", "铝合金窗棚", "铝合金露台棚", "庭院雨棚", "阳台雨棚", "入户门雨棚", "别墅雨棚", "铝合金车棚", "L形直棚", "R形弯弧雨棚", "立柱款雨棚", "吊拉款雨棚", "横梁款雨棚", "加强款雨棚", "雨棚定制", "雨棚安装", "雨棚上门测量", "雨棚尺寸怎么量", "雨棚设计方案", "雨棚报价", "雨棚多少钱一平方", "雨棚面积怎么算", "雨棚转角怎么做", "雨棚立柱怎么选", "雨棚板材厚度", "雨棚排水水槽", "雨棚漏水维修", "雨棚更换板材", "雨棚安装费用", "雨棚质保范围"]
const DEFAULT_SORT_ORDER = '最新发布'
const SORT_OPTIONS = ['综合排序', '最新发布', '最多点赞', '随机']
/** “随机”排序实际落地的三种真实排序。 */
const SORT_REAL_OPTIONS = ['综合排序', '最新发布', '最多点赞']
const DEFAULT_SEARCH_SCOPE = '不限'
const SEARCH_SCOPE_OPTIONS = ['不限', '还未看过', '随机']
/** “随机”搜索范围只在“不限”与“还未看过”之间抽取。 */
const SEARCH_SCOPE_REAL_OPTIONS = ['不限', '还未看过']
const DEFAULT_PUBLISH_TIME = '不限'
const PUBLISH_TIME_OPTIONS = ['不限', '一天内', '一周内', '半年内', '随机']
/** “随机”发布时间在弹层真实提供的四个选项中抽取。 */
const PUBLISH_TIME_REAL_OPTIONS = ['不限', '一天内', '一周内', '半年内']
/** 筛选弹层各分组定位配置：anchor为本组独有选项文本（全页唯一），foreign为其他分组的独有选项文本（祖先链出现即判越界）。 */
const FILTER_GROUPS = {
  publishTime: { label: '发布时间', anchor: '一周内', options: ['不限', '一天内', '一周内', '半年内'], foreign: ['最多点赞', '还未看过', '最近看过', '关注的人', '1分钟以下', '5分钟以上'] },
  searchScope: { label: '搜索范围', anchor: '还未看过', options: ['不限', '还未看过'], foreign: ['最多点赞', '一天内', '一周内', '半年内', '1分钟以下', '5分钟以上'] }
}
const DEFAULT_WORK_START_HOUR = 8
const DEFAULT_WORK_END_HOUR = 24

let activeTask = null

/** 防止同一页面因脚本重复注入而注册多组消息监听。 */
if (window.__douyinJieliuInjected !== DOUYIN_JIELIU_CONTENT_VERSION) {
  // 内容脚本热更新或重复注入时先卸载旧监听器并停止旧任务，避免一次启动触发多套采集循环。
  if (typeof window.__douyinJieliuStop === 'function') window.__douyinJieliuStop()
  if (typeof window.__douyinJieliuMessageListener === 'function') chrome.runtime.onMessage.removeListener(window.__douyinJieliuMessageListener)
  const messageListener = (message, sender, sendResponse) => {
    if (message.type === 'START_DOUYIN_JIELIU') {
      startCollection(message.payload || {})
        .then(sendResponse)
        .catch((error) => sendResponse({ error: error.message || '启动采集失败' }))
      return true
    }
    if (message.type === 'STOP_DOUYIN_JIELIU') {
      sendResponse({ ok: true, matched: stopCollection(message.payload || {}) })
    }
    // 同行判定独立于采集任务：在同行判定标签页的用户主页上读取获赞、私密与归属信息。
    if (message.type === 'PEER_CHECK_RUN') {
      checkPeerHomepage(message.payload || {})
        .then(sendResponse)
        .catch((error) => sendResponse({ error: error.message || '主页判定失败' }))
      return true
    }
  }
  window.__douyinJieliuMessageListener = messageListener
  window.__douyinJieliuStop = () => {
    if (activeTask && !activeTask.stopped) stopCollection({ runId: activeTask.runId })
  }
  window.__douyinJieliuInjected = DOUYIN_JIELIU_CONTENT_VERSION
  chrome.runtime.onMessage.addListener(messageListener)
}

/** 校验搜索页并异步启动唯一采集任务。 */
async function startCollection(payload) {
  const runId = cleanText(payload.runId)
  if (!runId) throw new Error('任务标识为空')
  if (!isDouyinSearchUrl(location.href)) throw new Error('请先打开抖音搜索结果页')
  // 每日采集时间窗口由插件配置传入，启动前先做一次校验。
  const workHours = buildWorkHours(payload)
  if (!isAllowedCollectionTime(new Date(), workHours.workStartHour, workHours.workEndHour)) {
    throw new Error('采集任务仅允许在每天' + formatHour(workHours.workStartHour) + '至' + formatHour(workHours.workEndHour) + '运行')
  }
  // 旧任务未退出时先终止并唤醒其等待，确保新任务从零开始，不继承旧任务的循环等待。
  if (activeTask && !activeTask.stopped) {
    activeTask.stopReason = '已启动新任务，旧任务自动结束'
    activeTask.stopped = true
    if (typeof activeTask.waitResolver === 'function') activeTask.waitResolver()
  }

  const task = {
    runId,
    stopped: false,
    sourceUrl: location.href,
    commentAgeDays: normalizeCommentAgeDays(payload.commentAgeDays),
    searchKeywords: buildSearchKeywords(payload.searchKeywords),
    sortOrder: buildSortOrder(payload.sortOrder),
    searchScope: buildSearchScope(payload.searchScope),
    publishTime: buildPublishTime(payload.publishTime),
    ...workHours,
    autoLoop: payload.autoLoop === true,
    ...buildLoopSettings(payload),
    ...buildStayProb(payload),
    works: new Map(),
    queuedIds: new Set(),
    processedIds: new Set(),
    processedCount: 0,
    nextWorkIndex: 0,
    commentKeys: new Set(),
    commentCount: 0,
    errorCount: 0
  }
  activeTask = task
  // 顺手清理本地评论数库中90天前的旧记录，控制浏览器存储体积；失败静默不影响采集。
  pruneWorkCommentStats().catch(() => {})

  runCollection(task).catch((error) => {
    if (task.stopped) {
      sendRuntimeMessage('DOUYIN_JIELIU_STOPPED', {
        runId: task.runId,
        message: task.stopReason || '已手动停止，等待时间已归零'
      }).catch(() => {})
      return
    }
    if (!isTaskActive(task)) return
    sendRuntimeMessage('DOUYIN_JIELIU_ERROR', {
      runId: task.runId,
      message: error.message || '采集过程异常'
    })
    task.stopped = true
  })
  return { ok: true, runId }
}

/** 标记当前任务停止，并立即唤醒循环等待，避免手动停止后继续等待。 */
function stopCollection(payload) {
  if (!activeTask || activeTask.runId !== payload.runId) return false
  activeTask.stopReason = '用户手动停止，已取消循环等待'
  activeTask.stopped = true
  if (typeof activeTask.waitResolver === 'function') activeTask.waitResolver()
  sendRuntimeMessage('DOUYIN_JIELIU_PROGRESS', {
    runId: activeTask.runId,
    progress: {
      discoveredWorkCount: activeTask.works.size,
      processedWorkCount: activeTask.processedCount,
      currentWorkTitle: '',
      errorCount: activeTask.errorCount,
      message: '已手动停止，等待时间已归零',
      commentAgeDays: activeTask.commentAgeDays,
      autoLoop: activeTask.autoLoop,
      workBatchMin: activeTask.workBatchMin,
      workBatchMax: activeTask.workBatchMax,
      loopIntervalMinSeconds: activeTask.loopIntervalMinSeconds,
      loopIntervalMaxSeconds: activeTask.loopIntervalMaxSeconds,
      workBatchSize: activeTask.workBatchSize,
      loopIntervalSeconds: activeTask.loopIntervalSeconds
    }
  }).catch(() => {})
  return true
}

/** 第二轮起重新执行搜索并切换为插件配置的筛选排序与搜索范围，确保优先检查新作品和新评论。 */
async function prepareSearchCycle(task, cycleNumber, keyword = '') {
  if (!isTaskActive(task)) return
  // 每轮搜索前拉取侧边栏最新筛选配置：任务快照停留在启动时刻，用户之后改的排序/发布时间/搜索范围（含“随机”）必须在本轮生效。
  const filters = await sendRuntimeMessage('GET_DOUYIN_JIELIU_FILTERS').catch(() => null)
  if (filters && typeof filters === 'object') {
    if (SORT_OPTIONS.includes(cleanText(filters.sortOrder))) task.sortOrder = cleanText(filters.sortOrder)
    if (SEARCH_SCOPE_OPTIONS.includes(cleanText(filters.searchScope))) task.searchScope = cleanText(filters.searchScope)
    if (PUBLISH_TIME_OPTIONS.includes(cleanText(filters.publishTime))) task.publishTime = cleanText(filters.publishTime)
  }
  // 每轮搜索前解析实际排序/发布时间/搜索范围：配置为“随机”时本轮重新抽取，非随机保持配置值。
  task.activeSortOrder = task.sortOrder === '随机' ? SORT_REAL_OPTIONS[Math.floor(Math.random() * SORT_REAL_OPTIONS.length)] : task.sortOrder
  task.activeSearchScope = task.searchScope === '随机' ? SEARCH_SCOPE_REAL_OPTIONS[Math.floor(Math.random() * SEARCH_SCOPE_REAL_OPTIONS.length)] : task.searchScope
  task.activePublishTime = task.publishTime === '随机' ? PUBLISH_TIME_REAL_OPTIONS[Math.floor(Math.random() * PUBLISH_TIME_REAL_OPTIONS.length)] : task.publishTime
  await reportProgress(task, keyword ? '第 ' + cycleNumber + ' 轮：正在搜索“' + keyword + '”' : '第 ' + cycleNumber + ' 轮：正在重新搜索')
  window.scrollTo({ top: 0, behavior: 'auto' })
  await sleep(350)

  if (keyword) await fillSearchKeyword(keyword)

  const searchButton = await waitForTextControl('搜索', ['button', '[role="button"]', 'div', 'span'], 5000)
  if (!searchButton) throw new Error('未找到搜索按钮，无法开始下一轮')
  await simulateClick(searchButton)
  await sleep(1000)
  if (!isTaskActive(task)) return

  await reportProgress(task, '第 ' + cycleNumber + ' 轮：正在选择' + task.activeSortOrder + '（发布' + task.activePublishTime + '·' + task.activeSearchScope + '）')
  const filterButton = await waitForFilterControl(10000)
  if (!filterButton) {
    task.filterMissCount = Number(task.filterMissCount || 0) + 1
    await reportProgress(task, '筛选入口缺失：本轮按页面默认条件采集，配置的排序、发布时间及范围未应用（累计' + task.filterMissCount + '次）')
  } else {
    await simulateHover(filterButton)
    const sortButton = await waitForSortControl(task.activeSortOrder, 8000)
    if (!sortButton) { await simulateClick(filterButton); await simulateHover(filterButton) }
    const resolvedSortButton = sortButton || await waitForSortControl(task.activeSortOrder, 5000)
    if (resolvedSortButton) { await simulateClick(resolvedSortButton); await sleep(500) }
    else {
      task.filterMissCount = Number(task.filterMissCount || 0) + 1
      await reportProgress(task, '未找到排序选项“' + task.activeSortOrder + '”：沿用页面当前排序（累计' + task.filterMissCount + '次）')
    }
    await selectFilterGroupOption(task, filterButton, FILTER_GROUPS.publishTime, task.activePublishTime)
    await selectFilterGroupOption(task, filterButton, FILTER_GROUPS.searchScope, task.activeSearchScope)
    if (findSortControl(task.activeSortOrder)) { const currentFilterButton = findFilterControl(); if (currentFilterButton) await simulateClick(currentFilterButton) }
  }
  await sleep(900)
  if (!isTaskActive(task)) return

  task.sourceUrl = location.href
  task.works = new Map()
  task.queuedIds.clear()
  task.nextWorkIndex = 0
  window.scrollTo({ top: 0, behavior: 'auto' })
  await sleep(350)
}

/** 填充抖音顶部搜索框，使用原生输入事件触发页面状态更新。 */
async function fillSearchKeyword(keyword) {
  const input = queryAll(document, ['input', 'textarea', '[contenteditable="true"]'])
    .filter((element) => isVisible(element) && isInViewport(element))
    .find((element) => {
      const text = cleanText(element.getAttribute('placeholder') || element.getAttribute('aria-label') || '')
      return !text || /搜索|感兴趣/.test(text)
    })
  if (!input) throw new Error('未找到搜索输入框，无法搜索“' + keyword + '”')
  input.focus()
  if (input.isContentEditable) {
    input.textContent = keyword
  } else {
    const setter = Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')?.set
    if (setter) setter.call(input, keyword)
    else input.value = keyword
  }
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: keyword }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await sleep(250)
}

/** 等待页面出现文本完全匹配的可见控件，避免点击相似文案。 */
async function waitForTextControl(text, selectors, timeout) {
  let control = null
  await waitForCondition(() => {
    control = findExactTextControl(document, text, selectors)
    return !!control
  }, timeout)
  return control
}

/** 等待搜索工具栏中的筛选控件，优先使用附件源码中的工具栏和可聚焦外层结构。 */
async function waitForFilterControl(timeout) {
  let control = null
  await waitForCondition(() => {
    control = findFilterControl()
    return !!control
  }, timeout)
  return control
}

/** 查找搜索工具栏中的筛选控件，避免点击文字子节点后弹层未打开。 */
function findFilterControl() {
  const toolbar = document.querySelector('#search-toolbar-container') || document
  const selectors = ['[tabindex="0"]', '.StjIHdE0', 'button', '[role="button"]', 'div', 'span']
  return findExactTextControl(toolbar, '筛选', selectors)
    || findFilterControlByPrefix(toolbar, selectors)
    || (toolbar !== document ? findExactTextControl(document, '筛选', selectors) || findFilterControlByPrefix(document, selectors) : null)
}

/** 兼容筛选入口附带上/下箭头文本的页面版本。 */
function findFilterControlByPrefix(root, selectors) {
  return queryAll(root, selectors).filter((element) => isVisible(element) && isInViewport(element) && /^筛选(?:\s|[⌃⌄↑↓▼▽])*$/.test(cleanText(element.innerText || element.textContent)))
    .map((element) => resolveTextControlTarget(element, '筛选'))
    .sort((left, right) => elementArea(left) - elementArea(right))[0] || null
}

/** 在动态筛选弹层中等待指定排序选项，不依赖弹层父节点的文本结构。 */
async function waitForSortControl(sortOrder, timeout) {
  let control = null
  await waitForCondition(() => {
    control = findSortControl(sortOrder)
    return !!control
  }, timeout)
  return control
}

/** 全页面查找动态挂载的排序选项可见控件，兼容普通 div 和无角色节点。 */
function findSortControl(sortOrder) {
  return findExactTextControl(document, sortOrder, [
    'button',
    '[role="button"]',
    '[role="menuitem"]',
    '[tabindex]',
    'label',
    'span',
    'div'
  ])
}

/** 筛选面板分组选项的通用控件选择器。 */
const FILTER_CONTROL_SELECTORS = ['button', '[role="button"]', '[role="menuitem"]', '[tabindex]', 'label', 'span', 'div']

/**
 * 通用筛选分组选项选择：循环“悬停展开→滚动分组→重找选项”最多3轮，滚进视口后点击；
 * 未找到分组、分组在屏幕外、成功选择均明确上报进度，绝不静默跳过，也不阻断采集主流程。
 */
async function selectFilterGroupOption(task, filterButton, group, option) {
  let button = findFilterGroupControl(group, option)
  for (let attempt = 0; attempt < 3 && !button && isTaskActive(task); attempt += 1) {
    filterButton.scrollIntoView?.({ block: 'nearest', behavior: 'auto' })
    await simulateHover(filterButton)
    await sleep(randomBetween(400, 700))
    findFilterSection(group)?.scrollIntoView?.({ block: 'nearest', behavior: 'auto' })
    await sleep(200)
    button = findFilterGroupControl(group, option)
  }
  if (!button) {
    // 老版页面无该分组等场景：跳过选择但明确提示，不阻断采集主流程。
    task.filterMissCount = Number(task.filterMissCount || 0) + 1
    await reportProgress(task, '未找到' + group.label + '分组，本轮沿用页面当前筛选（累计' + task.filterMissCount + '次）')
    return
  }
  // 弹层底部超出视口时CDP点击坐标会落到弹层其他位置（如误点其他分组），必须先滚进视口确认后才允许点击。
  button.scrollIntoView?.({ block: 'nearest', behavior: 'auto' })
  await sleep(200)
  if (!isInViewport(button)) {
    task.filterMissCount = Number(task.filterMissCount || 0) + 1
    await reportProgress(task, group.label + '分组在屏幕外无法安全点击，本轮沿用页面当前筛选（累计' + task.filterMissCount + '次）')
    return
  }
  await simulateClick(button)
  await sleep(500)
  await reportProgress(task, '已选择' + group.label + '：' + option)
}

/** 在指定筛选分组内查找选项控件；“不限”在多个分组同时存在，必须限定分组并在返回前复核防止点错。 */
function findFilterGroupControl(group, option) {
  const section = findFilterSection(group)
  if (!section) return null
  const control = findVisibleTextControl(section, option, FILTER_CONTROL_SELECTORS)
  return control && isFilterGroupOption(group, control) ? control : null
}

/**
 * 定位筛选面板中的指定分组容器：以全页唯一的本组独有选项（anchor）为锚点，
 * 从锚点向上找第一个包含本组全部选项的最小祖先容器；期间一旦混入其他分组的独有选项文本立即放弃，
 * 确保绝不可能把发布时间/视频时长等其他分组误当作目标分组。
 */
function findFilterSection(group) {
  const anchor = findVisibleTextControl(document, group.anchor, ['span', 'div', 'label'])
  if (!anchor) return null
  let container = anchor.parentElement
  while (container && container !== document.body) {
    const text = cleanText(container.textContent || '')
    if (group.foreign.some((item) => text.includes(item))) return null
    if (group.options.every((item) => text.includes(item))) return container
    container = container.parentElement
  }
  return null
}

/** 点击前最后一道防线：确认目标控件祖先链属于指定分组（含本组锚点且不含其他分组独有选项）。 */
function isFilterGroupOption(group, element) {
  let container = element
  while (container && container !== document.body) {
    const text = cleanText(container.textContent || '')
    if (group.foreign.some((item) => text.includes(item))) return false
    if (text.includes(group.anchor)) return true
    container = container.parentElement
  }
  return false
}

/** 返回文本精确一致、可见且面积最小的控件；与findExactTextControl的差别是不要求在视口内，弹层底部超出视口时仍可定位。 */
function findVisibleTextControl(root, text, selectors) {
  const candidates = queryAll(root, selectors)
    .filter((element) => isVisible(element) && cleanText(element.innerText || element.textContent) === text)
    .map((element) => resolveTextControlTarget(element, text))
  return uniqueBy(candidates, (element) => element).sort((left, right) => elementArea(left) - elementArea(right))[0] || null
}

/** 返回文本完全一致且面积最小的控件，并向上解析实际接收点击事件的交互节点。 */
function findExactTextControl(root, text, selectors) {
  const candidates = queryAll(root, selectors)
    .filter((element) => isVisible(element) && isInViewport(element) && cleanText(element.innerText || element.textContent) === text)
    .map((element) => resolveTextControlTarget(element, text))
  return uniqueBy(candidates, (element) => element).sort((left, right) => elementArea(left) - elementArea(right))[0] || null
}

/** 向上查找文本一致的交互祖先，确保点击触发抖音绑定在外层的事件。 */
function resolveTextControlTarget(element, text) {
  let current = element
  while (current && current !== document.body) {
    const currentText = cleanText(current.innerText || current.textContent)
    if (currentText !== text) break
    if (current.matches('button, [role="button"], [role="menuitem"], [tabindex], label')) return current
    current = current.parentElement
  }
  return element
}

/** 计算可见节点面积，用于优先选取文字本身而不是大范围父容器。 */
function elementArea(element) {
  const rect = element.getBoundingClientRect()
  return Math.max(0, rect.width) * Math.max(0, rect.height)
}

/** 执行搜索结果发现、作品处理和列表继续加载的完整流程。 */
async function runCollection(task) {
  let emptySearchRounds = 0
  let cycleNumber = 0
  await reportProgress(task, '正在读取搜索结果，本轮尚未进入循环等待')

  while (!task.stopped && isAllowedCollectionTime()) {
    // cwy 3.6.4: verification can appear between works or on the search page.
    if (isTaskActive(task) && isCaptchaVisible()) {
      task.captchaPending = true
      await reportProgress(task, '需要安全验证，采集暂停，等待人工完成验证')
      await sendRuntimeMessage('DOUYIN_JIELIU_CAPTCHA', { runId: task.runId, url: location.href }).catch(() => {})
    }
    // 上一轮因安全验证暂停：原地轮询等待人工完成验证（弹窗消失即恢复），期间每30秒上报一次等待状态
    while (isTaskActive(task) && isAllowedCollectionTime() && task.captchaPending) {
      if (!isCaptchaVisible()) { task.captchaPending = false; await reportProgress(task, '安全验证已完成，采集自动继续'); break }
      await sleep(30000)
    }
    if (task.stopped || !isAllowedCollectionTime()) break
    cycleNumber += 1
    // 同一轮的主搜索及三组关键词共用一份已处理集合，避免关键词结果重叠时重复打开同一作品。
    task.processedIds.clear()
    task.nextWorkIndex = 0
    if (task.autoLoop) randomizeCycleSettings(task)
    // 每轮都从配置的首个关键词重新搜索，避免沿用上一轮最后一个关键词导致采集顺序漂移。
    if (cycleNumber === 1 || task.autoLoop) {
      await prepareSearchCycle(task, cycleNumber, task.searchKeywords[0])
    }
    const cycleStartCount = task.processedCount
    let cycleIdleRounds = 0

    if (!isDouyinSearchUrl(location.href)) throw new Error('搜索页面已离开，任务无法继续')
    const addedCount = discoverSearchWorks(task)
    emptySearchRounds = addedCount > 0 ? 0 : emptySearchRounds
    await reportProgress(task, task.autoLoop
      ? '第 ' + cycleNumber + ' 轮：发现 ' + addedCount + ' 个新作品，本轮上限 ' + task.workBatchSize + ' 个，等待间隔 ' + formatLoopInterval(task.loopIntervalSeconds)
      : addedCount > 0 ? '发现 ' + addedCount + ' 个新作品' : '正在检查后续搜索结果')

    let work = getNextWork(task)
    while (work && !task.stopped && isAllowedCollectionTime()) {
      await processWork(task, work)
      if (task.autoLoop && task.processedCount - cycleStartCount >= task.workBatchSize) break
      work = getNextWork(task)
    }
    if (task.stopped) break

    while (!task.stopped && isAllowedCollectionTime() && (!task.autoLoop || task.processedCount - cycleStartCount < task.workBatchSize)) {
      if (!isDouyinSearchUrl(location.href)) throw new Error('搜索页面已离开，任务无法继续')
      const previousCount = task.works.size
      await scrollSearchPage()
      const newCount = discoverSearchWorks(task)
      const noNewWorks = task.works.size === previousCount && newCount === 0
      if (noNewWorks) {
        emptySearchRounds += 1
        cycleIdleRounds += 1
      } else {
        emptySearchRounds = 0
        cycleIdleRounds = 0
      }
      await reportProgress(task, noNewWorks ? '未发现新作品，正在进行第 ' + (task.autoLoop ? cycleIdleRounds : emptySearchRounds) + ' 次确认' : '已加载新的搜索结果')
      if (!task.autoLoop && emptySearchRounds >= EMPTY_SEARCH_ROUND_LIMIT) break
      if (task.autoLoop && cycleIdleRounds >= EMPTY_SEARCH_ROUND_LIMIT) break
      work = getNextWork(task)
      if (!work) continue
      await processWork(task, work)
    }

    if (task.stopped || !isAllowedCollectionTime()) break
    if (!task.autoLoop) break

    // 每轮主搜索完成后，依次切换到其余配置关键词继续采集；全部关键词完成后才进入循环等待。
    for (const keyword of task.searchKeywords.slice(1)) {
      if (!isTaskActive(task) || !isAllowedCollectionTime()) break
      await prepareSearchCycle(task, cycleNumber, keyword)
      await processCurrentSearchPass(task, keyword)
    }
    if (task.stopped || !isAllowedCollectionTime()) break

    const cycleCount = task.processedCount - cycleStartCount
    task.waitMessage = '本轮已处理 ' + cycleCount + ' 个作品，' + formatLoopInterval(task.loopIntervalSeconds) + ' 后重新搜索' + task.activeSortOrder + '（发布' + task.activePublishTime + '·' + task.activeSearchScope + '）'
    await reportProgress(task, task.waitMessage)
    await sendRuntimeMessage('DOUYIN_JIELIU_FLUSH', { runId: task.runId })
    await waitForTask(task, task.loopIntervalSeconds * 1000)
    task.waitMessage = ''
  }

  if (!task.stopped && !isAllowedCollectionTime()) {
    task.stopReason = '已到每日采集时间上限，任务自动结束，将在次日' + formatHour(task.workStartHour) + '自动开始'
    task.stopped = true
  }
  if (task.stopped) {
    await restoreSearchPage(task.sourceUrl).catch(() => {})
    await sendRuntimeMessage('DOUYIN_JIELIU_STOPPED', {
      runId: task.runId,
      message: task.stopReason || '已停止，已处理 ' + task.processedCount + ' 个作品'
    })
  } else {
    await sendRuntimeMessage('DOUYIN_JIELIU_DONE', {
      runId: task.runId,
      message: '采集完成，共处理 ' + task.processedCount + ' 个作品'
    })
  }
  task.stopped = true
}

/** 按当前任务的作品上限执行一次关键词搜索结果采集。 */
async function processCurrentSearchPass(task, keyword) {
  let idleRounds = 0
  const passStartCount = task.processedCount
  const processAvailable = async () => {
    let work = getNextWork(task)
    while (work && isTaskActive(task) && isAllowedCollectionTime() && task.processedCount - passStartCount < task.workBatchSize) {
      await processWork(task, work)
      work = getNextWork(task)
    }
  }
  await processAvailable()
  while (isTaskActive(task) && isAllowedCollectionTime() && task.processedCount - passStartCount < task.workBatchSize && idleRounds < EMPTY_SEARCH_ROUND_LIMIT) {
    const previousCount = task.works.size
    await scrollSearchPage()
    const newCount = discoverSearchWorks(task)
    if (task.works.size === previousCount && newCount === 0) idleRounds += 1
    else idleRounds = 0
    await reportProgress(task, newCount ? '已加载“' + keyword + '”新的搜索结果' : '“' + keyword + '”未发现新作品，正在确认第 ' + idleRounds + ' 次')
    await processAvailable()
  }
}

/** 发现当前搜索瀑布流中的作品，并加入待处理集合。 */
function discoverSearchWorks(task) {
  const candidates = collectSearchCandidates()
  let addedCount = 0
  candidates.forEach((work) => {
    // 当前轮已经处理过的作品即使在另一个关键词结果中再次出现，也不重复打开。
    if (task.works.has(work.workId) || task.processedIds.has(work.workId)) return
    task.works.set(work.workId, work)
    task.queuedIds.add(work.workId)
    addedCount += 1
  })
  return addedCount
}

/** 按页面发现顺序返回下一个尚未处理的作品。 */
function getNextWork(task) {
  const workIds = Array.from(task.works.keys())
  if (!workIds.length) return null
  const startIndex = ((task.nextWorkIndex % workIds.length) + workIds.length) % workIds.length
  for (let offset = 0; offset < workIds.length; offset += 1) {
    const index = (startIndex + offset) % workIds.length
    const workId = workIds[index]
    if (!task.processedIds.has(workId)) {
      task.nextWorkIndex = (index + 1) % workIds.length
      return task.works.get(workId)
    }
  }
  return null
}

/** 打开一个作品、采集评论并恢复搜索页；单个作品失败不会终止任务。 */
async function processWork(task, work) {
  if (!isTaskActive(task)) return
  // 双重保护：即使虚拟列表回流导致同一作品再次进入调用，也不重复打开详情。
  if (!work?.workId || task.processedIds.has(work.workId)) return
  if (!isAllowedCollectionTime()) {
    task.stopReason = '已到每日采集时间上限，任务自动结束，将在次日08:00自动开始'
    task.stopped = true
    return
  }
  // 命中安全验证（滑块/拼图弹窗）：页面已被风控拦截，任务暂停等待人工过验证，立即上报后台并发钉钉提醒
  if (isCaptchaVisible()) {
    task.captchaPending = true
    await reportProgress(task, '抖音要求安全验证，任务已暂停，请人工完成滑块验证后自动继续')
    await sendRuntimeMessage('DOUYIN_JIELIU_CAPTCHA', { runId: task.runId, url: location.href })
    return
  }
  await reportProgress(task, '正在打开作品', work.title)
  let failureMessage = ''
  let unchangedSkip = false
  try {
    const liveWork = findSearchWork(work.workId) || work
    await openWorkDetail(liveWork)
    const openedAt = Date.now()
    // 本地评论总数比对：与上次采集时一致说明没有新评论，随机停留1-5秒后直接换下一个作品，
    // 不打开评论面板、不计每轮作品数；读不到评论数或本地无记录时按正常流程采集，绝不漏采。
    const commentTotal = await readDetailCommentTotal()
    const previousStats = commentTotal == null ? null : await loadWorkCommentStats(liveWork.workId)
    if (commentTotal != null && previousStats && previousStats.commentCount === commentTotal) {
      unchangedSkip = true
      task.unchangedSkipCount = Number(task.unchangedSkipCount || 0) + 1
      await reportProgress(task, '评论数无变化（' + commentTotal + ' 条）已跳过，累计跳过 ' + task.unchangedSkipCount + ' 个', liveWork.title)
      await waitForTask(task, randomBetween(1000, 5000))
    } else {
      const detail = await readWorkDetail(liveWork)
      await collectWorkComments(task, detail)
      // 评论拉取完成后补足详情页停留时间；拉取耗时超过随机停留时长时不再额外等待。
      await stayInDetail(task, openedAt, liveWork.title)
      // 采集完成后记录本次评论总数到浏览器本地库（不上传后台），供下轮比对判断是否有新评论。
      if (commentTotal != null) await saveWorkCommentStats(liveWork.workId, commentTotal)
    }
  } catch (error) {
    failureMessage = error.message || '未知错误'
    // 广告作品跳过属预期行为：不计错误数，文案单独提示便于侧边栏观察本轮跳过了多少广告。
    if (/广告作品，跳过/.test(failureMessage)) {
      task.adSkippedCount = Number(task.adSkippedCount || 0) + 1
      failureMessage = '已跳过广告作品（累计' + task.adSkippedCount + '个）'
      await reportProgress(task, failureMessage, work.title)
    } else {
      task.errorCount += 1
      await reportProgress(task, '作品处理失败：' + failureMessage, work.title)
    }
  } finally {
    // 误点广告（或其它异常跳转）新开的外链标签页一并清理：专机浏览器只应存在抖音页面与浏览器内部页。
    // 内容脚本无标签页权限，交由后台执行；失败不影响采集主流程。
    await sendRuntimeMessage('DOUYIN_JIELIU_CLOSE_AD_TABS').catch(() => {})
    task.processedIds.add(work.workId)
    // 评论数无变化跳过的作品不占每轮作品数名额，本轮会继续寻找有新评论的作品凑满数量。
    if (!unchangedSkip) task.processedCount += 1
    if (isTaskActive(task)) {
      try {
        await restoreSearchPage(task.sourceUrl)
      } catch (error) {
        task.errorCount += 1
        failureMessage = error.message || '作品详情关闭失败'
        await closeUnexpectedDetail().catch(() => {})
        if (!isSourcePageRestored(task.sourceUrl)) task.stopped = true
      }
    }
    await reportProgress(task, task.stopped ? '正在停止' : failureMessage ? '已跳过失败作品，准备处理下一个作品' : '准备处理下一个作品')
  }
}

/** 从搜索结果节点提取作品 ID、标题、作者和详情链接。 */
function collectSearchCandidates() {
  const roots = Array.from(document.querySelectorAll('[id^="waterfall_item_"], [data-aweme-id], .search-result-card, article, a[href*="/video/"], a[href*="/note/"]'))
  const containers = uniqueBy(roots.map((node) => node.closest('[id^="waterfall_item_"], [data-aweme-id], .search-result-card') || node), (node) => node)
  return containers.map((node) => buildSearchWork(node)).filter(Boolean)
}

/** 将一个搜索卡片转换为统一作品信息。 */
function buildSearchWork(node) {
  if (!node || !isVisible(node)) return null
  // 仅排除自身就是“相关搜索”面板且没有作品标识的节点，不检查外层祖先，避免误伤正常作品卡片。
  if (isAdvertisementCard(node) || isRelatedSearchCard(node)) return null
  const workId = extractWorkIdFromNode(node)
  if (!workId) return null
  const title = readCardTitle(node)
  const author = readCardAuthor(node)
  const hrefElement = node.matches?.('a[href*="/video/"], a[href*="/note/"], a[href*="modal_id="]')
    ? node
    : node.querySelector('[href*="/video/"], [href*="/note/"], [href*="modal_id="]')
  const href = normalizeWorkUrl(hrefElement?.getAttribute('href') || '')
  return { workId, title, author, href, node }
}

/** 在虚拟列表变化后按作品 ID 重新定位当前卡片。 */
function findSearchWork(workId) {
  const direct = document.querySelector('[data-aweme-id="' + cssEscape(workId) + '"], #waterfall_item_' + cssEscape(workId))
  if (direct) return buildSearchWork(direct)
  const hrefNode = document.querySelector('[href*="/video/' + cssEscape(workId) + '"], [href*="/note/' + cssEscape(workId) + '"], [href*="modal_id=' + cssEscape(workId) + '"]')
  return hrefNode ? buildSearchWork(hrefNode.closest('[id^="waterfall_item_"], [data-aweme-id], .search-result-card') || hrefNode) : null
}

/** 真实点击作品卡片，并等待对应详情浮层或详情地址出现。 */
async function openWorkDetail(work) {
  // 点击前实时复查广告角标：采集入列时角标可能尚未懒加载渲染，此刻已出现则直接放弃该作品（误点会新开外链标签页）。
  const liveNode = findSearchWork(work.workId)?.node || work.node
  if (liveNode && isAdvertisementCard(liveNode)) throw new Error('已识别到广告作品，跳过')
  const targets = findWorkClickTargets(work)
  if (!targets.length) throw new Error('未找到作品点击入口')
  for (const target of targets.slice(0, 7)) {
    if (!target?.isConnected || !isVisible(target)) continue
    if (!isSafeWorkClickTarget(target, work.node)) continue
    await simulateClick(target)
    if (await waitForCondition(() => isWorkDetailOpen(work.workId), 2600)) return
    await closeUnexpectedDetail()
  }
  throw new Error('点击后未打开作品详情')
}

/** 收集卡片中可靠的可点击节点，依次尝试链接、封面、图片和卡片。 */
function findWorkClickTargets(work) {
  const root = findSearchWork(work.workId)?.node || work.node
  if (!root) return []
  const selectors = [
    'a[href*="/video/"]',
    'a[href*="/note/"]',
    'a[href*="modal_id="]',
    '[data-e2e="feed-video"]',
    '[data-e2e*="cover"]',
    '.videoImage',
    '.search-result-card img',
    'img',
    '.search-result-card'
  ]
  const targets = []
  selectors.forEach((selector) => {
    try {
      Array.from(root.querySelectorAll(selector)).forEach((element) => {
        if (!targets.includes(element) && isSafeWorkClickTarget(element, root)) targets.push(element)
      })
    } catch (error) {
      // 单个兼容选择器失效时继续尝试后续节点。
    }
  })
  if (!targets.includes(root) && isSafeWorkClickTarget(root, root)) targets.push(root)
  return targets
}

/** 排除会打开新标签页或站外页面的作品点击节点。 */
function isSafeWorkClickTarget(element, workRoot = element) {
  const link = element?.closest?.('a')
  if (!link) return true
  const target = cleanText(link.getAttribute('target')).toLowerCase()
  const href = cleanText(link.getAttribute('href'))
  if (target === '_blank') return false
  if (/^\/user\//.test(href) || /(^|\/)search(?:\/|\?|$)/i.test(href)) return false
  return !!normalizeWorkUrl(href) || !!extractWorkIdFromNode(workRoot)
}

/** 排除搜索瀑布流中可能出现的广告和推广卡片。 */
function isAdvertisementCard(node) {
  const markers = [
    node.getAttribute?.('data-e2e'),
    node.getAttribute?.('data-testid'),
    node.className,
    node.querySelector?.('[data-e2e*="ad"], [data-testid*="ad"]')?.getAttribute?.('data-e2e')
  ].map((value) => cleanText(value).toLowerCase())
  if (markers.some((value) => /(^|[-_ ])ad(?:s|vertisement)?($|[-_ ])|广告|推广/.test(value))) return true
  const links = [node.getAttribute?.('href'), ...Array.from(node.querySelectorAll('a')).map((element) => element.getAttribute('href'))]
  if (links.some((value) => /(?:ad|advert|promotion|promote|landing[_-]?page|feed[_-]?ad)/i.test(cleanText(value)))) return true
  const text = cleanText(node.innerText || node.textContent)
  if (/内容来自小荷医(?:典|生)|查看更多权限内容|项目概(?:览|况)|推广内容/.test(text)) return true
  // 广告角标：封面上蓝色"广告"角标元素的短文本。旧逻辑要求整段文本恰为"广告"，角标带图标字符或尾缀（如"广告 ·"）时漏判——
  // 误点广告卡片会新开外链标签页（快懂百科等），搜索页打不开作品详情导致采集卡死，故放宽为"以广告/推广/赞助开头且不超过4字"。
  const badgeHit = (element) => {
    const badge = cleanText(element.innerText || element.textContent)
    return !!badge && badge.length <= 4 && /^(广告|推广|赞助)/.test(badge)
  }
  if (Array.from(node.querySelectorAll('span, div, i')).some(badgeHit)) return true
  return Array.from(node.querySelectorAll('[aria-label]')).some((element) => {
    const label = cleanText(element.getAttribute('aria-label'))
    return !!label && label.length <= 4 && /^(广告|推广|赞助)/.test(label)
  })
}

/** 排除搜索结果中的“相关搜索”推荐框，避免点击搜索词而不是作品。 */
function isRelatedSearchCard(node) {
  if (!node || typeof node.querySelectorAll !== 'function') return false
  const lines = String(node.innerText || node.textContent || '').split('\n').map(cleanText).filter(Boolean)
  if (!lines.some((line) => line === '相关搜索')) return false
  const ownWorkId = cleanText(node.getAttribute?.('data-aweme-id')) || extractWorkId(node.getAttribute?.('href'))
  if (ownWorkId) return false
  const workLink = node.querySelector('[data-aweme-id], [href*="/video/"], [href*="/note/"], [href*="modal_id="]')
  return !workLink
}

/** 等待详情右侧评论总数渲染并读取；读不到返回null，调用方按“无法比对”走正常采集，绝不漏采。 */
async function readDetailCommentTotal() {
  await waitForCondition(() => readDetailCommentCount() != null, 1500).catch(() => {})
  return readDetailCommentCount()
}

/**
 * 读取详情页右侧互动栏的评论总数：优先评论数专用节点，其次评论图标节点，
 * 在节点及其父层中找“恰好一个数字（支持1.2万格式）”的文本；互动栏整体含多个数字时放弃，避免误读点赞数。
 */
function readDetailCommentCount() {
  const root = findDetailRoot() || document
  const nodes = queryAll(root, ['[data-e2e*="comment-count"]', '[data-e2e*="comment-num"]', '[data-e2e*="comment-icon"]', '[aria-label*="评论"]']).filter(isVisible)
  for (const node of nodes) {
    let container = node
    for (let depth = 0; depth < 3 && container; depth += 1) {
      const count = parseSingleCountText(cleanText(container.innerText || container.textContent))
      if (count !== null) return count
      container = container.parentElement
    }
  }
  return null
}

/** 文本中恰好包含一个数字时解析为数量（支持“1.2万”），含多个或无数字返回null。 */
function parseSingleCountText(text) {
  const matches = text.match(/\d+(?:\.\d+)?/g)
  if (!matches || matches.length !== 1) return null
  return /万/.test(text) ? Math.round(parseFloat(matches[0]) * 10000) : Number(matches[0])
}

/** 作品评论数本地库（IndexedDB，仅存浏览器本地，不上传后台），用于跨轮次判断作品是否有新评论。 */
const WORK_STATS_DB_NAME = 'douyinJieliuWorkStats'
const WORK_STATS_STORE_NAME = 'commentCounts'
const WORK_STATS_PRUNE_DAYS = 90

/** 打开本地作品评论数库，首次访问自动建库建表。 */
function openWorkStatsDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(WORK_STATS_DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(WORK_STATS_STORE_NAME, { keyPath: 'workId' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** 在指定事务模式下操作作品评论数表，返回请求结果；库异常时由调用方兜底。 */
async function withWorkStatsStore(mode, action) {
  const db = await openWorkStatsDb()
  try {
    return await new Promise((resolve, reject) => {
      const request = action(db.transaction(WORK_STATS_STORE_NAME, mode).objectStore(WORK_STATS_STORE_NAME))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } finally {
    db.close()
  }
}

/** 查询作品上一次采集时的评论总数记录；无记录或库异常返回null。 */
async function loadWorkCommentStats(workId) {
  try {
    const record = await withWorkStatsStore('readonly', (store) => store.get(workId))
    return record || null
  } catch (error) {
    return null
  }
}

/** 保存作品本次评论总数与时间；失败静默，下轮当作新作品正常采集。 */
async function saveWorkCommentStats(workId, commentCount) {
  try {
    await withWorkStatsStore('readwrite', (store) => store.put({ workId, commentCount, seenAt: Date.now() }))
  } catch (error) { /* 本地库写入失败不影响采集主流程 */ }
}

/** 清理超过90天未更新的作品评论数记录，控制本地库体积；失败静默。 */
async function pruneWorkCommentStats() {
  const cutoff = Date.now() - WORK_STATS_PRUNE_DAYS * 86400000
  const db = await openWorkStatsDb()
  try {
    await new Promise((resolve, reject) => {
      const store = db.transaction(WORK_STATS_STORE_NAME, 'readwrite').objectStore(WORK_STATS_STORE_NAME)
      const cursorRequest = store.openCursor()
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result
        if (!cursor) { resolve(); return }
        if (Number(cursor.value.seenAt || 0) < cutoff) cursor.delete()
        cursor.continue()
      }
      cursorRequest.onerror = () => reject(cursorRequest.error)
    })
  } finally {
    db.close()
  }
}

/** 等待详情基础信息和评论区域挂载，并返回标题与作者。 */
async function readWorkDetail(work) {
  await waitForCondition(() => !!findDetailRoot(), 8000)
  const root = findDetailRoot()
  if (!root) throw new Error('作品详情内容未加载')
  const workRoot = findCurrentWorkRoot(root, work.workId)
  await openCommentPanel(root, work.workId)
  await waitForCondition(() => !!findCommentRegion(root) || hasNoCommentText(root), 8000)

  const title = readFirstText(workRoot, [
    '[data-e2e="video-title"]',
    '[data-e2e="video-desc"]',
    '[data-e2e="browse-video-desc"]',
    '[data-e2e*="aweme-title"]',
    '[class*="video-title"]',
    '[class*="detail-title"]',
    '[class*="video-desc"]'
  ]) || work.title
  const author = normalizeAuthorName(readFirstText(workRoot, [
    '[data-e2e="video-author-name"]',
    '[data-e2e="feed-video-nickname"]',
    '[data-e2e*="author-name"]',
    '[data-e2e*="user-name"]',
    '[class*="author-name"]',
    '[class*="nickname"]',
    '[class*="account-name"]'
  ])) || work.author
  return { workId: work.workId, title, author, root }
}

/** 在详情轮播中定位与当前作品 ID 对应的节点。 */
function findCurrentWorkRoot(root, workId) {
  const id = cssEscape(workId)
  const workNode = root.querySelector('[data-e2e-vid="' + id + '"], [data-e2e-aweme-id="' + id + '"], [data-aweme-id="' + id + '"]')
  return workNode?.closest('[data-e2e="feed-item"], [data-e2e="slide"], [data-e2e="slideList"]') || root
}

/** 打开详情右侧评论面板，避免详情初始状态只显示作品而没有评论列表。 */
async function openCommentPanel(root, workId) {
  if (findCommentRegion(root) || hasNoCommentText(root)) return
  const currentWorkRoot = findCurrentWorkRoot(root, workId)
  const buttons = queryAll(currentWorkRoot, [
    '[data-e2e="feed-comment-icon"]',
    '[data-e2e*="comment-icon"]',
    '[aria-label*="评论"]',
    '[class*="comment-icon"]'
  ]).filter((element) => isVisible(element) && isInViewport(element))
  const button = buttons[0] || queryAll(root, ['[data-e2e="feed-comment-icon"]']).find((element) => isVisible(element) && isInViewport(element))
  if (!button) return
  await simulateClick(button)
  await sleep(450)
}

/** 采集详情当前评论并向评论列表滑动最多十次。 */
async function collectWorkComments(task, detail) {
  let region = findCommentRegion(detail.root)
  if (!region || (!findCommentItems(region).length && hasNoCommentText(region))) return
  const commentReferenceTime = new Date()

  for (let scrollIndex = 0; scrollIndex <= COMMENT_SCROLL_LIMIT && isTaskActive(task) && isAllowedCollectionTime(); scrollIndex += 1) {
    region = findCommentRegion(findDetailRoot() || detail.root) || region
    const items = findCommentItems(region)
    const visibleKeys = new Set(items.map(getCommentNodeKey))
    const acceptedCount = await collectVisibleComments(task, detail, items, commentReferenceTime)
    await reportProgress(task, '当前作品已识别 ' + items.length + ' 条评论，本轮新增 ' + acceptedCount + ' 条，已下划 ' + scrollIndex + ' 次', detail.title)
    // 抖音在评论列表底部会显示“暂时没有更多评论”，出现该提示后立即结束当前作品。
    if (hasCommentEndText(region) || hasCommentEndText(findDetailRoot() || detail.root)) break
    if (scrollIndex === COMMENT_SCROLL_LIMIT) break

    const scrollContainer = findScrollableCommentContainer(region)
    await scrollCommentContainer(scrollContainer, region)
    await waitForCondition(() => {
      const currentRegion = findCommentRegion(findDetailRoot() || detail.root) || region
      const currentItems = findCommentItems(currentRegion)
      const currentRoot = findDetailRoot() || detail.root
      return currentItems.some((item) => !visibleKeys.has(getCommentNodeKey(item))) || hasCommentEndText(currentRegion) || hasCommentEndText(currentRoot)
    }, 3000)
    await sleep(700)
    const currentRegion = findCommentRegion(findDetailRoot() || detail.root) || region
    if (hasCommentEndText(currentRegion) || hasCommentEndText(findDetailRoot() || detail.root)) break
    // 没有立即出现新评论时不要提前退出：抖音虚拟列表可能在下一帧或下一次请求才补充节点。
    // 仅在明确出现“暂时没有更多评论”等结束提示，或达到十次上限时结束。
  }
}

/** 为可见评论生成稳定身份，用于判断滚动后是否加载了新数据。 */
function getCommentNodeKey(item) {
  return buildCommentFallbackKey(item)
}

/** 使用评论人员、正文和页面时间生成当前详情内稳定的评论指纹。 */
function buildCommentFallbackKey(item) {
  const name = readFirstText(item, [
    '[data-e2e*="comment-user"]',
    '[data-e2e*="comment-author"]',
    '[class*="user-name"]',
    '[class*="nickname"]',
    '[class*="author"] a',
    'a[href*="/user/"]'
  ])
  const timeText = readCommentTimeText(item)
  return cleanText(name) + '|' + readCommentContent(item, name, timeText) + '|' + cleanText(timeText)
}

/** 解析当前可见评论，将有效且未重复的记录逐条发送后台。 */
async function collectVisibleComments(task, detail, items, referenceTime) {
  let acceptedCount = 0
  for (const item of items) {
    if (!isTaskActive(task) || !isAllowedCollectionTime()) break
    const comment = parseCommentItem(item, task.commentAgeDays, referenceTime)
    if (!comment) continue
    const dedupeKey = JSON.stringify([detail.workId, comment.commenterName, comment.commentContent, comment.commentTime].map(cleanText))
    if (task.commentKeys.has(dedupeKey)) continue
    task.commentKeys.add(dedupeKey)

    const record = {
      commentKey: dedupeKey,
      videoId: detail.workId,
      videoTitle: detail.title,
      videoAuthor: detail.author,
      commenterName: comment.commenterName,
      commenterProfileUrl: comment.commenterProfileUrl,
      commentContent: comment.commentContent,
      commentTimeText: comment.commentTimeText,
      commentTime: comment.commentTime,
      commentLikeCount: comment.commentLikeCount
    }
    const result = await sendRuntimeMessage('DOUYIN_JIELIU_RECORD', { runId: task.runId, record, recordKey: dedupeKey })
    if (result?.error) throw new Error(result.error)
    if (result?.recordAccepted === false) continue
    task.commentCount += 1
    acceptedCount += 1
  }
  return acceptedCount
}

/** 从单条评论 DOM 提取用户名、正文、相对时间和点赞量。 */
function parseCommentItem(item, maxAgeDays = 1, referenceTime = new Date()) {
  if (!item || !isVisible(item)) return null
  const timeText = readCommentTimeText(item)
  const parsedTime = parseRecentCommentTime(timeText, referenceTime, maxAgeDays)
  if (!parsedTime) return null

  const commenterName = readFirstText(item, [
    '[data-e2e*="comment-user"]',
    '[data-e2e*="comment-author"]',
    '[class*="user-name"]',
    '[class*="nickname"]',
    '[class*="author"] a',
    'a[href*="/user/"]'
  ])
  const commentContent = readCommentContent(item, commenterName, timeText)
  if (!commenterName || !commentContent) return null

  const commentTime = formatDateTime(parsedTime)
  return {
    key: commenterName + '|' + commentContent + '|' + commentTime,
    commenterName,
    commenterProfileUrl: readCommenterProfileUrl(item),
    commentContent,
    commentTimeText: timeText,
    commentTime,
    commentLikeCount: readCommentLikeCount(item)
  }
}

/** 从评论人头像或昵称链接中提取可直接打开的抖音主页地址。 */
function readCommenterProfileUrl(item) {
  const link = queryAll(item, ['[href*="/user/"]', '[data-e2e*="comment-user"] a', '[data-e2e*="comment-author"] a'])
    .find((element) => isVisible(element) && cleanText(element.getAttribute('href')))
  if (!link) return ''
  try {
    const url = new URL(link.getAttribute('href'), location.href)
    if (!/(^|\.)douyin\.com$/.test(url.hostname) || !/^\/user\//.test(url.pathname)) return ''
    return url.origin + url.pathname + url.search
  } catch (error) {
    return ''
  }
}

/** 识别抖音常见相对时间，并严格过滤当前时刻前二十四小时之外的数据。 */
function parseRecentCommentTime(value, now, maxAgeDays = 1) {
  const text = cleanText(value).replace(/发布$/, '').replace(/置顶$/, '').trim()
  if (!text) return null
  let date = null
  if (/刚刚|片刻前|秒前/.test(text)) {
    date = new Date(now)
  } else {
    let match = text.match(/(\d+)\s*分钟前/)
    if (match) date = new Date(now.getTime() - Number(match[1]) * 60 * 1000)
    match = match || text.match(/(\d+)\s*小时前/)
    if (!date && match && /小时前/.test(match[0])) date = new Date(now.getTime() - Number(match[1]) * 60 * 60 * 1000)
    match = text.match(/(\d+)\s*天前/)
    if (!date && match) date = new Date(now.getTime() - Number(match[1]) * ONE_DAY_MILLISECONDS)
    match = text.match(/(\d+)\s*周前/)
    if (!date && match) date = new Date(now.getTime() - Number(match[1]) * 7 * ONE_DAY_MILLISECONDS)
    match = text.match(/(\d+)\s*个月前/)
    if (!date && match) date = new Date(now.getTime() - Number(match[1]) * 30 * ONE_DAY_MILLISECONDS)
    match = match || text.match(/(\d+)\s*月前/)
    if (!date && match) date = new Date(now.getTime() - Number(match[1]) * 30 * ONE_DAY_MILLISECONDS)
    match = text.match(/(\d+)\s*年前/)
    if (!date && match) date = new Date(now.getTime() - Number(match[1]) * 365 * ONE_DAY_MILLISECONDS)
    if (!date && /半年前/.test(text)) date = new Date(now.getTime() - 180 * ONE_DAY_MILLISECONDS)
    if (!date && /^昨天(?:\s+\d{1,2}:\d{2})?/.test(text)) date = parseYesterday(text, now)
    if (!date) date = parseAbsoluteCommentTime(text, now)
  }
  if (!date || Number.isNaN(date.getTime())) return null
  const age = now.getTime() - date.getTime()
  if (age < 0 || age > maxAgeDays * ONE_DAY_MILLISECONDS) return null
  // 相对时间只有分钟或小时精度，按页面显示精度归一化，避免循环间隔造成重复键。
  if (/(?:小时前)/.test(text)) date.setMinutes(0, 0, 0)
  else if (/(?:天前|周前|个月前|月前|年前|半年前)/.test(text)) date.setHours(0, 0, 0, 0)
  else if (/(?:刚刚|片刻前|秒前|分钟前)/.test(text)) date.setSeconds(0, 0)
  return date
}

/** 解析“昨天 HH:mm”等相对日期，并保留页面提供的时分。 */
function parseYesterday(text, now) {
  const date = new Date(now)
  date.setDate(date.getDate() - 1)
  const time = text.match(/(\d{1,2}):(\d{2})/)
  if (time) date.setHours(Number(time[1]), Number(time[2]), 0, 0)
  else date.setTime(now.getTime() - ONE_DAY_MILLISECONDS)
  return date
}

/** 解析带日期的评论时间，无年份时按当前年份并处理跨年。 */
function parseAbsoluteCommentTime(text, now) {
  const normalized = text.replace(/[年/.]/g, '-').replace(/月/g, '-').replace(/日/g, ' ').trim()
  const match = normalized.match(/(?:(\d{4})-)?(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/)
  if (!match) return null
  const explicitYear = !!match[1]
  const year = Number(match[1] || now.getFullYear())
  const date = new Date(year, Number(match[2]) - 1, Number(match[3]), Number(match[4] || 0), Number(match[5] || 0), 0, 0)
  if (!explicitYear && date.getTime() > now.getTime()) date.setFullYear(date.getFullYear() - 1)
  return date
}

/** 定位作品详情浮层，所有评论解析限制在该容器内。 */
function findDetailRoot() {
  const roots = Array.from(document.querySelectorAll('[data-e2e="modal-video-container"], #dy-modal-video-container-search_multi_modal, [role="dialog"], [data-e2e="video-detail"], [data-e2e="detail-modal"], [class*="detail-modal"], [class*="video-detail"], [class*="modal-container"]'))
    .filter(isVisible)
  const semantic = roots.find((root) => root.querySelector('[data-e2e*="comment"], [class*="comment"]'))
  if (semantic) return semantic
  if (getModalWorkId() || /^\/(video|note)\/\d+/.test(location.pathname)) return roots[0] || document.body
  return null
}

/** 在详情范围内定位评论列表或评论区域。 */
function findCommentRegion(root) {
  if (!root) return null
  const selectors = [
    '[data-e2e="comment-list"]',
    '[data-e2e*="comment-list"]',
    '[class*="comment-list"]',
    '[class*="CommentList"]',
    '[data-e2e*="comment"]',
    '[class*="comment"]'
  ]
  const candidates = queryAll(root, selectors).filter((element) => isVisible(element) && (findCommentItems(element).length > 0 || /评论/.test(cleanText(element.textContent))))
  return candidates.sort((left, right) => scoreCommentRegion(right) - scoreCommentRegion(left))[0] || null
}

/** 综合评论项数量和滚动能力选择最可靠的评论列表容器。 */
function scoreCommentRegion(element) {
  const itemCount = findCommentItems(element).length
  const scrollScore = element.scrollHeight > element.clientHeight ? 20 : 0
  return itemCount * 10 + scrollScore - Math.min(cleanText(element.textContent).length / 1000, 20)
}

/** 提取评论项，优先使用语义属性并通过时间和用户结构过滤误匹配节点。 */
function findCommentItems(root) {
  if (!root) return []
  const selectors = [
    '[data-e2e="comment-item"]',
    '[data-e2e*="comment-item"]',
    '[data-comment-id]',
    '[class*="comment-item"]',
    '[class*="CommentItem"]'
  ]
  let items = queryAll(root, selectors).filter((element) => isVisible(element) && !!readCommentTimeText(element))
  if (!items.length) {
    items = Array.from(root.querySelectorAll('div, li')).filter((element) => {
      if (!isVisible(element) || !readCommentTimeText(element)) return false
      return !!element.querySelector('a[href*="/user/"], [class*="nickname"], [class*="user-name"], [data-e2e*="comment-user"]')
    })
  }
  return uniqueBy(items, (element) => buildCommentFallbackKey(element))
    .filter((element) => !items.some((other) => other !== element && element.contains(other) && buildCommentFallbackKey(element) === buildCommentFallbackKey(other)))
}

/** 从评论项文本或语义节点读取原始评论时间。 */
function readCommentTimeText(item) {
  const direct = readFirstText(item, [
    '[data-e2e*="comment-time"]',
    'time',
    '[class*="comment-time"]',
    '[class*="CommentTime"]',
    '[class*="time"]'
  ])
  const candidates = [direct, ...String(item.innerText || item.textContent || '').split('\n').map(cleanText)]
  return candidates.find((text) => isCommentTimeText(text)) || ''
}

/** 判断文本是否符合支持的抖音评论时间格式。 */
function isCommentTimeText(text) {
  const value = cleanText(text)
  return /(?:刚刚|片刻前|\d+秒前|\d+分钟前|\d+小时前|\d+(?:天|周|个月|月|年)前|半年前|昨天(?:\s+\d{1,2}:\d{2})?|\d{1,4}[-年/.]\d{1,2}[-月/.]\d{1,2}(?:日)?(?:\s+\d{1,2}:\d{2})?|\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2}:\d{2})?)/.test(value)
}

/** 提取评论正文，优先读取语义内容节点并剔除操作文字。 */
function readCommentContent(item, commenterName, timeText) {
  const semantic = readFirstText(item, [
    '[data-e2e*="comment-content"]',
    '[data-e2e*="comment-text"]',
    '[class*="comment-content"]',
    '[class*="CommentContent"]',
    '[class*="comment-text"]'
  ])
  if (semantic && semantic !== commenterName && !isCommentTimeText(semantic)) return semantic

  const lines = String(item.innerText || item.textContent || '').split('\n').map(cleanText).filter(Boolean)
  const ignored = new Set([commenterName, timeText, '回复', '点赞', '展开', '收起', '作者赞过'])
  return lines.filter((line) => {
    if (ignored.has(line) || isCommentTimeText(line)) return false
    if (/^(?:回复|查看)\s*\d*\s*条/.test(line)) return false
    if (/^\d+(?:\.\d+)?[万千wW]?$/.test(line)) return false
    return line.length > 0
  }).sort((left, right) => right.length - left.length)[0] || ''
}

/** 抖音搜索页源码未提供可靠评论ID，此方法保留为空以避免误用tooltip等页面节点ID。 */
function readCommentId(item) {
  return ''
}

/** 读取评论点赞数，无法识别时返回零。 */
function readCommentLikeCount(item) {
  const selectors = [
    '[data-e2e*="comment-like"]',
    '[aria-label*="点赞"]',
    '[class*="like-count"]',
    '[class*="digg"]'
  ]
  const texts = queryAll(item, selectors).map((element) => cleanText(element.getAttribute('aria-label') || element.textContent))
  for (const text of texts) {
    const countMatch = text.match(/^(\d+(?:\.\d+)?[万千wW]?)$/) || text.match(/(?:点赞|赞)\s*(\d+(?:\.\d+)?[万千wW]?)/)
    if (countMatch) return parseCount(countMatch[1])
  }
  const lineTexts = String(item.innerText || item.textContent || '').split('\n').map(cleanText)
  for (const text of lineTexts) {
    const labelMatch = text.match(/(?:点赞|赞)\s*(\d+(?:\.\d+)?[万千wW]?)/)
    if (labelMatch) return parseCount(labelMatch[1])
  }
  return 0
}

/** 定位评论区自身或其有限层级父节点中的可滚动容器。 */
function findScrollableCommentContainer(region) {
  if (isVisible(region) && isScrollable(region)) return region
  let current = region.parentElement
  for (let depth = 0; current && depth < 12; depth += 1, current = current.parentElement) {
    if (isVisible(current) && isScrollable(current)) return current
  }
  const descendants = Array.from(region.querySelectorAll('div, ul, section, main'))
    .filter((element) => isVisible(element) && isScrollable(element))
  if (descendants.length) {
    return descendants.sort((left, right) => {
      const leftScore = findCommentItems(left).length * 1000 + Math.min(left.clientHeight, 1000)
      const rightScore = findCommentItems(right).length * 1000 + Math.min(right.clientHeight, 1000)
      return rightScore - leftScore
    })[0]
  }
  return null
}

/** 判断节点是否具备真实纵向滚动空间。 */
function isScrollable(element) {
  if (!element || element.scrollHeight <= element.clientHeight + 4) return false
  const overflowY = getComputedStyle(element).overflowY
  return /auto|scroll|overlay/.test(overflowY)
}

/** 推动评论区域加载下一批评论：优先CDP真实滚轮，失败时回退原合成滚动逻辑。 */
async function scrollCommentContainer(element, region) {
  const target = element || region
  if (!target) return { scrollHeight: 0, atBottom: false }
  const beforeTop = element?.scrollTop || 0
  const beforeHeight = element?.scrollHeight || 0
  const rect = target.getBoundingClientRect()
  const wheelX = rect.left + rect.width * randomRatio()
  const wheelY = rect.top + rect.height * randomRatio()
  const deltaY = Math.max(rect.height * 0.82, 420)
  // 真实滚轮事件由浏览器内核派发，可触发抖音虚拟列表的滚动监听。
  const real = await requestRealInput('wheel', { x: wheelX, y: wheelY, deltaY })
  if (!real) {
    // 兜底：原合成指针滑动、滚轮事件与直接修改scrollTop的三重逻辑。
    const startX = Math.max(rect.left + Math.min(rect.width / 2, 120), 20)
    const startY = Math.max(Math.min(rect.bottom - 40, window.innerHeight - 40), 120)
    const endY = Math.max(rect.top + 70, 70)
    dispatchPointerEvent(target, 'pointerdown', startX, startY)
    dispatchPointerEvent(target, 'pointermove', startX, endY)
    dispatchPointerEvent(target, 'pointerup', startX, endY)
    target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, deltaMode: 0 }))
    if (element) {
      const distance = Math.max(Math.floor(element.clientHeight * 0.82), 420)
      element.scrollTop = Math.min(element.scrollTop + distance, element.scrollHeight)
      element.dispatchEvent(new Event('scroll', { bubbles: true }))
    } else {
      const lastComment = findCommentItems(region).slice(-1)[0]
      lastComment?.scrollIntoView?.({ block: 'end', behavior: 'auto' })
    }
  }
  await sleep(randomBetween(240, 380))
  const moved = !!element && element.scrollTop > beforeTop + 1
  const atBottom = !element || element.scrollTop + element.clientHeight >= element.scrollHeight - 4
  return { moved, scrollHeight: beforeHeight, atBottom }
}

/** 发送滑动所需的指针与鼠标事件，兼容抖音虚拟评论列表。 */
function dispatchPointerEvent(element, type, clientX, clientY) {
  const options = { bubbles: true, cancelable: true, clientX, clientY, pointerId: 1, pointerType: 'touch', isPrimary: true }
  if (typeof PointerEvent === 'function') element.dispatchEvent(new PointerEvent(type, options))
  const mouseType = type === 'pointerdown' ? 'mousedown' : type === 'pointermove' ? 'mousemove' : 'mouseup'
  element.dispatchEvent(new MouseEvent(mouseType, options))
}

/** 将搜索页按视口分段下滑并等待新卡片挂载。 */
async function scrollSearchPage() {
  const scrolling = document.scrollingElement || document.documentElement
  const previousTop = window.scrollY || scrolling.scrollTop || 0
  const previousHeight = scrolling.scrollHeight
  // 分段下滑一个视口高度，保持瀑布流从上到下的发现顺序，避免直接跳到底部触发虚拟列表重排。
  const step = Math.max(420, Math.floor(window.innerHeight * 0.82))
  const targetTop = Math.min(Math.max(0, previousHeight - window.innerHeight), previousTop + step)
  window.scrollTo({ top: targetTop, behavior: 'auto' })
  await waitForCondition(() => (window.scrollY || scrolling.scrollTop || 0) > previousTop + 8 || scrolling.scrollHeight > previousHeight, 2200)
  await sleep(700)
}

/** 关闭作品详情，并确认返回最初的搜索路径和查询参数。 */
async function restoreSearchPage(sourceUrl) {
  if (isSourcePageRestored(sourceUrl)) return
  const closeButton = findDetailCloseButton()
  if (closeButton) await simulateClick(closeButton)
  let restored = await waitForCondition(() => isSourcePageRestored(sourceUrl), 2500)
  if (!restored && /^\/(video|note)\/\d+/.test(location.pathname)) {
    history.back()
    restored = await waitForCondition(() => isSourcePageRestored(sourceUrl), 4000)
  }
  if (!restored) {
    // 优先CDP真实按键关闭详情，失败时回退合成键盘事件。
    const real = await requestRealInput('key', { key: 'Escape' })
    if (!real) document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', code: 'Escape', keyCode: 27 }))
    restored = await waitForCondition(() => isSourcePageRestored(sourceUrl), 2000)
  }
  if (!restored) {
    const retryButton = findDetailCloseButton()
    if (retryButton) await simulateClick(retryButton)
    restored = await waitForCondition(() => isSourcePageRestored(sourceUrl), 1800)
  }
  if (!restored) throw new Error('作品详情关闭失败，请手动关闭当前详情后重试')
  await sleep(350)
}

/** 点击误打开的非目标详情，避免广告或错误点击残留在页面上。 */
async function closeUnexpectedDetail() {
  if (!hasVisibleWorkModal() && !getModalWorkId() && !/^\/(video|note)\/\d+/.test(location.pathname)) return
  const closeButton = findDetailCloseButton()
  if (closeButton) await simulateClick(closeButton)
  await waitForCondition(() => !hasVisibleWorkModal() && !getModalWorkId(), 1800)
}

/** 定位详情浮层关闭按钮，避免点击评论区自身按钮。 */
function findDetailCloseButton() {
  const selectors = [
    '[data-e2e="modal-video-container"] .o7hAjQkB',
    '#dy-modal-video-container-search_multi_modal .o7hAjQkB',
    '[data-e2e="modal-video-container"] .YTbAaMXT',
    '[data-e2e="modal-close-inner-button"]',
    '[data-e2e="video-close"]',
    '[aria-label="关闭"]',
    '[class*="close"] button',
    'button[class*="close"]'
  ]
  return queryAll(document, selectors).find(isVisible) || findTopLeftModalCloseButton()
}

/** 通过全屏详情左上角位置识别无语义属性的叉号按钮。 */
function findTopLeftModalCloseButton() {
  const modal = queryAll(document, ['[data-e2e="modal-video-container"]', '#dy-modal-video-container-search_multi_modal']).find(isVisible)
  if (!modal) return null
  const candidates = Array.from(modal.querySelectorAll('button, [role="button"], div')).filter((element) => {
    if (!isVisible(element) || !isInViewport(element) || !element.querySelector('svg')) return false
    const rect = element.getBoundingClientRect()
    return rect.left >= 0 && rect.top >= 0 && rect.left < 160 && rect.top < 160 && rect.width >= 28 && rect.width <= 120 && rect.height >= 28 && rect.height <= 120
  })
  return candidates.sort((left, right) => {
    const leftRect = left.getBoundingClientRect()
    const rightRect = right.getBoundingClientRect()
    return leftRect.left + leftRect.top + leftRect.width - rightRect.left - rightRect.top - rightRect.width
  })[0] || null
}

/** 判断当前页面已恢复到原搜索地址且详情浮层不可见。 */
function isSourcePageRestored(sourceUrl) {
  try {
    const source = new URL(sourceUrl)
    const current = new URL(location.href)
    return current.pathname.replace(/\/$/, '') === source.pathname.replace(/\/$/, '') &&
      !current.searchParams.has('modal_id') &&
      !hasVisibleWorkModal()
  } catch (error) {
    return false
  }
}

/** 判断目标作品的详情是否已经真实打开。 */
function isWorkDetailOpen(workId) {
  if (getModalWorkId() === String(workId)) return true
  if (new RegExp('/(?:video|note)/' + workId + '(?:[/?#]|$)').test(location.href)) return true
  const modalWorkId = getVisibleModalWorkId()
  return modalWorkId === String(workId)
}

/** 读取全屏详情当前可见作品的唯一 ID，防止误把广告弹层当成目标作品。 */
function getVisibleModalWorkId() {
  const modal = queryAll(document, ['[data-e2e="modal-video-container"]', '#dy-modal-video-container-search_multi_modal']).find(isVisible)
  if (!modal) return ''
  const values = queryAll(modal, [
    '[data-e2e="feed-video"]',
    '[data-e2e="video-info"]',
    '[data-e2e-vid]',
    '[data-e2e-aweme-id]'
  ]).filter((element) => isVisible(element) && isInViewport(element)).flatMap((element) => [element.getAttribute('data-e2e-vid'), element.getAttribute('data-e2e-aweme-id'), element.getAttribute('data-aweme-id')])
  return values.map(cleanText).find((value) => /^\d{10,}$/.test(value)) || ''
}

/** 判断抖音全屏作品详情容器当前是否可见。 */
function hasVisibleWorkModal() {
  return queryAll(document, [
    '[data-e2e="modal-video-container"]',
    '#dy-modal-video-container-search_multi_modal'
  ]).some(isVisible)
}

/** 获取当前详情地址中的 modal_id。 */
function getModalWorkId() {
  try {
    return new URL(location.href).searchParams.get('modal_id') || ''
  } catch (error) {
    return ''
  }
}

/** 从卡片属性、ID或作品链接中提取作品 ID。 */
function extractWorkIdFromNode(node) {
  let current = node
  for (let depth = 0; current && depth < 6; depth++, current = current.parentElement) {
    const awemeId = cleanText(current.getAttribute?.('data-aweme-id'))
    if (/^\d{10,}$/.test(awemeId)) return awemeId
    const idMatch = String(current.id || '').match(/(?:waterfall_item_)?(\d{10,})/)
    if (idMatch) return idMatch[1]
    const hrefId = extractWorkId(current.getAttribute?.('href'))
    if (hrefId) return hrefId
  }
  const target = node.querySelector?.('[data-aweme-id], [href*="modal_id="], [href*="/note/"], [href*="/video/"]')
  return cleanText(target?.getAttribute('data-aweme-id')) || extractWorkId(target?.getAttribute('href'))
}

/** 从抖音作品链接中提取作品 ID。 */
function extractWorkId(value) {
  const text = String(value || '')
  try {
    const modalId = new URL(text, location.origin).searchParams.get('modal_id')
    if (/^\d+$/.test(modalId || '')) return modalId
  } catch (error) {
    // 地址解析失败后继续使用正则提取作品 ID。
  }
  const match = text.match(/\/(?:note|video)\/(\d+)/) || text.match(/waterfall_item_(\d+)/)
  return match ? match[1] : ''
}

/** 规范抖音作品链接并拒绝站外地址。 */
function normalizeWorkUrl(href) {
  if (!href) return ''
  try {
    const url = new URL(href, location.origin)
    if (!/(^|\.)douyin\.com$/.test(url.hostname)) return ''
    return /^\/(note|video)\//.test(url.pathname) || url.searchParams.has('modal_id') ? url.href : ''
  } catch (error) {
    return ''
  }
}

/** 从搜索卡片读取标题，兼容附件中的瀑布流结构。 */
function readCardTitle(node) {
  const semantic = readFirstText(node, ['[data-feed-ad-click-refer="title"]', '[data-e2e*="title"]', 'img[alt]', '[class*="title"]'])
  if (semantic && semantic !== '图文') return semantic.slice(0, 1000)
  const lines = String(node.innerText || node.textContent || '').split('\n').map(cleanText).filter(Boolean)
  return lines.filter((line) => line !== '图文' && !line.startsWith('@') && !isCardMetaText(line))
    .sort((left, right) => right.length - left.length)[0]?.slice(0, 1000) || ''
}

/** 从搜索卡片读取作者昵称。 */
function readCardAuthor(node) {
  const semantic = readFirstText(node, ['[data-e2e*="author"]', '[class*="author"]', '[class*="user-name"]', '[class*="nickname"]', 'a[href*="/user/"]'])
  if (semantic) return normalizeAuthorName(semantic)
  const line = String(node.innerText || node.textContent || '').split('\n').map(cleanText).find((text) => text.startsWith('@'))
  return normalizeAuthorName(line)
}

/** 移除搜索卡片作者行中的 @ 符号和同行发布时间。 */
function normalizeAuthorName(value) {
  return cleanText(value).replace(/^@/, '').split(/\s*·\s*/)[0].slice(0, 300)
}

/** 排除卡片中的互动量、时长和发布时间等元数据。 */
function isCardMetaText(text) {
  return /^\d+(?:\.\d+)?[万千wW]?$/.test(text) || /^\d{1,2}:\d{2}$/.test(text) || /^·/.test(text) || /^(?:\d+[天小时分钟]前|\d+月\d+日)$/.test(text)
}

/** 判断详情是否明确显示没有评论。 */
function hasNoCommentText(root) {
  if (!root) return false
  return Array.from(root.querySelectorAll('div, span, p')).some((element) => {
    const text = cleanText(element.innerText || element.textContent)
    return text.length <= 60 && isVisible(element) && isInViewport(element) && /暂无评论|还没有评论|评论为空|快来抢沙发/.test(text)
  })
}

/** 判断评论区是否已加载到底。 */
function hasCommentEndText(root) {
  if (!root) return false
  const rootText = cleanText(root.innerText || root.textContent)
  if (rootText.length <= 30 && /(?:暂时没有更多评论|没有更多评论(?:了)?|暂无更多评论|已经到底(?:了)?|全部评论已加载)/.test(rootText)) return true
  return Array.from(root.querySelectorAll('div, span, p')).some((element) => {
    const text = cleanText(element.innerText || element.textContent)
    return text.length <= 30 && isVisible(element) && isInViewport(element) && /(?:暂时没有更多评论|没有更多评论(?:了)?|暂无更多评论|已经到底(?:了)?|全部评论已加载)/.test(text)
  })
}

/** 从多个选择器中读取首个可见且有效的文本。 */
function readFirstText(root, selectors) {
  if (!root) return ''
  for (const selector of selectors) {
    try {
      const element = Array.from(root.querySelectorAll(selector)).find((item) => isVisible(item) && cleanText(item.getAttribute?.('alt') || item.innerText || item.textContent))
      if (element) return cleanText(element.getAttribute('alt') || element.innerText || element.textContent)
    } catch (error) {
      // 单个兼容选择器失效时继续尝试后续选择器。
    }
  }
  return ''
}

/** 安全执行多组选取器并按节点去重。 */
function queryAll(root, selectors) {
  const values = []
  selectors.forEach((selector) => {
    try {
      Array.from(root.querySelectorAll(selector)).forEach((element) => {
        if (!values.includes(element)) values.push(element)
      })
    } catch (error) {
      // 页面类名变化导致单个选择器非法时不影响其余兜底逻辑。
    }
  })
  return values
}

/** 判断元素是否实际显示。 */
function isVisible(element) {
  if (!element) return false
  const style = getComputedStyle(element)
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0' && element.getClientRects().length > 0
}

/** 判断节点是否位于当前可视区域，避免操作轮播中屏幕外的作品。 */
function isInViewport(element) {
  if (!element) return false
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < window.innerWidth && rect.top < window.innerHeight
}

/** 模拟完整鼠标操作：优先请求后台通过CDP注入真实点击，失败时回退合成事件保证功能不中断。 */
async function simulateClick(element) {
  element.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'auto' })
  await sleep(120)
  const rect = element.getBoundingClientRect()
  // 真实点击落在元素内部随机位置，避免永远命中几何中心暴露机器特征。
  const real = await requestRealInput('click', {
    x: rect.left + rect.width * randomRatio(),
    y: rect.top + rect.height * randomRatio()
  })
  if (real) {
    await sleep(randomBetween(150, 280))
    return
  }
  // 兜底：调试器不可用（如DevTools已打开）时沿用原合成事件逻辑。
  const options = { bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }
  if (typeof PointerEvent === 'function') element.dispatchEvent(new PointerEvent('pointerdown', options))
  element.dispatchEvent(new MouseEvent('mousedown', options))
  if (typeof PointerEvent === 'function') element.dispatchEvent(new PointerEvent('pointerup', options))
  element.dispatchEvent(new MouseEvent('mouseup', options))
  element.click()
  await sleep(180)
}

/** 模拟鼠标移入筛选入口：优先CDP真实移动鼠标，失败时回退合成悬停事件。 */
async function simulateHover(element) {
  if (!element) return
  element.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'auto' })
  await sleep(120)
  const rect = element.getBoundingClientRect()
  const real = await requestRealInput('hover', {
    x: rect.left + rect.width * randomRatio(),
    y: rect.top + rect.height * randomRatio()
  })
  if (real) {
    await sleep(randomBetween(320, 480))
    return
  }
  // 兜底：原合成悬停事件逻辑，兼容抖音通过 mouseover/mouseenter 打开悬浮筛选面板。
  const options = {
    bubbles: true,
    cancelable: true,
    view: window,
    relatedTarget: null,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2
  }
  if (typeof PointerEvent === 'function') {
    element.dispatchEvent(new PointerEvent('pointerover', options))
    element.dispatchEvent(new PointerEvent('pointermove', options))
    element.dispatchEvent(new PointerEvent('pointerenter', { ...options, bubbles: false }))
  }
  element.dispatchEvent(new MouseEvent('mouseover', options))
  element.dispatchEvent(new MouseEvent('mousemove', options))
  element.dispatchEvent(new MouseEvent('mouseenter', { ...options, bubbles: false }))
  element.focus?.({ preventScroll: true })
  await sleep(350)
}

/** 请求后台通过CDP执行真实输入动作，失败返回null由调用方回退合成事件。 */
async function requestRealInput(action, payload) {
  try {
    const result = await sendRuntimeMessage('DOUYIN_JIELIU_REAL_INPUT', { action, ...payload })
    return result?.ok === true ? result : null
  } catch (error) {
    return null
  }
}

/** 生成0.3至0.7之间的随机比例，用于元素内部随机取点。 */
function randomRatio() {
  return 0.3 + Math.random() * 0.4
}

/** 生成闭区间内的随机整数，用于等待时长随机化。 */
function randomBetween(min, max) {
  return Math.floor(min + Math.random() * (max - min + 1))
}

/** 轮询等待页面状态满足条件，并支持用户中途停止。 */
async function waitForCondition(predicate, timeout) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeout) {
    try {
      if (predicate()) return true
    } catch (error) {
      // 页面切换期间节点可能暂时失效，继续等待下一次渲染。
    }
    if (activeTask?.stopped) return false
    await sleep(250)
  }
  return false
}

/** 向后台发送消息并返回后台响应。 */
async function sendRuntimeMessage(type, payload) {
  return chrome.runtime.sendMessage({ type, payload })
}

/** 更新后台保存的进度数据。 */
async function reportProgress(task, message, currentWorkTitle = '') {
  return sendRuntimeMessage('DOUYIN_JIELIU_PROGRESS', {
    runId: task.runId,
    progress: {
      discoveredWorkCount: task.works.size,
      processedWorkCount: task.processedCount,
      currentWorkTitle,
      errorCount: task.errorCount,
      adSkippedCount: Number(task.adSkippedCount || 0),
      message,
      commentAgeDays: task.commentAgeDays,
      autoLoop: task.autoLoop,
      workBatchMin: task.workBatchMin,
      workBatchMax: task.workBatchMax,
      loopIntervalMinSeconds: task.loopIntervalMinSeconds,
      loopIntervalMaxSeconds: task.loopIntervalMaxSeconds,
      workBatchSize: task.workBatchSize,
      loopIntervalSeconds: task.loopIntervalSeconds
    }
  })
}

/** 判断传入任务仍是当前页面唯一有效任务。 */
function isTaskActive(task) {
  return !!task && activeTask === task && !task.stopped
}

/** 规范搜索关键词配置：清理空白、去重并限制数量，为空时回退到默认关键词。 */
function buildSearchKeywords(value) {
  const source = Array.isArray(value) ? value : []
  const keywords = Array.from(new Set(source.map((item) => cleanText(item)).filter(Boolean))).slice(0, 60)
  return keywords.length ? keywords : DEFAULT_SEARCH_KEYWORDS.slice()
}

/** 规范筛选排序配置，仅接受插件支持的三个选项。 */
function buildSortOrder(value) {
  const order = cleanText(value)
  return SORT_OPTIONS.includes(order) ? order : DEFAULT_SORT_ORDER
}

/** 规范搜索范围配置，只接受“不限/还未看过/随机”三项，默认不限。 */
function buildSearchScope(value) {
  const scope = cleanText(value)
  return SEARCH_SCOPE_OPTIONS.includes(scope) ? scope : DEFAULT_SEARCH_SCOPE
}

/** 规范发布时间筛选配置，只接受“不限/一天内/一周内/半年内/随机”，默认不限。 */
function buildPublishTime(value) {
  const publishTime = cleanText(value)
  return PUBLISH_TIME_OPTIONS.includes(publishTime) ? publishTime : DEFAULT_PUBLISH_TIME
}

/** 规范每日采集起止时间配置，保证结束时间大于开始时间。 */
function buildWorkHours(payload) {
  const workStartHour = normalizeRangeInteger(payload.workStartHour, 0, 23, DEFAULT_WORK_START_HOUR)
  const workEndHour = normalizeRangeInteger(payload.workEndHour, 1, 24, DEFAULT_WORK_END_HOUR)
  return { workStartHour, workEndHour: Math.max(workEndHour, workStartHour + 1) }
}

/** 将小时数值转换为 HH:00 可读文案，24点输出 24:00。 */
function formatHour(hour) {
  return hour >= 24 ? '24:00' : String(hour).padStart(2, '0') + ':00'
}

/** 将中文互动量转换为非负整数。 */
function parseCount(value) {
  const text = cleanText(value).replace(/,/g, '')
  const number = parseFloat(text)
  if (Number.isNaN(number)) return 0
  if (/万|w/i.test(text)) return Math.round(number * 10000)
  if (/千/.test(text)) return Math.round(number * 1000)
  return Math.max(0, Math.round(number))
}

/** 格式化本地评论时间。 */
function formatDateTime(date) {
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
}

/** 补齐两位数字格式。 */
function pad(value) {
  return String(value).padStart(2, '0')
}

/** 清理文本中的不可见字符和多余空白。 */
function cleanText(value) {
  return String(value || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim()
}

/** 按指定键去重并保持原顺序。 */
function uniqueBy(values, keyGetter) {
  const seen = new Set()
  return values.filter((value) => {
    const key = keyGetter(value)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 规范评论时间范围，只接受页面提供的七个固定选项。 */
function normalizeCommentAgeDays(value) {
  const number = Number(value)
  return COMMENT_AGE_OPTIONS.includes(number) ? number : 1
}

/** 创建每轮作品数和循环间隔配置，并在每轮开始时生成随机值。 */
function buildLoopSettings(payload) {
  const workBatchRange = normalizeRange(payload.workBatchMin, payload.workBatchMax, payload.workBatchSize, WORK_BATCH_MIN_LIMIT, WORK_BATCH_MAX_LIMIT, DEFAULT_WORK_BATCH_MIN, DEFAULT_WORK_BATCH_MAX)
  const loopIntervalRange = normalizeRange(payload.loopIntervalMinSeconds, payload.loopIntervalMaxSeconds, payload.loopIntervalSeconds, LOOP_INTERVAL_MIN_LIMIT, LOOP_INTERVAL_MAX_LIMIT, DEFAULT_LOOP_INTERVAL_MIN, DEFAULT_LOOP_INTERVAL_MAX)
  return {
    workBatchMin: workBatchRange.min,
    workBatchMax: workBatchRange.max,
    loopIntervalMinSeconds: loopIntervalRange.min,
    loopIntervalMaxSeconds: loopIntervalRange.max,
    workBatchSize: randomBetween(workBatchRange.min, workBatchRange.max),
    loopIntervalSeconds: randomBetween(loopIntervalRange.min, loopIntervalRange.max)
  }
}

/** 在自动循环每轮开始时重新抽取作品上限和等待间隔，确保不沿用上一轮的值。 */
function randomizeCycleSettings(task) {
  task.workBatchSize = randomBetween(task.workBatchMin, task.workBatchMax)
  task.loopIntervalSeconds = randomBetween(task.loopIntervalMinSeconds, task.loopIntervalMaxSeconds)
}

/** 创建停留时长三档概率配置，默认70/20/10，剩余概率自动归入26至30秒档。 */
function buildStayProb(payload) {
  const low = normalizeRangeInteger(payload.stayProbLow, 0, 100, 70)
  const mid = normalizeRangeInteger(payload.stayProbMid, 0, 100 - low, 20)
  return { stayProbLow: low, stayProbMid: mid }
}

/** 按三档概率随机生成3至30秒的详情页停留时长。 */
function randomStaySeconds(task) {
  const roll = Math.random() * 100
  if (roll < task.stayProbLow) return randomBetween(3, 15)
  if (roll < task.stayProbLow + task.stayProbMid) return randomBetween(16, 25)
  return randomBetween(26, 30)
}

/** 评论拉取完成后补足详情页停留时间，拉取耗时超过目标时长时立即返回；进度中展示随机目标与拉取耗时便于核对概率。 */
async function stayInDetail(task, openedAt, title) {
  const targetSeconds = randomStaySeconds(task)
  const elapsedSeconds = Math.max(1, Math.round((Date.now() - openedAt) / 1000))
  const remainMilliseconds = targetSeconds * 1000 - (Date.now() - openedAt)
  if (remainMilliseconds <= 0 || !isTaskActive(task)) {
    // 拉取耗时已超过随机停留目标，按“以拉取时间为准”规则直接进入下一作品。
    await reportProgress(task, '评论拉取 ' + elapsedSeconds + ' 秒，已超随机停留目标 ' + targetSeconds + ' 秒，进入下一作品', title || '')
    return
  }
  await reportProgress(task, '评论拉取 ' + elapsedSeconds + ' 秒，补足停留至 ' + targetSeconds + ' 秒', title || '')
  await waitForTask(task, remainMilliseconds)
}

/** 规范配置范围，兼容旧版本只传入单值的情况。 */
function normalizeRange(minValue, maxValue, legacyValue, lowerLimit, upperLimit, defaultMin, defaultMax) {
  const hasMin = minValue !== undefined && minValue !== null && minValue !== ''
  const hasMax = maxValue !== undefined && maxValue !== null && maxValue !== ''
  if (!hasMin && !hasMax && legacyValue !== undefined && legacyValue !== null && legacyValue !== '') {
    const legacy = normalizeRangeInteger(legacyValue, lowerLimit, upperLimit, defaultMax)
    return { min: legacy, max: legacy }
  }
  let min = normalizeRangeInteger(minValue, lowerLimit, upperLimit, defaultMin)
  let max = normalizeRangeInteger(maxValue, lowerLimit, upperLimit, defaultMax)
  if (min > max) [min, max] = [max, min]
  return { min, max }
}

/** 将值限制为指定边界内的整数。 */
function normalizeRangeInteger(value, lowerLimit, upperLimit, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(upperLimit, Math.max(lowerLimit, Math.round(number)))
}

/** 将循环间隔秒数转换为侧边栏可读文案：小时段保留分钟精度，随机间隔的差异直观可见，避免全部四舍五入成“1 小时”。 */
function formatLoopInterval(seconds) {
  if (seconds < 60) return Math.round(seconds) + ' 秒'
  if (seconds < 3600) return Math.round(seconds / 60) + ' 分钟'
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.round((seconds % 3600) / 60)
  return minutes ? hours + ' 小时 ' + minutes + ' 分' : hours + ' 小时'
}

/**
 * 检测页面是否弹出了抖音安全验证（滑块/拼图弹窗）。
 * 识别特征：可见弹层中包含“拖动滑块/完成拼图/安全验证/验证码”提示文案；
 * 仅匹配可见节点（opacity/display 过滤），避免页面里隐藏的备用模板误报。
 */
function isCaptchaVisible() {
  const dialogs = document.querySelectorAll('div[role="dialog"], .captcha-container, [class*="captcha"], [id*="captcha"]')
  for (const node of dialogs) {
    if (!node || !isVisible(node)) continue
    const text = (node.textContent || '').replace(/\s+/g, '')
    if (/拖动滑块|完成拼图|安全验证|请完成验证|验证码/.test(text)) return true
  }
  return false
}

/** 转义 CSS 选择器中的动态作品 ID。 */
function cssEscape(value) {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(value)) : String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&')
}

/** 判断地址是否为抖音搜索页。 */
function isDouyinSearchUrl(url) {
  try {
    const parsed = new URL(url)
    return /(^|\.)douyin\.com$/.test(parsed.hostname) && /^\/(jingxuan\/)?search\//.test(parsed.pathname)
  } catch (error) {
    return false
  }
}

/** 异步等待指定毫秒数。 */
function sleep(milliseconds) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds))
}

/** 等待自动循环间隔，每秒检查用户是否点击停止；期间每10秒上报剩余时间倒计时，间隔长短一目了然。 */
async function waitForTask(task, milliseconds) {
  const endAt = Date.now() + Math.max(0, milliseconds)
  let lastReport = -1
  while (isTaskActive(task) && Date.now() < endAt) {
    if (!isAllowedCollectionTime()) {
      task.stopReason = '已到每日采集时间上限，任务自动结束，将在次日08:00自动开始'
      task.stopped = true
      break
    }
    // 倒计时提示：分钟级精度、10秒刷新一次（秒级刷新会让侧边栏高频闪烁），真实剩余时间实时可见
    const remainSeconds = Math.ceil((endAt - Date.now()) / 1000)
    if (Math.floor(remainSeconds / 10) !== lastReport) {
      lastReport = Math.floor(remainSeconds / 10)
      await reportProgress(task, task.waitMessage || ('剩余 ' + formatLoopInterval(remainSeconds)))
    }
    await new Promise((resolve) => {
      const waitMilliseconds = Math.min(1000, Math.max(0, endAt - Date.now()))
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        if (task.waitResolver === finish) task.waitResolver = null
        resolve()
      }
      const timer = window.setTimeout(finish, waitMilliseconds)
      task.waitResolver = finish
      if (!isTaskActive(task)) finish()
    })
  }
}

/** Read only the target account's own visible profile. Likes/privacy are not industry roles. */
async function checkPeerHomepage(payload) {
  const expected = normalizePeerHomepageUrl(payload.profileUrl)
  if (!expected || normalizePeerHomepageUrl(location.href) !== expected) return { result: 'skip', reason: 'identity-mismatch' }
  const ready = await waitForCondition(() => peerProfileChallenge() || normalizePeerHomepageUrl(location.href) !== expected || readPeerHomepageMeta() !== null, 15000)
  if (normalizePeerHomepageUrl(location.href) !== expected) return { result: 'skip', reason: 'identity-mismatch' }
  if (peerProfileChallenge()) return { result: 'skip', reason: 'captcha' }
  if (!ready) return { result: 'skip', reason: 'homepage-timeout' }
  // Give the identity section a bounded hydration interval before sampling it again.
  await new Promise(resolve => window.setTimeout(resolve, 600))
  if (normalizePeerHomepageUrl(location.href) !== expected) return { result: 'skip', reason: 'identity-mismatch' }
  if (peerProfileChallenge()) return { result: 'skip', reason: 'captcha' }
  const meta = readPeerHomepageMeta()
  if (!meta) return { result: 'skip', reason: 'profile-missing' }
  if (meta.private) return { result: 'skip', reason: 'private' }
  return { result: 'profile', profileUrl: expected, profile: { name: meta.name, bio: meta.bio, works: meta.works } }
}
function normalizePeerHomepageUrl(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === 'www.douyin.com' && !url.username && !url.password && !url.port && /^\/user\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) ? url.origin + url.pathname.replace(/\/$/, '') : '' } catch { return '' }
}
function peerProfileChallenge() {
  return Array.from(document.querySelectorAll('[id*="captcha"],[class*="captcha"],[data-e2e="captcha"],[data-testid="captcha"]')).some(isVisible)
}
/** Scope evidence to the owner identity section and the owner's published work list. */
function readPeerHomepageMeta() {
  const excluded = '[data-e2e="im-dialog"],[data-e2e="comment-item"],aside,nav,[role="dialog"]'
  const visible = selector => Array.from(document.querySelectorAll(selector)).filter(isVisible).filter(node => !node.closest(excluded))
  const regions = visible('[data-e2e="user-info"]')
  const owners = visible('[data-e2e="user-title"],h1').filter(node => cleanText(node.textContent))
  if (regions.length !== 1 || owners.length !== 1) return null
  const region = regions[0], owner = owners[0]
  for (const node of [region,owner]) for (const attribute of ['data-sec-uid','sec-uid']) {
    const uid = cleanText(node.getAttribute(attribute))
    if (uid && 'https://www.douyin.com/user/' + uid !== normalizePeerHomepageUrl(location.href)) return null
  }
  const identityLinks = Array.from(region.querySelectorAll('a[href*="/user/"]')).map(node => normalizePeerHomepageUrl(node.href)).filter(Boolean)
  if (identityLinks.some(url => url !== normalizePeerHomepageUrl(location.href))) return null
  const bioNodes = Array.from(region.querySelectorAll('[data-e2e="user-signature"],[data-e2e="user-desc"],[data-e2e="user-bio"],[class*="signature"],[class*="userDesc"]')).filter(isVisible)
  const bio = Array.from(new Set(bioNodes.map(node => cleanText(node.textContent)).filter(Boolean))).join(' ').slice(0,1200)
  const workRoots = visible('[data-e2e="user-post-list"],[data-e2e="user-work-list"]')
  const works = workRoots.length === 1 ? Array.from(workRoots[0].querySelectorAll('[data-e2e="user-post-item-desc"],[data-e2e="video-desc"],[data-e2e="video-title"],a[href*="/video/"] [title]')).filter(isVisible).map(node => cleanText(node.getAttribute('title') || node.textContent)).filter(Boolean).slice(0,8).map(text => text.slice(0,180)) : []
  const privateText = cleanText(region.textContent) + ' ' + visible('[data-e2e="user-private"]').map(node => cleanText(node.textContent)).join(' ')
  return { name: cleanText(owner.textContent).slice(0,100), bio, works, private: /私密账号/.test(privateText) }
}

/** 解析获赞总数，兼容“获赞 2.2万”“获赞999”“获赞1.5w”等写法，找不到返回null。 */
function parseHomepageLikeCount(text) {
  const match = String(text || '').match(/获赞\s*([\d.]+)\s*(万|w|W)?/)
  if (!match) return null
  const value = Number.parseFloat(match[1])
  if (!Number.isFinite(value)) return null
  return match[2] ? Math.round(value * 10000) : Math.round(value)
}

/** 提取IP属地，如“IP属地：某地区”，找不到返回空串。 */
function parseHomepageIpRegion(text) {
  const match = String(text || '').match(/IP属地[:：]\s*([\u4e00-\u9fa5]{2,8})/)
  return match ? match[1] : ''
}

/** 提取抖音号，如“抖音号: dy_ab12”，标签与值分行显示时也能匹配，找不到返回空串。 */
function parseHomepageDouyinId(text) {
  const match = String(text || '').match(/抖音号[:：]?\s*\n?\s*([A-Za-z0-9_.\-]{3,40})/)
  return match ? match[1] : ''
}

/** 判断当前本地时间是否处于允许采集的时间窗口，窗口由插件配置传入，默认8点至24点。 */
function isAllowedCollectionTime(date = new Date(), startHour = activeTask?.workStartHour ?? DEFAULT_WORK_START_HOUR, endHour = activeTask?.workEndHour ?? DEFAULT_WORK_END_HOUR) {
  const hour = date.getHours()
  return hour >= startHour && hour < endHour
}
