'use strict'

const ui = Object.fromEntries([
    'sync', 'warning', 'metrics', 'map', 'detail', 'detail-kind', 'search',
    'filter', 'result-count', 'results', 'more', 'revision', 'source-dialog',
    'source-title', 'source-code'
].map(id => [id, document.getElementById(id)]))

const labels = {
    mountAll: '挂载原型',
    registerAll: '注册模块与房间',
    issueForRoom: '接入房间',
    registerCommonConstructions: '通用建筑规划',
    registerProduction: '生产配置',
    issueClaimRoomWatcher: '紫旗扩张监听',
    issueHarvestDepositWatcher: '黄旗 Deposit 监听',
    registerCustomConstructions: '房间建筑规划',
    registerStoreForRoom: '登记现有建筑',
    'A.timer.add': '定时器',
    issueDefendProc: '塔与房间防御',
    issueFillProc: '普通能量补给',
    issueBuildProc: '建筑施工',
    issuePaintProc: 'Rampart 标记',
    issueLabProc: '实验室',
    issueHarvestMineral: '矿物采收',
    issueRepairStructure: '建筑维修',
    issueCentralTransfer: '中心搬运',
    issueHarvestSource: 'Source 采能',
    issueQuickEnergyFill: '快速补能',
    issueFastUpgrade: '控制器升级',
    issueLinkManage: 'Link 调度',
    'M.issue': '市场',
    errorMapper: '错误映射',
    'ProcessModule.tick': '进程调度',
    'ApolloKernel.constructor': '内核初始化',
    'Timer.tick': '执行到期定时器',
    'CreepSpawnModule.constructor': '出生队列初始化',
    'PlanModule.visualize': '房间布局可视化',
    'ResourceModule.init': '资源账本初始化',
    ResourceModule: '资源账本',
    CreepModule: 'Creep 池',
    TransferModule: '搬运队列',
    PlanModule: '布局与施工信号',
    '模块初始化': '模块初始化'
}

const descriptions = {
    registerAll: '注册规划、单位型号与功能模块，挂起扩张和 Deposit 监听，并扫描已有 Spawn 的自有可见房间。',
    issueForRoom: '登记房间规划和现存建筑，再为房间安装各业务模块。紫旗扩张完成后，建造进程也会调用这里。',
    'ProcessModule.tick': '先评估 watcher。条件从假变真时唤醒指定的休眠进程，再按队列执行就绪进程。定时器由内核注册为第一个进程。',
    'ApolloKernel.constructor': '初始化进程调度、资源账本和定时器，并把定时器注册为首个进程。',
    'CreepSpawnModule.constructor': '为已有自有房间创建 Spawn 进程，也在 claimController 成功后为新房间创建 Spawn 进程。',
    'ResourceModule': '以信号量追踪结构资源和容量，为进程提供查询、预留、登记和归还接口。',
    'CreepModule': '按房间和型号维护 Creep 池，负责申请、归还与触发补员。',
    'TransferModule': '管理房间内和跨房间搬运队列，并支持中心搬运接管任务。',
    'PlanModule': '管理布局、建筑位置与建造进度信号，并提供房间规划可视化。',
    issueClaimRoomWatcher: '紫色 Flag 触发扩张，满足条件时选择支援房间，派发占领与建设流程。',
    issueHarvestDepositWatcher: '黄色 Flag 触发 Deposit 采集。监听器会检查目标与支援房间，再派采集单位返仓。',
    issueLinkManage: '接收采能侧、快速补能侧、升级侧和中心搬运侧传来的 Link 信息，协调能量传输。',
    issueFillProc: '按控制器等级选择采能补给或从存储设施取能补给。',
    issueLabProc: '为房间安装实验室反应、搬运与 Boost 相关进程。',
    'MarketModule.issue': '为房间安装库存维护、交易与订单管理进程。'
}

const schedulerRules = {
    OK: '同 tick 继续下一步',
    OK_STOP_CURRENT: '下一 tick 重跑当前步骤',
    OK_STOP_NEXT: '下一 tick 从下一步继续，或在末步结束',
    STOP_SLEEP: '休眠，唤醒后从头执行',
    timedSleep: '定时休眠，唤醒后重跑当前步骤',
    STOP_STUCK: '进入阻塞队列，唤醒后重跑当前步骤',
    STOP_ERR: '下一 tick 从步骤开头重启',
    OK_STOP_CUSTOM: '下一 tick 跳到指定标签'
}

let model
let symbols
let files
let selection
let revision
let resultLimit = 30
let expandedBoot = false

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char])

function unique(items) {
    return [...new Set(items.filter(Boolean))]
}

function targets(node, callback = false) {
    return unique(node?.calls.filter(call => call.deferred === callback).map(call => call.target) ?? [])
        .map(id => symbols.get(id))
}

function find(file, name) {
    return symbols.get(`${file}::${name}`)
}

function nodeButton(node, name = labels[node.name] ?? node.name, code = node.name) {
    return `<button type="button" class="node" data-node="${esc(node.id)}" aria-pressed="${selection === node.id}">
        <strong>${esc(name)}</strong><code>${esc(code)}</code></button>`
}

function nodeLink(id, label = symbols.get(id)?.name ?? id) {
    return `<button type="button" class="link-button" data-node="${esc(id)}">${esc(label)}</button>`
}

function sourceLink(file, line, title = `${file}:${line}`) {
    return `<button type="button" class="link-button loc" data-file="${esc(file)}" data-line="${line}">${esc(title)}</button>`
}

function lane(tone, title, description, contents) {
    return `<section class="lane" data-tone="${tone}"><div class="lane-heading"><h3>${title}</h3></div><p>${description}</p>${contents}</section>`
}

function renderMap() {
    const entry = symbols.get(model.entry)
    if (!entry) {
        ui.map.textContent = '在 src/main.ts 中找不到主入口。仍可通过源码索引查看已解析的模块。'
        return
    }
    const loop = symbols.get(model.loop)
    const boot = targets(entry)
    const registration = boot.find(node => node.name === 'registerAll')
    const registered = targets(registration)
    const room = registered.find(node => node.name === 'issueForRoom') ?? find('src/versions/beta/room.ts', 'issueForRoom')
    const roomCalls = room?.calls.filter(call => !call.deferred && (call.target || call.expression.startsWith('issue')))
        .filter(call => !['assertWithMsg', 'getFileNameAndLineNumber'].includes(call.expression)) ?? []
    const tick = targets(loop, true).find(node => node.name.endsWith('.tick'))
    const kernel = find('src/framework/apollo.ts', 'ApolloKernel.constructor')
    const timer = targets(kernel, true).find(node => node.name === 'Timer.tick')
    const tickNodes = [loop, ...targets(loop), tick, timer].filter(Boolean)
    const shared = [
        find('src/modules/plan.ts', 'PlanModule'),
        find('src/modules/creep.ts', 'CreepModule'),
        find('src/modules/creep.ts', 'CreepSpawnModule.constructor'),
        find('src/modules/transfer.ts', 'TransferModule'),
        find('src/framework/apollo.ts', 'ResourceModule'),
        kernel
    ].filter(Boolean)
    const roomNodes = roomCalls.map(call => {
        const target = symbols.get(call.target)
        return target ? nodeButton(target, labels[call.expression] ?? labels[target.name], call.expression) :
            sourceLink(room.file, call.line, call.expression)
    }).join('')
    const link = roomCalls.find(call => call.expression === 'issueLinkManage')
    const linkInputs = roomCalls.filter(call => call.result && link?.arguments?.some(arg => arg.includes(call.result)))

    ui.map.innerHTML =
        lane('boot', '全局重启', '入口装载后挂载原型、登记模块，并为满足条件的房间派发进程。',
            `<div class="track">${[entry, ...boot, ...registered.filter(node => node.name.endsWith('Watcher'))].map(node => nodeButton(node)).join('')}</div>
            ${registered.length ? `<button type="button" class="link-button lane-toggle" id="boot-toggle" aria-controls="boot-list" aria-expanded="${expandedBoot}">${expandedBoot ? '收起注册清单' : '展开注册清单'}</button>
            <div id="boot-list" class="track lane-list" ${expandedBoot ? '' : 'hidden'}>${registered.map(node => nodeButton(node)).join('')}</div>` : ''}`) +
        lane('room', '房间接入', '调用按入口中的源码顺序排列。进程启动后的执行由内核调度。',
            `${room ? `<div class="track">${nodeButton(room)}</div>` : ''}
            <div class="track lane-list">${roomNodes}</div>
            ${linkInputs.length ? `<p class="route">Link 输入来自 ${linkInputs.map(call => esc(labels[call.expression] ?? call.expression)).join('、')}。</p>` : ''}`) +
        lane('tick', '每 tick 调度', '监视器先检查唤醒条件，随后内核执行就绪队列中的定时器与业务进程。',
            `<div class="track">${tickNodes.map(node => nodeButton(node)).join('')}</div>`) +
        (shared.length ? `<section class="shared"><h3>共享模块</h3><div class="track">${shared.map(node => nodeButton(node)).join('')}</div></section>` : '')
}

function processDetails(node, proc) {
    const rows = proc.steps.map((step, i) => {
        const title = step.condition ? `条件跳转至 ${step.jump}` : step.label || `原子步骤 ${i + 1}`
        const meta = [step.actions.join(' · '), step.jumps.length ? `下一 tick 跳转至 ${step.jumps.join(' / ')}` : ''].filter(Boolean)
        return `<details><summary>${esc(title)} <span class="loc">L${step.line}</span></summary>
            ${meta.length ? `<p class="process-meta">${esc(meta.join(' · '))}</p>` : ''}
            <pre>${esc(step.code)}</pre>${sourceLink(node.file, step.line, '查看源码')}</details>`
    }).join('')
    return `<details><summary>${esc(proc.description || '进程')} <span class="loc">L${proc.line}</span></summary>
        <p class="process-meta">初始状态：${esc(proc.initial === 'true' ? '休眠' : proc.initial === 'false' ? '就绪' : proc.initial)}</p>
        ${rows || `<pre>${esc(proc.descriptor)}</pre>`}${sourceLink(node.file, proc.line, '查看创建位置')}</details>`
}

function callDetails(node) {
    const groups = new Map()
    for (const call of node.calls) {
        const key = `${call.expression}:${call.target}:${call.deferred}`
        if (!groups.has(key)) groups.set(key, { ...call, count: 0 })
        groups.get(key).count++
    }
    const entries = [...groups.values()].map(call => `<li>
        ${call.target ? nodeLink(call.target, call.expression) : `<code>${esc(call.expression)}</code>`}
        ${sourceLink(node.file, call.line, `L${call.line}`)}
        ${call.count > 1 ? `<span class="badge">×${call.count}</span>` : ''}
        ${call.deferred ? '<span class="badge">回调内</span>' : ''}
        ${call.result ? `<span class="loc">保存为 ${esc(call.result)}</span>` : ''}
        </li>`).join('')
    return entries ? `<details open><summary>调用 · ${groups.size}</summary><ul>${entries}</ul></details>` : ''
}

function renderDetail() {
    const node = symbols.get(selection)
    if (!node) {
        ui['detail-kind'].textContent = ''
        ui.detail.innerHTML = '<p>选择流程节点以查看详情。</p>'
        return
    }
    const isTick = node.name === 'ProcessModule.tick'
    ui['detail-kind'].textContent = node.kind === 'module' ? '模块' : node.kind === 'class' ? '类' : '源码符号'
    const branches = isTick ? node.branches.map(branch => {
        const token = branch.condition.match(/\b(?:OK(?:_STOP_\w+)?|STOP_\w+)\b/)?.[0]
        const rule = token === 'STOP_SLEEP' && branch.condition.includes('Array.isArray') ? 'timedSleep' : token
        return `<details><summary>${esc(schedulerRules[rule] ?? branch.condition)}</summary>
            <pre>${esc(branch.condition)}\n${esc(branch.code)}</pre>${sourceLink(node.file, branch.line, '查看分支')}</details>`
    }).join('') : ''
    const imports = node.kind === 'module' ? files.get(node.file)?.imports ?? [] : []
    const members = node.kind === 'class' || node.kind === 'module' ? model.symbols.filter(member =>
        member.file === node.file && member.id !== node.id &&
        (node.kind === 'module' ? !member.name.includes('.') : member.name.startsWith(`${node.name}.`))) : []
    ui.detail.innerHTML =
        `<h3>${esc(node.name)}</h3>${descriptions[node.name] ? `<p>${esc(descriptions[node.name])}</p>` : ''}
        <p>${sourceLink(node.file, node.line)}</p>` +
        (branches ? `<details open><summary>调度返回码</summary>${branches}</details>` : '') +
        (node.processes.length ? `<details open><summary>进程定义 · ${node.processes.length}</summary>${node.processes.map(proc => processDetails(node, proc)).join('')}</details>` : '') +
        (node.events.length ? `<details><summary>触发器与定时器 · ${node.events.length}</summary>${node.events.map(event =>
            `<details><summary>${esc(event.kind)} <span class="loc">L${event.line}</span></summary><pre>${esc(event.code)}</pre>${sourceLink(node.file, event.line, '查看源码')}</details>`).join('')}</details>` : '') +
        callDetails(node) +
        (node.inputs.length ? `<details><summary>被调用 · ${node.inputs.length}</summary><ul>${node.inputs.map(input => {
            const from = symbols.get(input.from)
            return `<li>${nodeLink(from.id)} ${sourceLink(from.file, input.line, `L${input.line}`)}</li>`
        }).join('')}</ul></details>` : '') +
        (imports.length ? `<details><summary>导入模块 · ${imports.length}</summary><ul>${imports.map(file => `<li>${nodeLink(files.get(file).id, file)}</li>`).join('')}</ul></details>` : '') +
        (members.length ? `<details><summary>源码符号 · ${members.length}</summary><ul>${members.map(member => `<li>${nodeLink(member.id)}</li>`).join('')}</ul></details>` : '')
}

function renderIndex() {
    if (!model) return
    const query = ui.search.value.trim().toLowerCase()
    const filter = ui.filter.value
    const matches = model.symbols.filter(node => {
        if (filter === 'process' && !node.processes.length) return false
        if (filter === 'event' && !node.events.length) return false
        if (filter === 'module' && node.kind !== 'module') return false
        const values = [node.name, node.file, labels[node.name], descriptions[node.name], ...node.processes.map(proc => proc.description)]
        return !query || values.some(value => value?.toLowerCase().includes(query))
    })
    ui['result-count'].textContent = `找到 ${matches.length} 项`
    ui.results.innerHTML = matches.slice(0, resultLimit).map(node =>
        `<button type="button" class="result" data-node="${esc(node.id)}"><span>${esc(node.kind === 'module' ? node.file : node.name)}</span>
        <span class="loc">${esc(node.kind === 'module' ? '模块初始化' : `${node.file}:${node.line}`)}${node.processes.length ? ` · ${node.processes.length} 个进程定义` : ''}</span></button>`).join('')
    ui.more.hidden = matches.length <= resultLimit
}

function selectNode(id, reveal) {
    selection = id
    for (const button of ui.map.querySelectorAll('[data-node]')) {
        button.setAttribute('aria-pressed', String(button.dataset.node === id))
    }
    renderDetail()
    const panel = ui.detail.closest('aside')
    ui.detail.scrollTop = 0
    if (reveal || window.matchMedia('(max-width: 900px)').matches) {
        panel.scrollIntoView({ block: 'start' })
    }
    ui.detail.querySelector('h3')?.setAttribute('tabindex', '-1')
    ui.detail.querySelector('h3')?.focus({ preventScroll: true })
}

async function showSource(file, line) {
    ui['source-title'].textContent = `${file}:${line}`
    ui['source-code'].textContent = '正在读取…'
    ui['source-dialog'].showModal()
    try {
        const response = await fetch(`/api/source?file=${encodeURIComponent(file)}`)
        if (!response.ok) throw new Error('Source unavailable')
        const source = await response.text()
        if (ui['source-title'].textContent !== `${file}:${line}`) return
        ui['source-code'].replaceChildren(...source.split('\n').map((text, i) => {
            const span = document.createElement('span')
            span.textContent = `${String(i + 1).padStart(4)}  ${text}`
            if (i + 1 === line) span.className = 'highlight'
            return span
        }))
        ui['source-code'].querySelector('.highlight')?.scrollIntoView({ block: 'center' })
    } catch {
        ui['source-code'].textContent = '暂时无法读取此文件。'
    }
}

async function refresh() {
    try {
        const response = await fetch('/api/flow', { headers: revision ? { 'If-None-Match': `"${revision}"` } : {} })
        if (response.status !== 304) {
            if (!response.ok) throw new Error('Flow unavailable')
            model = await response.json()
            revision = model.revision
            symbols = new Map(model.symbols.map(node => [node.id, node]))
            files = new Map(model.modules.map(file => [file.file, file]))
            if (!symbols.has(selection)) selection = model.entry
            const counts = [
                [model.modules.length, '源码文件'],
                [model.symbols.reduce((n, node) => n + node.processes.length, 0), '进程定义'],
                [model.symbols.reduce((n, node) => n + node.events.length, 0), '触发与定时定义']
            ]
            ui.metrics.innerHTML = counts.map(([value, title]) => `<div class="metric"><strong>${value}</strong><span>${title}</span></div>`).join('')
            ui.revision.textContent = `SOURCE ${revision.slice(0, 10)}`
            ui.warning.hidden = !model.diagnostics.length
            ui.warning.textContent = model.diagnostics.map(item => `${item.file}:${item.line} ${item.message}`).join(' · ')
            renderMap()
            renderDetail()
            renderIndex()
        }
        ui.sync.textContent = '源码同步中'
        delete ui.sync.dataset.error
    } catch {
        ui.sync.textContent = '源码读取失败 · 正在重试'
        ui.sync.dataset.error = ''
    } finally {
        setTimeout(refresh, 1800)
    }
}

document.addEventListener('click', event => {
    const button = event.target.closest('button')
    if (!button) return
    if (button.dataset.node) selectNode(button.dataset.node, Boolean(button.closest('.results')))
    if (button.dataset.file) showSource(button.dataset.file, Number(button.dataset.line))
    if (button.id === 'boot-toggle') {
        expandedBoot = !expandedBoot
        document.getElementById('boot-list').hidden = !expandedBoot
        button.setAttribute('aria-expanded', String(expandedBoot))
        button.textContent = expandedBoot ? '收起注册清单' : '展开注册清单'
    }
})
ui.search.addEventListener('input', () => { resultLimit = 30; renderIndex() })
ui.filter.addEventListener('change', () => { resultLimit = 30; renderIndex() })
ui.more.addEventListener('click', () => { resultLimit += 30; renderIndex() })

refresh()
