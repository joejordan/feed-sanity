// Holds one debugging connection to the user's Chrome, so the "Allow" prompt is answered once.
// Runs the script modules that `run.mjs` names over a pipe only this computer can reach.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PIPE_FILE, STATE_DIR, STATUS_FILE } from './lib.mjs';

fs.mkdirSync(STATE_DIR, { recursive: true });
const status = (text) => fs.appendFileSync(STATUS_FILE, `${new Date().toISOString()} ${text}\n`);

const portFile = path.join(
  process.env.LOCALAPPDATA,
  'Google/Chrome/User Data/DevToolsActivePort',
);
const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
const socket = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
status(`pid ${process.pid} connecting, waiting for Allow`);

let lastId = 0;
const pending = new Map();
const listeners = new Set();

function send(method, params = {}, sessionId = undefined) {
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    pending.set(id, { method, resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (!message.id) {
    for (const listener of listeners) {
      listener(message);
    }
    return;
  }
  const call = pending.get(message.id);
  pending.delete(message.id);
  if (message.error) {
    call?.reject(new Error(`${call.method}: ${message.error.message}`));
  } else {
    call?.resolve(message.result);
  }
};
socket.onerror = (event) => status(`ERROR ${event.message ?? ''}`);
socket.onclose = (event) => {
  status(`CLOSED ${event.code} ${event.reason}`);
  process.exit(1);
};

async function runScript({ script, args }) {
  try {
    // The query makes Node load an edited script again.
    const module = await import(`${pathToFileURL(script).href}?t=${Date.now()}`);
    return await module.default({ send, listeners, args });
  } catch (error) {
    return { error: String(error.stack ?? error).slice(0, 1500) };
  }
}

socket.onopen = () => {
  status('CONNECTED');
  const pipe = `\\\\.\\pipe\\feed-sanity-live-${crypto.randomUUID()}`;
  const server = net.createServer((client) => {
    let request = '';
    client.on('error', () => undefined);
    client.on('data', async (chunk) => {
      request += chunk;
      if (request.endsWith('\n')) {
        client.end(JSON.stringify((await runScript(JSON.parse(request))) ?? null, null, 1));
      }
    });
  });
  server.listen(pipe, () => fs.writeFileSync(PIPE_FILE, pipe));
  setInterval(() => send('Browser.getVersion').catch(() => undefined), 30_000);
};
