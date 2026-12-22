// Runs migrations, then the API and the web app side by side, for hosts that give you one container.
import { spawn, spawnSync } from 'node:child_process';
const { PORT = '3000', ...env } = process.env;
if (spawnSync('node', ['dist/migrate.js'], { cwd: 'api', env, stdio: 'inherit' }).status) process.exit(1);
const kids = [
  spawn('node', ['dist/main.js'], { cwd: 'api', env: { ...env, PORT: '4000' }, stdio: 'inherit' }),
  spawn('node', ['server.js'], { cwd: 'web', env: { ...env, PORT, HOSTNAME: '0.0.0.0' }, stdio: 'inherit' }),
];
let ending = false;
const stop = (code) => { if (ending) return; ending = true; for (const k of kids) k.kill(); setTimeout(() => process.exit(code), 5000).unref(); process.exitCode = code; };
for (const k of kids) k.on('exit', (c) => stop(c || 1)); // the host restarts the container if either stops
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => stop(0));
