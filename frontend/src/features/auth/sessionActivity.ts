export function activityGate(send: () => Promise<void>, interval = 60_000) {
  let last = -Infinity;

  return (trusted: boolean, now = Date.now()) => {
    if (trusted && now - last >= interval) {
      last = now;
      void send().catch(() => {});
    }
  };
}
