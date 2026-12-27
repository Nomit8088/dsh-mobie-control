import {
  BridgeError, parseScheduleCatalogArgs, parseScheduleDeleteArgs, parseScheduleGetArgs, parseScheduleHistoryArgs,
  parseScheduleRunArgs, parseScheduleTransitionArgs, parseScheduleUpdateArgs,
} from "@dsh-mobile/protocol";

/** RC1 catalogs are host-wide. A task id proves neither a delivery's Session nor the mobile CAS conditions. */
export class ScheduleService {
  readonly readAvailable = false;
  readonly historyAvailable = false;
  readonly updateAvailable = false;
  readonly deleteAvailable = false;
  readonly pauseAvailable = false;
  readonly resumeAvailable = false;
  readonly runAvailable = false;

  async catalog(input: unknown = {}): Promise<never> { parseScheduleCatalogArgs(input); throw new BridgeError("schedule/unavailable"); }
  async get(input: unknown): Promise<never> { parseScheduleGetArgs(input); throw new BridgeError("schedule/unavailable"); }
  async history(input: unknown): Promise<never> { parseScheduleHistoryArgs(input); throw new BridgeError("schedule/unavailable"); }
  async update(input: unknown): Promise<never> { parseScheduleUpdateArgs(input); throw new BridgeError("schedule/unavailable"); }
  async delete(input: unknown): Promise<never> { parseScheduleDeleteArgs(input); throw new BridgeError("schedule/unavailable"); }
  async pause(input: unknown): Promise<never> { parseScheduleTransitionArgs(input); throw new BridgeError("schedule/unavailable"); }
  async resume(input: unknown): Promise<never> { parseScheduleTransitionArgs(input); throw new BridgeError("schedule/unavailable"); }
  async run(input: unknown): Promise<never> { parseScheduleRunArgs(input); throw new BridgeError("schedule/unavailable"); }
}
