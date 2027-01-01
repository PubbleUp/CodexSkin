// Window-local state. Never retain the message payload or generated text.
() => {
  const sessions = new Map();
  const tools = new Set(['commandExecution', 'mcpToolCall', 'dynamicToolCall', 'webSearch',
    'fileChange', 'collabAgentToolCall', 'imageGeneration', 'imageView']);
  const key = value => typeof value === 'string' && /^[\w-]{1,120}$/.test(value)
    ? value : Number.isSafeInteger(value) ? String(value) : undefined;
  const modelId = value => typeof value === 'string' && /^[\w.:/@+-]{1,160}$/.test(value) ? value : undefined;

  function change(session, round, state, time) {
    round.pending = undefined;
    if (round.last?.state === state) return;
    if (round.last) round.last.until = time;
    const entry = {round, state, time};
    if (state === 'request' || state === 'retry') {
      entry.wait = round.last?.wait ?? {since: time};
    }
    round.last = entry;
    session.history.push(entry);
    if (session.history.length > 200) session.history.shift();
  }
  function finish(session, round, state, time) {
    change(session, round, state, time);
    round.end = time;
    round.tools.clear();
    session.active.delete(round.turn);
    session.closed.add(round.turn);
    if (session.closed.size > 200) session.closed.delete(session.closed.values().next().value);
  }
  function advance(now) {
    for (const session of sessions.values()) {
      for (const round of session.active.values()) {
        if (round.idle != null) {
          if (now - round.idle >= 200) finish(session, round, 'idle', round.idle);
        } else if (now - round.pending >= 200) {
          change(session, round, 'request', round.pending);
        }
      }
    }
  }

  function observe(data, time) {
    const message = data?.message ?? data?.notification ?? data?.payload ?? data;
    const method = message?.method ?? data?.method;
    const p = message?.params ?? data?.params;
    const thread = key(p?.threadId ?? p?.thread?.id);
    if (!thread || !method) return;
    const status = p.status ?? p.thread?.status ?? p.turn?.status ?? p.item?.status;
    const type = status?.type ?? status;
    const flags = Array.isArray(status?.activeFlags) ? status.activeFlags : [];
    advance(time);
    let session = sessions.get(thread);
    if (method === 'thread/status/changed') {
      if (!session) return;
      for (const round of session.active.values()) {
        if (type === 'idle' || type === 'notLoaded') {
          round.idle ??= time;
          round.pending = undefined;
        } else if (type === 'systemError') finish(session, round, 'error', time);
        else if (type === 'active') {
          round.idle = undefined;
          if (flags.includes('waitingOnApproval')) change(session, round, 'approval', time);
          else if (flags.includes('waitingOnUserInput')) change(session, round, 'input', time);
          else if (['approval','input'].includes(round.last?.state)) change(session, round, 'working', time);
        }
      }
      return;
    }

    const turn = key(p.turnId ?? p.turn?.id);
    if (!turn || session?.closed.has(turn)) return;
    const kind = p.item?.type;
    const item = key(p.itemId ?? p.item?.id);
    let round = session?.active.get(turn);
    if (!round) {
      // Opening a thread replays usage and status snapshots, even for finished turns.
      // Only start a timer for a live turn or an actual work item observed mid-turn.
      const liveItem = method === 'item/started' &&
        (tools.has(kind) || kind === 'reasoning' || kind === 'agentMessage');
      if ((method !== 'turn/started' && !liveItem) ||
          ['queued','completed','interrupted','cancelled','canceled','failed','idle'].includes(type)) return;
      if (!session) {
        session = {history: [], active: new Map(), closed: new Set()};
        sessions.set(thread, session);
      }
      if (method === 'turn/started') {
        for (const old of session.active.values()) {
          if (old.idle != null) finish(session, old, 'idle', old.idle);
        }
      }
      round = {turn, tools: new Set()};
      session.active.set(turn, round);
    }
    round.model = modelId(p.turn?.model ?? p.model ?? p.thread?.model) ?? round.model;
    const show = state => change(session, round, state, time);
    switch (method) {
      case 'turn/started':
        round.start ??= time;
        show('request');
        break;
      case 'turn/completed':
        finish(session, round, ['interrupted','cancelled','canceled'].includes(type) ? 'cancel'
          : type === 'failed' ? 'error' : 'done', time);
        break;
      case 'error':
        if (p.willRetry) show('retry');
        else finish(session, round, 'error', time);
        break;
      case 'item/started':
        if (kind === 'reasoning') show('reason');
        else if (kind === 'agentMessage') show((p.item.phase ?? p.phase) === 'commentary' ? 'progress' : 'reply');
        else if (tools.has(kind)) {
          if (item) round.tools.add(item);
          show('tool');
        } else if (kind !== 'userMessage') show('working');
        break;
      case 'item/completed':
        if (tools.has(kind)) {
          round.tools.delete(item);
          if (!round.tools.size && round.last?.state === 'tool' && round.pending == null) show('toolEnd');
        }
        break;
      case 'thread/tokenUsage/updated':
        if (round.idle == null && !['approval','input'].includes(round.last?.state)) {
          round.tools.clear();
          round.pending = time;
        }
        break;
      case 'item/agentMessage/delta':
        if (round.last?.state !== 'progress') show('reply');
        break;
    }
  }
  return {observe, advance, sessions};
}
