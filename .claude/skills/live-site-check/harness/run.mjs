// Usage: node run.mjs <script.mjs> [args...]. Runs a script on the connection `hold.mjs` holds.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { PIPE_FILE } from './lib.mjs';

const [script, ...args] = process.argv.slice(2);
const client = net.connect(fs.readFileSync(PIPE_FILE, 'utf8'));
client.on('error', (error) => {
  console.error(`No connection is held (${error.message}). Start hold.mjs again.`);
  process.exit(1);
});
client.write(`${JSON.stringify({ script: path.resolve(script), args })}\n`);
client.pipe(process.stdout);
