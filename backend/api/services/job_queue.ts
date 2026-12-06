export type QueuedJob<T extends Record<string, unknown> = Record<string, unknown>> = T & {
  enqueued_at: string;
};

const jobs: Array<QueuedJob> = [];

export function enqueue<T extends Record<string, unknown>>(job: T): QueuedJob<T> {
  const entry: QueuedJob<T> = {
    ...job,
    enqueued_at: new Date().toISOString(),
  };
  jobs.push(entry);
  return entry;
}

export function list(): Array<QueuedJob> {
  return jobs.slice();
}

export function clear(): void {
  jobs.length = 0;
}
