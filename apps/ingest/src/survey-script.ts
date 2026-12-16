/**
 * The survey script, served at /o/v1/survey.js and at the neutral
 * `/<prefix>/q.js`. The browser script loads it only when the answer to a
 * page view lists an active survey of the product, so a site without surveys
 * never downloads it.
 *
 * - NPS (0 to 10) and CSAT (1 to 5): one question at a time, three seconds
 *   after a page loads with the tab visible, once per person, and only
 *   `after_days` days after their first visit. It keeps the first visit and the
 *   surveys already shown in the site's localStorage (`octadash_s`), so it asks
 *   only where storing is allowed: always without `data-consent`, after
 *   `consent(true)` with `required` or `storage`. A score opens an optional
 *   comment box.
 * - Choice: one of the survey's options, shown like NPS and CSAT.
 * - Feedback: a "Feedback" button in the corner of every page opens a text
 *   box; the page goes with the text. `data-feedback-button="off"` hides the
 *   button and the site opens the box from its own menu with
 *   `window.octadash.feedback()`.
 *
 * Which surveys apply comes with every answer of the ingest (`q.surveys`, a
 * survey limited to a page or to a segment's people only where and to whom it
 * applies), and `q.update()` runs again after each: a single-page app moving
 * to another path, or a person identified, can bring or take a survey.
 *
 * It sends `survey shown`, `survey dismissed` and `survey sent` through the
 * browser script (same session, person and consent), with PostHog's property
 * names. The box lives in a shadow root, so the site's styles do not reach it
 * and its own do not leak; it is a labelled dialog that works with the
 * keyboard (Tab, arrows on the scale, Esc closes) and a screen reader, and
 * the box someone opened takes the focus and gives it back when it closes.
 * Texts follow the page's language: Portuguese for `pt`, else English.
 */
const SOURCE = `(function () {
  'use strict';
  var o = window.octadash;
  var q = o && o._q && o._q();
  if (!q || q.started || !document.body) return;
  q.started = true;
  var pt = /^pt/i.test(document.documentElement.lang || navigator.language || '');
  var T = pt
    ? { send: 'Enviar', close: 'Fechar', why: 'Quer contar o motivo? (opcional)', thanks: 'Obrigado!', feedback: 'Feedback', low: 'Nada provável', high: 'Muito provável', bad: 'Muito insatisfeito', good: 'Muito satisfeito' }
    : { send: 'Send', close: 'Close', why: 'Want to tell us why? (optional)', thanks: 'Thank you!', feedback: 'Feedback', low: 'Not likely', high: 'Very likely', bad: 'Very unsatisfied', good: 'Very satisfied' };
  var KEY = 'octadash_s';
  var state = { f: 0, d: {} };
  try {
    var saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && typeof saved.f === 'number' && saved.d && typeof saved.d === 'object') state = saved;
  } catch (e) {}
  function keep() {
    if (!q.stored()) return false;
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      return false;
    }
  }
  if (!state.f) state.f = Date.now();
  var canAsk = keep();

  var CSS = ':host{all:initial}' +
    '.p,.b{position:fixed;right:16px;bottom:16px;z-index:2147483646;font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d1d1f;background:#fff;border:1px solid #c9c9cf;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.18)}' +
    '.p{width:min(360px,calc(100vw - 32px));box-sizing:border-box;padding:16px}' +
    '.b{padding:8px 14px;cursor:pointer;font-weight:600}' +
    'fieldset{border:0;margin:0;padding:0;min-width:0}legend,.l{font-weight:600;padding:0 24px 8px 0}' +
    '.s{display:flex;flex-wrap:wrap;gap:4px}.s label{flex:1 0 26px;position:relative}' +
    '.s input{position:absolute;opacity:0;inset:0;margin:0;cursor:pointer}' +
    '.o label{display:flex;gap:8px;align-items:center;padding:6px 8px;border:1px solid #c9c9cf;border-radius:6px;margin-top:4px;cursor:pointer}.o input{margin:0}.o input:focus-visible{outline:3px solid #2563eb;outline-offset:2px}' +
    '.s span{display:block;text-align:center;padding:6px 0;border:1px solid #c9c9cf;border-radius:6px}' +
    '.s input:checked+span{background:#1d1d1f;color:#fff;border-color:#1d1d1f}' +
    '.s input:focus-visible+span,button:focus-visible,textarea:focus-visible{outline:3px solid #2563eb;outline-offset:2px}' +
    '.e{display:flex;justify-content:space-between;font-size:12px;color:#55555c;margin-top:4px}' +
    'textarea{display:block;width:100%;box-sizing:border-box;min-height:72px;margin-top:4px;font:inherit;color:inherit;background:inherit;border:1px solid #c9c9cf;border-radius:6px;padding:6px}' +
    '.c{margin-top:12px}.r{display:flex;justify-content:flex-end;margin-top:12px}' +
    '.go{font:inherit;font-weight:600;padding:6px 14px;border-radius:6px;border:0;background:#1d1d1f;color:#fff;cursor:pointer}' +
    '.x{position:absolute;top:8px;right:8px;width:32px;height:32px;font:20px/1 system-ui,sans-serif;border:0;background:none;color:inherit;cursor:pointer;border-radius:6px}' +
    '.h{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}' +
    '@media (prefers-color-scheme:dark){.p,.b{color:#f2f2f5;background:#1f1f23;border-color:#4a4a52}.s span,.o label,textarea{border-color:#4a4a52}.e{color:#b4b4bc}.s input:checked+span,.go{background:#f2f2f5;color:#1f1f23}}';

  var host = document.createElement('div');
  host.setAttribute('data-private', '');
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
  var style = document.createElement('style');
  style.textContent = CSS;
  root.appendChild(style);
  document.body.appendChild(host);
  var n = 0;
  function make(name, attrs, text) {
    var e = document.createElement(name);
    for (var a in attrs) e.setAttribute(a, attrs[a]);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  var panel = null;
  var button = null;
  var back = null;
  function close(survey, sent) {
    if (!panel) return;
    if (!sent) q.send('survey dismissed', { $survey_id: survey.id });
    root.removeChild(panel);
    panel = null;
    if (button) button.hidden = false;
    if (back && back.focus) back.focus();
    back = null;
  }

  function show(survey, asked) {
    if (panel) return;
    var id = 'q' + ++n;
    back = asked ? (document.activeElement === host ? root.activeElement : document.activeElement) : null;
    panel = make('div', { class: 'p', role: 'dialog', 'aria-labelledby': id });
    var form = make('form', { novalidate: '' });
    panel.appendChild(form);
    var choice = survey.kind === 'choice';
    var score = survey.kind === 'feedback' || choice ? null : survey.kind === 'nps' ? [0, 10, T.low, T.high] : [1, 5, T.bad, T.good];
    var box;
    var picked = null;
    if (choice) {
      var list = make('fieldset');
      list.appendChild(make('legend', { id: id }, survey.question));
      var opts = make('div', { class: 'o' });
      (survey.options || []).forEach(function (text) {
        var label = make('label');
        var input = make('input', { type: 'radio', name: 'v', value: text });
        label.appendChild(input);
        label.appendChild(make('span', {}, text));
        opts.appendChild(label);
      });
      list.appendChild(opts);
      form.appendChild(list);
      opts.addEventListener('change', function (e) {
        picked = e.target.value;
      });
    } else if (score) {
      var set = make('fieldset', { 'aria-describedby': id + 'e' });
      set.appendChild(make('legend', { id: id }, survey.question));
      var row = make('div', { class: 's' });
      for (var v = score[0]; v <= score[1]; v++) {
        var label = make('label');
        var input = make('input', { type: 'radio', name: 'v', value: String(v) });
        label.appendChild(input);
        label.appendChild(make('span', { 'aria-hidden': 'true' }, String(v)));
        input.setAttribute('aria-label', String(v));
        row.appendChild(label);
      }
      set.appendChild(row);
      var ends = make('div', { class: 'e', id: id + 'e' });
      ends.appendChild(make('span', {}, score[0] + ': ' + score[2]));
      ends.appendChild(make('span', {}, score[1] + ': ' + score[3]));
      set.appendChild(ends);
      form.appendChild(set);
      var more = make('div', { class: 'c', hidden: '' });
      more.appendChild(make('label', { for: id + 't' }, T.why));
      box = make('textarea', { id: id + 't', maxlength: '2000' });
      more.appendChild(box);
      form.appendChild(more);
      row.addEventListener('change', function (e) {
        picked = Number(e.target.value);
        more.hidden = false;
      });
    } else {
      form.appendChild(make('label', { class: 'l', id: id, for: id + 't' }, survey.question));
      box = make('textarea', { id: id + 't', maxlength: '2000' });
      form.appendChild(box);
    }
    var actions = make('div', { class: 'r' });
    actions.appendChild(make('button', { type: 'submit', class: 'go' }, T.send));
    form.appendChild(actions);
    var x = make('button', { type: 'button', class: 'x', 'aria-label': T.close }, '×');
    x.addEventListener('click', function () {
      close(survey, false);
    });
    panel.appendChild(x);
    panel.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') close(survey, false);
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = box ? box.value.trim() : '';
      if ((score || choice) && picked === null) {
        form.querySelector('input').focus();
        return;
      }
      if (!score && !choice && !text) {
        box.focus();
        return;
      }
      var props = { $survey_id: survey.id, $survey_response: score || choice ? picked : text };
      if (score && text) props.$survey_response_1 = text;
      q.send('survey sent', props);
      var done = make('p', { role: 'status', tabindex: '-1' }, T.thanks);
      // The question goes with the form: the box keeps it as its name.
      panel.removeAttribute('aria-labelledby');
      panel.setAttribute('aria-label', survey.question);
      panel.removeChild(form);
      panel.appendChild(done);
      if (asked) done.focus();
      var sentPanel = panel;
      setTimeout(function () {
        if (panel === sentPanel) close(survey, true);
      }, 2500);
    });
    if (button) button.hidden = true;
    root.appendChild(panel);
    q.send('survey shown', { $survey_id: survey.id });
    if (asked) (box && !score ? box : panel.querySelector('input')).focus();
    else {
      // Not opened by the person: the focus stays where it is, and a screen reader hears the question.
      var said = make('p', { class: 'h', role: 'status' });
      panel.appendChild(said);
      setTimeout(function () {
        said.textContent = survey.question;
      }, 100);
    }
  }

  var feedback = null;
  var timer = 0;
  q.open = function () {
    if (feedback) show(feedback, true);
  };
  function applies(survey) {
    return (q.surveys || []).some(function (s) {
      return s.id === survey.id;
    });
  }
  q.update = function () {
    feedback = null;
    var due = null;
    var now = Date.now();
    (q.surveys || []).forEach(function (s) {
      if (s.kind === 'feedback') feedback = feedback || s;
      else if (!due && canAsk && !state.d[s.id] && now - state.f >= s.after_days * 86400000) due = s;
    });
    if (feedback && q.button && !button) {
      button = make('button', { type: 'button', class: 'b' }, T.feedback);
      button.addEventListener('click', q.open);
      root.appendChild(button);
      if (panel) button.hidden = true;
    } else if (!feedback && button) {
      root.removeChild(button);
      button = null;
    }
    if (feedback && q.wanted) {
      q.wanted = false;
      q.open();
    }
    if (due && !timer) {
      timer = setTimeout(function () {
        timer = 0;
        // Gone when the person moved to a page it is not for.
        if (panel || document.visibilityState === 'hidden' || !applies(due)) return;
        state.d[due.id] = 1;
        keep();
        show(due, false);
      }, 3000);
    }
  };
  q.update();
})();
`

export const SURVEY_SCRIPT = SOURCE.replace(/^[ \t]+/gm, '').replace(/^\/\/.*\n/gm, '')
