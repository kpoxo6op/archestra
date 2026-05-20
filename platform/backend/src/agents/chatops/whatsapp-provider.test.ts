import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import WhatsAppProvider from "./whatsapp-provider";

const APP_SECRET = "test-app-secret";

function createProvider() {
  return new WhatsAppProvider({
    enabled: true,
    accessToken: "test-access-token",
    appSecret: APP_SECRET,
    verifyToken: "verify-me",
    phoneNumberId: "1234567890",
    businessAccountId: "0987654321",
    graphApiVersion: "v23.0",
    phoneNumberMappings: [
      {
        phoneNumber: "+15551234567",
        email: "user@example.com",
        name: "Test User",
      },
    ],
  });
}

function computeSignature(body: string): string {
  return `sha256=${createHmac("sha256", APP_SECRET).update(body).digest("hex")}`;
}

function makeWebhookPayload(
  messageOverrides: Record<string, unknown> = {},
  valueOverrides: Record<string, unknown> = {},
) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "0987654321",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15557654321",
                phone_number_id: "1234567890",
              },
              contacts: [
                {
                  profile: { name: "Test User" },
                  wa_id: "15551234567",
                },
              ],
              messages: [
                {
                  from: "15551234567",
                  id: "wamid.inbound",
                  timestamp: "1700000000",
                  type: "text",
                  text: { body: "hello from whatsapp" },
                  ...messageOverrides,
                },
              ],
              ...valueOverrides,
            },
          },
        ],
      },
    ],
  };
}

describe("WhatsAppProvider.validateWebhookRequest", () => {
  test("valid X-Hub-Signature-256 returns true", async () => {
    const provider = createProvider();
    const body = JSON.stringify(makeWebhookPayload());

    const result = await provider.validateWebhookRequest(body, {
      "x-hub-signature-256": computeSignature(body),
    });

    expect(result).toBe(true);
  });

  test("invalid signature returns false", async () => {
    const provider = createProvider();
    const body = JSON.stringify(makeWebhookPayload());

    const result = await provider.validateWebhookRequest(body, {
      "x-hub-signature-256": "sha256=bad",
    });

    expect(result).toBe(false);
  });

  test("missing signature returns false", async () => {
    const provider = createProvider();

    const result = await provider.validateWebhookRequest("{}", {});

    expect(result).toBe(false);
  });
});

describe("WhatsAppProvider.handleValidationChallenge", () => {
  test("returns challenge when verify token matches", () => {
    const provider = createProvider();

    const result = provider.handleValidationChallenge({
      "hub.mode": "subscribe",
      "hub.verify_token": "verify-me",
      "hub.challenge": "challenge-value",
    });

    expect(result).toBe("challenge-value");
  });

  test("returns null for wrong verify token", () => {
    const provider = createProvider();

    const result = provider.handleValidationChallenge({
      "hub.mode": "subscribe",
      "hub.verify_token": "wrong",
      "hub.challenge": "challenge-value",
    });

    expect(result).toBeNull();
  });
});

describe("WhatsAppProvider.parseWebhookNotification", () => {
  test("parses text messages into IncomingChatMessage", async () => {
    const provider = createProvider();

    const result = await provider.parseWebhookNotification(
      makeWebhookPayload(),
      {},
    );

    expect(result).toMatchObject({
      messageId: "wamid.inbound",
      channelId: "15551234567",
      workspaceId: "1234567890",
      threadId: "15551234567",
      senderId: "15551234567",
      senderName: "Test User",
      text: "hello from whatsapp",
      rawText: "hello from whatsapp",
      isThreadReply: false,
      metadata: {
        channelType: "im",
        whatsappMessageType: "text",
        phoneNumberId: "1234567890",
      },
    });
    expect(result?.timestamp).toEqual(new Date(1700000000 * 1000));
  });

  test("ignores non-text messages", async () => {
    const provider = createProvider();

    const result = await provider.parseWebhookNotification(
      makeWebhookPayload({ type: "image", text: undefined }),
      {},
    );

    expect(result).toBeNull();
  });
});

describe("WhatsAppProvider user mapping", () => {
  test("resolves configured phone number to email and name", async () => {
    const provider = createProvider();

    await expect(provider.getUserEmail("1 (555) 123-4567")).resolves.toBe(
      "user@example.com",
    );
    await expect(provider.getUserName("15551234567")).resolves.toBe(
      "Test User",
    );
  });

  test("unknown phone number returns null", async () => {
    const provider = createProvider();

    await expect(provider.getUserEmail("15550000000")).resolves.toBeNull();
  });
});

describe("WhatsAppProvider.sendReply", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        text: () =>
          Promise.resolve(
            JSON.stringify({ messages: [{ id: "wamid.reply" }] }),
          ),
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("sends text replies through Graph API", async () => {
    const provider = createProvider();

    const result = await provider.sendReply({
      originalMessage: {
        messageId: "wamid.inbound",
        channelId: "15551234567",
        workspaceId: "1234567890",
        threadId: "15551234567",
        senderId: "15551234567",
        senderName: "Test User",
        text: "hello",
        rawText: "hello",
        timestamp: new Date(),
        isThreadReply: false,
      },
      text: "agent response",
      footer: "Agent: Support",
    });

    expect(result).toBe("wamid.reply");
    expect(fetch).toHaveBeenCalledWith(
      "https://graph.facebook.com/v23.0/1234567890/messages",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer test-access-token",
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: "15551234567",
          type: "text",
          text: {
            body: "agent response\n\nAgent: Support",
            preview_url: true,
          },
        }),
      }),
    );
  });
});

describe("WhatsAppProvider.addApprovalRequestForm", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        text: () =>
          Promise.resolve(
            JSON.stringify({ messages: [{ id: "wamid.approval" }] }),
          ),
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("keeps approval button ids within WhatsApp limits", async () => {
    const provider = createProvider();

    await provider.addApprovalRequestForm({
      channelId: "15551234567",
      taskId: "0f35a54d-3e0e-435f-98f1-40f764ad7c6a",
      approvalId: "1d519df3-d0e5-46a8-97f1-cea0c1afd789",
      toolName:
        "very-long-tool-name-that-should-not-make-whatsapp-button-ids-too-large",
      originalMessage: {
        messageId: "wamid.inbound",
        channelId: "15551234567",
        workspaceId: "1234567890",
        threadId: "15551234567",
        senderId: "15551234567",
        senderName: "Test User",
        text: "hello",
        rawText: "hello",
        timestamp: new Date(),
        isThreadReply: false,
      },
    });

    const [, request] = vi.mocked(fetch).mock.calls[0];
    const body = JSON.parse(String(request?.body)) as {
      interactive: {
        action: {
          buttons: Array<{ reply: { id: string } }>;
        };
      };
    };

    expect(body.interactive.action.buttons).toHaveLength(2);
    for (const button of body.interactive.action.buttons) {
      expect(button.reply.id.length).toBeLessThanOrEqual(256);
    }
  });
});

describe("WhatsAppProvider.parseInteractivePayload", () => {
  test("parses list reply agent selection", () => {
    const provider = createProvider();
    const result = provider.parseInteractivePayload(
      makeWebhookPayload({
        type: "interactive",
        text: undefined,
        interactive: {
          type: "list_reply",
          list_reply: {
            id: "archestra_select_agent:agent-uuid",
            title: "Support",
          },
        },
      }),
    );

    expect(result).toEqual({
      agentId: "agent-uuid",
      channelId: "15551234567",
      workspaceId: "1234567890",
      threadTs: "15551234567",
      userId: "15551234567",
      userName: "Test User",
      responseUrl: "",
    });
  });
});
