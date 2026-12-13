// Cloudflare Email Worker for support@rentflow.software (Email Routing → "Send to a Worker").
// 1. Keeps the existing behaviour: every message is forwarded to the RentFlow Gmail inbox.
// 2. Hands the same raw message to Chatwoot's inbound relay (RentFlow Email inbox), which
//    threads replies by Message-ID / In-Reply-To. Only mail sent to support@ ever reaches
//    Chatwoot: nothing from the Gmail account is imported.
// Variables: FORWARD_TO (plain), RELAY_URL (plain), RELAY_PASSWORD (secret).
export default {
  async email(message, env, ctx) {
    const raw = await new Response(message.raw).arrayBuffer();
    const from = String(message.from || '').toLowerCase();
    // Loop guard: Chatwoot's own replies (sent as support@) never go back into Chatwoot.
    const ownMail = from === 'support@rentflow.software';

    let relayed = 'skipped';
    if (!ownMail && env.RELAY_URL && env.RELAY_PASSWORD) {
      try {
        const res = await fetch(env.RELAY_URL, {
          method: 'POST',
          headers: {
            Authorization: 'Basic ' + btoa('actionmailbox:' + env.RELAY_PASSWORD),
            'Content-Type': 'message/rfc822',
            'User-Agent': 'rentflow-support-mail/1',
          },
          body: raw,
        });
        relayed = String(res.status);
      } catch (error) {
        relayed = 'error:' + (error && error.name);
      }
    }
    console.log(JSON.stringify({ event: 'support_mail', relayed, size: raw.byteLength }));

    if (env.FORWARD_TO) await message.forward(env.FORWARD_TO);
  },
};
