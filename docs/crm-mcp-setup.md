# Use Contacts from Cursor or Claude Code (MCP)

`https://williamscreekfarms.com/api/mcp` is an MCP endpoint for Admin → Contacts. Connect Cursor or Claude Code to it and you can ask things like "who do I need to call back this week?" or "log that I talked to Dale about 200 corner posts, follow up Friday". It reads and writes the same records as `/admin/contacts`.

The tools:

- `search_contacts`: find people by one search term (name, email, phone, location, or interest). Returns a short row per person, without interaction text.
- `get_contact`: one person with their interaction history, by contact id, email, or phone.
- `list_follow_ups`: follow-ups that are not done yet, or only the overdue ones.
- `log_interaction`: record a call, email, website message, or note, with an optional follow-up day. Without a contact id it matches an existing contact by phone, then email, and otherwise creates one.
- `update_contact`: change name, email, phone, interests, or location. Only the fields passed are changed.
- `complete_follow_up` and `reopen_follow_up`: the same as the buttons on the contact page.
- `delete_contact`: permanently remove a contact and its interactions. It follows the same rule as the Delete button on the contact page: a contact with an order cannot be deleted, including an order not yet linked that has the same phone or email. The AI must also pass the contact's name, and the delete is refused if it does not match.

There is no tool that exports everything, sends email, or touches orders and hunt reservations.

The route is [src/pages/api/mcp.ts](../src/pages/api/mcp.ts), on the same `wcf` Worker as the site. The tools are in [src/lib/crm-mcp.ts](../src/lib/crm-mcp.ts) and the token check is in [src/lib/crm-mcp-auth.ts](../src/lib/crm-mcp-auth.ts).

## One-time setup

The endpoint answers 404 until the `CRM_MCP_TOKEN` secret is set, so deploying the code alone turns nothing on.

1. Deploy: `npm run deploy`.
2. Make a token: `openssl rand -hex 32`. It must be at least 32 characters. A shorter one is ignored and the endpoint stays off.
3. Save it on the Worker: `npx wrangler secret put CRM_MCP_TOKEN`, then paste the token. It takes effect right away.
4. Check it from a terminal. This should print the eight tools:

   ```bash
   curl -s https://williamscreekfarms.com/api/mcp \
     -H "Authorization: Bearer YOUR_TOKEN" \
     -H "Content-Type: application/json" \
     -H "Accept: application/json, text/event-stream" \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
   ```

5. Connect a client, below.

Anyone holding the token can read every contact and add to them. Keep it out of the repo.

### Cursor

Add this to `~/.cursor/mcp.json` in your home folder, next to any servers already there. Do not put it in the project's `.cursor/mcp.json`, which git would pick up.

```json
{
  "mcpServers": {
    "wcf-crm": {
      "url": "https://williamscreekfarms.com/api/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

To keep the token out of that file too, set an environment variable and write `"Bearer ${env:WCF_CRM_MCP_TOKEN}"` instead.

### Claude Code

```bash
claude mcp add --transport http --scope user wcf-crm https://williamscreekfarms.com/api/mcp \
  --header "Authorization: Bearer YOUR_TOKEN"
```

`claude mcp get wcf-crm` shows whether it connected.

## Change or turn off the token

- **New token:** run `npx wrangler secret put CRM_MCP_TOKEN` again with a new value, then update the token in each client. The old one stops working at once.
- **Turn it off:** `npx wrangler secret delete CRM_MCP_TOKEN`. The endpoint goes back to 404.

## If it does not connect

- `404`: the secret is not set on `wcf`, or it is shorter than 32 characters. The Worker log then shows `[crm-mcp] CRM_MCP_TOKEN is shorter than 32 characters`.
- `401`: the client sent no token or the wrong one. The header must be `Authorization: Bearer` followed by the token.
- A Cloudflare login page or a redirect: the Cloudflare Access application covers `/api/mcp`. Limit it to `/admin` and `/api/admin`. This endpoint checks its own token and cannot pass an Access login.
- `405` on a GET is normal. The endpoint only answers POST.

Each tool call writes one line to **Workers & Pages → wcf → Logs**, for example `[crm-mcp] log_interaction contact_… ok`. The line has the tool name and contact id, never names or message text.

## Things to know

- **One write at a time.** A contact is saved as one record with no locking. If a client sends two writes for the same contact at the same moment, one can be lost. The server tells clients to write one at a time, but cannot force them to.
- **Text from strangers.** Website contact-form messages and forwarded emails are stored in the interaction history, so the AI reads text written by other people. The server tells clients to treat it as data. Be careful when the same AI session also has tools that can send email or change other systems. `delete_contact` cannot be undone, so read the approval prompt before allowing it.
- **Where the data goes.** Names, phone numbers, emails, and message text are sent to whichever AI provider the client uses.
- **Search and follow-up lists read every contact**, the same as opening the Contacts page.
- **Claude and ChatGPT apps on web and phone** are not covered. They need an OAuth sign-in, which would be added in `crm-mcp-auth.ts` without changing the URL or the tools.

## Local testing

`npm run build`, then run the Worker with a throwaway token. Local KV is separate from production.

```bash
npx wrangler dev --var NTFY_DISABLE:1 --var CRM_MCP_TOKEN:local-test-token-0123456789abcdef0123456789
```

Point a client or the `curl` above at `http://localhost:8787/api/mcp`. The unit tests are in [tests/unit/api/crm-mcp.test.ts](../tests/unit/api/crm-mcp.test.ts).
