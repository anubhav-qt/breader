import net from 'node:net';

/** A way to a server that can go silent, refuse, or come back, as a network does. */
export interface Link {
  port: number;
  /** Nothing passes from now on, either way, and nobody is told. New connections are taken and hear nothing. */
  silence(): void;
  /** New connections are refused and open ones cut. */
  cut(): Promise<void>;
  /** As it was, for new connections; silenced ones stay silent, as a peer that vanished does. */
  back(): Promise<void>;
  close(): Promise<void>;
}

export async function linkTo(host: string, port: number): Promise<Link> {
  let silent = false;
  const open = new Set<{ near: net.Socket; far: net.Socket; dead: boolean }>();
  const server = net.createServer((near) => {
    const pair = { near, far: net.connect(port, host), dead: silent };
    open.add(pair);
    pair.near.on('data', (d) => { if (!pair.dead) pair.far.write(d); });
    pair.far.on('data', (d) => { if (!pair.dead) pair.near.write(d); });
    const end = () => {
      open.delete(pair);
      pair.near.destroy();
      pair.far.destroy();
    };
    for (const s of [pair.near, pair.far]) s.on('close', end).on('error', end);
  });
  const listen = (at: number) => new Promise<void>((ok) => server.listen(at, '127.0.0.1', ok));
  await listen(0);
  const own = (server.address() as net.AddressInfo).port;
  const shut = () => new Promise<void>((ok) => {
    server.close(() => ok());
    for (const p of open) p.near.destroy();
  });
  return {
    port: own,
    silence() {
      silent = true;
      for (const p of open) p.dead = true;
    },
    cut: shut,
    async back() {
      silent = false;
      if (!server.listening) await listen(own);
    },
    close: async () => { if (server.listening) await shut(); },
  };
}
