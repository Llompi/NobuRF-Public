/**
 * The bench's one door for a driver that is not a hand: the bench registers
 * these while it is on screen (bench.tsx), and the agent link calls them.
 * ask goes the way a gesture's ask goes (the bench's model, or its keyword
 * screens); show puts a screen the driver composed itself through the same
 * Renderer and library, so nothing draws twice. It also says whether the
 * visitor's own AI is linked to the tab now, for the panels that hand it work.
 */
import type { Opened } from '../device/open_file';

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
  /** Show the note on a file read (a solid read again in another unit), as dropping a file does. */
  showFileNote(opened: Opened): void;
}

let current: BenchPort | null = null;

export const benchPort = {
  register(port: BenchPort): () => void {
    current = port;
    return () => { if (current === port) current = null; };
  },
  get: (): BenchPort | null => current,
};

/** Whether the visitor's own AI is linked to this tab, and its name. drive.ts sets it; a page without ?agent never links. */
export interface AgentLink { connected: boolean; driver: string }

let link: AgentLink = { connected: false, driver: 'Your AI' };
const linkListeners = new Set<() => void>();

export const agentLink = {
  get: (): AgentLink => link,
  set(next: AgentLink) {
    if (next.connected === link.connected && next.driver === link.driver) return;
    link = next;
    for (const listener of linkListeners) listener();
  },
  subscribe(listener: () => void): () => void {
    linkListeners.add(listener);
    return () => { linkListeners.delete(listener); };
  },
};
