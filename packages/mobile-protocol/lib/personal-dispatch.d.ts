import type { PersonalBusiness, PersonalPeer } from './personal-target.ts';
import type { PersonalStore } from './personal-store.ts';
import type { PersonalRpc } from './personal-rpc.ts';
/** The only automatic path after a dispatch boundary is a lookup. No retries here or in the adapters. */
export declare function dispatchPersonal(store: PersonalStore, peer: PersonalPeer, service: PersonalBusiness, req: PersonalRpc): Promise<unknown>;
