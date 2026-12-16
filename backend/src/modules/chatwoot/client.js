/**
 * Minimal Chatwoot Application API client (v4.20). Two identities:
 *   - `api`: the RentFlow integration user (contacts, conversations, incoming messages,
 *     notes, labels, assignment, status);
 *   - `bot`: the "Flo" agent bot (Flo's own outgoing messages, so agents and the webhook
 *     can tell AI messages from human ones).
 * Errors carry an HTTP status and a short code; never the token or the request body.
 */
export class ChatwootError extends Error {
  constructor(status, code, detail = '') {
    super(`Chatwoot ${code}${status ? ` (${status})` : ''}${detail ? `: ${detail}` : ''}`);
    this.status = status;
    this.code = code;
  }
  get retryable() {
    return !this.status || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

export function createChatwootClient(env, { fetchImpl = globalThis.fetch } = {}) {
  if (!env.CHATWOOT_ENABLED || !env.CHATWOOT_API_URL || !env.CHATWOOT_API_TOKEN) return null;
  const base = `${env.CHATWOOT_API_URL.replace(/\/$/, '')}/api/v1/accounts/${env.CHATWOOT_ACCOUNT_ID}`;

  async function call(method, path, body, { as = 'api' } = {}) {
    const token = as === 'bot' ? env.CHATWOOT_BOT_TOKEN : env.CHATWOOT_API_TOKEN;
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          api_access_token: token,
          'user-agent': 'RentFlow-chatwoot/1.0',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(env.CHATWOOT_TIMEOUT_MS),
      });
    } catch (error) {
      throw new ChatwootError(0, error?.name === 'TimeoutError' ? 'TIMEOUT' : 'UNREACHABLE');
    }
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!response.ok) {
      const detail = String(json?.message ?? json?.error ?? json?.errors?.[0] ?? '')
        .replace(/\s+/g, ' ')
        .slice(0, 160);
      throw new ChatwootError(response.status, 'HTTP_ERROR', detail);
    }
    return json;
  }

  return {
    publicUrl: (env.CHATWOOT_PUBLIC_URL ?? env.CHATWOOT_API_URL).replace(/\/$/, ''),
    accountId: env.CHATWOOT_ACCOUNT_ID,
    conversationUrl(id) {
      return `${this.publicUrl}/app/accounts/${env.CHATWOOT_ACCOUNT_ID}/conversations/${id}`;
    },
    inboxUrl(id) {
      return `${this.publicUrl}/app/accounts/${env.CHATWOOT_ACCOUNT_ID}/inbox/${id}`;
    },
    ping: () =>
      fetchImpl(`${env.CHATWOOT_API_URL.replace(/\/$/, '')}/api`, {
        signal: AbortSignal.timeout(env.CHATWOOT_TIMEOUT_MS),
      }).then(
        (r) => r.ok,
        () => false,
      ),

    async findContact(identifier) {
      const r = await call('POST', '/contacts/filter', {
        payload: [
          { attribute_key: 'identifier', filter_operator: 'equal_to', values: [identifier] },
        ],
      });
      return r?.payload?.[0] ?? null;
    },
    async createContact(fields) {
      const r = await call('POST', '/contacts', fields);
      return r?.payload?.contact ?? r?.payload ?? r;
    },
    updateContact: (id, fields) => call('PUT', `/contacts/${id}`, fields),
    async createContactInbox(contactId, inboxId, sourceId) {
      return call('POST', `/contacts/${contactId}/contact_inboxes`, {
        inbox_id: inboxId,
        source_id: sourceId,
      });
    },
    createConversation: (fields) => call('POST', '/conversations', fields),
    getConversation: (id) => call('GET', `/conversations/${id}`),
    createMessage: (conversationId, fields, as = 'api') =>
      call('POST', `/conversations/${conversationId}/messages`, fields, { as }),
    updateMessageStatus: (conversationId, messageId, status, externalError) =>
      call('PATCH', `/conversations/${conversationId}/messages/${messageId}`, {
        status,
        ...(externalError && { external_error: externalError }),
      }),
    addLabels: async (conversationId, labels) => {
      const current = await call('GET', `/conversations/${conversationId}/labels`);
      const merged = [...new Set([...(current?.payload ?? []), ...labels])];
      return call('POST', `/conversations/${conversationId}/labels`, { labels: merged });
    },
    setLabels: (conversationId, labels) =>
      call('POST', `/conversations/${conversationId}/labels`, { labels }),
    getLabels: (conversationId) =>
      call('GET', `/conversations/${conversationId}/labels`).then((r) => r?.payload ?? []),
    toggleStatus: (conversationId, status) =>
      call('POST', `/conversations/${conversationId}/toggle_status`, { status }),
    assign: (conversationId, assigneeId) =>
      call('POST', `/conversations/${conversationId}/assignments`, { assignee_id: assigneeId }),
    setCustomAttributes: (conversationId, attrs) =>
      call('POST', `/conversations/${conversationId}/custom_attributes`, {
        custom_attributes: attrs,
      }),
  };
}
