export function triggerEventId(scheduleId: string, fireAt: Date): string {
  return `${scheduleId}:${fireAt.getTime()}`;
}
