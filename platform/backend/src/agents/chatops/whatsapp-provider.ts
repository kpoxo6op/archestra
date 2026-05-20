import { createHmac, timingSafeEqual } from "node:crypto";
import type { A2AAttachment } from "@/agents/a2a-executor";
import logger from "@/logging";
import type {
  AddApprovalRequestFormOptions,
  ChatOpsApprovalDecision,
  ChatOpsEventHandler,
  ChatOpsProvider,
  ChatOpsProviderType,
  ChatReplyOptions,
  ChatThreadMessage,
  ChatThreadMessageFile,
  DiscoveredChannel,
  IncomingChatMessage,
  ThreadHistoryParams,
  UpdateApprovalRequestOptions,
  WhatsAppDbConfig,
  WhatsAppPhoneNumberMapping,
} from "@/types";
import { errorMessage } from "./utils";

const DEFAULT_GRAPH_API_VERSION = "v23.0";
const WHATSAPP_TEXT_LIMIT = 4096;
const WHATSAPP_LIST_TITLE_LIMIT = 24;
const WHATSAPP_LIST_DESCRIPTION_LIMIT = 72;
const WHATSAPP_INTERACTIVE_BODY_LIMIT = 1024;
const WHATSAPP_INTERACTIVE_ID_LIMIT = 256;
const APPROVAL_TOOL_NAME_ID_LIMIT = 40;
const APPROVAL_BUTTON_PREFIX = "archestra_approval:";
const AGENT_SELECT_PREFIX = "archestra_select_agent:";

/**
 * WhatsApp provider using Meta's official WhatsApp Cloud API.
 *
 * The Cloud API identifies users by WhatsApp phone number / wa_id, not by
 * email. Admins map phone numbers to Archestra user emails in provider config.
 */
class WhatsAppProvider implements ChatOpsProvider {
  readonly providerId: ChatOpsProviderType = "whatsapp";
  readonly displayName = "WhatsApp";

  private readonly config: WhatsAppDbConfig;
  private eventHandler: ChatOpsEventHandler | null = null;
  private displayPhoneNumber: string | null = null;
  private verifiedName: string | null = null;

  constructor(config: WhatsAppDbConfig) {
    this.config = {
      ...config,
      graphApiVersion: config.graphApiVersion || DEFAULT_GRAPH_API_VERSION,
      phoneNumberMappings: config.phoneNumberMappings ?? [],
    };
  }

  setEventHandler(handler: ChatOpsEventHandler): void {
    this.eventHandler = handler;
  }

  isConfigured(): boolean {
    return (
      this.config.enabled &&
      Boolean(this.config.accessToken) &&
      Boolean(this.config.appSecret) &&
      Boolean(this.config.verifyToken) &&
      Boolean(this.config.phoneNumberId)
    );
  }

  async initialize(): Promise<void> {
    if (!this.isConfigured()) {
      logger.info("[WhatsAppProvider] Not configured, skipping initialization");
      return;
    }

    const url = `${this.graphBaseUrl}/${encodeURIComponent(
      this.config.phoneNumberId,
    )}?fields=id,display_phone_number,verified_name`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.config.accessToken}`,
      },
    });

    if (!response.ok) {
      throw new Error(
        `WhatsApp Cloud API phone number validation failed: ${await response.text()}`,
      );
    }

    const body = (await response.json()) as {
      display_phone_number?: string;
      verified_name?: string;
    };
    this.displayPhoneNumber = body.display_phone_number ?? null;
    this.verifiedName = body.verified_name ?? null;
    logger.info(
      { phoneNumberId: this.config.phoneNumberId },
      "[WhatsAppProvider] Authenticated successfully",
    );
  }

  async cleanup(): Promise<void> {
    this.eventHandler = null;
    this.displayPhoneNumber = null;
    this.verifiedName = null;
    logger.info("[WhatsAppProvider] Cleaned up");
  }

  async validateWebhookRequest(
    rawBody: unknown,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<boolean> {
    if (typeof rawBody !== "string") {
      logger.warn("[WhatsAppProvider] Missing raw request body");
      return false;
    }

    const signature = getHeader(headers, "x-hub-signature-256");
    if (!signature?.startsWith("sha256=")) {
      logger.warn("[WhatsAppProvider] Missing signature header");
      return false;
    }

    const expectedSignature = `sha256=${createHmac(
      "sha256",
      this.config.appSecret,
    )
      .update(rawBody)
      .digest("hex")}`;

    try {
      const provided = Buffer.from(signature, "utf8");
      const expected = Buffer.from(expectedSignature, "utf8");
      if (provided.length !== expected.length) return false;
      return timingSafeEqual(provided, expected);
    } catch {
      return false;
    }
  }

  handleValidationChallenge(payload: unknown): unknown | null {
    const body = payload as {
      mode?: string;
      verifyToken?: string;
      challenge?: string;
      "hub.mode"?: string;
      "hub.verify_token"?: string;
      "hub.challenge"?: string;
    };

    const mode = body.mode ?? body["hub.mode"];
    const verifyToken = body.verifyToken ?? body["hub.verify_token"];
    const challenge = body.challenge ?? body["hub.challenge"];

    if (
      mode === "subscribe" &&
      verifyToken === this.config.verifyToken &&
      challenge
    ) {
      return challenge;
    }

    return null;
  }

  async parseWebhookNotification(
    payload: unknown,
    _headers: Record<string, string | string[] | undefined>,
  ): Promise<IncomingChatMessage | null> {
    const notification = findFirstWhatsAppMessage(payload);
    if (!notification || notification.message.type !== "text") {
      return null;
    }

    const text = notification.message.text?.body?.trim() ?? "";
    if (!text) return null;

    return this.toIncomingMessage(notification, text, text);
  }

  async sendReply(options: ChatReplyOptions): Promise<string> {
    const text = options.footer
      ? `${options.text}\n\n${options.footer}`
      : options.text;
    const chunks = splitWhatsAppText(text);
    let lastMessageId = "";

    for (const chunk of chunks) {
      lastMessageId = await this.sendCloudApiMessage({
        messaging_product: "whatsapp",
        to: options.originalMessage.channelId,
        type: "text",
        text: {
          body: chunk,
          preview_url: true,
        },
      });
    }

    return lastMessageId;
  }

  async addApprovalRequestForm(
    options: AddApprovalRequestFormOptions,
  ): Promise<void> {
    const buildButton = (approved: boolean) => ({
      type: "reply",
      reply: {
        id: buildApprovalButtonId({
          approved,
          approvalId: options.approvalId,
          taskId: options.taskId,
          toolName: options.toolName,
        }),
        title: approved ? "Approve" : "Decline",
      },
    });

    await this.sendCloudApiMessage({
      messaging_product: "whatsapp",
      to: options.channelId,
      type: "interactive",
      interactive: {
        type: "button",
        body: {
          text: truncateWhatsAppText(
            `Approval requested for ${options.toolName}`,
            WHATSAPP_INTERACTIVE_BODY_LIMIT,
          ),
        },
        action: {
          buttons: [buildButton(true), buildButton(false)],
        },
      },
    });
  }

  async updateApprovalRequest(
    options: UpdateApprovalRequestOptions,
  ): Promise<void> {
    const status = options.approved ? "Approved" : "Declined";
    await this.sendCloudApiMessage({
      messaging_product: "whatsapp",
      to: options.channelId,
      type: "text",
      text: {
        body: `${options.toolName}: ${status}`,
        preview_url: false,
      },
    });
  }

  async sendAgentSelectionCard(params: {
    message: IncomingChatMessage;
    agents: { id: string; name: string }[];
    isWelcome: boolean;
  }): Promise<void> {
    if (params.agents.length === 0) {
      await this.sendReply({
        originalMessage: params.message,
        text: "No agents are available for you in WhatsApp.",
      });
      return;
    }

    const rows = params.agents.slice(0, 10).map((agent) => ({
      id: `${AGENT_SELECT_PREFIX}${agent.id}`,
      title: truncateWhatsAppText(agent.name, WHATSAPP_LIST_TITLE_LIMIT),
      description: truncateWhatsAppText(
        `Route future messages to ${agent.name}`,
        WHATSAPP_LIST_DESCRIPTION_LIMIT,
      ),
    }));

    await this.sendCloudApiMessage({
      messaging_product: "whatsapp",
      to: params.message.channelId,
      type: "interactive",
      interactive: {
        type: "list",
        body: {
          text: params.isWelcome
            ? "Choose the default agent for this WhatsApp conversation."
            : "Choose a different default agent for this WhatsApp conversation.",
        },
        action: {
          button: "Choose agent",
          sections: [
            {
              title: "Agents",
              rows,
            },
          ],
        },
      },
    });
  }

  async getThreadHistory(
    _params: ThreadHistoryParams,
  ): Promise<ChatThreadMessage[]> {
    return [];
  }

  async getUserEmail(userId: string): Promise<string | null> {
    return this.findPhoneMapping(userId)?.email ?? null;
  }

  async getUserName(userId: string): Promise<string | null> {
    return this.findPhoneMapping(userId)?.name ?? null;
  }

  async getChannelName(channelId: string): Promise<string | null> {
    const mapping = this.findPhoneMapping(channelId);
    if (mapping?.name) return `WhatsApp - ${mapping.name}`;
    if (mapping?.email) return `WhatsApp - ${mapping.email}`;
    return `WhatsApp - +${normalizePhoneNumber(channelId)}`;
  }

  parseInteractivePayload(payload: unknown): {
    agentId: string;
    channelId: string;
    workspaceId: string | null;
    threadTs?: string;
    userId: string;
    userName: string;
    responseUrl: string;
  } | null {
    const notification = findFirstWhatsAppMessage(payload);
    if (!notification) return null;

    const reply = notification.message.interactive?.list_reply;
    if (!reply?.id?.startsWith(AGENT_SELECT_PREFIX)) return null;

    const from = normalizePhoneNumber(notification.message.from);
    return {
      agentId: reply.id.slice(AGENT_SELECT_PREFIX.length),
      channelId: from,
      workspaceId:
        notification.metadata.phone_number_id || this.config.phoneNumberId,
      threadTs: from,
      userId: from,
      userName: notification.contactName || from,
      responseUrl: "",
    };
  }

  async handleInteractivePayload(payload: unknown): Promise<void> {
    const approvalDecision = this.parseApprovalPayload(payload);
    if (approvalDecision) {
      await this.eventHandler?.handleInteractiveApprovalDecision(
        this,
        approvalDecision,
        async () => {
          await this.updateApprovalRequest({
            channelId: approvalDecision.channelId,
            messageKey: approvalDecision.messageTs,
            toolName: approvalDecision.toolName,
            approved: approvalDecision.approved,
          });
        },
      );
      return;
    }

    const selection = this.parseInteractivePayload(payload);
    if (!selection) return;

    await this.eventHandler?.handleInteractiveSelection(this, payload);
  }

  isInteractivePayload(payload: unknown): boolean {
    const notification = findFirstWhatsAppMessage(payload);
    return notification?.message.type === "interactive";
  }

  getWorkspaceId(): string | null {
    return this.config.phoneNumberId || null;
  }

  getWorkspaceName(): string | null {
    return (
      this.verifiedName ||
      this.displayPhoneNumber ||
      this.config.businessAccountId ||
      null
    );
  }

  hasMissingScopes(): boolean {
    return false;
  }

  async notifyMissingScopes(_message: IncomingChatMessage): Promise<void> {}

  async downloadFiles(
    _files: ChatThreadMessageFile[],
  ): Promise<A2AAttachment[]> {
    return [];
  }

  async discoverChannels(_context: unknown): Promise<DiscoveredChannel[]> {
    return (this.config.phoneNumberMappings ?? []).map((mapping) => {
      const phoneNumber = normalizePhoneNumber(mapping.phoneNumber);
      return {
        channelId: phoneNumber,
        channelName:
          mapping.name || mapping.email || `WhatsApp - +${phoneNumber}`,
        workspaceId: this.config.phoneNumberId,
        workspaceName: this.getWorkspaceName(),
      };
    });
  }

  async sendDirectMessage(params: {
    userId: string;
    text: string;
    actionUrl?: string;
    actionLabel?: string;
    channelId?: string;
  }): Promise<void> {
    const text =
      params.actionUrl && params.actionLabel
        ? `${params.text}\n\n${params.actionLabel}: ${params.actionUrl}`
        : params.text;
    await this.sendCloudApiMessage({
      messaging_product: "whatsapp",
      to: normalizePhoneNumber(params.channelId || params.userId),
      type: "text",
      text: {
        body: truncateWhatsAppText(text, WHATSAPP_TEXT_LIMIT),
        preview_url: true,
      },
    });
  }

  async sendEphemeralMessage(params: {
    channelId: string;
    userId: string;
    text: string;
  }): Promise<void> {
    await this.sendDirectMessage({
      userId: params.userId,
      channelId: params.channelId,
      text: params.text,
    });
  }

  async setTypingStatus(): Promise<void> {
    // WhatsApp Cloud API does not expose a durable typing indicator in the same
    // way Slack and Teams do. No-op by design.
  }

  private get graphBaseUrl(): string {
    return `https://graph.facebook.com/${
      this.config.graphApiVersion || DEFAULT_GRAPH_API_VERSION
    }`;
  }

  private async sendCloudApiMessage(
    payload: Record<string, unknown>,
  ): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error("WhatsAppProvider not configured");
    }

    const response = await fetch(
      `${this.graphBaseUrl}/${encodeURIComponent(
        this.config.phoneNumberId,
      )}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );

    const responseText = await response.text();
    if (!response.ok) {
      logger.error(
        { status: response.status, responseText },
        "[WhatsAppProvider] Cloud API send failed",
      );
      throw new Error(`WhatsApp Cloud API send failed: ${response.status}`);
    }

    try {
      const parsed = JSON.parse(responseText) as {
        messages?: Array<{ id?: string }>;
      };
      return parsed.messages?.[0]?.id || "";
    } catch (error) {
      logger.warn(
        { error: errorMessage(error) },
        "[WhatsAppProvider] Failed to parse Cloud API send response",
      );
      return "";
    }
  }

  private toIncomingMessage(
    notification: WhatsAppMessageNotification,
    text: string,
    rawText: string,
  ): IncomingChatMessage {
    const from = normalizePhoneNumber(notification.message.from);
    const timestampSeconds = Number.parseInt(
      notification.message.timestamp || "",
      10,
    );

    return {
      messageId: notification.message.id || `whatsapp-${Date.now()}`,
      channelId: from,
      workspaceId:
        notification.metadata.phone_number_id || this.config.phoneNumberId,
      threadId: from,
      senderId: from,
      senderName: notification.contactName || from,
      text,
      rawText,
      timestamp: Number.isFinite(timestampSeconds)
        ? new Date(timestampSeconds * 1000)
        : new Date(),
      isThreadReply: false,
      metadata: {
        channelType: "im",
        whatsappMessageType: notification.message.type,
        phoneNumberId:
          notification.metadata.phone_number_id || this.config.phoneNumberId,
      },
    };
  }

  private parseApprovalPayload(
    payload: unknown,
  ): ChatOpsApprovalDecision | null {
    const notification = findFirstWhatsAppMessage(payload);
    if (!notification) return null;

    const reply = notification.message.interactive?.button_reply;
    if (!reply?.id?.startsWith(APPROVAL_BUTTON_PREFIX)) return null;

    const parsed = parseApprovalButtonId(reply.id);
    if (!parsed) return null;

    const from = normalizePhoneNumber(notification.message.from);
    const originalMessage = this.toIncomingMessage(
      notification,
      reply.title || "",
      reply.title || "",
    );

    return {
      taskId: parsed.taskId,
      approvalId: parsed.approvalId,
      approved: parsed.approved,
      toolName: parsed.toolName,
      messageTs: notification.message.id || `whatsapp-${Date.now()}`,
      channelId: from,
      workspaceId:
        notification.metadata.phone_number_id || this.config.phoneNumberId,
      originalMessage,
      threadTs: from,
      userId: from,
      userName: notification.contactName || from,
      responseUrl: "",
    };
  }

  private findPhoneMapping(
    phoneNumber: string,
  ): WhatsAppPhoneNumberMapping | null {
    const normalized = normalizePhoneNumber(phoneNumber);
    return (
      (this.config.phoneNumberMappings ?? []).find(
        (mapping) => normalizePhoneNumber(mapping.phoneNumber) === normalized,
      ) ?? null
    );
  }
}

export default WhatsAppProvider;

type WhatsAppWebhookPayload = {
  entry?: Array<{
    changes?: Array<{
      field?: string;
      value?: {
        metadata?: {
          display_phone_number?: string;
          phone_number_id?: string;
        };
        contacts?: Array<{
          wa_id?: string;
          profile?: {
            name?: string;
          };
        }>;
        messages?: WhatsAppRawMessage[];
      };
    }>;
  }>;
};

type WhatsAppRawMessage = {
  from: string;
  id?: string;
  timestamp?: string;
  type?: string;
  text?: {
    body?: string;
  };
  interactive?: {
    type?: string;
    button_reply?: {
      id?: string;
      title?: string;
    };
    list_reply?: {
      id?: string;
      title?: string;
      description?: string;
    };
  };
};

type WhatsAppMessageNotification = {
  metadata: {
    display_phone_number?: string;
    phone_number_id?: string;
  };
  contactName?: string;
  message: WhatsAppRawMessage;
};

function findFirstWhatsAppMessage(
  payload: unknown,
): WhatsAppMessageNotification | null {
  const body = payload as WhatsAppWebhookPayload;
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") continue;
      const value = change.value;
      const message = value?.messages?.[0];
      if (!value || !message?.from) continue;
      const contact = value.contacts?.find(
        (candidate) =>
          normalizePhoneNumber(candidate.wa_id ?? "") ===
          normalizePhoneNumber(message.from),
      );
      return {
        metadata: value.metadata ?? {},
        contactName: contact?.profile?.name,
        message,
      };
    }
  }
  return null;
}

function getHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const lowerName = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lowerName) continue;
    if (Array.isArray(value)) return value[0] ?? null;
    return value ?? null;
  }
  return null;
}

function normalizePhoneNumber(phoneNumber: string): string {
  return phoneNumber.replace(/[^\d]/g, "");
}

function truncateWhatsAppText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, Math.max(0, maxLength - 1)).trimEnd() || text[0] || "";
}

function splitWhatsAppText(text: string): string[] {
  if (!text) return [""];

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > WHATSAPP_TEXT_LIMIT) {
    const chunk = remaining.slice(0, WHATSAPP_TEXT_LIMIT);
    const splitAt = Math.max(chunk.lastIndexOf("\n"), chunk.lastIndexOf(" "));
    const safeSplitAt =
      splitAt > WHATSAPP_TEXT_LIMIT * 0.5 ? splitAt : chunk.length;
    chunks.push(chunk.slice(0, safeSplitAt).trimEnd());
    remaining = remaining.slice(safeSplitAt).trimStart();
  }
  chunks.push(remaining);
  return chunks;
}

function buildApprovalButtonId(params: {
  approved: boolean;
  approvalId: string;
  taskId: string;
  toolName: string;
}): string {
  const payload = Buffer.from(
    JSON.stringify({
      a: params.approvalId,
      t: params.taskId,
      n: truncateWhatsAppText(params.toolName, APPROVAL_TOOL_NAME_ID_LIMIT),
      ok: params.approved,
    }),
  ).toString("base64url");
  const buttonId = `${APPROVAL_BUTTON_PREFIX}${payload}`;
  if (buttonId.length > WHATSAPP_INTERACTIVE_ID_LIMIT) {
    logger.warn(
      { length: buttonId.length },
      "[WhatsAppProvider] Approval button ID exceeds WhatsApp limit",
    );
  }
  return buttonId;
}

function parseApprovalButtonId(buttonId: string): {
  approved: boolean;
  approvalId: string;
  taskId: string;
  toolName: string;
} | null {
  const encoded = buttonId.slice(APPROVAL_BUTTON_PREFIX.length);
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as { a?: string; t?: string; n?: string; ok?: boolean };
    if (!parsed.a || !parsed.t || typeof parsed.ok !== "boolean") {
      return null;
    }
    return {
      approvalId: parsed.a,
      taskId: parsed.t,
      toolName: parsed.n || "",
      approved: parsed.ok,
    };
  } catch {
    return null;
  }
}
