/*
 * Which connected services this user allows, and which changes need their
 * approval first.
 */

// Name, permission behaviour and the user-facing label of each connector.
export const CONNECTORS = {
  mail: { name: "Gmail", lockAsk: true },
  calendar: { name: "Google Calendar" },
  contacts: { name: "Contacts" }
};
export const isOn = (ctx, k) => k === "mail" || k === "calendar" ? !!ctx.googleConnected : !!ctx.data.connectors?.[k]?.on;
export const needsAsk = (ctx, k) => !!CONNECTORS[k].lockAsk || (ctx.data.connectors?.[k]?.writes || "ask") === "ask";
