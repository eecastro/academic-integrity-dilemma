(function () {
  'use strict';

  var cfg = window.DILEMMA_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var state = null;
  var pollTimer = null;
  var POLL_MS = 12000;

  var USERNAME_RE = /^[a-z0-9._-]{3,30}$/;

  function storageKey(s) { return 'dilemma-submitted-' + s.session + '-' + s.round; }

  function wasSubmitted(s) {
    try { return localStorage.getItem(storageKey(s)) === '1'; } catch (e) { return false; }
  }

  function markSubmitted(s) {
    try { localStorage.setItem(storageKey(s), '1'); } catch (e) { /* private window: ignore */ }
  }

  // Remember the username so Round 2 is prefilled with the same spelling.
  function rememberUsername(s, name) {
    try { localStorage.setItem('dilemma-username-' + s.session, name); } catch (e) { /* ignore */ }
  }

  function savedUsername(s) {
    try { return localStorage.getItem('dilemma-username-' + s.session) || ''; } catch (e) { return ''; }
  }

  function setStatus(msg) {
    var s = $('status');
    s.textContent = msg || '';
    s.hidden = !msg;
  }

  function showError(msg) { $('error').textContent = msg || ''; }

  function labelled(parent, type, name, value, text) {
    var label = document.createElement('label');
    label.className = 'opt';
    var input = document.createElement('input');
    input.type = type;
    input.name = name;
    input.value = value;
    input.required = false;
    var span = document.createElement('span');
    span.textContent = text;
    label.appendChild(input);
    label.appendChild(span);
    parent.appendChild(label);
    return input;
  }

  function loadStatus() {
    if (!cfg.APPS_SCRIPT_URL || cfg.APPS_SCRIPT_URL.indexOf('PASTE') === 0) {
      setStatus('This page is not connected to the class spreadsheet yet. Your teacher needs to add the Apps Script URL to config.js.');
      return;
    }
    fetchStatus()
      .then(function (data) {
        state = data;
        render();
      })
      .catch(function (err) {
        setStatus('Could not reach the server. Check your connection and reload the page. (' + err.message + ')');
      });
  }

  function fetchStatus() {
    return fetch(cfg.APPS_SCRIPT_URL + '?action=status', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.ok) throw new Error(data.error || 'Server error.');
        return data;
      });
  }

  // While a student is waiting (already submitted, or responses closed),
  // check back so the page moves to the next round on its own when the
  // teacher opens it. No one has to reload.
  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(function () {
      if (document.hidden) return;
      fetchStatus().then(function (data) {
        var changed = data.round !== state.round || data.session !== state.session ||
          data.accepting !== state.accepting;
        if (!changed) return;
        state = data;
        render();
      }).catch(function () { /* try again next tick */ });
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && pollTimer && state) {
      fetchStatus().then(function (data) {
        if (data.round !== state.round || data.session !== state.session ||
          data.accepting !== state.accepting) {
          state = data;
          render();
        }
      }).catch(function () {});
    }
  });

  function render() {
    setStatus('');
    $('done').hidden = true;
    $('form').hidden = true;
    $('scenario').textContent = cfg.SCENARIO;
    $('round-note').textContent = cfg.ROUND_NOTES[state.round] || ('Round ' + state.round);
    $('scenario-card').hidden = false;

    if (cfg.SHOW_POINTS !== false) renderPoints();

    if (wasSubmitted(state)) {
      showDone(null, 'You already submitted for Round ' + state.round + ' on this device. ' +
        'Keep this page open: it will switch to the next round by itself when your teacher starts it.');
      startPolling();
      return;
    }
    if (!state.accepting) {
      setStatus('Responses are closed right now. Keep this page open: it will open by itself when your teacher starts the round.');
      startPolling();
      return;
    }
    stopPolling();
    buildForm();
    $('form').hidden = false;
  }

  function renderPoints() {
    var P = state.payoffs;
    var table = $('payoff-table');
    table.innerHTML = '';
    var head = document.createElement('tr');
    ['Outcome', 'Your points'].forEach(function (h) {
      var th = document.createElement('th');
      th.textContent = h;
      head.appendChild(th);
    });
    table.appendChild(head);
    [
      ['You blame, partner stays silent', P.blame_silent],
      ['Both stay silent', P.silent_silent],
      ['Both blame', P.blame_blame],
      ['You stay silent, partner blames', P.silent_blame]
    ].forEach(function (row) {
      var tr = document.createElement('tr');
      var a = document.createElement('td');
      a.textContent = row[0];
      var b = document.createElement('td');
      b.textContent = row[1];
      tr.appendChild(a);
      tr.appendChild(b);
      table.appendChild(tr);
    });
    $('cap-note').textContent = 'Each round is scored separately. Your total across both rounds is capped at ' + state.cap + ' points.';
    $('payoff-card').hidden = false;
  }

  function buildForm() {
    var pair = $('pair');
    pair.innerHTML = '';
    var placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose your pair number';
    pair.appendChild(placeholder);
    for (var p = 1; p <= cfg.PAIR_COUNT; p++) {
      var opt = document.createElement('option');
      opt.value = String(p);
      opt.textContent = String(p);
      pair.appendChild(opt);
    }

    var choices = $('choices');
    choices.innerHTML = '';
    cfg.CHOICES.forEach(function (c) {
      var input = labelled(choices, 'radio', 'choice', c.key, c.label + ': ' + c.detail);
      input.required = true;
    });

    var conf = $('confidence');
    conf.innerHTML = '';
    for (var k = 1; k <= 5; k++) {
      labelled(conf, 'radio', 'confidence', String(k), String(k));
    }

    var mattered = $('mattered');
    mattered.innerHTML = '';
    cfg.MATTERED.forEach(function (m) {
      labelled(mattered, 'radio', 'mattered', m.key, m.label);
    });

    $('username').value = savedUsername(state);
    $('reasoning').value = '';
    $('mattered-other').value = '';
    $('mattered-other').hidden = true;
    showError('');
    var btn = $('submit');
    btn.disabled = false;
    btn.textContent = 'Submit';
  }

  $('mattered').addEventListener('change', function () {
    var chosen = document.querySelector('input[name="mattered"]:checked');
    var other = $('mattered-other');
    other.hidden = !(chosen && chosen.value === 'other');
    if (other.hidden) other.value = '';
  });

  function checked(name) {
    var el = document.querySelector('input[name="' + name + '"]:checked');
    return el ? el.value : '';
  }

  function collect() {
    return {
      pair: $('pair').value,
      username: $('username').value.trim().toLowerCase(),
      choice: checked('choice'),
      confidence: checked('confidence'),
      mattered: checked('mattered'),
      mattered_other: $('mattered-other').value.trim(),
      reasoning: $('reasoning').value.trim()
    };
  }

  function validate(d) {
    if (!d.pair) return 'Choose your pair number.';
    if (!USERNAME_RE.test(d.username)) return 'Your username must be 3 to 30 letters, numbers, dots, dashes, or underscores.';
    if (!d.choice) return 'Choose what you tell the teacher.';
    if (!d.confidence) return 'Choose a confidence from 1 to 5.';
    if (!d.reasoning) return 'Please explain your reasoning.';
    if (!d.mattered) return 'Choose what mattered most.';
    if (d.mattered === 'other' && !d.mattered_other) return 'Please describe what "Other" means.';
    return '';
  }

  function showDone(username, text) {
    $('form').hidden = true;
    $('done').hidden = false;
    var msg = $('done-text');
    msg.textContent = '';
    if (username) {
      msg.appendChild(document.createTextNode('Saved for username '));
      var strong = document.createElement('strong');
      strong.textContent = username;
      msg.appendChild(strong);
      msg.appendChild(document.createTextNode(state.round < 2
        ? '. Keep this page open: when your teacher starts Round 2, it will switch over by itself with your username filled in.'
        : '. Thanks for playing.'));
    } else {
      msg.textContent = text;
    }
  }

  $('mattered-other').hidden = true;

  $('form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    showError('');
    var data = collect();
    var problem = validate(data);
    if (problem) {
      showError(problem);
      return;
    }

    var btn = $('submit');
    btn.disabled = true;
    btn.textContent = 'Saving…';

    fetch(cfg.APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ action: 'submit' }, data))
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.error || 'Could not save.');
        markSubmitted(state);
        rememberUsername(state, res.username);
        showDone(res.username, '');
        startPolling();
      })
      .catch(function (err) {
        showError((err.message || 'Could not save.') +
          ' If this keeps happening, ask your teacher before trying again, because your response may already have saved.');
        btn.disabled = false;
        btn.textContent = 'Submit';
      });
  });

  loadStatus();
})();
