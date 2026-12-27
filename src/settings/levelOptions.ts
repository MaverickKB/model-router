import type { AccountLevel } from "../types";

// The order of levels changes as they are edited. Never infer VIP or paid
// access from the first row in an operator's list.
export function defaultLevel(levels: AccountLevel[]) {
  if (levels.length !== 1) return "";
  const level = levels[0];
  if (level.access_type === "vip" || level.access_type === "paid") return "";
  if (level.closed_to_new || (!level.token_budget && !level.max_concurrency))
    return "";
  return level.id;
}

export function levelLabel(level: AccountLevel) {
  if (level.closed_to_new) return level.name + " · Current members only";
  if (level.access_type === "vip") return level.name + " · VIP, unlimited";
  if (level.access_type === "paid") return level.name + " · Plan required";
  if (!level.token_budget && !level.max_concurrency)
    return level.name + " · Unlimited";
  return level.name;
}
