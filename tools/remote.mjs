import { Client } from 'ssh2';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export function getClient() {
  const host = process.env.DSH_GW_SSH_HOST;
  const username = process.env.DSH_GW_SSH_USER;
  const password = process.env.DSH_GW_SSH_PASSWORD;
  if (!host || !username || !password || [host, username, password].includes('CHANGE_ME')) {
    throw new Error('Set DSH_GW_SSH_HOST, DSH_GW_SSH_USER and DSH_GW_SSH_PASSWORD explicitly for generic SSH transport.');
  }
  const conn = new Client();
  return new Promise((resolve, reject) => {
    conn.on('ready', () => resolve(conn));
    conn.on('error', reject);
    conn.connect({
      host,
      port: 22,
      username,
      password,
      readyTimeout: 30000,
    });
  });
}

export async function runCommand(cmd) {
  const conn = await getClient();
  return new Promise((resolve, reject) => {
    conn.exec(cmd, (err, stream) => {
      if (err) {
        conn.end();
        return reject(err);
      }
      let stdout = '';
      let stderr = '';
      stream.on('close', (code, signal) => {
        conn.end();
        resolve({ code, signal, stdout, stderr });
      }).on('data', (d) => {
        stdout += d.toString();
        process.stdout.write(d);
      }).stderr.on('data', (d) => {
        stderr += d.toString();
        process.stderr.write(d);
      });
    });
  });
}

export async function runScript(scriptContent) {
  const conn = await getClient();
  return new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => {
      if (err) { conn.end(); return reject(err); }
      const remoteScript = '/tmp/remote-task-' + Date.now() + '.sh';
      const stream = sftp.createWriteStream(remoteScript, { mode: 0o755 });
      stream.on('close', () => {
        conn.exec(`bash ${remoteScript}; rm -f ${remoteScript}`, (err, stream) => {
          if (err) { conn.end(); return reject(err); }
          let stdout = '';
          let stderr = '';
          stream.on('close', (code, signal) => {
            conn.end();
            resolve({ code, signal, stdout, stderr });
          }).on('data', (d) => {
            stdout += d.toString();
            process.stdout.write(d);
          }).stderr.on('data', (d) => {
            stderr += d.toString();
            process.stderr.write(d);
          });
        });
      });
      stream.end(scriptContent);
    });
  });
}

const args = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href ? process.argv.slice(2) : [];
if (args[0] === '--script') {
  const content = fs.readFileSync(args[1], 'utf8');
  runScript(content).then(res => process.exit(res.code || 0)).catch(err => {
    console.error(err);
    process.exit(1);
  });
} else if (args.length > 0) {
  runCommand(args.join(' ')).then(res => process.exit(res.code || 0)).catch(err => {
    console.error(err);
    process.exit(1);
  });
}
