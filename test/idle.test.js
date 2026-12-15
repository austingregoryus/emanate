'use strict';
// How long the keyboard and mouse have been quiet when Emanate runs from the
// command line: each system is asked by a small command, whose recorded
// answers are read here.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createIdleProbe } = require('../src/engine/idle');

// Stands in for running the commands. Each is answered from the table in
// turn, with an Error for a command that is not there or fails, and keeps
// what was asked.
function system(table) {
  const asked = [];
  const probe = (platform) =>
    createIdleProbe({
      platform,
      run: (command, args, options, done) => {
        asked.push(command === 'gdbus' ? `${command} ${args[args.length - 1].split('.').pop()}` : command);
        const answer = table.shift() || new Error('not asked for');
        setImmediate(() => (answer instanceof Error ? done(answer, '') : done(null, answer)));
      },
    });
  return { asked, probe };
}

const PORTAL = 'gdbus GetSessionIdleTime';

test('the idle time is read from each system\'s own answer', async () => {
  assert.equal(await system(['  12345\n']).probe('win32')(), 12, 'Windows prints milliseconds');
  assert.equal(await system(['  -1\n']).probe('win32')(), null, 'when Windows says the question failed');
  assert.equal(await system(['  | |   "HIDIdleTime" = 2500000000\n']).probe('darwin')(), 2, 'macOS keeps nanoseconds, so two and a half seconds read as two');
  assert.equal(await system(['(uint32 5000,)']).probe('linux')(), 5, 'the desktop portal prints milliseconds');
  assert.equal(await system([new Error('no portal'), '7000\n']).probe('linux')(), 7, 'and so does xprintidle, where it is installed');
});

test('Linux is asked its ways in turn, and the one that answers is kept to', async () => {
  const noPortal = system([new Error('gdbus: not installed'), '7000\n', '7000\n']);
  const ask = noPortal.probe('linux');
  assert.equal(await ask(), 7);
  assert.equal(await ask(), 7, 'asked again');
  assert.deepEqual(noPortal.asked, [PORTAL, 'xprintidle', 'xprintidle'], 'the portal is not asked again once it has failed');
  const gnome = system([new Error('no portal'), new Error('no xprintidle'), '(uint32 9000,)']);
  assert.equal(await gnome.probe('linux')(), 9, 'GNOME answers through its own monitor');
  assert.deepEqual(gnome.asked, [PORTAL, 'xprintidle', 'gdbus GetIdletime']);
});

test('no answer is null, and a system with no way to be asked runs nothing', async () => {
  const silent = system([new Error('a'), new Error('b'), new Error('c')]);
  assert.equal(await silent.probe('linux')(), null);
  const elsewhere = system([]);
  assert.equal(await elsewhere.probe('freebsd')(), null);
  assert.deepEqual(elsewhere.asked, []);
});
