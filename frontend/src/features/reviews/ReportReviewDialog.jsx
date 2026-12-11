import { useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import { REVIEW_REPORT_REASONS, reviewsApi } from './reviews.api.js';

const OPTIONS = Object.entries(REVIEW_REPORT_REASONS).map(([value, label]) => ({ value, label }));

/** Report an inappropriate review to moderators (fixed reasons, short optional note). */
export default function ReportReviewDialog({ review, portal = 'customer', onClose }) {
  const [reason, setReason] = useState('offensive');
  const [note, setNote] = useState('');
  const [state, setState] = useState({ busy: false, error: null, done: false });

  function close() {
    setState({ busy: false, error: null, done: false });
    setNote('');
    onClose();
  }

  async function submit(event) {
    event.preventDefault();
    setState({ busy: true, error: null, done: false });
    try {
      const send = portal === 'vendor' ? reviewsApi.vendorReport : reviewsApi.report;
      await send(review.id, { reason, note: note.trim() });
      setState({ busy: false, error: null, done: true });
    } catch (error) {
      setState({ busy: false, error, done: false });
    }
  }

  return (
    <Dialog open={Boolean(review)} onClose={close} title="Report this review" size="sm">
      {state.done ? (
        <div className="space-y-4">
          <FormMessage tone="success">
            Thank you. A moderator will look at it. Reviews are never removed for a low rating
            alone.
          </FormMessage>
          <Button onClick={close}>Close</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <SelectField
            label="Reason"
            options={OPTIONS}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <TextAreaField
            label="Details (optional)"
            rows={3}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {state.error && <FormMessage>{state.error.message}</FormMessage>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={state.busy} loadingLabel="Sending…">
              Send report
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
