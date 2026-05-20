---
title: WhatsApp
category: Agents
order: 6
description: Connect Archestra agents to WhatsApp conversations
lastUpdated: 2026-05-20
---

Archestra can receive messages from WhatsApp through Meta's official WhatsApp Cloud API and route those messages to agents.

## Prerequisites

- **Meta Business account** with a WhatsApp Business Account and Cloud API phone number
- **System-user or permanent access token** with permission to send WhatsApp messages
- **Archestra deployment** with a public webhook URL

## Setup

Open **Agent Triggers** → **WhatsApp** and configure:

- Access Token
- App Secret
- Verify Token
- Phone Number ID
- Business Account ID
- Graph API version
- Phone mappings

Use this webhook URL in the Meta App Dashboard:

```
https://your-archestra.example.com/api/webhooks/chatops/whatsapp
```

Meta verifies the webhook with the verify token and signs inbound webhook requests with `X-Hub-Signature-256` using the app secret.

## Phone Mappings

WhatsApp identifies users by phone number, not email. Archestra needs a mapping from WhatsApp phone numbers to Archestra user emails before it can verify user access.

Enter one mapping per line:

```
+15551234567,user@example.com,Display Name
```

When a mapped user sends a WhatsApp message, Archestra uses the mapped email for access checks and direct-message agent bindings.

## Usage

On the first WhatsApp message from a mapped phone number, Archestra sends an agent picker. After the user chooses an agent, future messages in that WhatsApp conversation route to the selected agent.

You can also manage phone-number bindings from **Agent Triggers** → **WhatsApp**.

Inline agent switching uses the same syntax as Slack and MS Teams:

```
Sales > what's our Q4 pipeline?
```

## Approvals

When an agent needs a human approval, Archestra sends WhatsApp reply buttons for **Approve** and **Decline**. The approval decision is routed back to the same agent session.

## Troubleshooting

**Webhook verification fails**
- Check that the verify token in Meta matches the value saved in Archestra
- Ensure the webhook URL is reachable publicly

**Invalid request signature**
- Check that the app secret matches the Meta app configured for the webhook

**Could not verify your identity**
- Add a phone mapping for the sender's WhatsApp number

**Messages do not send**
- Verify the access token and Phone Number ID
- Confirm the WhatsApp phone number is connected to the Business Account
