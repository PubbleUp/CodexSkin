// @author PubbleUp
import { setTimeout as delay } from 'node:timers/promises'
import { openSync, readdirSync, writeSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

process.title = 'Codex App Server | Live events | Ctrl+C to stop'
const endpoint = 'http://127.0.0.1:9229/json/list'
const key = 'codexSkinWatch_' + process.pid
let stopping = false
process.on('SIGINT', () => { stopping = true })

// Runs only in the desktop renderer. Expire the listener if the terminal closes.
function install(key, modelId) {
  const queue = []
  let count = 0
  let expiry
  function label(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9_.:/-]{1,100}$/.test(value) ? value : undefined
  }
  function shortId(id) {
    if (typeof id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(id)) return id
    if (Number.isSafeInteger(id)) return String(id)
  }
  function receive(event) {
    const data = event.data
    const message = data?.message ?? data?.notification ?? data?.payload ?? data
    const params = message?.params ?? data?.params ?? {}
    const item = params.item
    const status = params.status ?? params.thread?.status ?? params.turn?.status ?? item?.status
    const flags = status?.activeFlags
    const usage = params.tokenUsage?.last
    const row = {
      time: Date.now(),
      sequence: ++count,
      type: label(data?.type) ?? '(untyped)',
      method: label(message?.method ?? data?.method),
      thread: shortId(params.threadId ?? params.thread?.id),
      turn: shortId(params.turnId ?? params.turn?.id),
      item: shortId(params.itemId ?? item?.id),
      model: modelId(params.turn?.model ?? params.model ?? params.thread?.model),
      kind: label(item?.type),
      status: label(status?.type ?? status),
      flags: Array.isArray(flags) ? flags.map(label).filter(Boolean) : undefined,
      phase: label(item?.phase ?? params.phase),
      durationMs: Number.isFinite(item?.durationMs) ? item.durationMs : undefined,
      exitCode: Number.isInteger(item?.exitCode) ? item.exitCode : undefined,
      deltaChars: typeof params.delta === 'string' ? params.delta.length : undefined,
      lastTokens: Number.isSafeInteger(usage?.totalTokens) ? usage.totalTokens : undefined,
      willRetry: typeof params.willRetry === 'boolean' ? params.willRetry : undefined,
      fields: Object.keys(params).filter(key => /^[a-zA-Z][a-zA-Z0-9_]{0,48}$/.test(key))
    }
    queue.push(row)
  }
  function stop() {
    clearTimeout(expiry)
    window.removeEventListener('message', receive)
    delete window[key]
  }
  function drain() {
    clearTimeout(expiry)
    expiry = setTimeout(stop, 10000)
    return queue.splice(0)
  }
  window[key]?.stop()
  window[key] = { drain, stop, get count() { return count } }
  window.addEventListener('message', receive)
  drain()
  return true
}

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit',
  second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23'
})

const logPath = join(tmpdir(), 'codex-events-' + process.pid + '-' + Date.now() + '.jsonl')
const log = openSync(logPath, 'wx', 0o600)
console.log('事件日志', logPath)

const graceMs = 200
const requesting = '请求中'

function modelId(value) {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  return /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,159}$/.test(id) ? id : undefined
}

// Read only the model for this thread. Keep the selected ID with its turn.
function openModelLookup() {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex')
  try {
    const file = readdirSync(home)
      .filter(name => /^state_\d+\.sqlite$/.test(name))
      .sort((a, b) => parseInt(b.slice(6)) - parseInt(a.slice(6)))[0]
    if (!file) return
    const db = new DatabaseSync(join(home, file), { readOnly: true })
    return db.prepare('SELECT model FROM threads WHERE id = ?')
  } catch {
    return undefined
  }
}

const modelLookup = openModelLookup()

function lookupThreadModel(thread) {
  try {
    return modelId(modelLookup?.get(thread)?.model)
  } catch {
    return undefined
  }
}

function statusText(entry) {
  const model = entry.model?.split('/').at(-1) || '模型未知'
  const label = entry.label === requesting ? '正在请求' : entry.label ?? '同步中'
  return model + ' ' + label
}
const toolKinds = new Set([
  'commandExecution', 'mcpToolCall', 'dynamicToolCall', 'webSearch',
  'fileChange', 'collabAgentToolCall', 'imageGeneration', 'imageView'
])
const completed = {
  completed: '已完成', interrupted: '已取消', cancelled: '已取消',
  canceled: '已取消', failed: '失败'
}

function seconds(ms) {
  return (Math.max(0, ms) / 1000).toFixed(1) + 's'
}

function createMonitor() {
  const active = new Map()
  const history = []
  const closed = new Set()

  function change(state, label, time) {
    state.pending = undefined
    if (state.label === label) return
    state.label = label
    state.since = time
    history.unshift({ time, thread: state.thread, turn: state.turn, label, model: state.model })
    history.length = Math.min(history.length, 10)
  }

  function finish(state, label, time) {
    const duration = state.start === undefined ? '' : '  总计 ' + seconds(time - state.start)
    change(state, label + duration, time)
    active.delete(state.key)
    closed.add(state.key)
    if (closed.size > 128) closed.delete(closed.values().next().value)
  }

  function advance(now) {
    for (const state of active.values()) {
      if (state.idleAt !== undefined) {
        if (now - state.idleAt >= graceMs) finish(state, '已空闲', state.idleAt)
      } else if (state.pending !== undefined && now - state.pending >= graceMs) {
        change(state, requesting, state.pending)
      }
    }
  }

  function observe(row) {
    const { time, thread, turn, method, kind, status, flags, phase } = row
    advance(time)
    if (!thread) return
    if (method === 'thread/status/changed') {
      for (const state of active.values()) {
        if (state.thread !== thread) continue
        if (status === 'idle' || status === 'notLoaded') {
          state.pending = undefined
          state.idleAt = time
        } else if (status === 'systemError') {
          finish(state, '会话异常', time)
        } else if (status === 'active') {
          state.idleAt = undefined
          if (flags?.includes('waitingOnApproval')) change(state, '等待审批', time)
          else if (flags?.includes('waitingOnUserInput')) change(state, '等待输入', time)
          else if (['等待审批', '等待输入'].includes(state.label)) change(state, '处理中', time)
        }
      }
      return
    }
    if (!turn) return
    const key = thread + '/' + turn
    if (closed.has(key)) return
    let state = active.get(key)
    if (!state) {
      if (!['turn/started', 'item/started', 'thread/tokenUsage/updated', 'error', 'turn/completed'].includes(method)) return
      state = { key, thread, turn, tools: new Set() }
      active.set(key, state)
    }
    const reported = modelId(row.model)
    if (reported || !state.model) {
      const model = reported ?? lookupThreadModel(thread)
      if (model && state.model !== model) {
        state.model = model
        for (const event of history) {
          if (event.thread === thread && event.turn === turn && !event.model) {
            event.model = model
          }
        }
      }
    }
    switch (method) {
      case 'turn/started':
        state.start = time
        change(state, requesting, time)
        break
      case 'turn/completed':
        finish(state, completed[status] ?? '已结束', time)
        break
      case 'error':
        if (row.willRetry) change(state, '正在重试', time)
        else finish(state, '请求异常', time)
        break
      case 'item/started':
        if (kind === 'userMessage') {
          if (!state.label) change(state, requesting, time)
        } else if (kind === 'reasoning') {
          change(state, '正在推理', time)
        } else if (kind === 'agentMessage') {
          change(state, phase === 'commentary' ? '正在说明进度' : '正在回复', time)
        } else if (toolKinds.has(kind)) {
          if (row.item) state.tools.add(row.item)
          change(state, '正在执行工具', time)
        } else {
          change(state, '处理中', time)
        }
        break
      case 'item/completed':
        if (toolKinds.has(kind)) {
          state.tools.delete(row.item)
          if (!state.tools.size && state.label === '正在执行工具' && state.pending === undefined) {
            change(state, '工具已结束', time)
          }
        }
        break
      case 'thread/tokenUsage/updated':
        // 完成通知往往紧随用量更新。短暂等待以免轮次结束时误报下一次请求。
        if (state.idleAt === undefined && !['等待审批', '等待输入'].includes(state.label)) {
          state.tools.clear()
          state.pending = time
        }
        break
      case 'item/agentMessage/delta':
        if (state.label !== '正在说明进度') change(state, '正在回复', time)
        break
    }
  }

  return { active, history, observe, advance }
}

function draw(monitor, now) {
  const lines = [
    'Codex  ·  ' + clock.format(now) + '  上海时间    Ctrl+C 退出',
    '事件日志  ' + logPath,
    '',
  ]
  if (!monitor.active.size) {
    const latest = monitor.history[0]
    if (latest) {
      lines.push(latest.thread.slice(-8) + ' / ' + latest.turn.slice(-6) + '    ' +
        statusText({ model: latest.model, label: '空闲' }))
    } else {
      lines.push('等待首个会话事件')
    }
  }
  for (const state of monitor.active.values()) {
    const label = statusText(state)
    const timer = seconds(now - (state.since ?? now))
    const total = state.start === undefined ? '' : '    本轮 ' + seconds(now - state.start)
    lines.push(state.thread.slice(-8) + ' / ' + state.turn.slice(-6) + '    ' + label + '  ' + timer + total)
  }
  lines.push('', '最近状态变化  ·  会话 / 轮次')
  for (const event of monitor.history) {
    lines.push(clock.format(event.time) + '  ' + event.thread.slice(-8) + ' / ' +
      event.turn.slice(-6) + '  ' + statusText(event))
  }
  const frame = lines.slice(0, process.stdout.rows || 24).join('\n')
  process.stdout.write('\x1b[H' + frame.split('\n').join('\x1b[K\n') + '\x1b[J')
}

function recordEvent(row, previous) {
  const { time, thread, turn } = row
  const scope = thread && [thread, turn ?? 'thread'].join('/')
  const last = previous.get(scope)
  const gapMs = last === undefined ? undefined : time - last
  if (scope) {
    if (row.method === 'turn/completed') previous.delete(scope)
    else previous.set(scope, time)
  }
  writeSync(log, JSON.stringify({ ...row, localTime: clock.format(time), gapMs }) + '\n')
}

async function watch() {
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(3000) })
  const pages = await response.json()
  const page = pages.find(p => p.type === 'page' && p.url.startsWith('app:'))
  if (!page) throw new Error('等待 Codex 桌面窗口')
  const url = new URL(page.webSocketDebuggerUrl)
  if (url.origin !== 'ws://127.0.0.1:9229') throw new Error('调试地址不匹配')
  const socket = new WebSocket(url)
  let sequence = 0
  function evaluate(expression) {
    return new Promise((resolve, reject) => {
      const id = ++sequence
      const timer = setTimeout(() => reject(new Error('调试连接超时')), 3000)
      socket.onmessage = event => {
        const reply = JSON.parse(event.data)
        if (reply.id !== id) return
        clearTimeout(timer)
        if (reply.error || reply.result.exceptionDetails) reject(new Error('窗口已变化'))
        else resolve(reply.result.result.value)
      }
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate',
        params: { expression, returnByValue: true } }))
    })
  }
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('调试连接超时')), 4000)
      socket.onopen = () => {
        clearTimeout(timeout)
        resolve()
      }
      socket.onerror = () => reject(new Error('调试连接失败'))
    })
    await evaluate('(' + install.toString() + ')("' + key + '", ' + modelId.toString() + ')')
    const previous = new Map()
    const monitor = createMonitor()
    process.stdout.write('\x1b[2J\x1b[H')
    while (!stopping && socket.readyState === WebSocket.OPEN) {
      const rows = await evaluate('window.' + key + '.drain()')
      for (const row of rows) {
        recordEvent(row, previous)
        monitor.observe(row)
      }
      const now = Date.now()
      monitor.advance(now)
      draw(monitor, now)
      await delay(150)
    }
    if (socket.readyState === WebSocket.OPEN) await evaluate('window.' + key + '?.stop()')
  } finally {
    socket.close()
    process.stdout.write('\n')
  }
}

while (!stopping) {
  try {
    await watch()
  } catch (error) {
    if (error.syscall === 'write') throw error
    console.error(error.message)
  }
  if (!stopping) {
    console.log('两秒后重新连接…')
    await delay(2000)
  }
}
