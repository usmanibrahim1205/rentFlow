import { MessageCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import { messagingApi, newClientId, notifyMessagesChanged } from './messaging.api.js';

const vendorApi = messagingApi('vendor');

/**
 * Shop staff: message the customer of one reservation. Reuses the rental's existing
 * conversation if there is one; the message is sent as the shop.
 */
export default function MessageCustomerButton({ reservationId, reference }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState('');
  const [state, setState] = useState({ busy: false, error: null });
  const clientId = useRef(newClientId());

  async function submit(event) {
    event.preventDefault();
    if (!body.trim()) return;
    setState({ busy: true, error: null });
    try {
      const { conversation } = await vendorApi.start({
        reservation: reservationId,
        message: { body: body.trim(), clientId: clientId.current },
      });
      clientId.current = newClientId();
      setBody('');
      setState({ busy: false, error: null });
      setOpen(false);
      notifyMessagesChanged();
      navigate({
        to: '/vendor/messages/$conversationId',
        params: { conversationId: conversation.id },
      });
    } catch (error) {
      setState({ busy: false, error });
    }
  }

  return (
    <>
      <Button variant="secondary" size="sm" icon={MessageCircle} onClick={() => setOpen(true)}>
        Message customer
      </Button>
      <Dialog
        open={open}
        onClose={() => !state.busy && setOpen(false)}
        title="Message the customer"
        description={`About rental ${reference}. Sent as the shop; it does not change the booking.`}
        dismissible={!state.busy}
      >
        <form onSubmit={submit} className="space-y-4">
          <TextAreaField
            label="Message"
            rows={5}
            maxLength={2000}
            value={body}
            autoFocus
            onChange={(e) => setBody(e.target.value)}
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
