import { API_URL } from "../accounts/config";
import { apiRequest } from "../core/http";
import type { ConversationListPage, ConversationPage } from "../core/types";
import { buildQuery } from "./upload";

export function dmLiveSocketUrl(): string {
  const url = new URL("/dm/live", API_URL);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function getConversations(): Promise<ConversationListPage> {
  return apiRequest<ConversationListPage>("/dm/threads");
}

export function getConversation(
  handle: string,
  before: string | null = null,
  after: string | null = null,
): Promise<ConversationPage> {
  return apiRequest<ConversationPage>(
    `/dm/threads/${encodeURIComponent(handle)}?${buildQuery({ before, after })}`,
  );
}

export function sendDirectMessage(
  handle: string,
  text: string,
): Promise<ConversationPage> {
  return apiRequest<ConversationPage>(
    `/dm/threads/${encodeURIComponent(handle)}`,
    {
      method: "POST",
      body: JSON.stringify({ text }),
    },
  );
}

export async function markConversationRead(handle: string): Promise<number> {
  const response = await apiRequest<{ unread: number }>(
    `/dm/threads/${encodeURIComponent(handle)}/read`,
    { method: "POST" },
  );
  return response.unread;
}

export function recallDirectMessage(
  handle: string,
  messageId: string,
): Promise<ConversationPage> {
  return apiRequest<ConversationPage>(
    `/dm/threads/${encodeURIComponent(handle)}/${encodeURIComponent(messageId)}`,
    { method: "DELETE" },
  );
}
