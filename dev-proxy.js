import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'web');
const UPSTREAM = process.env.UPSTREAM || 'http://127.0.0.1:8787';
const PORT = Number(process.env.PORT || 8789);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}

async function proxy(req, res, url) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);

  try {
    const upstream = await fetch(`${UPSTREAM}${url.pathname}${url.search}`, {
      method: req.method,
      headers: body.length ? { 'content-type': req.headers['content-type'] || 'application/octet-stream' } : {},
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
      redirect: 'manual',
    });
    const payload = Buffer.from(await upstream.arrayBuffer());
    const headers = {};
    for (const [key, value] of upstream.headers) {
      if (['content-encoding', 'transfer-encoding', 'connection'].includes(key)) continue;
      headers[key] = value;
    }
    send(res, upstream.status, payload, headers);
  } catch (error) {
    send(res, 502, JSON.stringify({ error: error.message }), {
      'Content-Type': 'application/json; charset=utf-8',
    });
  }
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    await proxy(req, res, url);
    return;
  }

  let relative;
  try {
    relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  } catch {
    send(res, 400, 'Ruta no valida');
    return;
  }

  const file = path.resolve(ROOT, `.${relative}`);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    send(res, 403, 'Acceso denegado');
    return;
  }

  fs.readFile(file, (error, content) => {
    if (error) {
      send(res, 404, 'No encontrado');
      return;
    }
    send(res, 200, content, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Frontend local en http://127.0.0.1:${PORT}`);
  console.log(`API proxyada a ${UPSTREAM}`);
});
