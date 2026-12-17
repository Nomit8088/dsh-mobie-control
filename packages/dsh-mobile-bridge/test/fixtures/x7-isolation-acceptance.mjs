import { tmpdir } from 'node:os';
import { probeDarwinSeatbelt } from './x7-seatbelt.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--root')) throw new Error('expected --root <existing temporary directory>');
const probe = process.platform === 'darwin' ? probeDarwinSeatbelt({ root: args[1] ?? tmpdir() }) : null;
const state = !probe ? 'unmeasured' : probe.state === 'environment-restricted' ? probe.state : 'incomplete';
console.log(JSON.stringify({ platform: process.platform, state, probe, enforceableActions: [] }, null, 2));
process.exitCode = state === 'environment-restricted' ? 2 : 3;
