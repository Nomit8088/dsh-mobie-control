import { Client } from 'ssh2';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const conn = new Client();
conn.on('ready', () => {
  console.log('SSH connection ready!');
  const cmd = process.argv[2] || 'uname -a && whoami && which dsh || echo "no dsh in PATH"';
  conn.exec(cmd, (err, stream) => {
    if (err) throw err;
    stream.on('close', (code, signal) => {
      conn.end();
      process.exit(code);
    }).on('data', (data) => {
      process.stdout.write(data);
    }).stderr.on('data', (data) => {
      process.stderr.write(data);
    });
  });
}).on('error', (err) => {
  console.error('Connection error:', err);
  process.exit(1);
}).connect({
  host: '114.132.184.78',
  port: 22,
  username: 'ubuntu',
  password: process.env.DSH_GW_SSH_PASSWORD ?? 'Us)zDnRwA;4x2@(',
  readyTimeout: 20000,
});
