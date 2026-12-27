import { BridgeError, parseScheduleCatalogArgs, parseScheduleDeleteArgs, parseScheduleGetArgs, parseScheduleHistoryArgs, parseScheduleRunArgs, parseScheduleTransitionArgs, parseScheduleUpdateArgs, } from "@dsh-mobile/protocol";
/** RC1 catalogs are host-wide. A task id proves neither a delivery's Session nor the mobile CAS conditions. */
export class ScheduleService {
    readAvailable = false;
    historyAvailable = false;
    updateAvailable = false;
    deleteAvailable = false;
    pauseAvailable = false;
    resumeAvailable = false;
    runAvailable = false;
    async catalog(input = {}) { parseScheduleCatalogArgs(input); throw new BridgeError("schedule/unavailable"); }
    async get(input) { parseScheduleGetArgs(input); throw new BridgeError("schedule/unavailable"); }
    async history(input) { parseScheduleHistoryArgs(input); throw new BridgeError("schedule/unavailable"); }
    async update(input) { parseScheduleUpdateArgs(input); throw new BridgeError("schedule/unavailable"); }
    async delete(input) { parseScheduleDeleteArgs(input); throw new BridgeError("schedule/unavailable"); }
    async pause(input) { parseScheduleTransitionArgs(input); throw new BridgeError("schedule/unavailable"); }
    async resume(input) { parseScheduleTransitionArgs(input); throw new BridgeError("schedule/unavailable"); }
    async run(input) { parseScheduleRunArgs(input); throw new BridgeError("schedule/unavailable"); }
}
