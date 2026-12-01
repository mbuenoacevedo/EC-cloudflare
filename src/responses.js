export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    },
  });
}

export function error(message, status = 500, code = 'error.unexpected') {
  return json({ error: message, code }, status);
}

export function notImplemented(name) {
  return error(`El endpoint ${name} aún no ha sido migrado.`, 501, 'migration.pending');
}
