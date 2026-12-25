// Serve only the files produced for static hosting.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const port = Number(process.argv[2] || 8777);
const directory = path.resolve(__dirname, '../dist/online');
const files = {
  '/index.html': 'text/html; charset=utf-8',
  '/three.min.js': 'text/javascript; charset=utf-8',
  '/CREDITS.txt': 'text/plain; charset=utf-8',
  '/THIRD-PARTY-NOTICES.txt': 'text/plain; charset=utf-8',
  '/fukusa/video-1.mp4': 'video/mp4',
  '/fukusa/video-2.mp4': 'video/mp4',
  '/fukusa/video-3.mp4': 'video/mp4',
};

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Provide a port number from 1 to 65535.');
  process.exit(1);
}
if (!Object.keys(files).every(route => fs.existsSync(path.join(directory, route.slice(1))))) {
  console.error('Build the public site first with npm run build.');
  process.exit(1);
}

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}

http.createServer((request, response) => {
  const requested = request.url.split('?')[0];
  const route = requested === '/' ? '/index.html' : requested;
  if (!Object.hasOwn(files, route)) {
    response.writeHead(404).end('Not found');
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const file = path.join(directory, route.slice(1));
  fs.stat(file, (error, stat) => {
    if (error) {
      response.writeHead(500).end('Could not read the preview file.');
      return;
    }
    const rangeHeader = request.headers.range;
    const range = rangeHeader ? byteRange(rangeHeader, stat.size) : { start: 0, end: stat.size - 1 };
    if (!range) {
      response.writeHead(416, { 'Content-Range': 'bytes */' + stat.size }).end();
      return;
    }
    const headers = {
      'Content-Type': files[route],
      'Content-Length': range.end - range.start + 1,
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
    };
    if (rangeHeader) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`;
    response.writeHead(rangeHeader ? 206 : 200, headers);
    if (request.method === 'HEAD' || !stat.size) return response.end();
    fs.createReadStream(file, range).on('error', () => response.destroy()).pipe(response);
  });
}).listen(port, '127.0.0.1', () => console.log(`Sado Tea Room public preview: http://127.0.0.1:${port}/`));
