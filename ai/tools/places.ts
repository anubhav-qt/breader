/*
 * Calls out to NVIDIA at once: 12, both models together, from every caller in the worker (the
 * balancer's calls, the harness's chats). The owner's number, 2026-11-30. A call takes its place in
 * the same tick it sees one free, and gives it back as it ends. Codex's calls aren't counted here.
 */

export const NVIDIA_AT_ONCE = 12;

let out = 0;

/** Whether NVIDIA has a place for one more call. */
export function nvidiaFree(): boolean {
  return out < NVIDIA_AT_ONCE;
}

export function takeNvidia() {
  out++;
}

export function giveNvidia() {
  out--;
}

/** NVIDIA's calls out now. */
export function nvidiaOut(): number {
  return out;
}
