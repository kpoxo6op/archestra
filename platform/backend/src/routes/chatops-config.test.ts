import { afterEach, vi } from "vitest";
import { ChatOpsConfigModel } from "@/models";
import { createFastifyInstance } from "@/server";
import { beforeEach, describe, expect, test } from "@/test";
import chatopsRoutes from "./chatops";

const { reinitializeMock } = vi.hoisted(() => ({
  reinitializeMock: vi.fn(),
}));

vi.mock("@/agents/chatops/chatops-manager", () => ({
  chatOpsManager: {
    reinitialize: reinitializeMock,
    getMSTeamsProvider: vi.fn(() => null),
    getSlackProvider: vi.fn(() => null),
    getWhatsAppProvider: vi.fn(() => null),
    getChatOpsProvider: vi.fn(() => null),
    processMessage: vi.fn(),
    getAccessibleChatopsAgents: vi.fn(),
  },
}));

// Mock credential validation so tests don't hit real APIs
vi.mock("botframework-connector", () => ({
  MicrosoftAppCredentials: class {
    getToken() {
      return Promise.resolve("mock-token");
    }
  },
}));

vi.mock("@slack/web-api", () => ({
  WebClient: class {
    auth = { test: () => Promise.resolve({ ok: true }) };
    apps = {
      connections: { open: () => Promise.resolve({ ok: true }) },
    };
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PUT /api/chatops/config/ms-teams", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("saves config to DB and reinitializes", async () => {
    const app = createFastifyInstance();
    await app.register(chatopsRoutes);

    const response = await app.inject({
      method: "PUT",
      url: "/api/chatops/config/ms-teams",
      payload: {
        enabled: true,
        appId: "dev-app-id",
        appSecret: "dev-app-secret",
        tenantId: "dev-tenant-id",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true });

    // Verify config was saved to DB
    const dbConfig = await ChatOpsConfigModel.getMsTeamsConfig();
    expect(dbConfig).toEqual({
      enabled: true,
      appId: "dev-app-id",
      appSecret: "dev-app-secret",
      tenantId: "dev-tenant-id",
      graphTenantId: "dev-tenant-id",
      graphClientId: "dev-app-id",
      graphClientSecret: "dev-app-secret",
    });

    expect(reinitializeMock).toHaveBeenCalledTimes(1);

    await app.close();
  });

  test("merges partial updates with existing DB config", async () => {
    // Seed initial config
    await ChatOpsConfigModel.saveMsTeamsConfig({
      enabled: true,
      appId: "initial-app-id",
      appSecret: "initial-secret",
      tenantId: "initial-tenant",
      graphTenantId: "initial-tenant",
      graphClientId: "initial-app-id",
      graphClientSecret: "initial-secret",
    });

    const app = createFastifyInstance();
    await app.register(chatopsRoutes);

    // Only update appId — other fields should be preserved
    const response = await app.inject({
      method: "PUT",
      url: "/api/chatops/config/ms-teams",
      payload: {
        appId: "updated-app-id",
      },
    });

    expect(response.statusCode).toBe(200);

    const dbConfig = await ChatOpsConfigModel.getMsTeamsConfig();
    expect(dbConfig?.appId).toBe("updated-app-id");
    expect(dbConfig?.appSecret).toBe("initial-secret");
    expect(dbConfig?.enabled).toBe(true);

    await app.close();
  });
});

describe("PUT /api/chatops/config/slack", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("saves config to DB and reinitializes", async () => {
    const app = createFastifyInstance();
    await app.register(chatopsRoutes);

    const response = await app.inject({
      method: "PUT",
      url: "/api/chatops/config/slack",
      payload: {
        enabled: true,
        botToken: "xoxb-test-token",
        signingSecret: "test-secret",
        appId: "A12345",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true });

    const dbConfig = await ChatOpsConfigModel.getSlackConfig();
    expect(dbConfig).toEqual({
      enabled: true,
      botToken: "xoxb-test-token",
      signingSecret: "test-secret",
      appId: "A12345",
      connectionMode: "socket",
      appLevelToken: "",
    });

    expect(reinitializeMock).toHaveBeenCalledTimes(1);

    await app.close();
  });
});

describe("PUT /api/chatops/config/whatsapp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        text: () => Promise.resolve(JSON.stringify({ id: "1234567890" })),
      }),
    );
  });

  test("saves config to DB and reinitializes", async () => {
    const app = createFastifyInstance();
    await app.register(chatopsRoutes);

    const response = await app.inject({
      method: "PUT",
      url: "/api/chatops/config/whatsapp",
      payload: {
        enabled: true,
        accessToken: "wa-access-token",
        appSecret: "wa-app-secret",
        verifyToken: "wa-verify-token",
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
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true });

    const dbConfig = await ChatOpsConfigModel.getWhatsAppConfig();
    expect(dbConfig).toEqual({
      enabled: true,
      accessToken: "wa-access-token",
      appSecret: "wa-app-secret",
      verifyToken: "wa-verify-token",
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

    expect(fetch).toHaveBeenCalledWith(
      "https://graph.facebook.com/v23.0/1234567890?fields=id,display_phone_number",
      expect.objectContaining({
        method: "GET",
        headers: { Authorization: "Bearer wa-access-token" },
      }),
    );
    expect(reinitializeMock).toHaveBeenCalledTimes(1);

    await app.close();
  });

  test("merges partial updates with existing DB config", async () => {
    await ChatOpsConfigModel.saveWhatsAppConfig({
      enabled: true,
      accessToken: "initial-token",
      appSecret: "initial-secret",
      verifyToken: "initial-verify",
      phoneNumberId: "initial-phone",
      businessAccountId: "initial-business",
      graphApiVersion: "v23.0",
      phoneNumberMappings: [
        {
          phoneNumber: "+15551234567",
          email: "initial@example.com",
        },
      ],
    });

    const app = createFastifyInstance();
    await app.register(chatopsRoutes);

    const response = await app.inject({
      method: "PUT",
      url: "/api/chatops/config/whatsapp",
      payload: {
        enabled: false,
        phoneNumberMappings: [
          {
            phoneNumber: "+15557654321",
            email: "updated@example.com",
          },
        ],
      },
    });

    expect(response.statusCode).toBe(200);

    const dbConfig = await ChatOpsConfigModel.getWhatsAppConfig();
    expect(dbConfig).toMatchObject({
      enabled: false,
      accessToken: "initial-token",
      appSecret: "initial-secret",
      verifyToken: "initial-verify",
      phoneNumberId: "initial-phone",
      businessAccountId: "initial-business",
      graphApiVersion: "v23.0",
      phoneNumberMappings: [
        {
          phoneNumber: "+15557654321",
          email: "updated@example.com",
        },
      ],
    });

    await app.close();
  });

  test("rejects invalid credentials when enabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        text: () => Promise.resolve("bad token"),
      }),
    );

    const app = createFastifyInstance();
    await app.register(chatopsRoutes);

    const response = await app.inject({
      method: "PUT",
      url: "/api/chatops/config/whatsapp",
      payload: {
        enabled: true,
        accessToken: "bad-token",
        appSecret: "wa-app-secret",
        verifyToken: "wa-verify-token",
        phoneNumberId: "1234567890",
      },
    });

    expect(response.statusCode).toBe(400);

    await app.close();
  });
});
