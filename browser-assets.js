'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');

// Build from the shipped HTML once per server startup, including inside app.asar.
// Only explicitly marked local files can enter the cache. No request path is read from disk.
function attachBrowserAssets(server, directory) {
  const template = fs.readFileSync(path.join(directory, 'index.html'), 'utf8');
  const assets = new Map();
  function prepare(text, type) {
    const plain = Buffer.from(text);
    return { type, plain, gzip: gzipSync(plain) };
  }

  const html = template.replace(/<!-- bundle:([a-z-]+)\.(css|js) -->([\s\S]*?)<!-- endbundle -->/g,
    (_, name, type, markup) => {
      const css = type === 'css';
      const tag = css
        ? /^<link rel="stylesheet" href="\.\/([a-z0-9-]+\.css)\?v=[\w-]+">$/
        : /^<script src="\.\/([a-z0-9-]+\.js)\?v=[\w-]+" defer><\/script>$/;
      const sources = markup.trim().split(/\r?\n/).map(line => {
        const match = tag.exec(line.trim());
        if (!match) throw new Error(`Unexpected tag in browser asset group ${name}`);
        const source = fs.readFileSync(path.join(directory, match[1]), 'utf8');
        return `/* ${match[1]} */\n${source}`;
      });
      // Keep classic scripts in document order. Strict-mode files get their own group.
      const text = sources.join(css ? '\n' : '\n;\n');
      const digest = createHash('sha256').update(text).digest('hex').slice(0, 20);
      const file = `${name}.${digest}.${type}`;
      assets.set(file, prepare(text, type));
      return css ? `<link rel="stylesheet" href="./${file}">`
        : `<script src="./${file}" defer></script>`;
    });
  const page = prepare(html, 'html');

  function send(req, res, asset) {
    res.vary('Accept-Encoding');
    const encoding = req.acceptsEncodings('gzip', 'identity');
    if (!encoding) return res.sendStatus(406);
    if (encoding === 'gzip') res.set('Content-Encoding', 'gzip');
    res.set('Cache-Control', asset === page ? 'no-cache' : 'public, max-age=31536000, immutable');
    return res.type(asset.type).send(encoding === 'gzip' ? asset.gzip : asset.plain);
  }
  // Leave /browser (without its trailing slash) to the existing directory redirect.
  server.get(/^\/browser\/(?:index\.html)?$/, (req, res) => send(req, res, page));
  server.get('/browser/:file', (req, res, next) => {
    const asset = assets.get(req.params.file);
    return asset ? send(req, res, asset) : next();
  });
}

module.exports = { attachBrowserAssets };
