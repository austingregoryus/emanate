'use strict';
// Who may ask the app to do something. The window's page reaches the app only
// through a handful of messages, and each one is accepted only if it comes
// from the app's own page in the app's own window: the same web contents, its
// main frame, and an address inside the app's own folder. A page that was
// loaded some other way, or a frame inside the page, is refused.
//
// No Electron import here: the check works on the shape of the event alone, so
// it can be tested without a window.

function isAppSender(event, expected) {
  if (!event || !expected || typeof expected.indexUrl !== 'string' || !expected.indexUrl) return false;
  const contents = event.sender;
  const frame = event.senderFrame;
  if (!contents || !frame || contents.id !== expected.webContentsId) return false;
  if (frame.parent !== null && frame.parent !== undefined) return false; // only the page itself, never a frame in it
  const url = frame.url;
  if (typeof url !== 'string' || !url.startsWith(expected.indexUrl)) return false;
  // "file:///…/app/index.html" must not be matched by "file:///…/app/index.html-elsewhere/…".
  const rest = url.slice(expected.indexUrl.length);
  return rest === '' || rest.startsWith('?') || rest.startsWith('#');
}

module.exports = { isAppSender };
