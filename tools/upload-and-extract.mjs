import { Client } from 'ssh2';
import fs from 'node:fs';
import path from 'node:path';

const conn = new Client();
conn.on('ready', () => {
  console.log('SSH connection ready');
  conn.sftp((err, sftp) => {
    if (err) throw err;
    const localFile = 'packages.tar.gz';
    const remoteFile = '/home/ubuntu/packages.tar.gz';
    console.log(`Uploading ${localFile} to ${remoteFile}...`);
    sftp.fastPut(localFile, remoteFile, (err) => {
      if (err) throw err;
      console.log('Upload complete! Extracting on remote...');
      conn.exec('mkdir -p /home/ubuntu/dsh-mobile && tar -xzf /home/ubuntu/packages.tar.gz -C /home/ubuntu/dsh-mobile && ls -la /home/ubuntu/dsh-mobile/packages', (err, stream) => {
        if (err) throw err;
        stream.on('close', (code) => {
          console.log('Extraction finished with code', code);
          conn.end();
          process.exit(code);
        }).on('data', (d) => process.stdout.write(d)).stderr.on('data', (d) => process.stderr.write(d));
      });
    });
  });
}).on('error', (err) => {
  console.error(err);
  process.exit(1);
}).connect({
  host: '114.132.184.78',
  port: 22,
  username: 'ubuntu',
  password: process.env.DSH_GW_SSH_PASSWORD ?? 'Us)zDnRwA;4x2@(',
  readyTimeout: 30000,
});
