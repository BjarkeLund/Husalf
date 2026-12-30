// Serves app/ on http://localhost:8080/Husalf/, the same path as GitHub Pages.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = join(import.meta.dirname, '..', 'app');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (!pathname.startsWith('/Husalf/')) return response.writeHead(302, { Location: '/Husalf/' }).end();
  const file = normalize(pathname.slice('/Husalf/'.length) || 'index.html');
  try {
    if (file.startsWith('..')) throw new Error();
    const data = await readFile(join(root, file));
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'text/plain', 'Cache-Control': 'no-cache' }).end(data);
  } catch {
    response.writeHead(404).end('Not found');
  }
}).listen(8080, 'localhost', () => console.log('http://localhost:8080/Husalf/'));
