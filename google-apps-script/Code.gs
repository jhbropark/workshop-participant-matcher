const SPREADSHEET_ID = '1K9WbtUH3S-IsgXPeLDLhnN0yDyruh1ksfz7RicAfNb8';
const ALLOWED_SOURCES = ['talk.varis.kr', '1on1.varis.kr', 'workshop-1on1-matcher.vercel.app', 'talkwith.varis.kr', 'team.varis.kr', 'dice.varis.kr', 'semina.varis.kr', 'seminawith.varis.kr'];
const PROJECTS = {
  'talk.varis.kr': 'talk-1on1',
  '1on1.varis.kr': 'talk-1on1',
  'workshop-1on1-matcher.vercel.app': 'talk-1on1',
  'talkwith.varis.kr': 'talk-group',
  'team.varis.kr': 'team-group',
  'dice.varis.kr': 'dice-1on1',
  'semina.varis.kr': 'semina-1on1',
  'seminawith.varis.kr': 'semina-group',
};
// 기본값은 항상 등록 가능 상태입니다.
// 명시적으로 종료해야 할 때만 source별 종료 시각을 추가합니다.
const REGISTRATION_CLOSED_AT = {};
const SYNC_TOKEN = 'talk-varis-sync-v1';
const SHEETS = {
  sync: 'sync_log',
  active: 'active_match_history',
  archive: 'archive_match_history',
  presses: 'match_press_count',
  topics: 'interview_topics',
  pairs: 'pair_history',
  participants: 'project_participants',
  facilitators: 'facilitator_history',
  waiting: 'waiting_history',
  aggregatePairs: 'history_aggregate_pairs',
  aggregateState: 'history_aggregate_state',
};

const HISTORY_CACHE_TTL_SECONDS = 30;
const HISTORY_AGGREGATE_VERSION = 'v1';

function historyCacheKey_(source, projectKey) {
  return 'history:' + HISTORY_AGGREGATE_VERSION + ':' + source + ':' + projectKey;
}

function normalizeParticipantSnapshot_(source, participants) {
  const normalized = (Array.isArray(participants) ? participants : []).map(item => {
    if (typeof item === 'string') return item.trim();
    if (!item || typeof item !== 'object' || !String(item.name || '').trim()) return null;
    return {
      id: String(item.id || ''),
      name: String(item.name || '').trim(),
      cohort: String(item.cohort || '').trim(),
      email: String(item.email || '').trim().toLowerCase(),
    };
  }).filter(Boolean).slice(0, 40);
  return stripLegacySeminaSample_(source, normalized);
}

function normalizeHistorySnapshot_(snapshot, source) {
  const data = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const pairs = Array.isArray(data.pairs) ? Array.from(new Set(data.pairs.map(String).filter(Boolean))) : [];
  const facilitatorCounts = data.facilitatorCounts && typeof data.facilitatorCounts === 'object' && !Array.isArray(data.facilitatorCounts) ? data.facilitatorCounts : {};
  const waitingHistory = Array.isArray(data.waitingHistory) ? data.waitingHistory.filter(value => typeof value === 'string' && value).slice(-200) : [];
  return {
    pairs,
    participants: normalizeParticipantSnapshot_(source, data.participants),
    facilitatorCounts,
    waitingHistory,
  };
}

function historyResponse_(source, projectKey, snapshot) {
  const normalized = normalizeHistorySnapshot_(snapshot, source);
  return json_({ ok: true, source, projectKey, pairs: normalized.pairs, participants: normalized.participants, facilitatorCounts: normalized.facilitatorCounts, waitingHistory: normalized.waitingHistory, count: normalized.pairs.length });
}

function readHistoryCache_(source, projectKey) {
  try {
    const raw = CacheService.getScriptCache().get(historyCacheKey_(source, projectKey));
    return raw ? normalizeHistorySnapshot_(JSON.parse(raw), source) : null;
  } catch (error) {
    return null;
  }
}

function writeHistoryCache_(source, projectKey, snapshot) {
  try {
    CacheService.getScriptCache().put(historyCacheKey_(source, projectKey), JSON.stringify(normalizeHistorySnapshot_(snapshot, source)), HISTORY_CACHE_TTL_SECONDS);
  } catch (error) {}
}

function ensureHistorySheet_(ss, sheetName, headers) {
  const sheet = ss.getSheetByName(sheetName) || ss.insertSheet(sheetName);
  if (sheet.getLastRow() === 0) sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  return sheet;
}

function readHistoryAggregate_(ss, source, projectKey) {
  const pairSheet = ss.getSheetByName(SHEETS.aggregatePairs);
  const stateSheet = ss.getSheetByName(SHEETS.aggregateState);
  let found = false;
  const pairs = [];
  if (pairSheet && pairSheet.getLastRow() > 1) {
    const values = pairSheet.getDataRange().getValues();
    const headers = values[0].map(String);
    const sourceIndex = headers.indexOf('source');
    const projectIndex = headers.indexOf('projectKey');
    const pairIndex = headers.indexOf('pairKey');
    values.slice(1).forEach(row => {
      if (sourceIndex < 0 || projectIndex < 0 || pairIndex < 0) return;
      if (String(row[sourceIndex] || '') !== source || String(row[projectIndex] || '') !== projectKey) return;
      const pair = String(row[pairIndex] || '');
      if (pair) { pairs.push(pair); found = true; }
    });
  }
  let participants = [];
  let facilitatorCounts = {};
  let waitingHistory = [];
  if (stateSheet && stateSheet.getLastRow() > 1) {
    const values = stateSheet.getDataRange().getValues();
    const headers = values[0].map(String);
    const sourceIndex = headers.indexOf('source');
    const projectIndex = headers.indexOf('projectKey');
    const participantsIndex = headers.indexOf('participantsJson');
    const facilitatorIndex = headers.indexOf('facilitatorCountsJson');
    const waitingIndex = headers.indexOf('waitingHistoryJson');
    for (let i = values.length - 1; i >= 1; i--) {
      const row = values[i];
      if (sourceIndex < 0 || projectIndex < 0 || String(row[sourceIndex] || '') !== source || String(row[projectIndex] || '') !== projectKey) continue;
      found = true;
      try { participants = participantsIndex >= 0 ? JSON.parse(String(row[participantsIndex] || '[]')) : []; } catch (error) { participants = []; }
      try { facilitatorCounts = facilitatorIndex >= 0 ? JSON.parse(String(row[facilitatorIndex] || '{}')) : {}; } catch (error) { facilitatorCounts = {}; }
      try { waitingHistory = waitingIndex >= 0 ? JSON.parse(String(row[waitingIndex] || '[]')) : []; } catch (error) { waitingHistory = []; }
      break;
    }
  }
  return found ? normalizeHistorySnapshot_({ pairs, participants, facilitatorCounts, waitingHistory }, source) : null;
}

function appendHistoryAggregatePairs_(ss, source, projectKey, pairs) {
  const normalizedPairs = Array.from(new Set((Array.isArray(pairs) ? pairs : []).map(String).filter(Boolean)));
  if (!normalizedPairs.length) return;
  const headers = ['source', 'projectKey', 'pairKey'];
  const sheet = ensureHistorySheet_(ss, SHEETS.aggregatePairs, headers);
  const values = sheet.getDataRange().getValues();
  const current = new Set();
  const sourceIndex = values[0].map(String).indexOf('source');
  const projectIndex = values[0].map(String).indexOf('projectKey');
  const pairIndex = values[0].map(String).indexOf('pairKey');
  values.slice(1).forEach(row => {
    if (sourceIndex >= 0 && projectIndex >= 0 && pairIndex >= 0 && String(row[sourceIndex] || '') === source && String(row[projectIndex] || '') === projectKey && row[pairIndex]) current.add(String(row[pairIndex]));
  });
  const rows = normalizedPairs.filter(pair => !current.has(pair)).map(pair => [source, projectKey, pair]);
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, headers.length).setValues(rows);
}

function writeHistoryAggregateState_(ss, source, projectKey, snapshot) {
  const headers = ['source', 'projectKey', 'updatedAt', 'participantsJson', 'facilitatorCountsJson', 'waitingHistoryJson'];
  const sheet = ensureHistorySheet_(ss, SHEETS.aggregateState, headers);
  const row = [source, projectKey, new Date().toISOString(), JSON.stringify(snapshot.participants || []), JSON.stringify(snapshot.facilitatorCounts || {}), JSON.stringify(snapshot.waitingHistory || [])];
  const values = sheet.getDataRange().getValues();
  const sourceIndex = values[0].map(String).indexOf('source');
  const projectIndex = values[0].map(String).indexOf('projectKey');
  let targetRow = 0;
  for (let i = values.length - 1; i >= 1; i--) {
    if (sourceIndex >= 0 && projectIndex >= 0 && String(values[i][sourceIndex] || '') === source && String(values[i][projectIndex] || '') === projectKey) { targetRow = i + 1; break; }
  }
  if (targetRow) sheet.getRange(targetRow, 1, 1, headers.length).setValues([row]);
  else sheet.getRange(sheet.getLastRow() + 1, 1, 1, headers.length).setValues([row]);
}

function writeHistoryAggregate_(ss, source, projectKey, snapshot) {
  const normalized = normalizeHistorySnapshot_(snapshot, source);
  appendHistoryAggregatePairs_(ss, source, projectKey, normalized.pairs);
  writeHistoryAggregateState_(ss, source, projectKey, normalized);
  return normalized;
}

function buildLegacyHistorySnapshot_(ss, source, projectKey) {
  return normalizeHistorySnapshot_({
    pairs: readPairHistory_(ss, source, projectKey),
    participants: readLatestParticipants_(ss, source, projectKey),
    facilitatorCounts: readLatestFacilitatorCounts_(ss, source, projectKey),
    waitingHistory: readLatestWaitingHistory_(ss, source, projectKey),
  }, source);
}

function getOrBuildHistorySnapshot_(ss, source, projectKey) {
  const existing = readHistoryAggregate_(ss, source, projectKey);
  if (existing) return existing;
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    locked = lock.tryLock(15000);
    const secondRead = readHistoryAggregate_(ss, source, projectKey);
    if (secondRead) return secondRead;
    const built = buildLegacyHistorySnapshot_(ss, source, projectKey);
    return writeHistoryAggregate_(ss, source, projectKey, built);
  } finally {
    if (locked) lock.releaseLock();
  }
}

function mergeHistoryAggregate_(ss, source, projectKey, patch) {
  const current = readHistoryAggregate_(ss, source, projectKey) || buildLegacyHistorySnapshot_(ss, source, projectKey);
  const pairSet = new Set(current.pairs || []);
  (Array.isArray(patch.activeHistory) ? patch.activeHistory : []).forEach(pair => { if (pair) pairSet.add(String(pair)); });
  (Array.isArray(patch.archiveSnapshots) ? patch.archiveSnapshots : []).forEach(snapshot => {
    (Array.isArray(snapshot && snapshot.history) ? snapshot.history : []).forEach(pair => { if (pair) pairSet.add(String(pair)); });
  });
  const next = {
    pairs: Array.from(pairSet),
    participants: Array.isArray(patch.participants) && patch.participants.length ? normalizeParticipantSnapshot_(source, patch.participants) : current.participants,
    facilitatorCounts: patch.facilitatorCounts && typeof patch.facilitatorCounts === 'object' && !Array.isArray(patch.facilitatorCounts) ? patch.facilitatorCounts : current.facilitatorCounts,
    waitingHistory: Array.isArray(patch.waitingHistory) ? patch.waitingHistory.filter(value => typeof value === 'string' && value).slice(-200) : current.waitingHistory,
  };
  const saved = writeHistoryAggregate_(ss, source, projectKey, next);
  writeHistoryCache_(source, projectKey, saved);
  return saved;
}


function doGet(e) {
  const params = (e && e.parameter) || {};
  const source = String(params.source || '');
  const projectKey = String(params.projectKey || PROJECTS[source] || '');
  if (params.action === 'registration_status') {
    if (!isAllowedProject_(source, projectKey) || params.token !== SYNC_TOKEN) {
      return json_({ ok: false, error: 'unauthorized' });
    }
    const closedAt = registrationClosedAt_(source, projectKey);
    return json_({
      ok: true,
      source,
      projectKey,
      registrationOpen: !isRegistrationClosed_(closedAt),
      registrationClosedAt: closedAt || null,
    });
  }
  if (params.action === 'registration_lookup') {
    if (!isAllowedProject_(source, projectKey) || params.token !== SYNC_TOKEN) {
      return json_({ ok: false, error: 'unauthorized' });
    }
    const registrationId = String(params.registrationId || '').trim();
    if (!registrationId) return json_({ ok: false, error: 'registration_id_required' });
    try {
      const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
      const participants = readLatestParticipants_(ss, source, projectKey);
      const participant = participants.find(item => item && typeof item === 'object' && String(item.id || '').trim() === registrationId) || null;
      return json_({ ok: true, found: Boolean(participant), participant });
    } catch (error) {
      return json_({ ok: false, error: String(error) });
    }
  }
  if (params.action !== 'history') {
    return json_({ ok: true, service: 'VARIS Workshop Matching Sync' });
  }
  if (!isAllowedProject_(source, projectKey) || params.token !== SYNC_TOKEN) {
    return json_({ ok: false, error: 'unauthorized' });
  }

  try {
    const cached = readHistoryCache_(source, projectKey);
    if (cached) return historyResponse_(source, projectKey, cached);
    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    const snapshot = getOrBuildHistorySnapshot_(ss, source, projectKey);
    writeHistoryCache_(source, projectKey, snapshot);
    return historyResponse_(source, projectKey, snapshot);
  } catch (error) {
    return json_({ ok: false, error: String(error) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const source = String(payload.source || '');
    const projectKey = String(payload.projectKey || PROJECTS[source] || '');
    if (!isAllowedProject_(source, projectKey) || payload.token !== SYNC_TOKEN) {
      return json_({ ok: false, error: 'unauthorized' });
    }


    const action = String(payload.action || 'sync');
    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    const recordedAt = payload.recordedAt || new Date().toISOString();
    if (action === 'register_participant') {
      const closedAt = registrationClosedAt_(source, projectKey);
      if (isRegistrationClosed_(closedAt)) {
        const cleanup = cleanupClosedRegistration_(ss, source, projectKey, closedAt);
        return json_({ ok: false, error: 'registration_closed', registrationClosedAt: closedAt, removedCount: cleanup.removedCount });
      }
      const result = registerParticipant_(ss, source, projectKey, payload.participant || {});
      mergeHistoryAggregate_(ss, source, projectKey, { participants: result.participants });
      const registrationId = String(result.participant && result.participant.id || '').trim();
      return json_({ ok: true, action, projectKey, registrationId, participant: result.participant, participants: result.participants, alreadyRegistered: Boolean(result.alreadyRegistered) });
    }

    const sessionId = String(payload.sessionId || 'unknown');
    const event = String(payload.event || 'sync');
    const reason = String(payload.reason || '');
    const activeHistory = Array.isArray(payload.activeHistory) ? payload.activeHistory : [];
    const archiveSnapshots = Array.isArray(payload.archiveSnapshots) ? payload.archiveSnapshots : [];
    const topics = Array.isArray(payload.usedInterviewTopics) ? payload.usedInterviewTopics : [];
    const participants = Array.isArray(payload.participants) ? payload.participants : [];
    const facilitatorCounts = payload.facilitatorCounts && typeof payload.facilitatorCounts === 'object' && !Array.isArray(payload.facilitatorCounts) ? payload.facilitatorCounts : {};
    const waitingHistory = Array.isArray(payload.waitingHistory) ? payload.waitingHistory.filter(value => typeof value === 'string' && value).slice(-200) : [];
    const waitingParticipant = payload.waitingParticipant && typeof payload.waitingParticipant === 'object' ? payload.waitingParticipant : null;
    const participantText = participantNames_(participants).join(' | ');

    if (participants.length) {
      append_(ss, SHEETS.participants,
        ['recordedAt','projectKey','source','sessionId','event','participantsJson','participantsText'],
        [[recordedAt, projectKey, source, sessionId, event, JSON.stringify(participants), participantText]]);
    }

    const pairRows = [];
    activeHistory.forEach(pairKey => {
      if (pairKey) pairRows.push([recordedAt, projectKey, source, sessionId, String(pairKey), event]);
    });
    archiveSnapshots.forEach(snapshot => {
      const history = Array.isArray(snapshot.history) ? snapshot.history : [];
      history.forEach(pairKey => {
        if (pairKey) pairRows.push([snapshot.archivedAt || recordedAt, projectKey, source, String(snapshot.sessionId || sessionId), String(pairKey), 'archive']);
      });
    });
    append_(ss, SHEETS.pairs,
      ['recordedAt','projectKey','source','sessionId','pairKey','event'], pairRows);

    append_(ss, SHEETS.active,
      ['recordedAt','sessionId','pairKey','participants','event','reason','source','projectKey'],
      (activeHistory.length ? activeHistory : ['']).map(pairKey => [recordedAt, sessionId, String(pairKey), participantText, event, reason, source, projectKey]));

    if (event === 'active_history' || event === 'session_reset') {
      append_(ss, SHEETS.waiting,
        ['recordedAt','projectKey','source','sessionId','event','participantId','participantName','participantKey','waitingHistoryJson'],
        [[recordedAt, projectKey, source, sessionId, event, String(waitingParticipant && waitingParticipant.id || ''), String(waitingParticipant && waitingParticipant.name || ''), String(waitingParticipant && waitingParticipant.key || ''), JSON.stringify(waitingHistory)]]);
    }

    append_(ss, SHEETS.presses,
      ['recordedAt','sessionId','matchPresses','event','reason','source','projectKey'],
      [[recordedAt, sessionId, Number(payload.matchPresses || 0), event, reason, source, projectKey]]);

    append_(ss, SHEETS.topics,
      ['recordedAt','sessionId','topicId','topicTitle','event','source','projectKey'],
      (topics.length ? topics : ['']).map(topic => [recordedAt, sessionId, String(topic), '', event, source, projectKey]));

    archiveSnapshots.forEach(snapshot => {
      const pairs = Array.isArray(snapshot.history) ? snapshot.history : [''];
      append_(ss, SHEETS.archive,
        ['archivedAt','archiveId','sessionId','pairKey','participants','matchPresses','topics','reason','source','projectKey'],
        pairs.map(pairKey => [snapshot.archivedAt || recordedAt, String(snapshot.archiveId || ''), String(snapshot.sessionId || sessionId), String(pairKey), participantNames_(snapshot.participants || participants).join(' | '), Number(snapshot.matchPresses || 0), (snapshot.topics || topics).join(' | '), String(snapshot.reason || reason), source, projectKey]));
    });

    append_(ss, SHEETS.facilitators,
      ['recordedAt','sessionId','facilitatorCountsJson','event','source','projectKey'],
      [[recordedAt, sessionId, JSON.stringify(facilitatorCounts), event, source, projectKey]]);

    append_(ss, SHEETS.sync,
      ['recordedAt','sessionId','event','storageKeys','status','source','projectKey'],
      [[recordedAt, sessionId, event, 'history,archive,presses,topics,pairs', 'ok', source, projectKey]]);

    mergeHistoryAggregate_(ss, source, projectKey, { activeHistory, archiveSnapshots, participants, facilitatorCounts, waitingHistory });
    return json_({ ok: true, recordedAt: recordedAt, event: event, projectKey: projectKey });
  } catch (error) {
    return json_({ ok: false, error: String(error) });
  } finally {
    lock.releaseLock();
  }
}

function isAllowedProject_(source, projectKey) {
  return ALLOWED_SOURCES.indexOf(source) !== -1 && PROJECTS[source] === projectKey;
}

function readPairHistory_(ss, source, projectKey) {
  const seen = {};
  const pairsSheet = ss.getSheetByName(SHEETS.pairs);
  if (pairsSheet && pairsSheet.getLastRow() > 1) {
    const values = pairsSheet.getDataRange().getValues();
    const headers = values[0].map(String);
    const sourceIndex = headers.indexOf('source');
    const projectIndex = headers.indexOf('projectKey');
    const pairIndex = headers.indexOf('pairKey');
    values.slice(1).forEach(row => {
      if (pairIndex < 0) return;
      const rowSource = sourceIndex >= 0 ? String(row[sourceIndex] || '') : '';
      const rowProject = projectIndex >= 0 ? String(row[projectIndex] || '') : '';
      const pair = String(row[pairIndex] || '');
      if (rowSource === source && rowProject === projectKey && pair) seen[pair] = true;
    });
  }

  // Backward compatibility with records written before pair_history/projectKey existed.
  [SHEETS.active, SHEETS.archive].forEach(sheetName => {
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet || sheet.getLastRow() <= 1) return;
    const values = sheet.getDataRange().getValues();
    const headers = values[0].map(String);
    const sourceIndex = headers.indexOf('source');
    const projectIndex = headers.indexOf('projectKey');
    const pairIndex = headers.indexOf('pairKey');
    values.slice(1).forEach(row => {
      const rowSource = sourceIndex >= 0 ? String(row[sourceIndex] || '') : '';
      const rowProject = projectIndex >= 0 ? String(row[projectIndex] || '') : PROJECTS[rowSource] || '';
      const pair = pairIndex >= 0 ? String(row[pairIndex] || '') : '';
      if (rowSource === source && rowProject === projectKey && pair) seen[pair] = true;
    });
  });
  return Object.keys(seen);
}

function registrationClosedAt_(source, projectKey) {
  const raw = String(REGISTRATION_CLOSED_AT[source] || '').trim();
  if (!raw || PROJECTS[source] !== projectKey) return '';
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : '';
}

function isRegistrationClosed_(closedAt) {
  if (!closedAt) return false;
  const parsed = new Date(closedAt);
  return Number.isFinite(parsed.getTime()) && Date.now() >= parsed.getTime();
}

function participantIdentity_(item) {
  if (typeof item === 'string') return 'name:' + item.trim().toLowerCase();
  const email = String(item && item.email || '').trim().toLowerCase();
  if (email) return 'email:' + email;
  const id = String(item && item.id || '').trim();
  if (id) return 'id:' + id;
  return 'name:' + String(item && item.name || '').trim().toLowerCase();
}

function cleanupClosedRegistration_(ss, source, projectKey, closedAt) {
  const cutoffMs = new Date(closedAt).getTime();
  if (!Number.isFinite(cutoffMs)) return { removedCount: 0 };
  const sheet = ss.getSheetByName(SHEETS.participants);
  if (!sheet || sheet.getLastRow() <= 1) return { removedCount: 0 };
  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const recordedAtIndex = headers.indexOf('recordedAt');
  const sourceIndex = headers.indexOf('source');
  const projectIndex = headers.indexOf('projectKey');
  const jsonIndex = headers.indexOf('participantsJson');
  let archivedParticipants = null;
  for (let i = values.length - 1; i >= 1; i--) {
    const row = values[i];
    if (sourceIndex < 0 || projectIndex < 0 || jsonIndex < 0) continue;
    if (String(row[sourceIndex] || '') !== source || String(row[projectIndex] || '') !== projectKey) continue;
    const recordedAtMs = recordedAtIndex >= 0 ? new Date(String(row[recordedAtIndex] || '')).getTime() : NaN;
    if (!Number.isFinite(recordedAtMs) || recordedAtMs > cutoffMs) continue;
    try {
      const parsed = JSON.parse(String(row[jsonIndex] || '[]'));
      if (Array.isArray(parsed)) { archivedParticipants = parsed; break; }
    } catch (error) {}
  }
  if (!Array.isArray(archivedParticipants)) return { removedCount: 0 };
  const keep = new Set(archivedParticipants.map(participantIdentity_));
  const current = readLatestParticipants_(ss, source, projectKey);
  const participants = current.filter(item => keep.has(participantIdentity_(item)));
  const removedCount = Math.max(0, current.length - participants.length);
  if (!removedCount) return { removedCount: 0 };
  const recordedAt = new Date().toISOString();
  append_(ss, SHEETS.participants,
    ['recordedAt','projectKey','source','sessionId','event','participantsJson','participantsText'],
    [[recordedAt, projectKey, source, 'registration-cleanup-' + Date.now(), 'registration_cleanup', JSON.stringify(participants), participantNames_(participants).join(' | ') ]]);
  mergeHistoryAggregate_(ss, source, projectKey, { participants: participants });
  return { removedCount, keptCount: participants.length };
}

function registerParticipant_(ss, source, projectKey, raw) {
  const name = String(raw && raw.name || '').trim().replace(/\s+/g, ' ');
  const cohort = String(raw && raw.cohort || '').trim();
  const email = String(raw && raw.email || '').trim().toLowerCase();
  if (!name || !/^(?:[1-5]기|강사|기업|기타)$/.test(cohort) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('invalid_participant');
  }

  const current = readLatestParticipants_(ss, source, projectKey).map(item => {
    if (typeof item === 'string') return { id: '', name: item.trim(), cohort: '', email: '' };
    return { id: String(item.id || ''), name: String(item.name || '').trim(), cohort: String(item.cohort || '').trim(), email: String(item.email || '').trim().toLowerCase() };
  }).filter(item => item.name);
  const existingIndex = current.findIndex(item => item.email && item.email === email);
  if (existingIndex >= 0) {
    return { participant: current[existingIndex], participants: current, alreadyRegistered: true };
  }
  const participant = {
    id: `participant-${Utilities.getUuid()}`,
    name, cohort, email,
  };
  if (current.length >= 40) throw new Error('participant_limit_reached');
  current.push(participant);
  const participants = current.slice(0, 40);
  const recordedAt = new Date().toISOString();
  append_(ss, SHEETS.participants,
    ['recordedAt','projectKey','source','sessionId','event','participantsJson','participantsText'],
    [[recordedAt, projectKey, source, `registration-${Date.now()}`, existingIndex >= 0 ? 'registration_updated' : 'registration_created', JSON.stringify(participants), participantNames_(participants).join(' | ') ]]);
  return { participant, participants };
}

function stripLegacySeminaSample_(source, participants) {
  if (source !== 'semina.varis.kr' || !Array.isArray(participants)) return participants;
  const legacyNames = ['철수','영희','James','Emma','佐藤','田中','Wáng','Liú'];
  return participants.filter(item => {
    if (typeof item === 'string') return legacyNames.indexOf(item.trim()) === -1;
    const name = String(item && item.name || '').trim();
    const hasMetadata = Boolean(String(item && item.cohort || '').trim() || String(item && item.email || '').trim());
    return !(legacyNames.indexOf(name) !== -1 && !hasMetadata);
  });
}

function readLatestParticipants_(ss, source, projectKey) {
  const participantsSheet = ss.getSheetByName(SHEETS.participants);
  if (participantsSheet && participantsSheet.getLastRow() > 1) {
    const values = participantsSheet.getDataRange().getValues();
    const headers = values[0].map(String);
    const sourceIndex = headers.indexOf('source');
    const projectIndex = headers.indexOf('projectKey');
    const jsonIndex = headers.indexOf('participantsJson');
    for (let i = values.length - 1; i >= 1; i--) {
      const row = values[i];
      const rowSource = sourceIndex >= 0 ? String(row[sourceIndex] || '') : '';
      const rowProject = projectIndex >= 0 ? String(row[projectIndex] || '') : '';
      if (rowSource !== source || rowProject !== projectKey || jsonIndex < 0) continue;
      try {
        const parsed = JSON.parse(String(row[jsonIndex] || '[]'));
        if (Array.isArray(parsed)) return stripLegacySeminaSample_(source, parsed.map(item => {
          if (typeof item === 'string') return item.trim();
          if (item && typeof item === 'object' && String(item.name || '').trim()) return {
            id: String(item.id || ''),
            name: String(item.name).trim(),
            cohort: String(item.cohort || '').trim(),
            email: String(item.email || '').trim().toLowerCase(),
          };
          return null;
        }).filter(Boolean).slice(0, 40));
      } catch (error) {}
    }
  }

  const activeSheet = ss.getSheetByName(SHEETS.active);
  if (!activeSheet || activeSheet.getLastRow() <= 1) return [];
  const values = activeSheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const sourceIndex = headers.indexOf('source');
  const projectIndex = headers.indexOf('projectKey');
  const participantsIndex = headers.indexOf('participants');
  for (let i = values.length - 1; i >= 1; i--) {
    const row = values[i];
    const rowSource = sourceIndex >= 0 ? String(row[sourceIndex] || '') : '';
    const rowProject = projectIndex >= 0 ? String(row[projectIndex] || '') : PROJECTS[rowSource] || '';
    if (rowSource !== source || rowProject !== projectKey || participantsIndex < 0) continue;
    const names = String(row[participantsIndex] || '').split(' | ').map(name => name.trim()).filter(Boolean).slice(0, 40);
    if (names.length) return names;
  }
  return [];
}

function participantNames_(participants) {
  return (Array.isArray(participants) ? participants : []).map(item => typeof item === 'string' ? item.trim() : String(item && item.name || '').trim()).filter(Boolean).slice(0, 40);
}

function readLatestWaitingHistory_(ss, source, projectKey) {
  const sheet = ss.getSheetByName(SHEETS.waiting);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const sourceIndex = headers.indexOf('source');
  const projectIndex = headers.indexOf('projectKey');
  const historyIndex = headers.indexOf('waitingHistoryJson');
  for (let i = values.length - 1; i >= 1; i--) {
    const row = values[i];
    const rowSource = sourceIndex >= 0 ? String(row[sourceIndex] || '') : '';
    const rowProject = projectIndex >= 0 ? String(row[projectIndex] || '') : '';
    if (rowSource !== source || rowProject !== projectKey || historyIndex < 0) continue;
    try {
      const parsed = JSON.parse(String(row[historyIndex] || '[]'));
      if (Array.isArray(parsed)) return parsed.filter(value => typeof value === 'string' && value).slice(-200);
    } catch (error) {}
  }
  return [];
}

function readLatestFacilitatorCounts_(ss, source, projectKey) {
  const sheet = ss.getSheetByName(SHEETS.facilitators);
  if (!sheet || sheet.getLastRow() <= 1) return {};
  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const sourceIndex = headers.indexOf('source');
  const projectIndex = headers.indexOf('projectKey');
  const countsIndex = headers.indexOf('facilitatorCountsJson');
  for (let i = values.length - 1; i >= 1; i--) {
    const row = values[i];
    const rowSource = sourceIndex >= 0 ? String(row[sourceIndex] || '') : '';
    const rowProject = projectIndex >= 0 ? String(row[projectIndex] || '') : '';
    if (rowSource !== source || rowProject !== projectKey || countsIndex < 0) continue;
    try {
      const parsed = JSON.parse(String(row[countsIndex] || '{}'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch (error) {}
  }
  return {};
}

function append_(ss, sheetName, headers, rows) {
  const sheet = ss.getSheetByName(sheetName) || ss.insertSheet(sheetName);
  if (sheet.getLastRow() === 0) sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (!rows || !rows.length) return;
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
