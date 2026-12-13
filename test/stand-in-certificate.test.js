'use strict';
// The certificate the stand-in site serves, on its own terms.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeCertificate } = require('./stand-in-certificate');

test('the stand-in site\'s certificate is whole, its own, and new every time', () => {
  const first = makeCertificate();
  const certificate = new crypto.X509Certificate(first.cert);
  assert.equal(certificate.subjectAltName, undefined, 'no names claimed: nothing could be misled by it');
  assert.match(certificate.subject, /CN=site\.one\.test/);
  assert.equal(certificate.verify(certificate.publicKey), true, 'signed with its own key');
  assert.ok(certificate.validFromDate < new Date() && certificate.validToDate > new Date(), 'good now');
  assert.ok(certificate.validToDate - certificate.validFromDate <= 25 * 60 * 60 * 1000, 'and for a day, give a minute');
  // The key handed over with it is the one the certificate names.
  const named = certificate.publicKey.export({ type: 'spki', format: 'der' });
  assert.deepEqual(crypto.createPublicKey(first.key).export({ type: 'spki', format: 'der' }), named);
  assert.ok(crypto.createPrivateKey(first.key).asymmetricKeyType, 'and it is a private key');
  const second = makeCertificate();
  assert.notEqual(second.key, first.key, 'a fresh key every time');
  assert.notEqual(second.cert, first.cert);
});
