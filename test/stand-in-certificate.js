'use strict';
// The certificate of the stand-in site (fixture-server.js), made afresh every
// time the tests run: a key of its own, signed with it, good for a day. It is
// assembled here in DER, the form X.509 is written in, with no other tool:
// Node makes the key and the signature. Nothing is kept in the repository, so
// there is no key to find in it.
//
// Browsers only expose things such as client hints, and count a page as
// secure, on HTTPS, which is why the stand-in site is HTTPS at all. The test
// browser is told to accept this certificate (HOST_ARGS); the app itself
// never ignores certificate errors.

const crypto = require('node:crypto');

// DER: every value is a tag, a length and its content.
function length(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, content) => Buffer.concat([Buffer.from([tag]), length(content.length), content]);
const sequence = (...parts) => tlv(0x30, Buffer.concat(parts));
const set = (...parts) => tlv(0x31, Buffer.concat(parts));
const integer = (bytes) => {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++; // no leading zeros, unless one is needed
  let value = bytes.subarray(start);
  if (value[0] & 0x80) value = Buffer.concat([Buffer.from([0]), value]); // ... to keep it positive
  return tlv(0x02, value);
};
const objectIdentifier = (arcs) => {
  const body = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const seven = [arc & 0x7f];
    for (let v = arc >> 7; v > 0; v >>= 7) seven.unshift(0x80 | (v & 0x7f));
    body.push(...seven);
  }
  return tlv(0x06, Buffer.from(body));
};
const utcTime = (date) => tlv(0x17, Buffer.from(date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z')); // YYMMDDHHMMSSZ

const SHA256_WITH_ECDSA = [1, 2, 840, 10045, 4, 3, 2];
const COMMON_NAME = [2, 5, 4, 3];
const name = (commonName) => sequence(set(sequence(objectIdentifier(COMMON_NAME), tlv(0x0c, Buffer.from(commonName, 'utf8')))));

// One certificate, and the key it was made with, both in PEM.
function makeCertificate({ commonName = 'site.one.test', goodForMs = 24 * 60 * 60 * 1000 } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const now = Date.now();
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const algorithm = sequence(objectIdentifier(SHA256_WITH_ECDSA));
  const toBeSigned = sequence(
    tlv(0xa0, integer(Buffer.from([2]))), // version 3
    integer(serial),
    algorithm,
    name(commonName), // issued by
    sequence(utcTime(new Date(now - 60000)), utcTime(new Date(now + goodForMs))),
    name(commonName), // issued to: itself
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const signature = crypto.sign('sha256', toBeSigned, privateKey);
  const certificate = sequence(toBeSigned, algorithm, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const pem = (kind, der) => `-----BEGIN ${kind}-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${kind}-----\n`;
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: pem('CERTIFICATE', certificate) };
}

module.exports = { makeCertificate };
