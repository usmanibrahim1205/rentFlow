/**
 * Automation Phase 1 — administrative delivery controls (operator CLI).
 *
 *   npm run automation:control -w backend -- show
 *   npm run automation:control -w backend -- owner <express|n8n>
 *   npm run automation:control -w backend -- routing <rentflow|n8n>
 *   npm run automation:control -w backend -- pause [email|whatsapp] [--reason "text"]
 *   npm run automation:control -w backend -- resume [email|whatsapp]
 *   npm run automation:control -w backend -- channel <email|whatsapp> <on|off>
 *   npm run automation:control -w backend -- allow <email|whatsapp> <customer email>
 *   npm run automation:control -w backend -- disallow <email|whatsapp> <customer email>
 *   npm run automation:control -w backend -- quiet <on|off> [--start 21:00 --end 09:00]
 *
 * Only the safe stop (pause / resume a channel or all delivery) is also offered in the
 * vendor portal (Automation → Health and controls). Ownership, routing, channel switches,
 * allowlists and quiet hours stay here deliberately: every vendor account is effectively an
 * administrator today, and owner/admin authorization must exist before they move there.
 * Output never includes addresses or phone numbers (allowlists are shown as counts).
 */
import { parseArgs } from 'node:util';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import {
  controlView,
  getDeliveryControl,
  setEventRouting,
  transferDeliveryOwner,
  updateDeliveryControl,
} from '../src/modules/automation/control.js';
import { User } from '../src/modules/users/user.model.js';

const CHANNELS = ['email', 'whatsapp'];

function fail(message) {
  console.error(`automation-control: ${message}`);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    reason: { type: 'string' },
    start: { type: 'string' },
    end: { type: 'string' },
  },
});
const [command, ...args] = positionals;
const by = `cli:${process.env.USERNAME ?? process.env.USER ?? 'operator'}`;

let env;
try {
  env = loadEnv();
} catch (error) {
  fail(error.message);
}

async function summary() {
  const control = await getDeliveryControl(env);
  const view = await controlView(control);
  for (const channel of CHANNELS) {
    view.channels[channel].allowlisted = control.channels?.[channel]?.allowlist?.length ?? 0;
  }
  console.log(JSON.stringify(view, null, 2));
}

const channelArg = (value, required = true) => {
  if (value === undefined && !required) return null;
  if (!CHANNELS.includes(value)) fail(`channel must be one of ${CHANNELS.join(', ')}`);
  return value;
};

async function allowlistChange(channel, email, add) {
  const user = await User.findOne(
    { email: String(email).toLowerCase(), role: 'customer' },
    { _id: 1 },
  );
  if (!user) fail('no customer account with that email');
  const control = await getDeliveryControl(env);
  const current = (control.channels?.[channel]?.allowlist ?? []).map(String);
  const next = add
    ? [...new Set([...current, String(user._id)])]
    : current.filter((id) => id !== String(user._id));
  await updateDeliveryControl({ channels: { [channel]: { allowlist: next } } }, { env, by });
}

async function run() {
  switch (command) {
    case 'show':
    case undefined:
      break;
    case 'owner': {
      const result = await transferDeliveryOwner(args[0], { env, by });
      console.log(
        `Delivery owner: ${result.owner} (changed: ${result.changed}); adopted ${result.adopted}, parked ${result.parked}.`,
      );
      break;
    }
    case 'routing':
      if (!['rentflow', 'n8n'].includes(args[0])) fail('routing must be rentflow or n8n');
      await setEventRouting(args[0], { env, by });
      break;
    case 'pause':
    case 'resume': {
      const paused = command === 'pause';
      const channel = channelArg(args[0], false);
      const reason = paused ? (values.reason ?? null) : null;
      await updateDeliveryControl(
        channel
          ? { channels: { [channel]: { paused, pausedReason: reason } } }
          : { pause: { all: paused, reason } },
        { env, by },
      );
      break;
    }
    case 'channel': {
      const channel = channelArg(args[0]);
      if (!['on', 'off'].includes(args[1])) fail('use on or off');
      await updateDeliveryControl(
        { channels: { [channel]: { enabled: args[1] === 'on' } } },
        { env, by },
      );
      break;
    }
    case 'allow':
    case 'disallow':
      await allowlistChange(channelArg(args[0]), args[1], command === 'allow');
      break;
    case 'quiet':
      if (!['on', 'off'].includes(args[0])) fail('use on or off');
      await updateDeliveryControl(
        {
          quietHours: {
            enabled: args[0] === 'on',
            ...(values.start && { start: values.start }),
            ...(values.end && { end: values.end }),
          },
        },
        { env, by },
      );
      break;
    default:
      fail(`unknown command ${command}`);
  }
  await summary();
}

try {
  await connectDatabase(env.MONGODB_URI);
  await run();
} catch (error) {
  console.error(`automation-control: ${error.message}`);
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
