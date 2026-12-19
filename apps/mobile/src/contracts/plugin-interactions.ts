/** Platform effect invoked only by a current, foreground plugin tap. */
export interface PluginClipboard {
  /** 仅表示复制接线是否齐全，旧实现可省略。实际写入仍由原生端核准。 */
  readonly available?: boolean;
  copy(text: string, tapExpiresAt: number): Promise<void>;
  /** Synchronously retire queued native effects when their panel owner changes. */
  retire(): void;
}
