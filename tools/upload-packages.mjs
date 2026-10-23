import { Client } from 'ssh2';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

async function main() {
  const conn = new Client();
  await new Promise((resolve, reject) => {
    conn.on('ready', resolve);
    conn.on('error', reject);
    conn.connect({
      host: '114.132.184.78',
      port: 22,
      username: 'ubuntu',
      password: process.env.DSH_GW_SSH_PASSWORD ?? 'Us)zDnRwA;4x2@(',
      readyTimeout: 30000,
    });
  });

  console.log('Connected to SSH.');

  // Create tarball locally of packages/mobile-protocol and packages/dsh-mobile-bridge
  // Using node or powershell tar
}
main().catch(console.error);
