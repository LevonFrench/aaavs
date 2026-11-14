/** Environmental failures must be retried without poisoning the preset catalog. */
export function environmentalFailure(message: string, code?: string): boolean {
  return code === 'context-lost' || code === 'gpu-timeout' || code === 'environment'
    || /context.*lost|context.*restor|device.*lost|gpu.*timed out|gpu.*wait failed|timed out|timeout|worker.*failed|network|fetch failed/i.test(message);
}
