import { MessageCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import Link from '../../components/ui/Link.jsx';
import { useAuth } from '../auth/AuthContext.js';
import { messagingApi, newClientId, notifyMessagesChanged } from './messaging.api.js';

const customerApi = messagingApi('customer');

/**
 * Starts (or continues) a conversation with the shop about one listing or rental. The
 * server checks the context; an existing conversation for it is reused, so asking twice
 * never creates a duplicate thread.
 */
export default function ContactShopButton({
  context,
  label = 'Message the shop',
  about,
  variant = 'secondary',
  size = 'md',
  className = '',
}) {
  const { status, user } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState('');
  const [state, setState] = useState({ busy: false, error: null });
  // One id per draft: a retry after a timeout cannot store the message twice.
  const clientId = useRef(newClientId());

  if (user?.role === 'vendor') return null;
  if (status !== 'authenticated') {
    return (
      <Link
        to="/login"
        className={`inline-flex min-h-10 items-center gap-2 text-sm font-medium text-ink underline-offset-4 hover:underline ${className}`}
      >
        <MessageCircle aria-hidden="true" className="size-4" />
        Sign in to message the shop
      </Link>
    );
  }

  async function submit(event) {
    event.preventDefault();
    if (!body.trim()) return;
    setState({ busy: true, error: null });
    try {
      const { conversation } = await customerApi.start({
        context,
        message: { body: body.trim(), clientId: clientId.current },
      });
      clientId.current = newClientId();
      setBody('');
      setState({ busy: false, error: null });
      setOpen(false);
      notifyMessagesChanged();
      navigate({
        to: '/account/messages/$conversationId',
        params: { conversationId: conversation.id },
      });
    } catch (error) {
      setState({ busy: false, error });
    }
  }

  return (
    <>
      <Button
        variant={variant}
        size={size}
        icon={MessageCircle}
        onClick={() => setOpen(true)}
        className={className}
      >
        {label}
      </Button>
      <Dialog
        open={open}
        onClose={() => !state.busy && setOpen(false)}
        title="Message the shop"
        description={
          about ? `About ${about}. The rental team replies in your account messages.` : undefined
        }
        dismissible={!state.busy}
      >
        <form onSubmit={submit} className="space-y-4">
          <TextAreaField
            label="Your message"
            rows={5}
            maxLength={2000}
            value={body}
            autoFocus
            onChange={(e) => setBody(e.target.value)}
            hint="Plain text only. Messages cannot change a booking or payment — use the rental page for that."
          />
          {state.error && <FormMessage>{state.error.message}</FormMessage>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={state.busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              loading={state.busy}
              loadingLabel="Sending…"
              disabled={!body.trim()}
            >
              Send message
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
