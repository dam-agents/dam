export type TriggerDelivery = "dispatched" | "not-dispatched";

export type TriggerDeliveryReader = (
  eventId: string,
) => Promise<TriggerDelivery>;
