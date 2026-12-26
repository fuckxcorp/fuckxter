import { apiRequest } from "../core/http";
import type { NotificationPage, UnreadCounts } from "../core/types";
import { buildQuery } from "./upload";

export function getUnreadCounts(): Promise<UnreadCounts> {
  return apiRequest<UnreadCounts>("/me/unread");
}

export function getNotifications(
  cursor: string | null,
  limit = 30,
): Promise<NotificationPage> {
  return apiRequest<NotificationPage>(
    `/notifications?${buildQuery({ cursor, limit: String(limit) })}`,
  );
}

export async function markNotificationsRead(
  id?: string,
  keepalive = false,
): Promise<number> {
  const response = await apiRequest<{ unread: number }>("/notifications/read", {
    method: "POST",
    body: JSON.stringify(id ? { id } : {}),
    keepalive,
  });
  return response.unread;
}
