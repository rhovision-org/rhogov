// A four-core Rholo fixture has one explore slot. Pace loopback test reads so
// parallel UI reads can exercise that node without racing its admission limit.
export function localnetExploreQueue(node: string) {
  const { hostname, origin } = new URL(node);
  if (hostname !== "127.0.0.1" && hostname !== "localhost" && hostname !== "[::1]") return;

  let tail = Promise.resolve();
  return {
    matches: (url: URL) => url.origin === origin && /^\/api\/(v1\/)?explore-deploy(-by-block-hash)?$/.test(url.pathname),
    run<T>(request: () => Promise<T>): Promise<T> {
      const current = tail.then(request);
      tail = current.then(() => {}, () => {});
      return current;
    },
  };
}
