import { Client } from 'ssh2';
import fs from 'node:fs';

const conn = new Client();
conn.on('ready', () => {
  const token = 'V3OebsTyNL2BjspsEli0IuiMTsGj_mR9maWxH_Ijrxw';
  const url = `http://127.0.0.1:3781/admin/pair/new?format=html&ip=114.132.184.78&token=${token}`;
  conn.exec(`curl -s "${url}"`, (err, stream) => {
    if (err) throw err;
    let html = '';
    stream.on('data', d => html += d.toString());
    stream.on('close', () => {
      fs.writeFileSync('pair.html', html, 'utf8');
      console.log('Saved pair.html successfully, length:', html.length);
      conn.exec(`curl -s "http://127.0.0.1:3781/admin/pair/new?format=json&ip=114.132.184.78&token=${token}"`, (err, stream2) => {
        let json = '';
        stream2.on('data', d => json += d.toString());
        stream2.on('close', () => {
          fs.writeFileSync('pair.json', json, 'utf8');
          console.log('Saved pair.json successfully');
          conn.end();
        });
      });
    });
  });
}).connect({
  host: '114.132.184.78',
  port: 22,
  username: 'ubuntu',
  password: process.env.DSH_GW_SSH_PASSWORD ?? 'Us)zDnRwA;4x2@(',
  readyTimeout: 30000,
});
