/**
 * The bench's one door for a driver that is not a hand: the bench registers
 * these while it is on screen (bench.tsx), and the agent link calls them.
 * ask goes the way a gesture's ask goes (the bench's model, or its keyword
 * screens); show puts a screen the driver composed itself through the same
 * Renderer and library, so nothing draws twice.
 */
export interface BenchPort {
  /** Ask in words; resolves when the screen has finished composing. */
  ask(text: string, caption?: string): Promise<void>;
  /** Show an OpenUI Lang program as the screen. */
  show(program: string, caption?: string): void;
  /** Clear the screen and the talk, as Start over does. */
  clear(): void;
  /** The program on screen now, or null. */
  screen(): string | null;
  /** True while a screen is composing. */
  busy(): boolean;
}

let current: BenchPort | null = null;

export const benchPort = {
  register(port: BenchPort): () => void {
    current = port;
    return () => { if (current === port) current = null; };
  },
  get: (): BenchPort | null => current,
};
