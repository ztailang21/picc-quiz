'use strict';

// Keep this merge identical in app.js and worker.js so file:// can stay buildless.
function mergeStates(left, right) {
  const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const latest = (a, b, timeA, timeB, attemptsA = 0, attemptsB = 0) => {
    const order = count(timeA) - count(timeB) || count(attemptsA) - count(attemptsB);
    if (order) return order > 0 ? a : b;
    return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
  };
  const items = Object.create(null);
  for (const [id, value] of [...Object.entries(object(left.items)), ...Object.entries(object(right.items))]) {
    const item = object(value);
    if (!Object.hasOwn(items, id)) {
      items[id] = item;
      continue;
    }
    const fields = ({ favorite, note, favoriteUpdatedAt, noteUpdatedAt, ...progress }) => progress;
    const a = items[id];
    const progress = latest(fields(a), fields(item), a.updatedAt ?? a.lastSeen,
      item.updatedAt ?? item.lastSeen, a.attempts, item.attempts);
    const favoriteTime = record => count(record.favoriteUpdatedAt ?? (record.favorite ? record.lastSeen || 1 : 0));
    const noteTime = record => count(record.noteUpdatedAt ?? (record.note ? record.lastSeen || 1 : 0));
    items[id] = {
      ...progress,
      favorite: latest(a.favorite ?? false, item.favorite ?? false, favoriteTime(a), favoriteTime(item)),
      favoriteUpdatedAt: Math.max(favoriteTime(a), favoriteTime(item)),
      note: latest(a.note ?? '', item.note ?? '', noteTime(a), noteTime(item)),
      noteUpdatedAt: Math.max(noteTime(a), noteTime(item))
    };
  }
  const daily = Object.create(null);
  for (const source of [left.days, left.daily, right.days, right.daily]) {
    for (const [day, total] of Object.entries(object(source))) {
      daily[day] = Math.max(daily[day] ?? 0, count(total));
    }
  }
  const mockTime = entry => count(entry.updatedAt ?? entry.timestamp ?? entry.finishedAt ?? entry.createdAt);
  const mocks = new Map();
  for (const list of [left.mockHistory, left.mocks, right.mockHistory, right.mocks]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const time = mockTime(entry);
      const id = entry.id != null ? `id:${entry.id}` : `time:${time}`;
      const prior = mocks.get(id);
      if (!prior || latest(prior, entry, mockTime(prior), time) === entry) mocks.set(id, entry);
    }
  }
  const mockHistory = [...mocks.keys()].sort((a, b) => mockTime(mocks.get(b)) - mockTime(mocks.get(a))
    || (a < b ? -1 : a > b ? 1 : 0)).slice(0, 20).map(id => mocks.get(id));
  const prefsUpdatedAt = Math.max(count(left.prefsUpdatedAt), count(right.prefsUpdatedAt));
  const prefs = left.prefs == null || right.prefs == null ? left.prefs ?? right.prefs
    : latest(left.prefs, right.prefs, left.prefsUpdatedAt, right.prefsUpdatedAt);
  return {
    ...left, ...right, items, daily, step: Math.max(count(left.step), count(right.step)), prefsUpdatedAt,
    ...(prefs != null && { prefs }),
    ...((left.days || right.days) && { days: daily }),
    ...((left.mockHistory || right.mockHistory || left.mocks || right.mocks) && { mockHistory }),
    ...((left.mocks || right.mocks) && { mocks: mockHistory })
  };
}

const Quiz = (() => {
  const bank = window.PICC_QUESTION_BANK ?? [];
  const byId = new Map(bank.map(question => [question.id, question]));
  const categories = Object.freeze([
    '保险学原理与实务', '英语高频单选真题', '金融与经济实务',
    '人保文化与行业大政', 'EPI行测核心精练', '性格测试与情景判断防挂'
  ]);
  const highTags = Object.freeze([
    '2026真题原题', '图形推理原图', '数字期限必背', '官方纠偏必背', '一票否决红线', '2025真题原题'
  ]);
  const themeOptions = ['light', 'dark'];
  const sortOptions = ['smart', 'order', 'random'];
  const thresholds = [1, 2, 3];
  const noteLimit = 300;
  const storageKey = 'picc-sprint.progress.v1';
  const defaultSyncKey = 'picc-2026';
  const syncKeyStorage = 'picc-sprint.sync-key';
  const validSyncKey = key => typeof key === 'string' && /^[a-zA-Z0-9_-]{3,48}$/.test(key);
  const roomStorageKey = (base, key) => key === defaultSyncKey ? base : `${base}.${key}`;
  const dayFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const emptyItem = Object.freeze({
    attempts: 0, correct: 0, misses: 0, streak: 0, pending: false, mastered: false,
    due: 0, favorite: false, note: '', familiar: 0, lastSeen: 0,
    updatedAt: 0, favoriteUpdatedAt: 0, noteUpdatedAt: 0
  });
  const defaultPrefs = {
    theme: 'light', autoNext: true, threshold: 2, sort: 'smart',
    categories: [...categories], tags: [...highTags]
  };

  function newState(prefs = defaultPrefs) {
    return {
      schema: 'picc-sprint', version: 1, step: 0, prefs: { ...prefs }, prefsUpdatedAt: 0,
      days: Object.create(null), items: Object.create(null), mockHistory: []
    };
  }

  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const isCount = value => Number.isSafeInteger(value) && value >= 0;
  const timestamp = (value, fallback = 0) => isCount(value) ? value : fallback;
  const editedAt = previous => Math.max(Date.now(), previous + 1);
  const isBoolean = value => typeof value === 'boolean';
  const validList = (list, options) => Array.isArray(list) && list.length <= options.length
    && new Set(list).size === list.length && list.every(value => options.includes(value));
  const validPrefs = value => isRecord(value)
    && themeOptions.includes(value.theme) && isBoolean(value.autoNext)
    && thresholds.includes(value.threshold) && sortOptions.includes(value.sort)
    && validList(value.categories, categories) && validList(value.tags, highTags);

  function parseProgress(saved) {
    if (!isRecord(saved) || saved.schema !== 'picc-sprint' || saved.version !== 1
      || !isCount(saved.step) || !validPrefs(saved.prefs)
      || !isRecord(saved.days ?? saved.daily) || !isRecord(saved.items)) {
      throw new Error('进度文件格式不正确。请使用本站导出的 JSON 备份。');
    }
    const { theme, autoNext, threshold, sort, categories, tags } = saved.prefs;
    const result = newState({ theme, autoNext, threshold, sort, categories, tags });
    result.step = saved.step;
    result.prefsUpdatedAt = timestamp(saved.prefsUpdatedAt, Number(JSON.stringify(result.prefs) !== JSON.stringify(defaultPrefs)));
    for (const [date, count] of Object.entries(saved.days ?? saved.daily)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isCount(count)) {
        throw new Error('进度文件中的练习日期或次数无效。');
      }
      result.days[date] = count;
    }
    for (const [id, value] of Object.entries(saved.items)) {
      if (!byId.has(id) || !isRecord(value)) {
        throw new Error('进度文件包含无法识别的题目。');
      }
      const { attempts, correct, misses, streak, pending, mastered, due,
        favorite, note, familiar, lastSeen } = value;
      if (![attempts, correct, misses, streak, due, familiar, lastSeen].every(isCount)
        || correct + misses !== attempts || streak > correct
        || ![pending, mastered, favorite].every(isBoolean) || (pending && mastered)
        || typeof note !== 'string' || note.length > noteLimit) {
        throw new Error('进度文件中的题目记录无效。');
      }
      result.items[id] = { attempts, correct, misses, streak, pending, mastered, due,
        favorite, note, familiar, lastSeen,
        updatedAt: timestamp(value.updatedAt, lastSeen || Number(Boolean(attempts || pending || mastered || familiar))),
        favoriteUpdatedAt: timestamp(value.favoriteUpdatedAt, favorite ? lastSeen || 1 : 0),
        noteUpdatedAt: timestamp(value.noteUpdatedAt, note ? lastSeen || 1 : 0) };
    }
    result.mockHistory = mergeStates({}, { mockHistory: saved.mockHistory, mocks: saved.mocks }).mockHistory ?? [];
    return result;
  }

  let state = newState();
  let storageFailed = false;
  let room;
  let onLocalChange = () => {};

  function activateRoom(key) {
    room = { key, revision: 0, syncedAt: 0, dirty: false, replaceId: '', changes: 0, pullFirst: true, pushAfter: 0 };
    state = newState();
    try {
      storageFailed = false;
      const saved = JSON.parse(localStorage.getItem(roomStorageKey(storageKey, key)));
      if (saved === null) return;
      state = parseProgress(saved);
      room.revision = timestamp(saved.cloud?.revision);
      room.syncedAt = timestamp(saved.cloud?.syncedAt);
      room.replaceId = validSyncKey(saved.cloud?.replaceId) ? saved.cloud.replaceId : '';
      room.dirty = Boolean(room.replaceId || (saved.cloud?.dirty ?? (state.step || state.prefsUpdatedAt
        || state.mockHistory.length || Object.keys(state.items).length || Object.keys(state.days).length)));
    } catch {
      storageFailed = true;
    }
  }

  let initialKey;
  try { initialKey = localStorage.getItem(syncKeyStorage); } catch { /* Storage may be disabled. */ }
  const linkKey = new URLSearchParams(location.search).get('sync');
  activateRoom(validSyncKey(linkKey) ? linkKey : validSyncKey(initialKey) ? initialKey : defaultSyncKey);

  function rememberRoom() {
    try { localStorage.setItem(syncKeyStorage, room.key); } catch { /* The room still works in this tab. */ }
  }

  function persist() {
    const { revision, syncedAt, dirty, replaceId } = room;
    try {
      localStorage.setItem(roomStorageKey(storageKey, room.key), JSON.stringify({
        ...state, cloud: { revision, syncedAt, dirty, replaceId }
      }));
      storageFailed = false;
    } catch {
      storageFailed = true;
    }
  }

  function save(forceReplace = false) {
    if (forceReplace) room.replaceId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    room.dirty = true;
    room.changes += 1;
    persist();
    onLocalChange();
  }

  function acceptCloud(data, replace) {
    const remote = parseProgress(data.state);
    const updated = replace ? remote : parseProgress(mergeStates(state, remote));
    const changed = JSON.stringify(state) !== JSON.stringify(updated);
    state = updated;
    return changed;
  }

  function setPrefs(patch) {
    const { theme, autoNext, threshold, sort, categories, tags } = { ...state.prefs, ...patch };
    const updated = { theme, autoNext, threshold, sort, categories, tags };
    if (!validPrefs(updated) || JSON.stringify(updated) === JSON.stringify(state.prefs)) return;
    state.prefs = { ...updated, categories: [...categories], tags: [...tags] };
    state.prefsUpdatedAt = editedAt(state.prefsUpdatedAt);
    if (Object.hasOwn(patch, 'threshold')) {
      for (const record of Object.values(state.items)) {
        if (record.streak >= threshold && !record.mastered) {
          record.pending = false;
          record.mastered = true;
          record.due = 0;
          record.updatedAt = editedAt(record.updatedAt);
        }
      }
    }
    save();
  }

  const item = id => state.items[id] ?? emptyItem;
  const getMutableItem = id => (state.items[id] ??= { ...emptyItem });
  const today = () => dayFormatter.format(new Date());

  function stats() {
    const summary = {
      total: bank.length, mastered: 0, pending: 0, attempts: 0, correct: 0,
      today: state.days[today()] ?? 0
    };
    for (const record of Object.values(state.items)) {
      summary.mastered += Number(record.mastered);
      summary.pending += Number(record.pending);
      summary.attempts += record.attempts;
      summary.correct += record.correct;
    }
    return summary;
  }

  function countPractice() {
    const date = today();
    state.days[date] = (state.days[date] ?? 0) + 1;
  }

  function shuffle(values) {
    const result = [...values];
    for (let index = result.length - 1; index > 0; index -= 1) {
      const other = Math.floor(Math.random() * (index + 1));
      [result[index], result[other]] = [result[other], result[index]];
    }
    return result;
  }

  function defer(id, record) {
    // Spread eligible returns across the three slots when several weak questions are waiting.
    const occupied = new Set(Object.entries(state.items)
      .filter(([otherId, other]) => otherId !== id && other.pending)
      .map(([, other]) => other.due));
    const slots = shuffle([3, 4, 5]).map(gap => state.step + gap);
    record.due = slots.find(slot => !occupied.has(slot)) ?? slots[0];
  }

  function setWeak(record) {
    record.streak = 0;
    record.pending = true;
    record.mastered = false;
    record.due = state.step;
    record.updatedAt = editedAt(record.updatedAt);
  }

  function recordAttempt(id, selected) {
    const record = getMutableItem(id);
    const correct = byId.get(id).answer === selected;
    record.attempts += 1;
    record.lastSeen = Date.now();
    record.updatedAt = editedAt(record.updatedAt);
    countPractice();
    if (correct) {
      record.correct += 1;
      record.streak += 1;
      if (record.streak >= state.prefs.threshold) {
        record.pending = false;
        record.mastered = true;
        record.due = 0;
      } else if (record.pending) {
        defer(id, record);
      }
    } else {
      record.misses += 1;
      setWeak(record);
      defer(id, record);
    }
    return { correct, item: record };
  }

  function answer(id, selected) {
    if (!byId.get(id)?.options.some(option => option.key === selected)) return null;
    state.step += 1;
    const result = recordAttempt(id, selected);
    save();
    return result;
  }

  function markWeak(id) {
    if (!byId.has(id) || item(id).pending) return false;
    setWeak(getMutableItem(id));
    save();
    return true;
  }

  function flash(id, known) {
    if (!byId.has(id)) return;
    const record = getMutableItem(id);
    record.lastSeen = Date.now();
    record.updatedAt = editedAt(record.updatedAt);
    if (known) {
      record.familiar += 1;
    } else {
      const previousDue = record.pending ? record.due : state.step;
      setWeak(record);
      record.due = previousDue;
    }
    countPractice();
    save();
  }

  function toggleFavorite(id) {
    if (!byId.has(id)) return false;
    const record = getMutableItem(id);
    record.favorite = !record.favorite;
    record.favoriteUpdatedAt = editedAt(record.favoriteUpdatedAt);
    save();
    return record.favorite;
  }

  function setNote(id, note) {
    if (!byId.has(id) || typeof note !== 'string') return;
    const value = note.slice(0, noteLimit);
    if (value === item(id).note) return;
    const record = getMutableItem(id);
    record.note = value;
    record.noteUpdatedAt = editedAt(record.noteUpdatedAt);
    save();
  }

  function practicePriority(id) {
    const record = item(id);
    if (record.pending && record.due <= state.step) return 0;
    if (record.attempts === 0 && record.familiar === 0 && !record.pending) return 1;
    return record.mastered ? 3 : 2;
  }

  function practiceIds(mode) {
    const { tags, categories, sort } = state.prefs;
    const ids = bank.filter(question => {
      if (mode === 'high') return question.tags.some(tag => tags.includes(tag));
      return mode === 'flash' || categories.includes(question.category);
    }).map(question => question.id);
    if (mode === 'flash' || sort === 'smart') {
      return ids.sort((left, right) => practicePriority(left) - practicePriority(right)
        || item(left).lastSeen - item(right).lastSeen);
    }
    return sort === 'random' ? shuffle(ids) : ids;
  }

  function reviewIds() {
    return bank.map(question => question.id).filter(id => item(id).pending)
      .sort((left, right) => item(left).due - item(right).due
        || item(right).misses - item(left).misses);
  }

  function nextReview(currentId, recentIds = []) {
    const review = reviewIds();
    if (!review.length) return null;
    const due = review.find(id => id !== currentId && item(id).due <= state.step);
    if (due) return due;
    const filler = bank.map(question => question.id)
      .filter(id => id !== currentId && !item(id).pending)
      .sort((left, right) => item(left).lastSeen - item(right).lastSeen);
    return filler.find(id => !recentIds.includes(id)) ?? filler[0]
      ?? review.find(id => id !== currentId) ?? review[0];
  }

  function mockAllocation(count) {
    const groups = categories.map(category => {
      const ids = bank.filter(question => question.category === category).map(question => question.id);
      const ideal = ids.length * Math.min(count, bank.length) / bank.length;
      const quota = Math.floor(ideal);
      return { category, ids, quota, remainder: ideal - quota };
    });
    const remainderOrder = [...groups].sort((left, right) => right.remainder - left.remainder);
    const remaining = Math.min(count, bank.length) - groups.reduce((sum, group) => sum + group.quota, 0);
    for (const group of remainderOrder.slice(0, remaining)) group.quota += 1;
    return groups;
  }

  function mockIds(count) {
    if (!Number.isInteger(count) || count <= 0 || !bank.length) return [];
    return shuffle(mockAllocation(count).flatMap(group => shuffle(group.ids).slice(0, group.quota)));
  }

  function gradeMock(ids, answers = {}, saveAttempts = false) {
    const categoriesStats = categories.map(category => (
      { category, total: 0, correct: 0, wrong: 0, unanswered: 0 }
    ));
    const result = {
      total: 0, correct: 0, wrong: 0, unanswered: 0, misses: [], categories: categoriesStats
    };
    for (const id of new Set(ids)) {
      const question = byId.get(id);
      if (!question) continue;
      const category = categoriesStats.find(entry => entry.category === question.category);
      const selected = answers instanceof Map ? answers.get(id) : answers[id];
      let status = 'unanswered';
      if (question.options.some(option => option.key === selected)) {
        status = question.answer === selected ? 'correct' : 'wrong';
        if (saveAttempts) recordAttempt(id, selected);
      }
      if (status !== 'correct') result.misses.push(id);
      result.total += 1;
      result[status] += 1;
      category.total += 1;
      category[status] += 1;
    }
    return result;
  }

  function sendMockMisses(ids) {
    let added = 0;
    for (const id of new Set(ids)) {
      if (!byId.has(id) || item(id).pending) continue;
      setWeak(getMutableItem(id));
      added += 1;
    }
    if (added) save();
    return added;
  }

  return {
    bank, byId, categories, highTags, noteLimit, validSyncKey, roomStorageKey, rememberRoom, persist, acceptCloud,
    get room() { return room; },
    get mockHistory() { return state.mockHistory; },
    switchRoom(key) { activateRoom(key); rememberRoom(); },
    watchLocalChanges(callback) { onLocalChange = callback; },
    get prefs() { return state.prefs; },
    get step() { return state.step; },
    get storageFailed() { return storageFailed; },
    setPrefs, item, stats, answer, markWeak, flash, toggleFavorite, setNote,
    practiceIds, nextReview, reviewIds, mockIds, gradeMock, sendMockMisses,
    scoreMock(ids, answers, preset) {
      const result = gradeMock(ids, answers, true);
      const { total, correct, wrong, unanswered } = result;
      const finishedAt = Date.now();
      const id = crypto.randomUUID?.() ?? `${finishedAt}-${Math.random().toString(36).slice(2)}`;
      state.mockHistory = [{ id, finishedAt, preset, total, correct, wrong, unanswered }, ...state.mockHistory].slice(0, 20);
      save();
      return result;
    },
    exportProgress: () => JSON.stringify(state, null, 2),
    importProgress(text) {
      state = parseProgress(JSON.parse(text));
      save(true);
    },
    reset() {
      const { prefs, prefsUpdatedAt } = state;
      state = newState(prefs);
      state.prefsUpdatedAt = prefsUpdatedAt;
      save(true);
    }
  };
})();

(() => {
  const $ = id => document.getElementById(id);
  const examDeadline = Date.parse('2026-12-03T18:00:00+08:00');
  const sessionKey = 'picc-sprint.session.v1';
  const cloudAvailable = /^https?:$/.test(location.protocol) && Quiz.bank.length > 0;
  const syncSite = 'https://picc.268910.xyz';
  const syncOrigin = location.hostname === 'ztailang21.github.io' ? syncSite : '';
  const syncLabels = { synced: '已实时同步', syncing: '同步中…', local: '离线/本地模式' };
  const modes = ['modules', 'review', 'high', 'mock', 'flash'];
  const presets = {
    quick: { name: '考前快测', count: 25, minutes: 15, description: '快速定位今天最需要补的模块' },
    full: { name: '全真模拟', count: 50, minutes: 35, description: '完整走一遍限时答题与交卷' }
  };
  const categoryCounts = new Map(Quiz.categories.map(category => [
    category, Quiz.bank.filter(question => question.category === category).length
  ]));
  const tagCounts = new Map(Quiz.highTags.map(tag => [
    tag, Quiz.bank.filter(question => question.tags.includes(tag)).length
  ]));
  const bankPositions = new Map(Quiz.bank.map((question, index) => [question.id, index + 1]));
  const symbols = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => symbols[character]);
  const pad = number => String(number).padStart(2, '0');
  const percent = (correct, total) => total ? Math.round(correct / total * 100) + '%' : '—';
  const sessions = new Map();
  let storageFailed = false;
  let autoTimer;
  let toastTimer;
  let favoritesOnly = false;
  let navOpen = false;
  let mode = 'modules';
  let mock = null;
  let toastOnClose = '';
  let pushTimer;
  let deferredPrompt = false;

  function showSyncStatus(status) {
    const button = $('sync-button');
    button.dataset.status = status;
    const label = syncLabels[status];
    if ($('sync-status').textContent !== label) $('sync-status').textContent = label;
    $('sync-revision').textContent = Quiz.room.revision;
    $('sync-time').textContent = Quiz.room.syncedAt ? new Date(Quiz.room.syncedAt).toLocaleString('zh-CN') : '尚未同步';
    $('footer-storage').textContent = status === 'synced' ? '进度已保存到浏览器和云端' : '进度保存在当前浏览器';
  }

  function queuePush(delay = 350) {
    if (!cloudAvailable || !navigator.onLine) return;
    Quiz.room.pushAfter = Date.now() + delay;
    showSyncStatus('syncing');
    clearTimeout(pushTimer);
    pushTimer = setTimeout(syncNow, delay);
  }

  async function syncNow() {
    const room = Quiz.room;
    if (!cloudAvailable || !navigator.onLine) { showSyncStatus('local'); return; }
    if (room.inFlight) return;
    const put = room.dirty && !room.pullFirst;
    if (put && room.pushAfter > Date.now()) {
      clearTimeout(pushTimer);
      pushTimer = setTimeout(syncNow, room.pushAfter - Date.now());
      return;
    }
    if (put) clearTimeout(pushTimer);
    const { changes, replaceId, revision } = room;
    const params = new URLSearchParams({ key: room.key });
    const options = { cache: 'no-store', signal: AbortSignal.timeout(8000) };
    if (put) {
      options.method = 'PUT';
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify({ state: JSON.parse(Quiz.exportProgress()), baseRevision: revision,
        ...(replaceId && { forceReplace: true, replaceId }) });
    } else if (!room.pullFirst) {
      params.set('since', revision);
    }
    room.inFlight = true;
    if (put || room.pullFirst || $('sync-button').dataset.status !== 'synced') showSyncStatus('syncing');
    let succeeded = false;
    try {
      const response = await fetch(`${syncOrigin}/api/sync?${params}`, options);
      const data = await response.json();
      if (Quiz.room !== room) return;
      const stale = response.status === 409 && data.replaceRevision > revision;
      if ((!response.ok || !data.ok) && !stale) throw new Error('Sync request failed');
      const previousPrefs = Quiz.prefs;
      let changed = false;
      let replaced = false;
      // A replacement queued locally while this request was running takes priority.
      const superseded = room.replaceId && (!put || room.replaceId !== replaceId);
      if (!superseded) {
        const wasDirty = room.dirty;
        replaced = !replaceId && data.replaceRevision > revision;
        if (data.state && (put || data.revision >= revision)) changed = Quiz.acceptCloud(data, replaced);
        if (replaced || (put && room.changes === changes)) room.dirty = false;
        if (put) room.replaceId = '';
        room.revision = data.revision;
        room.syncedAt = Date.now();
        if (room.pullFirst || room.revision !== revision || changed || room.dirty !== wasDirty) Quiz.persist();
      }
      room.pullFirst = false;
      if (changed || replaced) refreshCloudProgress(previousPrefs, replaced);
      if (stale) $('sync-message').textContent = '已应用其他设备替换的进度。';
      showSyncStatus(room.dirty ? 'syncing' : 'synced');
      succeeded = true;
    } catch {
      if (Quiz.room === room) showSyncStatus('local');
    } finally {
      room.inFlight = false;
      if (succeeded && Quiz.room === room && room.dirty) queuePush(Math.max(0, room.pushAfter - Date.now()));
    }
  }

  function updateSyncDialog() {
    $('sync-key').value = Quiz.room.key;
    $('sync-link').hidden = true;
    $('sync-message').textContent = cloudAvailable ? '' : '当前在本地练习。打开线上链接即可同步。';
  }

  function switchSyncRoom(key) {
    if (key === Quiz.room.key) { syncNow(); return; }
    clearTimeout(pushTimer);
    Quiz.switchRoom(key);
    if (cloudAvailable) {
      const url = new URL(location.href);
      url.searchParams.set('sync', key);
      history.replaceState(null, '', url);
    }
    resetSession(loadSession());
    updateSyncDialog();
    syncNow();
  }

  async function copySyncLink() {
    const url = new URL('/', syncSite);
    url.searchParams.set('sync', Quiz.room.key);
    const link = $('sync-link');
    link.value = url.href;
    try {
      await navigator.clipboard.writeText(url.href);
      link.hidden = true;
      $('sync-message').textContent = '已复制当前空间的同步链接。';
    } catch {
      link.hidden = false;
      link.focus();
      link.select();
      $('sync-message').textContent = '请复制下方链接。';
    }
  }

  function restoreSession(saved) {
    if (modes.includes(saved?.mode)) mode = saved.mode;
    const snapshot = saved?.mock;
    if (!snapshot || !Object.hasOwn(presets, snapshot.preset)
      || !['live', 'finished'].includes(snapshot.status) || !Number.isFinite(snapshot.endsAt)
      || !Array.isArray(snapshot.ids) || snapshot.ids.length !== presets[snapshot.preset].count
      || new Set(snapshot.ids).size !== snapshot.ids.length
      || snapshot.ids.some(id => !Quiz.byId.has(id))) return;
    const answers = Object.create(null);
    for (const id of snapshot.ids) {
      const selected = snapshot.answers?.[id];
      if (Quiz.byId.get(id).options.some(option => option.key === selected)) answers[id] = selected;
    }
    const position = Number.isInteger(snapshot.position) && snapshot.position >= 0
      && snapshot.position < snapshot.ids.length ? snapshot.position : 0;
    mock = {
      preset: snapshot.preset, status: snapshot.status, endsAt: snapshot.endsAt,
      ids: snapshot.ids, answers, position, sent: snapshot.sent === true, result: null
    };
    if (mock.status === 'finished') mock.result = Quiz.gradeMock(mock.ids, mock.answers);
  }

  function sessionSnapshot() {
    return { mode, mock: mock ? { ...mock, result: undefined } : null };
  }

  function saveSession() {
    try {
      localStorage.setItem(Quiz.roomStorageKey(sessionKey, Quiz.room.key), JSON.stringify(sessionSnapshot()));
      storageFailed = false;
    } catch {
      storageFailed = true;
    }
    showStorageStatus();
  }

  function loadSession() {
    try {
      return JSON.parse(localStorage.getItem(Quiz.roomStorageKey(sessionKey, Quiz.room.key)));
    } catch {
      storageFailed = true;
      return null;
    }
  }

  function showStorageStatus() {
    $('storage-alert').hidden = !(Quiz.storageFailed || storageFailed);
  }

  function showToast(message) {
    clearTimeout(toastTimer);
    const toast = $('toast');
    toast.textContent = message;
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2800);
  }

  function applyTheme() {
    const dark = Quiz.prefs.theme === 'dark';
    document.documentElement.dataset.theme = Quiz.prefs.theme;
    document.querySelector('meta[name="theme-color"]').content = dark ? '#191e25' : '#f6f3ed';
    const button = $('theme-button');
    const label = dark ? '浅色模式' : '深色模式';
    button.querySelector('.action-label').textContent = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(dark));
    showStorageStatus();
  }

  function renderStats() {
    const { total, mastered, pending, attempts, correct, today } = Quiz.stats();
    $('stat-total').textContent = total;
    $('stat-mastered').textContent = mastered;
    $('stat-pending').textContent = pending;
    $('stat-accuracy').textContent = percent(correct, attempts);
    $('stat-today').textContent = today;
    $('mode-review-count').textContent = pending;
    $('mode-review-count').hidden = pending === 0;
    showStorageStatus();
  }

  function secondsLeft(deadline, now = Date.now()) {
    return Math.max(0, Math.ceil((deadline - now) / 1000));
  }

  function updateClock() {
    const now = Date.now();
    const remaining = secondsLeft(examDeadline, now);
    const clock = $('exam-clock');
    if (remaining) {
      $('clock-label').textContent = '距离冲刺目标';
      clock.innerHTML = `${pad(Math.floor(remaining / 3600))}<small>小时</small> ${pad(Math.floor(remaining / 60) % 60)}<small>分</small> ${pad(remaining % 60)}<small>秒</small>`;
    } else if (!clock.classList.contains('is-finished')) {
      $('clock-label').textContent = '复盘模式';
      clock.textContent = '考试已开始';
    }
    clock.classList.toggle('is-finished', remaining === 0);
    if (mock?.status === 'live') {
      const examSeconds = secondsLeft(mock.endsAt, now);
      if (!examSeconds) finishMock(true);
      else {
        const timer = $('mock-timer');
        if (timer) timer.textContent = `${pad(Math.floor(examSeconds / 60))}:${pad(examSeconds % 60)}`;
      }
    }
  }

  const newEntry = id => ({ id, selected: null, revealed: true, rated: null });
  const currentEntry = session => session?.trail[session.position] ?? null;
  const endAuto = () => clearTimeout(autoTimer);

  function createSession(sessionMode) {
    const ids = sessionMode === 'review' ? [] : Quiz.practiceIds(sessionMode)
      .filter(id => sessionMode !== 'flash' || !favoritesOnly || Quiz.item(id).favorite);
    let first = ids[0];
    if (sessionMode === 'review') first = Quiz.nextReview();
    const session = {
      ids, baseIndex: 0, trail: first ? [newEntry(first)] : [],
      position: 0, ended: false, visited: new Set()
    };
    sessions.set(sessionMode, session);
    return session;
  }

  function activeSession() {
    return mode === 'mock' ? null : sessions.get(mode) ?? createSession(mode);
  }

  function appendEntry(session, id) {
    session.trail.splice(session.position + 1);
    session.trail.push(newEntry(id));
    session.position = session.trail.length - 1;
    session.ended = false;
  }

  function setMode(next) {
    if (!modes.includes(next)) return;
    endAuto();
    if (next === 'review') {
      const saved = sessions.get(next);
      const pending = Quiz.reviewIds().length;
      if ((!pending && next !== mode) || (pending && (saved?.ended || !currentEntry(saved)))) {
        sessions.delete(next);
      }
    }
    mode = next;
    saveSession();
    render();
  }

  function reloadDeck() {
    endAuto();
    createSession(mode);
    render({ keepToolsFocus: true });
  }

  function nextDrill(session, current) {
    const pending = Quiz.reviewIds().filter(id => session.ids.includes(id));
    const due = pending.find(id => id !== current.id && Quiz.item(id).due <= Quiz.step
      && session.trail.findLast(entry => entry.id === id)?.selected !== null);
    if (due) return due;
    while (session.baseIndex + 1 < session.ids.length) {
      const id = session.ids[++session.baseIndex];
      const record = Quiz.item(id);
      if (id !== current.id && !session.trail.some(entry => entry.id === id)
        && (!record.pending || record.due <= Quiz.step)) return id;
    }
    if (!pending.length) return null;
    const recent = session.trail.slice(-5).map(entry => entry.id);
    const filler = session.ids.filter(id => id !== current.id && !Quiz.item(id).pending);
    return filler.find(id => !recent.includes(id)) ?? filler[0] ?? null;
  }

  function nextQuestion() {
    endAuto();
    if (mode === 'mock') {
      if (mock?.status !== 'live') return;
      if (mock.position === mock.ids.length - 1) { askSubmit(); return; }
      mock.position += 1;
      saveSession();
      render({ focusQuestion: true });
      return;
    }
    const session = activeSession();
    const current = currentEntry(session);
    if (!current || session.ended) return;
    if (session.position < session.trail.length - 1) session.position += 1;
    else {
      let id;
      if (mode === 'review') {
        id = Quiz.nextReview(current.id, session.trail.slice(-5).map(entry => entry.id));
      } else if (mode === 'flash') {
        id = session.ids[++session.baseIndex];
      } else {
        id = nextDrill(session, current);
      }
      if (id) appendEntry(session, id);
      else session.ended = true;
    }
    render({ focusQuestion: true });
  }

  function previousQuestion() {
    endAuto();
    if (mode === 'mock') {
      if (mock?.status !== 'live' || mock.position === 0) return;
      mock.position -= 1;
      saveSession();
    } else {
      const session = activeSession();
      if (session.ended) session.ended = false;
      else if (session.position > 0) session.position -= 1;
      else return;
    }
    render({ focusQuestion: true });
  }

  function jumpTo(id) {
    endAuto();
    if (mode === 'mock') {
      if (mock?.status !== 'live') return;
      const position = mock.ids.indexOf(id);
      if (position < 0) return;
      mock.position = position;
      saveSession();
    } else {
      const session = activeSession();
      const historyIndex = session.trail.findLastIndex(entry => entry.id === id);
      if (historyIndex >= 0) {
        const record = Quiz.item(id);
        const canRetry = mode === 'review' && record.pending && record.due <= Quiz.step
          && session.trail[historyIndex].selected && currentEntry(session)?.id !== id;
        if (canRetry) appendEntry(session, id);
        else session.position = historyIndex;
      } else {
        if (mode !== 'review' && !session.ids.includes(id)) return;
        appendEntry(session, id);
      }
      if (mode !== 'review') session.baseIndex = session.ids.indexOf(id);
      session.ended = false;
    }
    if (matchMedia('(max-width: 760px)').matches) setNavOpen(false);
    render({ focusQuestion: true, scrollQuestion: true });
  }

  function waiting(id) {
    const record = Quiz.item(id);
    if (!record.pending || record.due <= Quiz.step) return 0;
    // A completely full pool still needs a question to move its practice clock.
    if (mode === 'review' && Quiz.stats().pending === Quiz.bank.length
      && !Quiz.reviewIds().some(other => Quiz.item(other).due <= Quiz.step)) return 0;
    return record.due - Quiz.step;
  }

  function selectOption(key) {
    if (mode === 'flash') return;
    if (mode === 'mock') {
      if (mock?.status !== 'live') return;
      if (Date.now() >= mock.endsAt) { finishMock(true); return; }
      const id = mock.ids[mock.position];
      if (!Quiz.byId.get(id).options.some(option => option.key === key)) return;
      mock.answers[id] = key;
      saveSession();
      render();
      document.querySelector(`[data-option="${key}"]`)?.focus({ preventScroll: true });
      return;
    }
    const session = activeSession();
    const entry = currentEntry(session);
    if (!entry || session.ended || entry.selected || waiting(entry.id)) return;
    const result = Quiz.answer(entry.id, key);
    if (!result) return;
    entry.selected = key;
    session.visited.add(entry.id);
    render();
    const feedback = $('answer-feedback');
    feedback?.focus({ preventScroll: true });
    if (!result.correct) feedback?.scrollIntoView({ block: 'nearest' });
    if (result.correct && Quiz.prefs.autoNext) {
      autoTimer = setTimeout(() => {
        if (!document.querySelector('dialog[open]') && currentEntry(activeSession()) === entry) nextQuestion();
      }, 650);
    }
  }

  function startMock(preset) {
    const settings = presets[preset];
    if (!settings) return;
    const ids = Quiz.mockIds(settings.count);
    if (ids.length !== settings.count) { showToast('当前题库题量不足。'); return; }
    mock = {
      preset, ids, answers: Object.create(null), position: 0, status: 'live',
      endsAt: Date.now() + settings.minutes * 60000, sent: false, result: null
    };
    saveSession();
    render({ focusQuestion: true, scrollQuestion: true });
    updateClock();
  }

  function askSubmit() {
    if (mock?.status !== 'live') return;
    const left = mock.ids.length - Object.keys(mock.answers).length;
    const message = left ? `还有 ${left} 道题未作答，确定交卷？` : '所有题目已作答，确定交卷？';
    if (window.confirm(message)) finishMock();
  }

  function finishMock(expired = false) {
    if (mock?.status !== 'live') return;
    mock.status = 'finished';
    mock.result = Quiz.scoreMock(mock.ids, mock.answers, mock.preset);
    saveSession();
    if (mode === 'mock') render({ focusQuestion: true });
    else renderStats();
    if (expired) showToast('模考时间到，已自动交卷。');
  }

  function questionState(id) {
    const record = Quiz.item(id);
    if (record.pending) return ['is-review', '待消错'];
    if (record.mastered) return ['is-mastered', '已掌握'];
    if (record.attempts || record.familiar) return ['is-seen', '已练习'];
    return ['is-new', '未做'];
  }

  function setNavOpen(open) {
    navOpen = open;
    $('question-nav').classList.toggle('is-open', navOpen);
    $('nav-toggle').setAttribute('aria-expanded', String(navOpen));
    $('nav-toggle').textContent = navOpen ? '收起题号' : '展开题号';
  }

  function renderNav(session, background = false) {
    const pending = mode === 'review' ? Quiz.reviewIds() : [];
    const inMock = mode === 'mock' && mock?.status === 'live';
    const entry = currentEntry(session);
    const currentId = inMock ? mock.ids[mock.position] : session?.ended ? null : entry?.id;
    const ids = inMock ? mock.ids : mode === 'review'
      ? [...new Set([...pending, ...(currentId ? [currentId] : [])])]
      : session?.ids ?? [];
    const hasNav = mode !== 'mock' || inMock;
    $('question-nav').hidden = !hasNav;
    $('workspace').classList.toggle('no-nav', !hasNav);
    if (!hasNav) return;
    const visited = session?.visited ?? new Set();
    const done = inMock ? Object.keys(mock.answers).length : ids.filter(id => visited.has(id)).length;
    $('nav-label').textContent = mode === 'review' ? '待消错题' : mode === 'flash' ? '已标记本组闪卡' : '本组作答进度';
    $('nav-progress').textContent = mode === 'review' ? `${pending.length} 道` : `${done} / ${ids.length}`;
    const meter = $('progress-meter');
    meter.hidden = mode === 'review';
    meter.max = Math.max(1, ids.length);
    meter.value = done;
    const grid = $('nav-grid');
    const scrollTop = grid.scrollTop;
    const markup = ids.map((id, index) => {
      const [state, label] = inMock
        ? mock.answers[id] ? ['is-seen', '已作答'] : ['is-new', '未作答']
        : questionState(id);
      const number = mode === 'review' ? bankPositions.get(id) : index + 1;
      const current = id === currentId;
      return `<button type="button" class="nav-number ${state}${current ? ' is-current' : ''}"
        data-jump="${escape(id)}" aria-label="第 ${number} 题，${label}"${current ? ' aria-current="step"' : ''}>${pad(number)}</button>`;
    }).join('') || '<p class="muted nav-empty">暂无可跳转题目</p>';
    const focused = background && grid.contains(document.activeElement) ? document.activeElement.dataset.jump : null;
    if (setMarkup(grid, markup)) {
      grid.scrollTop = scrollTop;
      if (focused) [...grid.children].find(button => button.dataset.jump === focused)?.focus({ preventScroll: true });
    }
    const selected = grid.querySelector('.is-current');
    if (!background && grid.clientHeight && selected) {
      const item = selected.getBoundingClientRect();
      const bounds = grid.getBoundingClientRect();
      if (item.top < bounds.top) grid.scrollTop -= bounds.top - item.top;
      if (item.bottom > bounds.bottom) grid.scrollTop += item.bottom - bounds.bottom;
    }
    const legend = inMock
      ? [['is-new', '未作答'], ['is-seen', '已作答'], ['is-current', '当前']]
      : [['is-new', '未做'], ['is-seen', '已练习'], ['is-mastered', '已掌握'], ['is-review', '待消错'], ['is-current', '当前']];
    $('nav-legend').innerHTML = legend.map(([state, label]) => `<span><i class="${state}" aria-hidden="true"></i>${label}</span>`).join('');
  }

  function toolsMarkup() {
    if (mode === 'mock') return '';
    if (mode === 'review') {
      return `<div class="filter-panel review-tools"><div class="filter-line">
        <div><strong class="filter-label">错题循环死磕</strong><p class="muted">答错后间隔 3～5 次作答重练，连对 ${Quiz.prefs.threshold} 次出池。</p></div>
        <button type="button" class="button button-quiet" data-action="settings">设置连对次数</button>
      </div></div>`;
    }
    if (mode === 'flash') {
      return `<div class="filter-panel"><div class="filter-line">
        <div><strong class="filter-label">闪卡背题</strong><p class="muted">直接看答案，碰到模糊的题随手送入错题池。</p></div>
        <button type="button" class="chip" aria-pressed="${favoritesOnly}" data-action="favorites">仅看收藏</button>
      </div></div>`;
    }
    const modules = mode === 'modules';
    const values = modules ? Quiz.categories : Quiz.highTags;
    const selection = modules ? Quiz.prefs.categories : Quiz.prefs.tags;
    const counts = modules ? categoryCounts : tagCounts;
    const sortOptions = {
      smart: '优先未做与薄弱题', order: '顺序刷题', random: '随机乱序'
    };
    const options = Object.entries(sortOptions).map(([value, label]) =>
      `<option value="${value}"${value === Quiz.prefs.sort ? ' selected' : ''}>${label}</option>`
    ).join('');
    return `<div class="filter-panel">
      <div class="filter-line filter-head">
        <strong class="filter-label">${modules ? '练习模块' : '高频标签'}</strong>
        <button type="button" class="button button-quiet filter-all" data-action="filter-all">${selection.length === values.length ? '清空' : '全选'}</button>
      </div>
      <div class="chip-list" role="group" aria-label="${modules ? '选择练习模块' : '匹配任一已选标签'}">
        ${values.map(value => `<button type="button" class="chip" data-filter="${escape(value)}" aria-pressed="${selection.includes(value)}">${escape(value)} <span>${counts.get(value)}</span></button>`).join('')}
      </div>
      <div class="filter-line filter-options">
        <label class="sort-control"><span>出题策略</span><select id="practice-sort">${options}</select></label>
        <label class="auto-control"><input type="checkbox" class="toggle" id="practice-auto"${Quiz.prefs.autoNext ? ' checked' : ''}><span>答对自动下一题</span></label>
      </div>
    </div>`;
  }

  function optionsMarkup(question, selected, reveal, disabled = false) {
    return `<div class="options" aria-label="答案选项">${question.options.map(option => {
      const correct = reveal && option.key === question.answer;
      const picked = selected === option.key;
      const wrong = reveal && picked && !correct;
      const state = correct ? ' is-correct' : wrong ? ' is-wrong' : picked ? ' is-selected' : '';
      const content = `<span class="option-key">${escape(option.key)}</span><span class="option-text">${escape(option.text)}</span>
        ${correct ? '<span class="option-mark">正确答案</span>' : wrong ? '<span class="option-mark">你的选择</span>' : ''}`;
      return reveal ? `<div class="option${state}">${content}</div>`
        : `<button type="button" class="option${state}" data-option="${escape(option.key)}" aria-pressed="${picked}"${disabled ? ' disabled' : ''}>${content}</button>`;
    }).join('')}</div>`;
  }

  function questionNotes(question, record) {
    return `<details class="note-box"${record.note ? ' open' : ''}>
      <summary>助记笔记${record.note ? ' · 已保存' : ''}</summary>
      <textarea id="question-note" data-note-id="${escape(question.id)}" rows="2" maxlength="${Quiz.noteLimit}"
        aria-label="助记笔记" placeholder="记一个关键词、易混点或口诀…">
${escape(record.note)}</textarea>
    </details>`;
  }

  function pagerMarkup(disablePrevious, nextLabel = '下一题') {
    return `<div class="pager"><button type="button" class="button" data-action="previous"${disablePrevious ? ' disabled' : ''}>‹ 上一题</button>
      <button type="button" class="button primary" data-action="next">${nextLabel} <span aria-hidden="true">›</span></button></div>`;
  }

  function questionMarkup(session) {
    const liveMock = mode === 'mock';
    const flash = mode === 'flash';
    const entry = liveMock ? { id: mock.ids[mock.position], selected: mock.answers[mock.ids[mock.position]] } : currentEntry(session);
    const question = Quiz.byId.get(entry?.id);
    if (!question) return '';
    const record = Quiz.item(question.id);
    const showAnswer = !liveMock && (entry.selected || (flash && entry.revealed));
    const showWaiting = !liveMock && !flash && !entry.selected && waiting(question.id);
    const correct = entry.selected === question.answer;
    const progress = mode === 'review' ? `题库第 ${pad(bankPositions.get(question.id))} 题`
      : `第 ${pad(liveMock ? mock.position + 1 : session.ids.indexOf(question.id) + 1)} / ${pad(liveMock ? mock.ids.length : session.ids.length)} 题`;
    const reviewRecord = record.pending || record.misses || mode === 'review'
      ? `<span class="badge badge-review">错 ${record.misses} 次 · 连对 ${Math.min(record.streak, Quiz.prefs.threshold)}/${Quiz.prefs.threshold}</span>` : '';
    const familiarity = flash ? `<span class="badge">熟练度 ${record.familiar}</span>` : '';
    const filler = mode === 'review' && !record.pending && !entry.selected
      ? '<span class="badge">间隔练习</span>' : '';
    const tags = liveMock ? '' : `<div class="question-tags">${question.tags.map(tag => `<span class="tag">${escape(tag)}</span>`).join('')}</div>`;
    const feedback = showAnswer ? `<div id="answer-feedback" class="feedback ${flash || correct ? 'feedback-correct' : 'feedback-wrong'}" tabindex="-1">
      <strong class="feedback-title">${flash ? '记忆要点' : correct ? '回答正确' : '回答有误'} · 正确答案 ${escape(question.answer)}</strong>
      <p>${escape(question.explanation || '此题仅提供参考答案。')}</p><cite>${escape(question.source)}</cite>
    </div>` : showWaiting ? `<div class="feedback feedback-wait" role="status"><strong>还需间隔 ${showWaiting} 次作答</strong><p>先做其他题，这道题到期后会再次出现。</p></div>` : '';
    const flashActions = flash ? `<div class="flash-actions">
      <button type="button" class="button secondary" data-action="flash-toggle">${entry.revealed ? '遮住答案' : '显示答案'}</button>
      <button type="button" class="button" data-action="flash-weak"${entry.rated !== null ? ' disabled' : ''}>还是模糊</button>
      <button type="button" class="button success" data-action="flash-known"${entry.rated !== null ? ' disabled' : ''}>已记牢 <small>+1 熟练度</small></button>
    </div>` : '';
    const examBar = liveMock ? `<div class="exam-toolbar">
      <strong>${presets[mock.preset].name}</strong><span class="exam-timer" id="mock-timer" aria-label="模考剩余时间"></span>
      <button type="button" class="button danger" data-action="submit-mock">交卷</button></div>` : '';
    return `${examBar}<article class="question-card">
      <div class="question-top">
        <div class="question-meta"><span class="badge badge-red">${escape(question.category)}</span>${liveMock ? '' : reviewRecord + familiarity + filler}</div>
        ${liveMock ? '' : `<div class="question-actions">
          <button type="button" class="button button-quiet weak-button" data-action="mark-weak" aria-pressed="${record.pending}"${record.pending ? ' disabled' : ''}>${record.pending ? '待消错' : '标易错'}</button>
          <button type="button" class="icon-button favorite-button" data-action="favorite" aria-pressed="${record.favorite}" aria-label="${record.favorite ? '取消收藏' : '收藏此题'}" title="${record.favorite ? '取消收藏' : '收藏此题'} (F)">${record.favorite ? '★' : '☆'}</button>
        </div>`}
      </div>
      <h2 class="question-title" id="question-title" tabindex="-1">${escape(question.question)}</h2>
      ${tags}
      ${question.image ? `<figure class="question-figure"><img src="${escape(question.image)}" alt="图形推理原题图" loading="eager" decoding="async"></figure>` : ''}
      ${optionsMarkup(question, entry.selected, showAnswer, showWaiting || flash)}
      ${feedback}${flashActions}
      ${liveMock ? '' : questionNotes(question, record)}
      <div class="question-footer"><span class="question-position">${progress}</span>
        ${pagerMarkup(liveMock ? mock.position === 0 : session.position === 0,
          liveMock && mock.position === mock.ids.length - 1 ? '交卷' : '下一题')}</div>
    </article>`;
  }

  function emptyMarkup(session) {
    let title = '当前筛选没有题目';
    let description = '调整上方筛选即可继续练习。';
    let actions = '';
    if (!Quiz.bank.length) {
      title = '题库加载失败';
      description = '请确认 index.html 和 data/questions.js 保持原来的文件夹结构。';
    } else if (mode === 'review') {
      title = '错题池已清空';
      description = '练习中答错或手动标为易错的题，会在这里循环出现。';
      actions = '<button type="button" class="button primary" data-action="go-modules">开始分模块刷题</button>';
    } else if (session.ended) {
      title = '本轮练习完成';
      description = mode === 'flash' ? '可以再过一轮闪卡，或返回错题池巩固。' : '可以重刷本组，或去错题池巩固薄弱题。';
      actions = '<button type="button" class="button primary" data-action="restart">再来一轮</button> <button type="button" class="button" data-action="go-review">查看错题池</button>';
    } else if (mode === 'flash' && favoritesOnly) {
      title = '还没有收藏题目';
      description = '刷题时点击星标，或按 F 收藏当前题。';
      actions = '<button type="button" class="button primary" data-action="favorites">查看全部闪卡</button>';
    }
    if (session.trail.length) actions += ' <button type="button" class="button" data-action="previous">返回上一题</button>';
    return `<section class="empty-card"><h2 class="question-title" id="question-title" tabindex="-1">${title}</h2>
      <p>${description}</p><div class="empty-actions">${actions}</div></section>`;
  }

  function mockLobby() {
    const history = Quiz.mockHistory.filter(entry => Object.hasOwn(presets, entry.preset)
      && [entry.finishedAt, entry.correct, entry.total].every(Number.isSafeInteger)
      && entry.finishedAt > 0 && entry.finishedAt <= 8640000000000000);
    return `<section class="mock-lobby"><h2 class="question-title" id="question-title" tabindex="-1">限时模考</h2>
      <p class="muted">按现有题库的六模块题量比例抽题。交卷后查看分模块正确率和错题解析。</p>
      <div class="preset-grid">${Object.entries(presets).map(([id, preset]) => `<button type="button" class="preset-card" data-preset="${id}">
        <strong>${preset.name}</strong><span class="preset-figures">${preset.count} <small>题</small> / ${preset.minutes} <small>分钟</small></span>
        <span class="muted">${preset.description}</span><span class="preset-cta">开始模考 <span aria-hidden="true">→</span></span></button>`).join('')}</div>
      ${history.length ? `<details class="review-question mock-history"><summary>最近模考成绩</summary><ul>${history.map(entry =>
        `<li>${escape(new Date(entry.finishedAt).toLocaleString('zh-CN'))} · ${presets[entry.preset].name} · ${entry.correct} / ${entry.total}</li>`).join('')}</ul></details>` : ''}
      </section>`;
  }

  function mockResult() {
    const result = mock.result;
    const wrongList = result.misses.map(id => {
      const question = Quiz.byId.get(id);
      const selected = mock.answers[id];
      const correctOption = question.options.find(option => option.key === question.answer);
      return `<details class="review-question"><summary><span>第 ${mock.ids.indexOf(id) + 1} 题</span> ${escape(question.question)}</summary>
        <p><strong>${selected ? '你的选择 ' + escape(selected) : '未作答'}</strong> · 正确选项 ${escape(question.answer)}. ${escape(correctOption?.text)}</p>
        <p>${escape(question.explanation || '此题仅提供参考答案。')}</p></details>`;
    }).join('');
    return `<section class="result-card">
      <p class="muted">${presets[mock.preset].name} · 已交卷</p>
      <h2 class="question-title" id="question-title" tabindex="-1">模考成绩</h2>
      <div class="result-grid">
        <div class="result-metric"><span>得分</span><strong>${result.correct} / ${result.total}</strong></div>
        <div class="result-metric"><span>正确率</span><strong>${percent(result.correct, result.total)}</strong></div>
        <div class="result-metric"><span>答错 / 未答</span><strong>${result.wrong} / ${result.unanswered}</strong></div>
      </div>
      <div class="settings-actions">
        <button type="button" class="button primary" data-action="send-misses"${result.misses.length ? '' : ' disabled'}>${mock.sent ? '进入错题循环' : '本次错题与漏题送入错题池'}</button>
        <button type="button" class="button" data-action="new-mock">重新组卷</button>
      </div>
      <div class="diagnosis"><h3>分模块诊断</h3><table class="memory-table">
        <thead><tr><th scope="col">模块</th><th scope="col">做对 / 总题量</th><th scope="col">正确率</th></tr></thead>
        <tbody>${result.categories.filter(group => group.total).map(group => `<tr><th scope="row">${escape(group.category)}</th>
          <td>${group.correct} / ${group.total}</td><td>${percent(group.correct, group.total)}</td></tr>`).join('')}</tbody>
      </table></div>
      ${wrongList ? `<div class="review-list"><h3>错题与漏题解析</h3>${wrongList}</div>` : ''}
    </section>`;
  }

  const previousMarkup = new WeakMap();
  function setMarkup(element, markup) {
    if (previousMarkup.get(element) === markup) return false;
    element.innerHTML = markup;
    previousMarkup.set(element, markup);
    return true;
  }

  function renderPrompt(session, background = false) {
    const prompt = $('prompt-area');
    const note = $('question-note');
    if (background && note === document.activeElement) {
      deferredPrompt = true;
      return;
    }
    if (background && mode === 'mock' && mock) return;
    const markup = mode === 'mock' ? !mock ? mockLobby() : mock.status === 'live' ? questionMarkup() : mockResult()
      : session.ended || !currentEntry(session) ? emptyMarkup(session) : questionMarkup(session);
    const openNote = background && note?.closest('details').open;
    const focused = background && prompt.contains(document.activeElement) ? document.activeElement : null;
    deferredPrompt = false;
    if (!setMarkup(prompt, markup)) return;
    if (openNote && $('question-note')) $('question-note').closest('details').open = true;
    if (focused?.id) $(focused.id)?.focus({ preventScroll: true });
    else if (focused?.dataset.action || focused?.dataset.option) {
      [...prompt.querySelectorAll('button')].find(button => button.dataset.action === focused.dataset.action
        && button.dataset.option === focused.dataset.option)?.focus({ preventScroll: true });
    }
    if (mode === 'mock' && mock?.status === 'live') {
      const remaining = secondsLeft(mock.endsAt);
      $('mock-timer').textContent = `${pad(Math.floor(remaining / 60))}:${pad(remaining % 60)}`;
    }
  }

  function render({ focusQuestion = false, scrollQuestion = false, keepToolsFocus = false, background = false } = {}) {
    const session = activeSession();
    for (const button of $('mode-tabs').querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    }
    renderStats();
    const toolFocus = (background || keepToolsFocus) && $('practice-tools').contains(document.activeElement)
      ? { id: document.activeElement.id, action: document.activeElement.dataset.action, filter: document.activeElement.dataset.filter } : null;
    const toolsChanged = setMarkup($('practice-tools'), toolsMarkup());
    if (toolFocus && toolsChanged) {
      const tools = [...$('practice-tools').querySelectorAll('button, input, select')];
      tools.find(control => (toolFocus.id && control.id === toolFocus.id)
        || (toolFocus.action && control.dataset.action === toolFocus.action)
        || (toolFocus.filter && control.dataset.filter === toolFocus.filter))?.focus({ preventScroll: true });
    }
    renderPrompt(session, background);
    renderNav(session, background);
    const examKeys = mode === 'mock' && mock?.status !== 'live';
    $('shortcuts').hidden = examKeys;
    $('shortcuts').innerHTML = mode === 'flash'
      ? '<span><kbd>Space</kbd> 翻卡 / 下一题</span><span><kbd>←</kbd><kbd>→</kbd> 翻题</span><span><kbd>Enter</kbd> 下一题</span><span><kbd>F</kbd> 收藏</span>'
      : '<span><kbd>A</kbd>–<kbd>D</kbd> 或 <kbd>1</kbd>–<kbd>4</kbd> 作答</span><span><kbd>←</kbd><kbd>→</kbd> 翻题</span><span><kbd>Enter</kbd> 下一题</span>'
        + (mode === 'mock' ? '' : '<span><kbd>F</kbd> 收藏</span>');
    if (focusQuestion) {
      const title = $('question-title');
      title?.focus({ preventScroll: true });
      const card = title?.closest('article, section');
      if (card) {
        const clearance = parseFloat(getComputedStyle(card).scrollMarginBlockStart) || 0;
        if (scrollQuestion || title.getBoundingClientRect().top < clearance + 6) {
          card.scrollIntoView({ block: 'start' });
        }
      }
    }
  }

  function refreshCloudProgress(previousPrefs, replaced) {
    const prefs = Quiz.prefs;
    if (prefs.theme !== previousPrefs.theme) applyTheme();
    if (document.activeElement !== $('mastery-threshold')) $('mastery-threshold').value = prefs.threshold;
    $('auto-next').checked = prefs.autoNext;
    if (!prefs.autoNext) endAuto();
    if (replaced) {
      endAuto();
      for (const session of sessions.values()) {
        session.visited.clear();
        for (const entry of session.trail) { entry.selected = null; entry.rated = null; }
      }
      if (mock?.status === 'finished') { mock = null; saveSession(); }
    }
    for (const kind of ['modules', 'high', 'flash']) {
      const session = sessions.get(kind);
      if (!session) continue;
      const filter = kind === 'modules' ? 'categories' : 'tags';
      if (!(kind === 'flash' && favoritesOnly) && (kind === 'flash' || (prefs.sort === previousPrefs.sort
        && JSON.stringify(prefs[filter]) === JSON.stringify(previousPrefs[filter])))) continue;
      if (kind !== mode || !currentEntry(session)) { sessions.delete(kind); continue; }
      const id = currentEntry(session).id;
      const ids = Quiz.practiceIds(kind).filter(id => kind !== 'flash' || !favoritesOnly || Quiz.item(id).favorite);
      session.ids = ids.includes(id) ? ids : [id, ...ids];
      session.baseIndex = session.ids.indexOf(id);
    }
    if (mode === 'review' && !currentEntry(activeSession()) && Quiz.reviewIds().length) sessions.delete('review');
    render({ background: true });
  }

  function toggleCurrentFavorite() {
    const session = activeSession();
    const entry = currentEntry(session);
    if (!entry || session.ended) return;
    const favorite = Quiz.toggleFavorite(entry.id);
    const button = document.querySelector('[data-action="favorite"]');
    if (button) {
      previousMarkup.delete($('prompt-area'));
      const label = favorite ? '取消收藏' : '收藏此题';
      button.textContent = favorite ? '★' : '☆';
      button.setAttribute('aria-pressed', String(favorite));
      button.setAttribute('aria-label', label);
      button.title = label + ' (F)';
    }
    showStorageStatus();
    showToast(favorite ? '已收藏' : '已取消收藏');
  }

  function toggleFlash(advanceOnReveal = false) {
    const session = activeSession();
    const entry = currentEntry(session);
    if (mode !== 'flash' || !entry || session.ended) return;
    if (advanceOnReveal && (entry.rated !== null || (entry.revealed && entry.flipped))) {
      nextQuestion();
      return;
    }
    entry.revealed = !entry.revealed;
    if (!entry.revealed) entry.flipped = true;
    render({ focusQuestion: true });
  }

  function rateFlash(known) {
    const session = activeSession();
    const entry = currentEntry(session);
    if (mode !== 'flash' || !entry || entry.rated !== null) return;
    entry.rated = known;
    session.visited.add(entry.id);
    Quiz.flash(entry.id, known);
    showToast(known ? '熟练度 +1' : '已加入错题循环');
    nextQuestion();
  }

  function markWeak() {
    const entry = currentEntry(activeSession());
    if (!entry || !Quiz.markWeak(entry.id)) return;
    render();
    showToast('已加入错题循环');
  }

  function openDialog(dialog) {
    endAuto();
    dialog.showModal();
  }

  function openSettings() {
    $('auto-next').checked = Quiz.prefs.autoNext;
    $('mastery-threshold').value = Quiz.prefs.threshold;
    openDialog($('settings-dialog'));
  }

  function exportProgress() {
    const backup = { ...JSON.parse(Quiz.exportProgress()), session: sessionSnapshot() };
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'PICC-笔试冲刺进度.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toastOnClose = '已导出进度备份';
    $('settings-dialog').close();
  }

  function resetSession(saved) {
    endAuto();
    sessions.clear();
    mock = null;
    favoritesOnly = false;
    mode = 'modules';
    restoreSession(saved);
    previousMarkup.delete($('prompt-area'));
    saveSession();
    applyTheme();
    render();
    updateClock();
  }

  $('mode-tabs').addEventListener('click', event => {
    const button = event.target.closest('[data-mode]');
    if (button) setMode(button.dataset.mode);
  });
  $('theme-button').addEventListener('click', () => {
    Quiz.setPrefs({ theme: Quiz.prefs.theme === 'dark' ? 'light' : 'dark' });
    applyTheme();
  });
  $('cheat-button').addEventListener('click', () => openDialog($('cheat-dialog')));
  $('settings-button').addEventListener('click', openSettings);
  $('sync-button').addEventListener('click', () => {
    updateSyncDialog();
    openDialog($('sync-dialog'));
  });
  $('sync-form').addEventListener('submit', event => {
    event.preventDefault();
    const field = $('sync-key');
    const key = field.value.trim();
    if (Quiz.validSyncKey(key)) switchSyncRoom(key);
    else {
      field.setCustomValidity('请使用 3～48 位英文字母、数字、下划线或短横线。');
      field.reportValidity();
    }
  });
  $('sync-key').addEventListener('input', event => event.target.setCustomValidity(''));
  $('sync-copy').addEventListener('click', copySyncLink);
  $('sync-now').addEventListener('click', () => {
    $('sync-message').textContent = navigator.onLine ? '' : '网络离线，联网后会自动同步。';
    syncNow();
  });
  $('nav-toggle').addEventListener('click', () => setNavOpen(!navOpen));
  $('nav-grid').addEventListener('click', event => {
    const button = event.target.closest('[data-jump]');
    if (button) jumpTo(button.dataset.jump);
  });
  $('cheat-tabs').addEventListener('click', event => {
    const tab = event.target.closest('[data-cheat]');
    if (!tab) return;
    for (const button of $('cheat-tabs').querySelectorAll('[data-cheat]')) {
      const selected = button === tab;
      button.setAttribute('aria-pressed', String(selected));
      $('cheat-' + button.dataset.cheat).hidden = !selected;
    }
    $('cheat-body').scrollTop = 0;
  });
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', event => {
      const box = dialog.getBoundingClientRect();
      if (event.target === dialog && (event.clientX < box.left || event.clientX > box.right
        || event.clientY < box.top || event.clientY > box.bottom)) dialog.close();
    });
  }
  $('settings-dialog').addEventListener('close', () => {
    if (toastOnClose) showToast(toastOnClose);
    toastOnClose = '';
  });
  $('auto-next').addEventListener('change', event => {
    Quiz.setPrefs({ autoNext: event.target.checked });
    render({ keepToolsFocus: true });
  });
  $('mastery-threshold').addEventListener('change', event => {
    Quiz.setPrefs({ threshold: Number(event.target.value) });
    render();
  });
  $('export-progress').addEventListener('click', exportProgress);
  $('import-progress').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || !window.confirm('导入会替换当前的答题记录、收藏和笔记。继续导入？')) return;
    try {
      const contents = await file.text();
      const { session } = JSON.parse(contents) ?? {};
      Quiz.importProgress(contents);
      resetSession(session);
      toastOnClose = '进度导入成功';
    } catch (error) {
      toastOnClose = error instanceof SyntaxError ? '无法解析此 JSON 进度文件。' : error.message;
    }
    if ($('settings-dialog').open) $('settings-dialog').close();
    else { showToast(toastOnClose); toastOnClose = ''; }
  });
  $('reset-progress').addEventListener('click', () => {
    if (!window.confirm('清空答题记录、错题、收藏和笔记？此操作无法撤销。')) return;
    Quiz.reset();
    resetSession();
    toastOnClose = '答题进度已重置';
    $('settings-dialog').close();
  });

  $('main-panel').addEventListener('change', event => {
    if (event.target.id === 'practice-sort') {
      Quiz.setPrefs({ sort: event.target.value });
      sessions.delete(mode === 'modules' ? 'high' : 'modules');
      reloadDeck();
    }
    if (event.target.id === 'practice-auto') {
      endAuto();
      previousMarkup.delete($('practice-tools'));
      Quiz.setPrefs({ autoNext: event.target.checked });
      showStorageStatus();
    }
  });
  $('prompt-area').addEventListener('input', event => {
    const id = event.target.dataset.noteId;
    if (!id) return;
    previousMarkup.delete($('prompt-area'));
    endAuto();
    Quiz.setNote(id, event.target.value);
    event.target.closest('details').querySelector('summary').textContent = event.target.value
      ? '助记笔记 · 已保存' : '助记笔记';
    showStorageStatus();
  });
  $('prompt-area').addEventListener('focusout', () => {
    if (!deferredPrompt) return;
    setTimeout(() => {
      if (deferredPrompt && !$('prompt-area').contains(document.activeElement)) renderPrompt(activeSession(), true);
    }, 0);
  });
  $('main-panel').addEventListener('click', event => {
    if (event.target.closest('.note-box summary')) endAuto();
    const button = event.target.closest('button');
    if (!button) return;
    const { action, option, filter, preset } = button.dataset;
    if (option) { selectOption(option); return; }
    if (preset) { startMock(preset); return; }
    if (filter || action === 'filter-all') {
      const modules = mode === 'modules';
      const key = modules ? 'categories' : 'tags';
      const values = modules ? Quiz.categories : Quiz.highTags;
      const selected = new Set(Quiz.prefs[key]);
      if (filter) {
        if (selected.size === values.length) { selected.clear(); selected.add(filter); }
        else if (selected.has(filter)) selected.delete(filter);
        else selected.add(filter);
      } else if (selected.size === values.length) selected.clear();
      else values.forEach(value => selected.add(value));
      Quiz.setPrefs({ [key]: [...selected] });
      reloadDeck();
      return;
    }
    switch (action) {
      case 'next': nextQuestion(); break;
      case 'previous': previousQuestion(); break;
      case 'favorite': toggleCurrentFavorite(); break;
      case 'mark-weak': markWeak(); break;
      case 'flash-toggle': toggleFlash(); break;
      case 'flash-known': rateFlash(true); break;
      case 'flash-weak': rateFlash(false); break;
      case 'go-modules': setMode('modules'); break;
      case 'go-review': setMode('review'); break;
      case 'restart': reloadDeck(); break;
      case 'settings': openSettings(); break;
      case 'favorites': favoritesOnly = !favoritesOnly; reloadDeck(); break;
      case 'submit-mock': askSubmit(); break;
      case 'new-mock': mock = null; saveSession(); render({ focusQuestion: true }); break;
      case 'send-misses':
        if (!mock.sent) {
          Quiz.sendMockMisses(mock.result.misses);
          mock.sent = true;
          saveSession();
          sessions.delete('review');
          showToast('本次错题和漏题已进入错题循环');
        }
        setMode('review');
        break;
    }
  });

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.altKey
      || event.metaKey || document.querySelector('dialog[open]')
      || event.target.closest?.('input, select, textarea, [contenteditable="true"]')) return;
    const key = event.key.toLowerCase();
    const nativeControl = event.target.closest?.('button:not(.option), a, summary');
    if ((key === 'enter' || key === ' ') && nativeControl) return;
    const options = { a: 'A', b: 'B', c: 'C', d: 'D', e: 'E', 1: 'A', 2: 'B', 3: 'C', 4: 'D', 5: 'E' };
    if (options[key] && mode !== 'flash') selectOption(options[key]);
    else if (key === 'enter' || key === 'arrowright') nextQuestion();
    else if (key === 'arrowleft') previousQuestion();
    else if (key === 'f' && mode !== 'mock') toggleCurrentFavorite();
    else if (key === ' ' && mode === 'flash') toggleFlash(true);
    else return;
    event.preventDefault();
  });

  Quiz.rememberRoom();
  Quiz.watchLocalChanges(queuePush);
  restoreSession(loadSession());
  applyTheme();
  render();
  updateClock();
  setInterval(updateClock, 1000);
  setInterval(renderStats, 30000);
  $('sync-now').disabled = !cloudAvailable;
  showSyncStatus(cloudAvailable ? 'syncing' : 'local');
  if (cloudAvailable) {
    const pullWhenVisible = () => { if (document.visibilityState === 'visible') syncNow(); };
    setInterval(pullWhenVisible, 3500);
    document.addEventListener('visibilitychange', pullWhenVisible);
    window.addEventListener('focus', pullWhenVisible);
    window.addEventListener('online', syncNow);
    window.addEventListener('offline', () => showSyncStatus('local'));
    syncNow();
  }
})();
