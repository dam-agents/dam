export type TriggerDelivery = "dispatched" | "not-dispatched";

export type TriggerDeliveryReader = (
  agentId: string,
  scheduleId: string,
) => Promise<TriggerDelivery>;
