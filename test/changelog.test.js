// Tests the owner changelog: only the owner publishes, and the public list never
// contains a name.  Express and moderation are tiny fakes.
// Run with:  npm test
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gomoku-changelog-'));

const routes = [];
const fakeExpress = { Router() {
  const r = {};
  for (const method of ['get', 'post']) r[method] = (p, ...fns) => routes.push({ method: method.toUpperCase(), path: p, fns });
  return r;
} };
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'express') return fakeExpress;
  if (request === './moderation') return { isOwner: (name) => String(name).toLowerCase() === 'owner' };
  return origLoad.call(this, request, ...rest);
};
const changelog = require('../server/changelog');
Module._load = origLoad;

function call(method, url, user, body) {
  const parts = url.split('/');
  for (const r of routes) {
    if (r.method !== method) continue;
    const rp = r.path.split('/');
    if (rp.length !== parts.length) continue;
    const params = {};
    if (!rp.every((seg, i) => (seg.startsWith(':') ? ((params[seg.slice(1)] = parts[i]), true) : seg === parts[i]))) continue;
    const req = { session: user ? { user: { username: user } } : {}, body: body || {}, params };
    const out = { status: 200, body: null };
    const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
    const run = (i) => { if (i < r.fns.length) r.fns[i](req, res, () => run(i + 1)); };
    run(0);
    return out;
  }
  throw new Error('no route ' + method + ' ' + url);
}

test('changelog: everybody reads it, only the owner writes it, and no name is shown', () => {
  assert.deepStrictEqual(call('GET', '/api/changelog', 'someone').body, { items: [], canPublish: false });

  assert.strictEqual(call('POST', '/api/changelog', 'someone', { title: 'x', text: 'y' }).status, 403);
  const published = call('POST', '/api/changelog', 'owner', { title: 'New tournament chart', text: 'The bracket now has lines.' });
  assert.strictEqual(published.status, 200);
  assert.ok(published.body.item.id);

  const read = call('GET', '/api/changelog', 'someone').body;
  assert.strictEqual(read.items.length, 1);
  assert.deepStrictEqual(Object.keys(read.items[0]).sort(), ['at', 'id', 'text', 'title']);
  assert.strictEqual(read.items[0].title, 'New tournament chart');
  assert.strictEqual(read.canPublish, false);

  assert.strictEqual(call('GET', '/api/changelog', 'owner').body.canPublish, true);

  const other = call('POST', '/api/changelog', 'someone', { title: 'x', text: 'y' });
  assert.strictEqual(other.status, 403);
  assert.strictEqual(call('POST', '/api/changelog/' + published.body.item.id + '/delete', 'someone').status, 403);
  assert.strictEqual(call('POST', '/api/changelog/' + published.body.item.id + '/delete', 'owner').status, 200);
  assert.strictEqual(call('GET', '/api/changelog', 'someone').body.items.length, 0);
});

test('changelog: a title and text are needed', () => {
  assert.ok(changelog.publish('', 'text').error);
  assert.ok(changelog.publish('title', '').error);
  const ok = changelog.publish('Title', 'Text');
  assert.ok(ok.item);
  changelog.remove(ok.item.id);
});
