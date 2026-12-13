'use strict';
// How a site earns its way out of a persona's list: three failures in a row
// and it is switched off, with the reason kept so the UI can say why. One
// success puts the count back to zero, so a site that hiccuped twice is not
// dropped for good.

const MAX_STRIKES = 3;

// `previous` is the URL's record so far ({ strikes }) or undefined for a site
// never visited. Returns the record as it should be saved.
function nextHealth(previous, ok, reason, at) {
  const strikes = ok ? 0 : ((previous && previous.strikes) || 0) + 1;
  return {
    strikes,
    disabled: strikes >= MAX_STRIKES,
    reason: ok ? null : String(reason || 'failed').slice(0, 200),
    lastOutcome: ok ? 'ok' : 'failed',
    lastAt: at,
  };
}

module.exports = { MAX_STRIKES, nextHealth };
