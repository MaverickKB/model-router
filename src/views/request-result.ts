import type { Job } from "../types";
import { failureReason } from "./request-history";

export function credentialLabel(job: Job) {
  switch (job.caller?.identity_basis) {
    case "api_key":
      return "Caller key recognized";
    case "account_key":
      return "Account key recognized";
    case "registered_device":
      return "Matched a registered device";
    case "source_network":
      return "Matched a network policy";
    case "shared_access":
      return "No caller key supplied";
    case "unassigned":
      return "Credentials did not grant access by key";
    case "operator_test":
      return "Console policy test";
    default:
      return "Credentials unknown";
  }
}

export function resultReason(job: Job) {
  if (job.status === "limited") return "Account limit reached";
  if (job.status === "cancelled") return "Request cancelled";
  const reason = failureReason(job);
  if (reason === "Route is outside the client's allowlist") {
    return "This connection lacks permission for the requested route.";
  }
  if (reason) return reason;
  if (job.status === "unavailable") return "No available destination";
  if (job.status === "failed") {
    const last = job.attempts?.at(-1);
    return (
      last?.error || job.code || "Check request details for the last attempt."
    );
  }
  return "";
}

export function repairAdvice(job: Job) {
  const caller = job.caller;
  if (job.status === "limited") {
    return "Review the account’s limits in Settings before trying again.";
  }
  if (job.status === "unavailable") {
    return "Check the route in Routes and the engine’s availability in Overview.";
  }
  if (caller?.identity_basis === "operator_test") {
    return "The console used the selected permissions directly. Send a request from the app to verify its own connection.";
  }
  if (job.status !== "denied") return "";
  if (caller?.account_id) {
    return "Check the account’s status and allowed routes in Settings under Accounts.";
  }
  if (caller?.identity_basis === "api_key") {
    return "Check the requested route against this policy’s allowed routes, models and engines.";
  }
  return "Check the route name and put the intended policy’s caller key in the app’s API key field. Retry from the app before changing shared access.";
}
