const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { startFixture } = require('./fixtures/browser-server');

test('browser entry serves ordered versioned assets, not cached API responses', async t => {
    const fixture = await startFixture();
    t.after(() => fixture.close());
    const get = (file, encoding = 'gzip', headers = {}) => fetch(fixture.url + file, {
        headers: { 'Accept-Encoding': encoding, ...headers }
    });
    const root = '/browser/';
    const page = await get(root);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    assert.equal(page.headers.get('content-encoding'), 'gzip');
    const html = await page.text();
    const original = file => fs.readFileSync(path.join(__dirname, '../browser-client', file), 'utf8');
    const template = original('index.html');
    assert.equal(await (await get(root + 'index.html', 'identity')).text(), html);
    assert.equal((await get('/browser')).url, fixture.url + root);
    assert.match(html, /id="login-submit-btn"[^>]*disabled/);
    assert.doesNotMatch(html, /<!-- bundle:|\?v=/);
    const files = [...html.matchAll(/(?:src|href)="\.\/([a-z-]+\.[a-f0-9]{20}\.(js|css))"/g)];
    const expected = [...template.matchAll(/(?:src|href)="\.\/([\w-]+\.(?:js|css))\?v=/g)].map(m => m[1]);
    const sources = [];
    let sent = 0;
    assert.equal(files.filter(m => m[2] === 'css').length, 1);
    assert.ok(files.length <= 10);
    for (const [, file, type] of files) {
        const zipped = await get(root + file);
        assert.equal(zipped.status, 200);
        assert.match(zipped.headers.get('content-type'), type === 'css' ? /text\/css/ : /javascript/);
        assert.match(zipped.headers.get('cache-control'), /immutable/);
        assert.match(zipped.headers.get('vary'), /Accept-Encoding/i);
        assert.equal(zipped.headers.get('content-encoding'), 'gzip');
        sent += Number(zipped.headers.get('content-length'));
        const text = await zipped.text();
        const digest = createHash('sha256').update(text).digest('hex').slice(0, 20);
        assert.ok(file.endsWith('.' + digest + '.' + type));
        const plain = await get(root + file, 'gzip;q=0, identity');
        assert.equal(plain.headers.get('content-encoding'), null);
        assert.equal(await plain.text(), text);
        const parts = [...text.matchAll(/^\/\* ([\w-]+\.(?:js|css)) \*\//gm)].map(m => m[1]);
        sources.push(...parts);
        const originals = parts.map(original);
        if (type === 'js') {
            new vm.Script(text, { filename: file });
            if (originals.some(s => /^\s*['"]use strict['"]/.test(s))) assert.equal(parts.length, 1);
        }
        assert.equal(text, parts.map((name, i) => '/* ' + name + ' */\n' + originals[i])
            .join(type === 'css' ? '\n' : '\n;\n'));
    }
    assert.deepEqual(sources, expected);
    const bytes = expected.reduce((n, name) => n + Buffer.byteLength(original(name)), 0);
    assert.ok(sent < bytes / 2);
    t.diagnostic(`CSS/JS: ${expected.length} -> ${files.length} requests, ${bytes} -> ${sent} bytes`);
    assert.equal((await get(root + 'portal.00000000000000000000.js')).status, 404);
    for (const file of ['app.js', 'release-notes.json']) {
        const raw = await get(root + file);
        assert.doesNotMatch(raw.headers.get('cache-control'), /immutable/);
        assert.equal(await raw.text(), original(file));
    }
    for (const route of ['public-settings', 'dashboard']) {
        const api = await get('/api/browser/' + route);
        assert.equal(api.headers.get('cache-control'), 'no-store');
        assert.equal(api.headers.get('content-encoding'), null);
        await api.arrayBuffer();
    }
});
