'use strict';
// What must never be in the repository, checked against what is in it. A
// public project gives away more than its author meant to in three ordinary
// ways: a home network's addresses left in a test, a user name in a path left
// in a comment or an example, and a key or a certificate committed "just for
// the tests". Each is caught here, so that none of them can arrive quietly.
//
// What a check of text cannot see is a picture: the screenshots in docs/ are
// looked over by eye before any release (see CONTRIBUTING.md).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const isText = (file) => !/\.(png|ico|woff2?|ttf|exe|dll|jar|zip)$/i.test(file) && !fs.readFileSync(path.join(ROOT, file)).subarray(0, 8000).includes(0);
const tracked = () => {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').split('\0').filter(Boolean);
  } catch {
    return null;
  }
};
const files = tracked();
const texts = (files || []).filter(isText).map((file) => ({ file, text: fs.readFileSync(path.join(ROOT, file), 'utf8') }));

test('only source, data, documentation and pictures are in the repository', (t) => {
  if (!files) return t.skip('not a git checkout');
  const strays = files.filter((file) => /^(node_modules|dist|\.local)\//.test(file) || /\.(pem|key|pfx|p12|log|dmp|netlog)$/i.test(file) || /(^|\/)\.env(\.|$)/.test(file) || file === 'data/site-report.json');
  assert.deepEqual(strays, [], 'keys, certificates, logs, dumps, build output and run state have no place here (see .gitignore)');
});

test('no key or token is in any tracked file', (t) => {
  if (!files) return t.skip('not a git checkout');
  const secrets = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/g, 'a private key'],
    [/\bghp_[A-Za-z0-9]{20,}/g, 'a GitHub token'],
    [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, 'a GitHub token'],
    [/\bsk-[A-Za-z0-9]{24,}/g, 'an API key of the usual shape'],
    [/\bAKIA[0-9A-Z]{16}\b/g, 'an access key'],
    [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, 'a workspace token'],
    [/\bAIza[0-9A-Za-z_-]{30,}\b/g, 'an API key'],
  ];
  const found = [];
  for (const { file, text } of texts) for (const [pattern, what] of secrets) for (const hit of text.matchAll(pattern)) found.push(`${file}: ${what}: ${hit[0].slice(0, 12)}…`);
  assert.deepEqual(found, []);
});

test('every address in the tree is one nobody has at home', (t) => {
  if (!files) return t.skip('not a git checkout');
  // Addresses that are anyone's: the ones kept for examples and documentation, loopback, and two made-up home-network examples that the window and the tests use.
  const anyones = (address) => /^(127\.|0\.0\.0\.0$)/.test(address) || /^(192\.0\.2|198\.51\.100|203\.0\.113)\./.test(address) || ['192.168.1.5', '192.168.1.20'].includes(address);
  const found = [];
  for (const { file, text } of texts.filter(({ file }) => file !== 'package-lock.json' && file !== 'test/release.test.js')) {
    for (const [index, line] of text.split('\n').entries()) {
      for (const hit of line.matchAll(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g)) {
        if (hit.slice(1).some((octet) => Number(octet) > 255)) continue; // a version, not an address
        if (!anyones(hit[0])) found.push(`${file}:${index + 1}: ${hit[0]}`);
      }
    }
  }
  assert.deepEqual(found, [], 'an address of a real network is in the tree');
});

test('no user name is in any path, and no real address is in any e-mail address', (t) => {
  if (!files) return t.skip('not a git checkout');
  // Home folders as they are written on the three systems, and who may live in them here.
  const home = /[A-Za-z]:[\\/]+Users[\\/]+([^\\/\s"'`<>:]+)|\/(?:home|Users)\/([^/\s"'`<>:]+)/g;
  const anyone = (name) => ['someone', 'Public', 'you', 'user', 'example'].includes(name) || /^\$\{[^}]+\}$|^<[^>]+>$/.test(name);
  // An address with an @ that stands on its own (not a scope in a package address, which starts with an @ too).
  const mail = /(?<![\w./+-])[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})(?![\w-])/g;
  const example = (domain) => domain.split('.').some((label) => /^examples?$/.test(label)) || /\.(test|invalid|example|localhost)$/.test(domain);
  const found = [];
  for (const { file, text } of texts.filter(({ file }) => file !== 'test/release.test.js' && file !== 'package-lock.json')) {
    for (const hit of text.matchAll(home)) if (!anyone(hit[1] || hit[2])) found.push(`${file}: a home folder of "${hit[1] || hit[2]}"`);
    for (const hit of text.matchAll(mail)) if (!example(hit[1])) found.push(`${file}: mail at "${hit[1]}"`);
  }
  assert.deepEqual(found, []);
});
