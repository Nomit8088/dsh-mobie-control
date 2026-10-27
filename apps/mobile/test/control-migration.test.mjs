import test from 'node:test';
import assert from 'node:assert/strict';
import { DeviceAuthorization } from '../src/device/authorization.ts';
import { createFilePolicyStore, FilePolicyEngine } from '../src/device/file-policy.ts';
import { invalidateLegacyControlAuthority } from '../src/native/control-migration.ts';
function memory() { const rows = new Map(); return {get:async k=>rows.get(k)??null,set:async(k,v)=>{rows.set(k,v)},delete:async k=>{rows.delete(k)}}; }
test('v2 upgrade retains selected directories but invalidates global grants and source-less write tickets, including for rollback',async()=>{
 const store=memory(), auth=new DeviceAuthorization(store), files=createFilePolicyStore(store), policy=new FilePolicyEngine(files);
 await auth.grant('fs.read','fs.read:*');await auth.grant('fs.write','fs.write:*');
 const grant=await policy.addGrant({displayName:'原目录',treeUri:'content://docs/tree/one',mode:'rw',source:'saf',expiresAt:null});
 await policy.approveWrite(grant.grantId,'content://docs/tree/one');
 assert.ok((await files.loadTickets()).length);
 await invalidateLegacyControlAuthority(auth,files);
 await assert.rejects(new DeviceAuthorization(store).assertAllowed('fs.read'),{code:'device/scope-not-granted'});
 await assert.rejects(new DeviceAuthorization(store).assertAllowed('fs.write'),{code:'device/scope-not-granted'});
 assert.deepEqual(await files.loadTickets(),[]);assert.equal((await files.loadGrants())[0].displayName,'原目录');
 await invalidateLegacyControlAuthority(auth,files);assert.equal((await files.loadGrants()).length,1);
});
test('migration storage failures propagate instead of enabling mixed authorization modes',async()=>{
 let tickets=false;
 await assert.rejects(invalidateLegacyControlAuthority({revoke:async()=>{throw Error('keystore failure')}},{saveTickets:async()=>{tickets=true}}),/keystore failure/);
 assert.equal(tickets,false);
 await assert.rejects(invalidateLegacyControlAuthority({revoke:async()=>{}},{saveTickets:async()=>{throw Error('ticket storage failure')}}),/ticket storage failure/);
});
