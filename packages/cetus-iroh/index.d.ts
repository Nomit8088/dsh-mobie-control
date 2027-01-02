export interface IrohNodeConfig {
  stateDir?: string;
  secretKeyHex?: string;
  relayUrl?: string;
  relayQuicPort?: number;
  alpns?: string[];
  keepaliveSecs?: number;
  idleTimeoutSecs?: number;
  maxFrameBytes?: number;
}

export interface IrohPathSnapshot {
  path: "direct" | "relay" | "unknown";
  rttMs?: number;
  remoteAddr?: string;
}

export interface IrohConnectionInfo {
  connId: number;
  remoteEndpointId: string;
  alpn: string;
  tlsBinding: string;
  path: IrohPathSnapshot;
}

export type IrohEvent =
  | { type: "incoming"; connId: number; remoteEndpointId: string; alpn: string; tlsBinding: string; path: IrohPathSnapshot }
  | { type: "text"; connId: number; text: string }
  | { type: "binary"; connId: number; dataB64: string }
  | { type: "pathChanged"; connId: number; path: IrohPathSnapshot }
  | { type: "closed"; connId: number; code: number; reason: string };

export function isIrohNativeAvailable(): boolean;

export class IrohNode {
  static start(config: IrohNodeConfig, onEvent: (event: IrohEvent) => void): Promise<IrohNode>;
  readonly endpointId: string;
  localAddrs(): string[];
  waitOnline(timeoutMs?: number): Promise<void>;
  connect(
    remoteEndpointId: string,
    alpn: string,
    options?: { relayUrl?: string; directAddrs?: string[] }
  ): Promise<IrohConnectionInfo>;
  sendText(connId: number, text: string): void;
  sendBinary(connId: number, data: Uint8Array): void;
  closeConnection(connId: number, code?: number, reason?: string): void;
  probePath(connId: number): IrohPathSnapshot;
  networkChanged(): Promise<void>;
  shutdown(): Promise<void>;
}
