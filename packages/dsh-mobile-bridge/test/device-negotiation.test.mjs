import test from 'node:test';
import assert from 'node:assert/strict';
import { MobileConnection, MobileTransport } from '../src/transport.ts';
import { CAP_DEVICE_CONTROL_V2, authProofContext, b64urlEncode, deriveDeviceId, generateEd25519Identity, signText } from '@dsh-mobile/protocol';

async function fixture(v2) {
 const host=await generateEd25519Identity(),phone=await generateEd25519Identity(),deviceId=await deriveDeviceId(phone.publicKey),now=Date.now();
 const data={devices:{[deviceId]:{deviceId,publicKey:b64urlEncode(phone.publicKey),createdAt:now}},bindings:{b:{bindingId:'b',deviceId,hostId:'host',role:'operator',authEpoch:1,certificateExpiresAt:now+60000,authMode:'host-local',createdAt:now}}};
 const frames=[],listeners=new Map();let challengeResolve,readyResolve;
 const challenged=new Promise(resolve=>challengeResolve=resolve),ready=new Promise(resolve=>readyResolve=resolve);
 const socket={readyState:1,on:(name,handler)=>{listeners.set(name,handler);return socket;},send:(text,callback)=>{const f=JSON.parse(text);frames.push(f);if(f.t==='challenge')challengeResolve(f);callback?.();},close:()=>{}};
 const transport=new MobileTransport({store:{current:data},hostIdentity:host,hostId:'host',hostName:'test',platform:'win32',dshVersion:'test',bridgeVersion:'test',tls:{},caps:v2?['device',CAP_DEVICE_CONTROL_V2]:['device'],hostBootId:'boot',bindHost:'127.0.0.1',port:0,adminHost:'127.0.0.1',adminPort:0,pairingHandler:async()=>{}},{onReady:readyResolve,onRequest:()=>{},onClose:()=>{}},()=>{});
 const connection=new MobileConnection(transport,socket,'127.0.0.1',()=>now),challenge=await challenged;
 const hello=async caps=>{listeners.get('message')(Buffer.from(JSON.stringify({t:'hello',v:'mobile/v2',hostId:'host',deviceId,bindingId:'b',authEpoch:1,nonce:challenge.nonce,...(caps?{caps}:{}),proof:{alg:'Ed25519',sig:await signText(phone.privateKey,authProofContext(challenge.nonce,'host',deviceId,'b',1))}})),false);await ready;};
 return{connection,challenge,frames,hello};
}
test('v2 challenge advertising requires mutual hello consent and legacy hello remains legacy',async()=>{
 const h=await fixture(true);try{assert.ok(h.challenge.caps.includes(CAP_DEVICE_CONTROL_V2));await h.hello(['device']);assert.equal(h.connection.negotiatedCapabilities.includes(CAP_DEVICE_CONTROL_V2),false);assert.equal(h.frames.find(f=>f.t==='hello_ok').caps.includes(CAP_DEVICE_CONTROL_V2),false);}finally{h.connection.close(1000,'test');}
 const both=await fixture(true);try{await both.hello(['device',CAP_DEVICE_CONTROL_V2]);assert.ok(both.connection.negotiatedCapabilities.includes(CAP_DEVICE_CONTROL_V2));assert.ok(both.frames.find(f=>f.t==='hello_ok').caps.includes(CAP_DEVICE_CONTROL_V2));}finally{both.connection.close(1000,'test');}
 const old=await fixture(false);try{assert.equal(old.challenge.caps,undefined);await old.hello();assert.equal(old.connection.negotiatedCapabilities.includes(CAP_DEVICE_CONTROL_V2),false);}finally{old.connection.close(1000,'test');}
});
