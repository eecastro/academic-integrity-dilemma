/**
 * Academic Integrity Dilemma: backend for Google Apps Script.
 * Setup steps are in README.md.
 *
 * Sheets created by setup():
 *   Submissions  one row per response (pair number, school username, choice, ...)
 *   Reasons      free-text reasoning with NO username or pair number, so it cannot be traced back
 *   Settings     current session and round, open/closed, and the payoff table (edit values here)
 *
 * Script property required: TEACHER_PASSCODE (Project Settings > Script properties).
 */

var SHEET_SUBMISSIONS = 'Submissions';
var SHEET_REASONS = 'Reasons';
var SHEET_SETTINGS = 'Settings';
var PAIR_COUNT = 15;            // Must match PAIR_COUNT in config.js
var CHOICES = ['silent', 'blame'];
var MATTERED = ['protecting', 'loyalty', 'guessing', 'fair', 'other'];

var SUB_HEADERS = ['Timestamp', 'Session', 'Round', 'Pair', 'Username', 'Choice',
  'Confidence partner stays silent (1-5)', 'Mattered most', 'Mattered other'];
var REASON_HEADERS = ['Timestamp', 'Session', 'Round', 'Choice', 'Reasoning'];
var SETTING_DEFAULTS = [
  ['round', 1],
  ['session', 'Fall 2026'],
  ['accepting', 'yes'],
  ['pay_me_blame_partner_silent', 7],   // I blame, partner stays silent
  ['pay_me_silent_partner_silent', 4],  // Both stay silent
  ['pay_me_blame_partner_blame', 2],    // Both blame
  ['pay_me_silent_partner_blame', 0],   // I stay silent, partner blames
  ['extra_credit_cap', 14]              // Maximum extra credit across all rounds of a session
];

/** Run once from the Apps Script editor to create the sheets. */
function setup() {
  var ss = ss_();
  ensureSheet_(ss, SHEET_SUBMISSIONS, SUB_HEADERS);
  ensureSheet_(ss, SHEET_REASONS, REASON_HEADERS);
  var settings = ensureSheet_(ss, SHEET_SETTINGS, ['Key', 'Value']);
  if (settings.getLastRow() < 2) {
    settings.getRange(2, 1, SETTING_DEFAULTS.length, 2).setValues(SETTING_DEFAULTS);
  }
  if (!PropertiesService.getScriptProperties().getProperty('TEACHER_PASSCODE')) {
    Logger.log('Add TEACHER_PASSCODE under Project Settings > Script properties.');
  }
}

// ---------- Web app entry points ----------

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) || 'status';
  if (action === 'status') return json_(currentSettings_(getSettings_()));
  return json_({ ok: false, error: 'Unknown action.' });
}

function doPost(e) {
  var body = parseBody_(e);
  if (!body) return json_(fail_('Bad request.'));
  if (body.action === 'submit') return json_(handleSubmit_(body));

  // Everything below needs the teacher passcode.
  if (!isTeacher_(body)) return json_(fail_('Wrong passcode.'));
  if (body.action === 'dashboard') return json_(handleDashboard_());
  if (body.action === 'set_settings') return json_(handleSetSettings_(body));
  if (body.action === 'delete_round') return json_(handleDeleteRound_(body));
  return json_(fail_('Unknown action.'));
}

// ---------- Student submission ----------

function handleSubmit_(b) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return fail_('The server is busy. Please try again.');
  try {
    var s = getSettings_();
    if (!isOpen_(s)) return fail_('Responses are closed right now.');
    var round = Number(s.round);
    var session = String(s.session);

    var pair = parseInt(b.pair, 10);
    if (!(pair >= 1 && pair <= PAIR_COUNT)) return fail_('Choose a pair number from 1 to ' + PAIR_COUNT + '.');

    // Usernames are case-insensitive, so store them lowercase to match across rounds.
    var username = String(b.username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
      return fail_('Your username must be 3 to 30 letters, numbers, dots, dashes, or underscores.');
    }
    if (CHOICES.indexOf(b.choice) < 0) return fail_('Choose what you tell the teacher.');

    var confidence = parseInt(b.confidence, 10);
    if (!(confidence >= 1 && confidence <= 5)) return fail_('Choose a confidence from 1 to 5.');

    if (MATTERED.indexOf(b.mattered) < 0) return fail_('Choose what mattered most.');
    var other = String(b.mattered_other || '').trim().slice(0, 200);
    if (b.mattered === 'other' && !other) return fail_('Please describe what "Other" means.');

    var reasoning = String(b.reasoning || '').trim().slice(0, 1000);
    if (!reasoning) return fail_('Please explain your reasoning.');

    // Checks within this session and round only. The same username is expected again in the next round.
    var rows = readRows_(SHEET_SUBMISSIONS, SUB_HEADERS.length);
    var pairCount = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (String(r[1]) !== session || Number(r[2]) !== round) continue;
      if (String(r[4]).toLowerCase() === username) {
        return fail_('This username has already submitted for this round. If that is a mistake, ask your teacher.');
      }
      if (Number(r[3]) === pair) pairCount++;
    }
    if (pairCount >= 2) {
      return fail_('This pair already has two responses this round. Check the pair number with your teacher.');
    }

    var now = new Date();
    // Session and Username (columns 2 and 5) are written as plain text so Sheets keeps them exactly
    // as typed: a username like 012345 keeps its leading zero instead of becoming the number 12345.
    appendRowAsText_(SHEET_SUBMISSIONS,
      [now, session, round, pair, username, b.choice, confidence, b.mattered, safeText_(other)], [2, 5]);
    // Reasons sheet deliberately has no username or pair, so the text cannot be linked to a student pair.
    appendRowAsText_(SHEET_REASONS, [now, session, round, b.choice, safeText_(reasoning)], [2]);

    return { ok: true, round: round, username: username };
  } finally {
    lock.releaseLock();
  }
}

// ---------- Teacher actions ----------

function handleDashboard_() {
  var subs = readRows_(SHEET_SUBMISSIONS, SUB_HEADERS.length).map(function (r) {
    return {
      session: String(r[1]), round: Number(r[2]), pair: Number(r[3]), username: String(r[4]),
      choice: String(r[5]), confidence: Number(r[6]), mattered: String(r[7]),
      mattered_other: String(r[8])
    };
  });
  var reasons = readRows_(SHEET_REASONS, REASON_HEADERS.length).map(function (r) {
    return { session: String(r[1]), round: Number(r[2]), choice: String(r[3]), reasoning: String(r[4]) };
  });
  return { ok: true, submissions: subs, reasons: reasons, settings: currentSettings_(getSettings_()) };
}

function handleSetSettings_(b) {
  var updates = {};
  if (b.round !== undefined) {
    var round = parseInt(b.round, 10);
    if (!(round >= 1 && round <= 9)) return fail_('Round must be a number from 1 to 9.');
    updates.round = round;
  }
  if (b.session !== undefined) {
    var session = String(b.session).trim().slice(0, 40);
    if (!session) return fail_('The session name cannot be empty.');
    updates.session = session;
  }
  if (b.accepting !== undefined) updates.accepting = b.accepting ? 'yes' : 'no';

  var sh = ss_().getSheetByName(SHEET_SETTINGS);
  Object.keys(updates).forEach(function (k) { setSetting_(sh, k, updates[k], k === 'session'); });
  return { ok: true };
}

function handleDeleteRound_(b) {
  var session = String(b.session || '');
  var round = Number(b.round);
  if (!session || !round) return fail_('Choose a session and a round.');
  var removed = 0;
  [SHEET_SUBMISSIONS, SHEET_REASONS].forEach(function (name) {
    var sh = ss_().getSheetByName(name);
    var n = sh.getLastRow() - 1;
    if (n < 1) return;
    // Columns 2 and 3 are Session and Round in both sheets.
    var vals = sh.getRange(2, 2, n, 2).getValues();
    for (var i = vals.length - 1; i >= 0; i--) {
      if (String(vals[i][0]) === session && Number(vals[i][1]) === round) {
        sh.deleteRow(i + 2);
        removed++;
      }
    }
  });
  return { ok: true, removed: removed };
}

// ---------- Helpers ----------

function currentSettings_(s) {
  return {
    ok: true,
    session: String(s.session),
    round: Number(s.round),
    accepting: isOpen_(s),
    payoffs: {
      blame_silent: Number(s.pay_me_blame_partner_silent),
      silent_silent: Number(s.pay_me_silent_partner_silent),
      blame_blame: Number(s.pay_me_blame_partner_blame),
      silent_blame: Number(s.pay_me_silent_partner_blame)
    },
    cap: Number(s.extra_credit_cap)
  };
}

function isOpen_(s) {
  return String(s.accepting).toLowerCase() === 'yes';
}

function isTeacher_(body) {
  var expected = PropertiesService.getScriptProperties().getProperty('TEACHER_PASSCODE');
  return !!expected && String(body.passcode || '') === expected;
}

function getSettings_() {
  var sh = ss_().getSheetByName(SHEET_SETTINGS);
  var n = sh.getLastRow() - 1;
  var rows = n > 0 ? sh.getRange(2, 1, n, 2).getValues() : [];
  var s = {};
  rows.forEach(function (r) {
    if (r[0]) s[String(r[0]).trim()] = r[1];
  });
  return s;
}

function setSetting_(sh, key, value, asText) {
  var n = sh.getLastRow() - 1;
  var row = n + 2; // a new row unless the key already exists
  if (n > 0) {
    var keys = sh.getRange(2, 1, n, 1).getValues();
    for (var i = 0; i < keys.length; i++) {
      if (String(keys[i][0]).trim() === key) { row = i + 2; break; }
    }
  }
  if (row === n + 2) sh.getRange(row, 1).setValue(key);
  var cell = sh.getRange(row, 2);
  // Plain text keeps a session name such as "12/9" or "2026" from turning into a date or number.
  if (asText) cell.setNumberFormat('@');
  cell.setValue(value);
}

/**
 * Appends a row, formatting the listed columns (1-based) as plain text first.
 * Called only while the script lock is held, so two submissions can't take the same row.
 */
function appendRowAsText_(name, values, textCols) {
  var sh = ss_().getSheetByName(name);
  var row = sh.getLastRow() + 1;
  textCols.forEach(function (c) { sh.getRange(row, c).setNumberFormat('@'); });
  sh.getRange(row, 1, 1, values.length).setValues([values]);
}

/**
 * Stops student text from being treated as a spreadsheet formula. Text starting with
 * = + - or @ gets a leading apostrophe, which Sheets hides and uses to mean "store as text".
 */
function safeText_(s) {
  s = String(s);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function readRows_(name, width) {
  var sh = ss_().getSheetByName(name);
  var n = sh.getLastRow() - 1;
  return n > 0 ? sh.getRange(2, 1, n, width).getValues() : [];
}

function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function parseBody_(e) {
  try {
    return JSON.parse(e.postData.contents);
  } catch (err) {
    return null;
  }
}

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function fail_(msg) {
  return { ok: false, error: msg };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
