import https from 'node:https';

const postData = JSON.stringify({
  v: "mobile/v1",
  code: "INVALID_TEST_CODE",
  device: {
    deviceId: "d_test",
    pubKey: "test",
  },
  claimProof: { alg: "Ed25519", sig: "test" }
});

const req = https.request('https://114.132.184.78:18000/mobile/v1/pair/claim', {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'accept': 'application/json',
    'host': '114.132.184.78:18000',
    'content-length': Buffer.byteLength(postData)
  },
  rejectUnauthorized: false
}, res => {
  let data = '';
  res.on('data', d => data += d.toString());
  res.on('end', () => {
    console.log('Status:', res.statusCode);
    console.log('Body:', data);
  });
});
req.write(postData);
req.end();
