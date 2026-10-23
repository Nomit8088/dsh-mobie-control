import { Client } from 'ssh2';
import fs from 'node:fs';

const conn = new Client();
conn.on('ready', () => {
  const pairJson = JSON.parse(fs.readFileSync('pair.json', 'utf8'));
  const uri = pairJson.pairingUri;
  console.log('Generating QR code for:', uri);
  const genCmd = `python3 -c "import qrcode; img = qrcode.make('''${uri}'''); img.save('/home/ubuntu/pair-qr.png')" && base64 /home/ubuntu/pair-qr.png`;
  conn.exec(genCmd, (err, stream) => {
    if (err) throw err;
    let b64 = '';
    stream.on('data', d => b64 += d.toString());
    stream.on('close', () => {
      fs.writeFileSync('pair-qr.png', Buffer.from(b64.replace(/\s+/g, ''), 'base64'));
      console.log('Saved pair-qr.png successfully, size:', fs.statSync('pair-qr.png').size);
      conn.end();
    });
  });
}).connect({
  host: '114.132.184.78',
  port: 22,
  username: 'ubuntu',
  password: process.env.DSH_GW_SSH_PASSWORD ?? 'Us)zDnRwA;4x2@(',
  readyTimeout: 30000,
});
