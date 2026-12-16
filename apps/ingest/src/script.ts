/**
 * The neutral path a source's script is served at: six characters, a letter
 * first (`/k3x9qa/l.js`). The snippets derive it from the source's key, so each
 * source has its own and no blocklist rule matches them all.
 */
export const NEUTRAL_PREFIX = '{[a-z][a-z0-9]{5}}'

/**
 * The Octadash browser script, served at /o/v1/script.js and at the neutral
 * `/<prefix>/l.js`:
 *
 *   <script defer src="https://ingest.example.com/k3x9qa/l.js" data-key="SOURCE_KEY"></script>
 *
 * It posts next to where it was loaded from: `events` and `errors` beside
 * `script.js`, `v` and `x` beside `l.js`. So it works the same through a
 * product's own address (a subdomain pointed at the ingest, or a path its app
 * proxies), which is what keeps ad blockers from dropping the data.
 * `data-api` (an origin) still sends to that origin's /o/v1/ instead.
 *
 * It sends a page view on load and on every client-side navigation (Next.js,
 * React Router), and a page leave (`$pageleave` with `$duration_ms`, the time
 * the tab was visible) when the tab hides and when the next page opens, for
 * time on page. It sets no cookie and stores nothing in the browser, and gives
 * the page `window.octadash.track(name, properties)` for product events.
 * `window.octadash.identify(userId)` ties the events after it to a person
 * (the ingest keeps only a hash of the id); it lives in memory, so the app
 * calls it on each page load once it knows the user, and `reset()` on logout.
 * Every event says `client: 'web'` (`'extension'` on a browser extension's
 * own page); a `client` in the properties wins.
 * Visits from localhost are skipped unless the tag has `data-local`.
 *
 * With `data-visitor="persistent"` (a source that counts returning visitors)
 * it keeps a random id in the site's localStorage and sends it as
 * `$visitor_id`; the ingest uses it only when the source allows it.
 *
 * It also reports uncaught errors and rejected promises to /o/v1/errors in the
 * Sentry event format (at most 10 per page, each message once), and gives
 * `window.octadash.captureException(error)` for handled ones. `data-release`
 * and `data-environment` on the tag mark them, so an issue knows the release
 * it started in. `data-errors="off"` stops the automatic reports (the handled
 * ones still go), and they stop on their own while a Sentry SDK on the page
 * sends to this same Octadash (its DSN has this key or this host), so an
 * error is never counted twice.
 *
 * Each error carries breadcrumbs, the last 30 things that happened on the
 * page: navigation (address without the query), clicks (the element's tag, id
 * and classes, never its text), fetch and XHR calls that failed or answered
 * 400 or more, the app's own events, and what it adds with
 * `window.octadash.addBreadcrumb({ category, message, data, level })`.
 *
 * A send that fails (offline, or the ingest answered 429 or 5xx) waits in
 * memory and goes again when the browser is back online, after the next send
 * that works, or 10 and 60 seconds later: three tries, at most 30 waiting.
 *
 * Consent: `data-consent="required"` sends nothing (page views, events,
 * errors) until the site's consent banner calls `window.octadash.consent(true)`;
 * what happened before waits in memory (up to 50 items) and goes then, and
 * `consent(false)` throws it away in the browser. `data-consent="storage"`
 * sends without asking, as with no attribute, but keeps the persistent
 * visitor id only after `consent(true)`: until then the visit counts by the
 * day, with nothing stored. `consent(false)` also removes a stored id. The
 * banner calls it on every page load with the choice it keeps.
 *
 * Every page view, event, error and console line carries a session id: a
 * random id the script makes when the page loads and keeps only in memory,
 * so it lasts while the tab stays on the site (client-side navigation
 * included) and a full page load starts another. No cookie, nothing stored.
 *
 * Core Web Vitals: LCP, INP, CLS, FCP and TTFB of each page view, measured the
 * way Google's web-vitals library does, go as one `$web_vitals` event (PostHog's
 * name and properties, `$web_vitals_LCP_value` and so on) when the tab hides
 * and when the next page opens, again only if a value changed. LCP, FCP and
 * TTFB belong to the page that loaded; INP and CLS to each page view, client-side
 * ones included. `data-vitals="off"` stops them.
 *
 * Console: `console.error` and `console.warn` go to Logs as lines of the
 * service `browser`, with the session id, the page's path (no query string)
 * and the page view, at most 100 per page load and the same message 5 times.
 * They are sent every 5 seconds, 20 at a time, and when the tab hides, and the
 * ingest masks e-mails, documents, cards and keys in them as in any log line.
 * They also join the breadcrumbs of the next error. `data-console="off"`
 * stops them.
 *
 * Surveys: where the product has an active NPS, CSAT or feedback survey, the
 * answer to a page view lists it and the script loads the survey script
 * beside it (`survey.js`, or `q.js` beside `l.js`; see survey-script.ts).
 * `window.octadash.feedback()` opens the feedback box from the site's own
 * menu. `data-surveys="off"` stops them.
 *
 * Kept as plain ES2017 in a string so the ingest bundle serves it as is, with
 * the indentation and the comment lines taken out: about 14 KB before gzip
 * (5 KB gzipped).
 */
const SOURCE = `(function () {
  'use strict';
  var tag = document.currentScript;
  if (!tag || window.octadash) return;
  var key = tag.getAttribute('data-key');
  if (!key) return;
  var origin = tag.getAttribute('data-api');
  var neutral = !origin && /\\/l\\.js(\\?|#|$)/.test(tag.src);
  var dir = origin ? origin.replace(/\\/+$/, '') + '/o/v1/' : new URL('.', tag.src).href;
  var api = dir + (neutral ? 'v' : 'events');
  var local = /^(localhost|127\\.|\\[::1\\]|0\\.0\\.0\\.0)/.test(location.hostname);
  var off = local && !tag.hasAttribute('data-local');
  var last = null;
  var uid = '';
  var vid = '';
  var mode = tag.getAttribute('data-consent');
  var granted = mode !== 'required' && mode !== 'storage';
  var denied = false;
  var waiting = [];
  var persistent = tag.getAttribute('data-visitor') === 'persistent';
  function visitor() {
    try {
      vid = localStorage.getItem('octadash_vid') || '';
      if (!/^[0-9a-f]{32}$/.test(vid)) {
        var bytes = crypto.getRandomValues(new Uint8Array(16));
        vid = '';
        for (var i = 0; i < 16; i++) vid += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        localStorage.setItem('octadash_vid', vid);
      }
    } catch (e) {
      vid = '';
    }
  }
  if (persistent && granted) visitor();
  function hex(n) {
    var out = '';
    try {
      var bytes = crypto.getRandomValues(new Uint8Array(n));
      for (var i = 0; i < n; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    } catch (e) {
      while (out.length < n * 2) out += Math.random().toString(16).slice(2);
    }
    return out.slice(0, n * 2);
  }
  // This tab's session, in memory only: no cookie, nothing stored.
  var sid = hex(16);

  // fetch first: blockers drop every third-party beacon (type ping).
  // What failed (offline, or the ingest answered 429 or 5xx) waits in memory
  // and goes again: when the browser is back online, after the next send that
  // works, or 10 and 60 seconds later. Three tries, at most 30 items.
  var raw = window.fetch;
  var failed = [];
  var timer = 0;
  function post(url, body, tries, done) {
    if (mode === 'required' && !granted) {
      if (!denied && waiting.length < 50) waiting.push([url, body, done]);
      return;
    }
    tries = tries || 0;
    function fail() {
      if (tries < 2 && failed.length < 30) failed.push([url, body, tries + 1]);
      if (!timer) timer = setTimeout(again, tries ? 60000 : 10000);
    }
    try {
      raw.call(window, url, { method: 'POST', body: body, keepalive: body.length < 60000, credentials: 'omit' }).then(function (res) {
        if (res && (res.status === 429 || res.status >= 500)) fail();
        else {
          if (failed.length) again();
          if (done && res && res.ok && res.json) res.json().then(done, function () {});
        }
      }, fail);
    } catch (e) {
      if (navigator.sendBeacon) navigator.sendBeacon(url, body);
    }
  }
  function again() {
    clearTimeout(timer);
    timer = 0;
    var pending = failed;
    failed = [];
    pending.forEach(function (item) {
      post(item[0], item[1], item[2]);
    });
  }
  window.addEventListener('online', again);

  // The last 30 things that happened on the page, sent with each error:
  // navigation, clicks (the element, never its text), requests that failed,
  // the app's own events and what it adds with addBreadcrumb.
  var crumbs = [];
  function crumb(category, message, data, level) {
    crumbs.push({ timestamp: Date.now() / 1000, category: category, message: message, data: data, level: level || 'info' });
    if (crumbs.length > 30) crumbs.shift();
  }
  function bare(url) {
    try {
      var u = new URL(url, location.href);
      return u.origin + u.pathname;
    } catch (e) {
      return '';
    }
  }
  function mine(url) {
    return String(url).indexOf(dir) === 0;
  }
  function elName(el) {
    var name = el.tagName.toLowerCase();
    if (el.id) name += '#' + el.id;
    if (typeof el.className === 'string' && el.className.trim()) name += '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.');
    return name.slice(0, 200);
  }
  document.addEventListener('click', function (e) {
    var el = e.target;
    if (el && !el.tagName && el.parentElement) el = el.parentElement;
    if (!el || !el.tagName) return;
    crumb('ui.click', elName(el));
    clicked(e, el);
  }, true);
  if (raw) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || String(input);
      var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      var result = raw.apply(this, arguments);
      if (!mine(url)) {
        result.then(function (res) {
          if (res && res.status >= 400) crumb('fetch', method + ' ' + bare(url), { status_code: res.status }, 'warning');
        }, function () {
          crumb('fetch', method + ' ' + bare(url), { failed: true }, 'error');
        });
      }
      return result;
    };
  }
  var XHR = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (XHR) {
    var open = XHR.open;
    XHR.open = function (method, url) {
      var xhr = this;
      if (!mine(url)) {
        xhr.addEventListener('loadend', function () {
          if (!xhr.status || xhr.status >= 400) crumb('xhr', String(method).toUpperCase() + ' ' + bare(url), xhr.status ? { status_code: xhr.status } : { failed: true }, xhr.status ? 'warning' : 'error');
        });
      }
      return open.apply(this, arguments);
    };
  }

  function send(name, properties, done) {
    if (off) return;
    var props = { $current_url: location.href, $title: document.title, $screen_width: screen.width };
    if (vid) props.$visitor_id = vid;
    props.client = /-extension:$/.test(location.protocol) ? 'extension' : 'web';
    for (var k in properties) props[k] = properties[k];
    // Page views, page leaves and identify are the script's own: the navigation crumb already tells.
    // Clicks too: the click crumb already tells.
    if (!/^\\$(pageview|pageleave|identify|web_vitals|autocapture|rageclick|dead_click)$/.test(name)) crumb('event', name);
    var event = { event: name, timestamp: Date.now(), session_id: sid, properties: props };
    if (uid) event.distinct_id = uid;
    var body = JSON.stringify({ key: key, events: [event] });
    post(api, body, 0, done);
  }

  // Clicks, only where the product turned them on in Octadash: the answer to
  // a page view says so, and nothing is watched before. A click on a link,
  // button or other control is $autocapture with its text (aria-label, or
  // what it shows; never a field's value) and a short selector; three clicks
  // within a second in one spot are $rageclick; a click after which nothing
  // changed for 2.5 seconds (no change on the page, scroll, selection, typing
  // or new page) is $dead_click. PostHog's names. Not inside [data-private]
  // or .ph-no-capture; at most 300 per page load; data-clicks="off" stops them.
  var clicksOn = false;
  var clicksSent = 0;
  var changed = 0;
  var burst = [];
  var CONTROLS = 'a,button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=switch],[onclick]';
  function noted() {
    changed = Date.now();
  }
  function startClicks(answer) {
    if (clicksOn || !answer || answer.clicks !== true || tag.getAttribute('data-clicks') === 'off') return;
    clicksOn = true;
    var Watch = window.MutationObserver;
    try {
      if (Watch) new Watch(noted).observe(document.documentElement || document, { childList: true, subtree: true, attributes: true, characterData: true });
    } catch (e) {}
    ['scroll', 'selectionchange', 'input', 'change', 'focusin'].forEach(function (type) {
      document.addEventListener(type, noted, true);
    });
  }
  // Surveys, only where the product has an active one: the answer to a page
  // view lists them and the survey script loads then, beside this one.
  // data-surveys="off" stops it.
  var asked = null;
  var wanted = false;
  function answered(answer) {
    startClicks(answer);
    if (!answer || !answer.surveys || tag.getAttribute('data-surveys') === 'off') return;
    // Every answer says which surveys apply to this page and person now.
    if (asked) {
      asked.surveys = answer.surveys;
      if (asked.update) asked.update();
      return;
    }
    if (!answer.surveys.length) return;
    asked = {
      surveys: answer.surveys,
      send: send,
      stored: function () {
        return granted;
      },
      button: tag.getAttribute('data-feedback-button') !== 'off',
      wanted: wanted,
    };
    var s = document.createElement('script');
    s.src = dir + (neutral ? 'q.js' : 'survey.js');
    s.async = true;
    (document.head || document.documentElement).appendChild(s);
  }
  function elText(el) {
    var kind = el.tagName.toLowerCase();
    var t = (el.getAttribute && el.getAttribute('aria-label')) || '';
    if (!t) {
      if (kind === 'input') t = /^(submit|button|reset)$/i.test(el.type || '') ? el.value : '';
      else if (kind !== 'select' && kind !== 'textarea' && !el.isContentEditable && (el.childElementCount || 0) <= 8) t = el.textContent || '';
    }
    t = String(t || '').replace(/\\s+/g, ' ').trim();
    // Numbers and addresses can be a person's: left out.
    return /\\d{4,}|@/.test(t) ? '' : t.slice(0, 80);
  }
  function clicked(e, el) {
    if (!clicksOn || off || clicksSent >= 300 || !el.closest) return;
    if (el.closest('[data-private],.ph-no-capture')) return;
    var control = el.closest(CONTROLS);
    var target = control || el;
    var at = Date.now();
    var x = e.clientX || 0;
    var y = e.clientY || 0;
    function out(name, extra) {
      if (clicksSent >= 300) return;
      clicksSent++;
      var props = { $el_text: elText(target), $selector: elName(target), $tag_name: target.tagName.toLowerCase(), $view_id: view };
      var href = target.tagName.toLowerCase() === 'a' && target.getAttribute('href') ? bare(target.href || '') : '';
      if (href) props.$href = href;
      for (var k in extra) props[k] = extra[k];
      send(name, props);
    }
    if (control) out('$autocapture', { $event_type: 'click' });
    burst = burst.filter(function (c) {
      return at - c.t < 1000 && Math.abs(c.x - x) < 30 && Math.abs(c.y - y) < 30;
    });
    burst.push({ t: at, x: x, y: y });
    if (burst.length === 3) out('$rageclick');
    if (e.metaKey || e.ctrlKey || e.shiftKey || el.closest('input,select,textarea,label,[contenteditable],a[target],a[download]')) return;
    var during = view;
    setTimeout(function () {
      if (changed < at && view === during && shown()) out('$dead_click');
    }, 2500);
  }

  // Time on page: how long the tab was visible, sent as a page leave each
  // time it hides and when the next page of a single-page app opens.
  var view = '';
  var visible = 0;
  var since = 0;
  function shown() {
    return document.visibilityState === 'visible';
  }
  function leave() {
    if (!view) return;
    var ms = visible + (since ? Date.now() - since : 0);
    if (ms > 0) send('$pageleave', { $view_id: view, $duration_ms: ms, $current_url: last });
  }

  // Core Web Vitals, as Google's web-vitals library measures them. LCP, FCP
  // and TTFB belong to the page that loaded (its first view); INP and CLS to
  // each view. Sent as $web_vitals (PostHog's names) when the tab hides and
  // when the next page opens, again only if something changed.
  var perf = window.performance;
  var Observer = window.PerformanceObserver;
  var vitalsOn = tag.getAttribute('data-vitals') !== 'off' && perf && Observer;
  var loaded = '';
  var hiddenAt = document.visibilityState === 'hidden' ? 0 : Infinity;
  var lcp, fcp, ttfb, cls, gap, inp, sentVitals;
  function newView() {
    cls = 0;
    gap = { value: 0, first: 0, last: 0 };
    inp = { count: 0, seen: {}, top: [] };
    sentVitals = '';
  }
  newView();
  function observe(type, each, options) {
    try {
      if ((Observer.supportedEntryTypes || []).indexOf(type) < 0) return;
      options = options || {};
      options.type = type;
      options.buffered = true;
      new Observer(function (list) {
        list.getEntries().forEach(each);
      }).observe(options);
    } catch (e) {}
  }
  if (vitalsOn) {
    var nav = perf.getEntriesByType && perf.getEntriesByType('navigation')[0];
    var activated = (nav && nav.activationStart) || 0;
    if (nav && nav.responseStart > 0) ttfb = Math.max(nav.responseStart - activated, 0);
    var lcpDone = false;
    var done = function () {
      lcpDone = true;
    };
    ['keydown', 'click'].forEach(function (type) {
      window.addEventListener(type, done, { once: true, capture: true });
    });
    observe('paint', function (e) {
      if (e.name === 'first-contentful-paint' && e.startTime < hiddenAt) fcp = Math.max(e.startTime - activated, 0);
    });
    observe('largest-contentful-paint', function (e) {
      if (!lcpDone && e.startTime < hiddenAt) lcp = Math.max(e.startTime - activated, 0);
    });
    // CLS: the largest burst of shifts (under 1 s apart, 5 s at most) not caused by input.
    observe('layout-shift', function (e) {
      if (e.hadRecentInput) return;
      if (gap.value && e.startTime - gap.last < 1000 && e.startTime - gap.first < 5000) {
        gap.value += e.value;
        gap.last = e.startTime;
      } else {
        gap = { value: e.value, first: e.startTime, last: e.startTime };
      }
      if (gap.value > cls) cls = gap.value;
    });
    // INP: the slowest interaction, one in 50 left out (the 98th percentile).
    var interaction = function (e) {
      var id = e.interactionId;
      if (!id) return;
      if (!inp.seen[id]) {
        inp.seen[id] = 1;
        inp.count++;
      }
      var top = inp.top;
      for (var i = 0; i < top.length; i++) {
        if (top[i].id === id) {
          if (e.duration > top[i].d) top[i].d = e.duration;
          top.sort(function (a, b) { return b.d - a.d; });
          return;
        }
      }
      top.push({ id: id, d: e.duration });
      top.sort(function (a, b) { return b.d - a.d; });
      if (top.length > 10) top.pop();
    };
    observe('event', interaction, { durationThreshold: 16 });
    observe('first-input', interaction);
  }
  function vitalsOut() {
    if (!vitalsOn || !view) return;
    var props = {};
    var any = false;
    function put(name, value, digits) {
      if (value === undefined || value === null || !isFinite(value)) return;
      props['$web_vitals_' + name + '_value'] = digits ? Math.round(value * 10000) / 10000 : Math.round(value);
      any = true;
    }
    if (view === loaded) {
      put('LCP', lcp);
      put('FCP', fcp);
      put('TTFB', ttfb);
    }
    if (inp.top.length) put('INP', inp.top[Math.min(inp.top.length - 1, Math.floor(inp.count / 50))].d);
    put('CLS', cls, true);
    if (!any) return;
    var sign = JSON.stringify(props);
    if (sign === sentVitals) return;
    sentVitals = sign;
    props.$view_id = view;
    props.$current_url = last;
    send('$web_vitals', props);
  }

  // console.error and console.warn as log lines of this session.
  var lines = [];
  var logged = 0;
  var said = {};
  var flushTimer = 0;
  function textOf(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value.message === 'string' && typeof value.stack === 'string') {
      var head = (value.name || 'Error') + ': ' + value.message;
      var stack = value.stack.split('\\n').slice(0, 10).join('\\n');
      return stack.indexOf(head) === 0 ? stack : head + '\\n' + stack;
    }
    if (value && value.nodeType) return '<' + String(value.nodeName || '').toLowerCase() + '>';
    try {
      var json = JSON.stringify(value);
      if (json !== undefined) return json.slice(0, 1000);
    } catch (e) {}
    return String(value);
  }
  function flushLogs() {
    if (!lines.length) return;
    clearTimeout(flushTimer);
    flushTimer = 0;
    var body = JSON.stringify({ key: key, session_id: sid, logs: lines });
    lines = [];
    post(api, body);
  }
  function line(level, args) {
    if (off || logged >= 100) return;
    var parts = [];
    for (var i = 0; i < args.length && i < 10; i++) parts.push(textOf(args[i]));
    var message = parts.join(' ').slice(0, 4000);
    if (!message) return;
    said[message] = (said[message] || 0) + 1;
    if (said[message] > 5) return;
    logged++;
    crumb('console', message.slice(0, 200), undefined, level === 'warn' ? 'warning' : 'error');
    lines.push({ timestamp: Date.now(), level: level, message: message, attributes: { 'url.path': location.pathname || '/', 'octadash.view_id': view } });
    if (lines.length >= 20) flushLogs();
    else if (!flushTimer) flushTimer = setTimeout(flushLogs, 5000);
  }
  var con = window.console;
  if (con && tag.getAttribute('data-console') !== 'off') {
    ['error', 'warn'].forEach(function (level) {
      var original = con[level];
      if (typeof original !== 'function') return;
      con[level] = function () {
        try {
          line(level, arguments);
        } catch (e) {}
        return original.apply(this, arguments);
      };
    });
  }

  function hidden() {
    if (perf && perf.now && perf.now() < hiddenAt) hiddenAt = perf.now();
    vitalsOut();
    flushLogs();
  }
  document.addEventListener('visibilitychange', function () {
    if (shown()) {
      if (!since) since = Date.now();
    } else {
      if (since) {
        visible += Date.now() - since;
        since = 0;
        leave();
      }
      hidden();
    }
  });
  window.addEventListener('pagehide', hidden);

  function page() {
    var url = location.href;
    if (url === last) return;
    leave();
    vitalsOut();
    newView();
    var referrer = last === null ? document.referrer : last;
    if (last !== null) crumb('navigation', '', { from: bare(last), to: bare(url) });
    last = url;
    view = Math.random().toString(36).slice(2, 12);
    if (!loaded) loaded = view;
    visible = 0;
    since = shown() ? Date.now() : 0;
    send('$pageview', { $referrer: referrer, $view_id: view }, answered);
  }

  ['pushState', 'replaceState'].forEach(function (name) {
    var original = history[name];
    history[name] = function () {
      var result = original.apply(this, arguments);
      page();
      return result;
    };
  });
  window.addEventListener('popstate', page);

  var errors = dir + (neutral ? 'x' : 'errors');
  var reported = 0;
  var seen = {};
  function frames(stack) {
    var out = [];
    String(stack || '').split('\\n').forEach(function (line) {
      var m = /^\\s*at (?:(.+?) \\()?(.+?):(\\d+):(\\d+)\\)?$/.exec(line) || /^(.*?)@(.+?):(\\d+):(\\d+)$/.exec(line);
      if (m) out.unshift({ function: m[1] || '', filename: m[2], lineno: +m[3], colno: +m[4] });
    });
    return out.slice(-50);
  }
  var auto = tag.getAttribute('data-errors') !== 'off';
  function sentry() {
    try {
      var c = window.__SENTRY__ || {};
      var h = c[c.version] || {};
      var d = (h.defaultCurrentScope || h.defaultIsolationScope || c.hub).getClient().getDsn();
      return d.publicKey === key || d.host === new URL(dir).hostname;
    } catch (e) {
      return false;
    }
  }
  function report(error, handled, mechanism) {
    var type = (error && error.name) || 'Error';
    var value = String((error && error.message) || error || '');
    if (off || reported >= 10 || !value || value === 'Script error.' || seen[type + value]) return;
    if (!handled && (!auto || sentry())) return;
    seen[type + value] = 1;
    reported++;
    var event = {
      timestamp: Date.now() / 1000,
      platform: 'javascript',
      release: tag.getAttribute('data-release') || undefined,
      environment: tag.getAttribute('data-environment') || undefined,
      sdk: { name: 'octadash.browser' },
      request: { url: location.href },
      user: uid ? { id: uid } : undefined,
      tags: { session_id: sid },
      exception: { values: [{ type: type, value: value, mechanism: { type: mechanism, handled: handled }, stacktrace: { frames: frames(error && error.stack) } }] },
      breadcrumbs: { values: crumbs.slice() },
    };
    crumb('error', type + ': ' + value.slice(0, 200), undefined, 'error');
    var body = JSON.stringify({ key: key, events: [event] });
    post(errors, body);
  }
  window.addEventListener('error', function (e) {
    // Images and scripts that fail to load fire this too, without a message.
    if (e.error || e.message) report(e.error || { message: e.message }, false, 'onerror');
  });
  window.addEventListener('unhandledrejection', function (e) {
    var reason = e.reason;
    report(reason instanceof Error ? reason : { name: 'UnhandledRejection', message: String(reason) }, false, 'onunhandledrejection');
  });

  window.octadash = {
    track: function (name, properties) {
      if (typeof name === 'string' && name) send(name, properties || {});
    },
    captureException: function (error) {
      report(error, true, 'generic');
    },
    addBreadcrumb: function (b) {
      if (!b || !(b.message || b.category)) return;
      var data;
      try {
        data = b.data && JSON.parse(JSON.stringify(b.data));
      } catch (e) {}
      crumb(String(b.category || 'custom').slice(0, 100), String(b.message || '').slice(0, 500), data, b.level);
    },
    identify: function (id) {
      if (id === undefined || id === null || id === '') return;
      var next = String(id).slice(0, 200);
      if (next !== uid) {
        uid = next;
        // The answer can bring a survey meant for this person's segment.
        send('$identify', {}, answered);
      }
    },
    reset: function () {
      uid = '';
    },
    feedback: function () {
      if (asked && asked.open) asked.open();
      else if (asked) asked.wanted = true;
      else wanted = true;
    },
    _q: function () {
      return asked;
    },
    consent: function (yes) {
      if (yes) {
        granted = true;
        denied = false;
        if (persistent && !vid) visitor();
        var pending = waiting;
        waiting = [];
        pending.forEach(function (item) {
          post(item[0], item[1], 0, item[2]);
        });
      } else {
        granted = false;
        denied = true;
        waiting = [];
        vid = '';
        try {
          localStorage.removeItem('octadash_vid');
        } catch (e) {}
      }
    },
  };

  if (document.visibilityState === 'prerender') {
    document.addEventListener('visibilitychange', function once() {
      if (document.visibilityState === 'prerender') return;
      document.removeEventListener('visibilitychange', once);
      page();
    });
  } else {
    page();
  }
})();
`

export const BROWSER_SCRIPT = SOURCE.replace(/^[ \t]+/gm, '').replace(/^\/\/.*\n/gm, '')
