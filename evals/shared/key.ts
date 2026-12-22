/** NVIDIA's key as the run was given it. One with a break in it (a bad paste) is refused here: fetch would print it whole. */
export function nvidiaKey(missing: string): string {
  const key = process.env.NVIDIA_NIM_API_KEY?.trim();
  if (!key) throw new Error(missing);
  if (/\s/.test(key)) throw new Error('NVIDIA_NIM_API_KEY has a space or a line break in it.');
  return key;
}
