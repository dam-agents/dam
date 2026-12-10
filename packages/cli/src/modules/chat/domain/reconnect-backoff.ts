export const RECONNECT_BACKOFF_MS: readonly number[] = [
  1_000, 2_000, 5_000, 10_000, 30_000,
];

export const RECONNECT_GIVE_UP_MS = 120_000;
