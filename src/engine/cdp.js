'use strict';
// A very small client for the DevTools protocol that Chrome and Edge expose
// on a local port: just enough to read a page the way a person does. Emanate
// talks to a browser it started itself, with no test tooling in between, so
// the browser a site sees is exactly the one already installed on the
// machine. Everything here either reads the page or sends real input events.
//
// The messages used: Page (navigation, frames), Network (which requests were
// made and answered), DOM (where a link is on screen), Input (mouse movement,
// wheel, click), Runtime (read the page's title, text and links).

const { EventEmitter } = require('node:events');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function timeoutError(ms, what) {
  return Object.assign(new Error(`Timeout ${ms}ms exceeded while waiting for ${what}`), { timeout: true });
}

// One WebSocket message channel to the browser.
class Connection {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.pending = new Map(); // id -> { resolve, reject, timer }
    this.handlers = new Map(); // method -> Set(fn)
    this.sessionListeners = new Map(); // sessionId -> Map(method -> Set(fn))
    this.closed = false;
    socket.addEventListener('message', (event) => this.receive(event.data));
    socket.addEventListener('close', () => this.shutdown(new Error('the connection to the browser was closed')));
    socket.addEventListener('error', () => this.shutdown(new Error('the connection to the browser failed')));
  }

  static connect(url, { timeout = 15000 } = {}) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const timer = setTimeout(() => {
        socket.close();
        reject(timeoutError(timeout, 'the browser to accept a connection'));
      }, timeout);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new Connection(socket));
      }, { once: true });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('could not connect to the browser'));
      }, { once: true });
    });
  }

  receive(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.id && this.pending.has(message.id)) {
      const { resolve, reject, timer } = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(timer);
      if (message.error) reject(Object.assign(new Error(message.error.message || 'the browser refused a command'), { protocol: message.error }));
      else resolve(message.result || {});
      return;
    }
    if (message.method) {
      if (message.sessionId) {
        const handlers = this.sessionListeners.get(message.sessionId);
        this.call(handlers && handlers.get(message.method), message.params || {}, message.sessionId);
        return;
      }
      this.call(this.handlers.get(message.method), message.params || {});
    }
  }

  call(handlers, params, sessionId) {
    for (const handler of handlers || []) {
      try {
        handler(params);
      } catch (err) {
        // A listener that throws must not take the connection down with it.
        setImmediate(() => {
          const own = sessionId ? this.sessionListeners.get(sessionId) : this.handlers;
          for (const report of (own && own.get('client-error')) || []) report({ error: err });
        });
      }
    }
  }

  // A second tab talks over the same socket, with every message marked by a
  // session id. This hands back a connection-like view of one session, so the
  // same Tab code can be used for it.
  session(sessionId) {
    let handlers = this.sessionListeners.get(sessionId);
    if (!handlers) {
      handlers = new Map();
      this.sessionListeners.set(sessionId, handlers);
    }
    return {
      send: (method, params = {}, { timeout = 30000 } = {}) => this.send(method, params, { timeout, sessionId }),
      on: (method, handler) => {
        if (!handlers.has(method)) handlers.set(method, new Set());
        handlers.get(method).add(handler);
        return () => handlers.get(method).delete(handler);
      },
      close: () => {
        this.sessionListeners.delete(sessionId);
      },
    };
  }

  send(method, params = {}, { timeout = 30000, sessionId } = {}) {
    if (this.closed) return Promise.reject(new Error('the connection to the browser was closed'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(timeoutError(timeout, `the browser to answer ${method}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, new Set());
    this.handlers.get(method).add(handler);
    return () => this.off(method, handler);
  }

  off(method, handler) {
    const set = this.handlers.get(method);
    if (set) set.delete(handler);
  }

  shutdown(reason) {
    if (this.closed) return;
    this.closed = true;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(reason);
    }
    this.pending.clear();
    this.handlers.clear();
    this.sessionListeners.clear();
  }

  close() {
    if (this.closed) return;
    this.shutdown(new Error('the connection to the browser was closed'));
    try {
      this.socket.close();
    } catch {
      /* already closing */
    }
  }
}

// The page half of the engine's view of a browser tab. Session code uses
// this and nothing lower-level. It is also an emitter so the request
// counters can listen in: 'response', 'requestfinished', 'requestfailed'
// (each fired at most once per request, when its outcome is first known),
// plus 'domcontentloaded' and 'load'.
class Tab extends EventEmitter {
  static async connect(url, info = {}) {
    const tab = new Tab(await Connection.connect(url), info);
    await tab.init();
    return tab;
  }

  // A tab the browser has already opened, reached through a session of an
  // existing connection (see Connection.session). `resume` is given when the
  // browser is holding the tab before its first request (see browser.js).
  static async attach(session, info = {}, resume = null) {
    const tab = new Tab(session, info);
    await tab.init(resume);
    return tab;
  }

  constructor(connection, info) {
    super();
    this.connection = connection;
    this.info = info;
    this.requests = new Map(); // requestId -> request record
    // A page target and its main frame share one id, so a tab that is being
    // opened already knows its main frame before the tree can be read.
    this.mainFrameId = info.targetId || null;
    this.mainStatus = 0;
    this.currentUrl = 'about:blank';
    this.setMaxListeners(50);
    connection.on('Network.requestWillBeSent', (p) => this.remember(p));
    connection.on('Network.responseReceived', (p) => this.answered(p));
    connection.on('Network.loadingFinished', (p) => this.finished(p, 'requestfinished'));
    connection.on('Network.loadingFailed', (p) => this.failed(p));
    connection.on('Page.frameNavigated', (p) => {
      if (p.frame && !p.frame.parentId) {
        this.currentUrl = p.frame.url;
        this.emit('navigated', this.currentUrl);
      }
    });
    connection.on('Page.navigatedWithinDocument', (p) => {
      this.currentUrl = p.url;
    });
    connection.on('Page.domContentEventFired', () => this.emit('domcontentloaded'));
    connection.on('Page.loadEventFired', () => this.emit('load'));
    connection.on('client-error', ({ error }) => this.emit('listener-error', error));
  }

  async init(resume = null) {
    if (!resume) {
      await this.connection.send('Page.enable');
      await this.connection.send('Network.enable');
    } else {
      // A held tab does not answer these until it is running, but it does
      // carry them out first, so every request it makes is reported.
      const enabled = Promise.all([this.connection.send('Page.enable', {}, { timeout: 15000 }), this.connection.send('Network.enable', {}, { timeout: 15000 })]).catch(() => {});
      await resume();
      await enabled;
    }
    const tree = await this.connection.send('Page.getFrameTree');
    this.mainFrameId = tree.frameTree.frame.id;
    this.currentUrl = tree.frameTree.frame.url;
  }

  remember({ requestId, request, type, frameId, redirectResponse }) {
    const url = request && request.url;
    let record = this.requests.get(requestId);
    if (!record) {
      record = { id: requestId, url: () => record.address, failure: () => (record.failureText ? { errorText: record.failureText } : null), address: url, failureText: null, outcome: null, response: null, at: Date.now() };
      this.requests.set(requestId, record);
      // Keep the map from growing through a long session.
      if (this.requests.size > 4000) {
        const oldest = this.requests.keys().next().value;
        this.requests.delete(oldest);
      }
    } else if (url) {
      record.address = url;
    }
    // The page itself (not a frame, an image or a script): note where it was
    // asked for from, so that an arrival through a search can be checked.
    // A redirect keeps the referrer of the request that started it.
    if (type === 'Document' && (frameId === this.mainFrameId || !this.mainFrameId) && request) {
      const headers = request.headers || {};
      const referer = headers.Referer || headers.referer || '';
      this.mainDocument = redirectResponse && this.mainDocument
        ? { url: url || this.mainDocument.url, referer: this.mainDocument.referer, at: this.mainDocument.at }
        : { url, referer, at: Date.now() };
    }
    return record;
  }

  announce(request, event, payload) {
    if (request.outcome) return;
    request.outcome = event;
    this.emit(event, payload || request);
  }

  answered({ requestId, response, type, frameId }) {
    const request = this.requests.get(requestId);
    if (!request) return;
    request.response = response || null;
    if (type === 'Document' && frameId === this.mainFrameId) this.mainStatus = response ? response.status : 0;
    this.announce(request, 'response', { request: () => request, status: response ? response.status : 0 });
  }

  finished({ requestId }) {
    const request = this.requests.get(requestId);
    if (request) this.announce(request, 'requestfinished');
  }

  failed({ requestId, errorText, type, frameId }) {
    const request = this.requests.get(requestId);
    if (!request) return;
    request.failureText = errorText || 'failed';
    this.announce(request, 'requestfailed');
  }

  // Resolves when `event` next fires; rejects on timeout.
  waitFor(event, ms) {
    return new Promise((resolve, reject) => {
      const onEvent = () => {
        clearTimeout(timer);
        this.off(event, onEvent);
        resolve();
      };
      const timer = setTimeout(() => {
        this.off(event, onEvent);
        reject(timeoutError(ms, event));
      }, ms);
      this.on(event, onEvent);
    });
  }

  url() {
    return this.currentUrl;
  }

  // Runs a self-contained function in the page and returns its JSON result.
  // This, plus the click and wheel below, is the whole of what Emanate does
  // inside a page.
  async evaluate(fn, ...args) {
    const expression = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`;
    const reply = await this.connection.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) throw new Error((reply.exceptionDetails.exception && reply.exceptionDetails.exception.description) || reply.exceptionDetails.text || 'the page could not be read');
    return reply.result ? reply.result.value : undefined;
  }

  // Opens an address like typing it in: no referrer is ever supplied.
  async goto(url, { timeout = 45000 } = {}) {
    this.mainStatus = 0;
    const loaded = this.waitFor('domcontentloaded', timeout).then(() => true, (err) => (err.timeout ? false : Promise.reject(err)));
    const reply = await this.connection.send('Page.navigate', { url }, { timeout: timeout + 5000 });
    if (reply.errorText) throw new Error(reply.errorText);
    this.mainFrameId = reply.frameId || this.mainFrameId;
    if (!reply.loaderId) {
      this.currentUrl = url; // a "#section" link or a same-document change
      return { status: this.mainStatus, loaded: true };
    }
    const domLoaded = await loaded;
    return { status: this.mainStatus, loaded: domLoaded };
  }

  // Waits briefly for a navigation that a click may have started.
  async settle(ms = 2500) {
    await this.waitFor('domcontentloaded', ms).then(() => sleep(250), (err) => {
      if (!err.timeout) throw err;
    });
    return this.url();
  }

  // Goes back one entry in the tab's history, to the page before this one,
  // and returns whether that page is shown again (false when there is nowhere
  // to go back to). It is asked of the page itself, because a page brought
  // back from the browser's cache reports no load of its own.
  // (It once sent a command the browser does not have, "Page.navigateToPreviousHistoryEntry",
  // and the error went unheard: the browser stayed where the dead link had left it.)
  async goBack(ms = 20000) {
    const history = await this.connection.send('Page.getNavigationHistory');
    const back = history.entries[history.currentIndex - 1];
    if (!back) return false; // nowhere to go back to
    const awayFrom = await this.evaluate(() => location.href).catch(() => null);
    await this.connection.send('Page.navigateToHistoryEntry', { entryId: back.id });
    const until = Date.now() + ms;
    while (Date.now() < until) {
      let here = null;
      try {
        here = await this.evaluate(() => ({ href: location.href, state: document.readyState }));
      } catch {
        /* between one page and the other */
      }
      if (here && here.href !== awayFrom && here.state !== 'loading') return true;
      await sleep(50);
    }
    return false;
  }

  async viewport() {
    return this.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  }

  // Real input events, at real coordinates, exactly as a mouse would send them.
  async moveMouse(x, y) {
    await this.connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  }

  async wheel(x, y, deltaY) {
    await this.connection.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
  }

  // Waits until the page has stopped moving. A wheel's scrolling goes on
  // after the wheel itself has moved (the browser animates it), and while it
  // does, where a link looks to be and where the browser finds a click can
  // disagree. So the page is asked for its scroll position until it holds
  // still; a page that never settles is given up on after `most` tries, and
  // the link is then measured all the same (the look just before the click,
  // below, is what guards it).
  async settled({ most = 50, wait = sleep, gap = 40, still = 4 } = {}) {
    let last;
    let count = 0;
    for (let tries = 0; tries < most; tries++) {
      const where = await this.evaluate(() => window.scrollY).catch(() => null);
      if (where === null) return; // the page cannot be asked any more
      count = where === last ? count + 1 : 0;
      if (count >= still) return;
      last = where;
      await wait(gap);
    }
  }

  // Where the middle of the first link matching `selector` is, once the page
  // has stopped moving and the link has been scrolled into view. Null when
  // there is no such link, when it has no room on the page, or when the page
  // changed on the way. `waiting` is passed on to settled().
  async middleOfLink(selector, waiting) {
    await this.settled(waiting);
    try {
      const { root } = await this.connection.send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await this.connection.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      if (!nodeId) return null;
      await this.connection.send('DOM.scrollIntoViewIfNeeded', { nodeId }).catch(() => {});
      const { model } = await this.connection.send('DOM.getBoxModel', { nodeId });
      const q = model.content; // four corners of the box, clockwise from top-left
      const x = (q[0] + q[4]) / 2;
      const y = (q[1] + q[5]) / 2;
      return x > 0 && y > 0 ? { x, y } : null;
    } catch {
      return null;
    }
  }

  // Finds the first link whose href attribute is exactly `attr`, scrolls it
  // into view and clicks its centre. Returns false if there is no such link.
  // A page that is still loading moves under the link between being measured
  // and being clicked (an advert grows, a picture arrives), and a click meant
  // for a safe link must never land on the one above it. So the point is
  // looked at once more, just before the click: if the link meant is not
  // there any more, it is measured again, and after three moves it is left
  // alone. `waiting` is for the tests, which pass their own clock.
  async clickLink(attr, waiting = {}) {
    const selector = `a[href=${JSON.stringify(attr)}]`;
    for (let tries = 0; tries < 3; tries++) {
      const point = await this.middleOfLink(selector, waiting);
      if (!point) return false;
      const { x, y } = point;
      const stillThere = await this.evaluate(
        (px, py, href) => {
          const found = document.elementFromPoint(px, py);
          const link = found && found.closest ? found.closest('a') : null;
          return Boolean(link) && link.getAttribute('href') === href;
        },
        Math.floor(x),
        Math.floor(y),
        attr,
      ).catch(() => false);
      if (!stillThere) continue;
      await this.connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await this.connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await this.connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
      return true;
    }
    return false;
  }

  close() {
    this.connection.close();
  }
}

module.exports = { Connection, Tab, sleep, timeoutError };
