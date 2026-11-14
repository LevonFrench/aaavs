/** A drop-role preset starts with its complete display treatment, independently of live section discovery. */
export function typeWallRole(sectionRole: string, enterFull: unknown): string {
  return enterFull === true ? 'drop' : sectionRole;
}
