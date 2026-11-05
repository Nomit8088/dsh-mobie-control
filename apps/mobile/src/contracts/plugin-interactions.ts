/** Platform effect invoked only by a current, foreground plugin tap. */
export interface PluginClipboard {
  copy(text: string, tapExpiresAt: number): Promise<void>;
  /** Synchronously retire queued native effects when their panel owner changes. */
  retire(): void;
}
