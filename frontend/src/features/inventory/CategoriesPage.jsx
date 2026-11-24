import ActionError from '../../components/ui/ActionError.jsx';
import { useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
import { RECORD_STATUS_LABELS } from '../../lib/format.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { useResource } from '../../lib/useResource.js';
import { inventoryApi } from './inventory.api.js';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function CategoryForm({ category, onSubmit, onCancel }) {
  const [form, setForm] = useState({
    name: category?.name ?? '',
    slug: category?.slug ?? '',
    description: category?.description ?? '',
  });
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const set = (field) => (event) => setForm((f) => ({ ...f, [field]: event.target.value }));

  async function handleSubmit(event) {
    event.preventDefault();
    const name = form.name.trim();
    const slug = form.slug.trim().toLowerCase();
    const clientErrors = {};
    if (name.length < 2) clientErrors.name = 'Name must be at least 2 characters';
    if (slug && !SLUG.test(slug)) {
      clientErrors.slug = 'Use lowercase letters, numbers and single hyphens';
    }
    if (category && !slug) clientErrors.slug = 'Identifier is required';
    setErrors(clientErrors);
    setMessage('');
    if (Object.keys(clientErrors).length) return;

    setPending(true);
    try {
      await onSubmit({
        name,
        ...(slug && { slug }),
        description: form.description.trim(),
      });
      if (!category) setForm({ name: '', slug: '', description: '' });
    } catch (error) {
      const result = formErrorsFrom(error);
      setErrors(result.fieldErrors);
      setMessage(result.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      <FormMessage>{message}</FormMessage>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Name"
          name="name"
          value={form.name}
          onChange={set('name')}
          error={errors.name}
          required
        />
        <TextField
          label="Identifier"
          name="slug"
          hint={
            category
              ? 'Used in catalogue links. Changing it breaks old links.'
              : 'Optional. Generated from the name when empty.'
          }
          value={form.slug}
          onChange={set('slug')}
          error={errors.slug}
        />
      </div>
      <TextAreaField
        label="Description"
        name="description"
        rows={2}
        value={form.description}
        onChange={set('description')}
        error={errors.description}
      />
      <div className="flex gap-3">
        <button type="submit" className={buttonStyles.primary} disabled={pending}>
          {pending ? 'Saving…' : category ? 'Save category' : 'Create category'}
        </button>
        {onCancel && (
          <button type="button" className={buttonStyles.secondary} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

export default function CategoriesPage() {
  const [filter, setFilter] = useState('all');
  const [editing, setEditing] = useState(null); // category id
  const [showCreate, setShowCreate] = useState(false);
  const [notice, setNotice] = useState({ tone: 'success', text: '' });
  const list = useResource(
    (signal) => inventoryApi.categories(filter, { signal }).then((r) => r.items),
    `categories:${filter}`,
  );

  async function act(action, successText) {
    setNotice({ tone: 'success', text: '' });
    try {
      await action();
      setNotice({ tone: 'success', text: successText });
      list.reload();
    } catch (error) {
      setNotice({ tone: 'error', text: '', error });
    }
  }

  const editingCategory = list.data?.find((c) => c.id === editing);

  return (
    <div>
      <PageHeader
        title="Categories"
        meta={
          <span>Group equipment for browsing. Archived categories are hidden from customers.</span>
        }
        actions={
          !showCreate && (
            <button
              type="button"
              className={buttonStyles.primary}
              onClick={() => setShowCreate(true)}
            >
              New category
            </button>
          )
        }
      />

      {showCreate && (
        <section className="mb-8 border border-line bg-surface p-5">
          <h2 className="mb-4 text-base font-semibold">New category</h2>
          <CategoryForm
            onCancel={() => setShowCreate(false)}
            onSubmit={async (data) => {
              const { category } = await inventoryApi.createCategory(data);
              setNotice({ tone: 'success', text: `Category “${category.name}” created.` });
              setShowCreate(false);
              list.reload();
            }}
          />
        </section>
      )}

      {editingCategory && (
        <section className="mb-8 border border-line bg-surface p-5">
          <h2 className="mb-4 text-base font-semibold">Edit {editingCategory.name}</h2>
          <CategoryForm
            key={editingCategory.id}
            category={editingCategory}
            onCancel={() => setEditing(null)}
            onSubmit={async (data) => {
              await inventoryApi.updateCategory(editingCategory.id, data);
              setNotice({ tone: 'success', text: 'Category saved.' });
              setEditing(null);
              list.reload();
            }}
          />
        </section>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Show" className="flex gap-1 text-sm">
          {['all', 'active', 'archived'].map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={`rounded px-3 py-1.5 ${filter === value ? 'bg-ink text-paper' : 'text-ink-soft hover:text-ink'}`}
            >
              {value === 'all' ? 'All' : RECORD_STATUS_LABELS[value]}
            </button>
          ))}
        </div>
      </div>
      <div className="mb-4">
        <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
        <ActionError error={notice.error} />
      </div>

      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="categories" />
      ) : !list.data ? (
        <LoadingState label="Loading categories" />
      ) : list.data.length === 0 ? (
        <EmptyState title="No categories here">
          {filter === 'all'
            ? 'Create a category such as “Cameras” or “Lighting”.'
            : 'Nothing matches this filter.'}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Name
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Identifier
                </th>
                <th scope="col" className="py-2 pr-4 text-right font-medium">
                  Active equipment
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Status
                </th>
                <th scope="col" className="py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.map((category) => (
                <tr key={category.id}>
                  <td className="py-3 pr-4">
                    <p className="font-medium">{category.name}</p>
                    {category.description && (
                      <p className="max-w-sm truncate text-xs text-muted">{category.description}</p>
                    )}
                  </td>
                  <td className="py-3 pr-4 font-mono text-xs text-ink-soft">{category.slug}</td>
                  <td className="py-3 pr-4 text-right tabular-nums">{category.equipmentCount}</td>
                  <td className="py-3 pr-4">
                    <StatusBadge status={category.status}>
                      {RECORD_STATUS_LABELS[category.status]}
                    </StatusBadge>
                  </td>
                  <td className="py-3">
                    <div className="flex flex-wrap justify-end gap-2">
                      <button
                        type="button"
                        className={buttonStyles.small}
                        aria-label={`Edit ${category.name}`}
                        onClick={() => {
                          setShowCreate(false);
                          setEditing(category.id);
                        }}
                      >
                        Edit
                      </button>
                      {category.status === 'active' ? (
                        <ConfirmButton
                          variant="small"
                          prompt={
                            category.equipmentCount
                              ? `Hides ${category.equipmentCount} item(s) from customers.`
                              : undefined
                          }
                          confirmLabel="Archive"
                          onConfirm={() =>
                            act(
                              () => inventoryApi.archiveCategory(category.id),
                              `“${category.name}” archived. Its equipment is kept but hidden from customers.`,
                            )
                          }
                        >
                          Archive
                        </ConfirmButton>
                      ) : (
                        <button
                          type="button"
                          className={buttonStyles.small}
                          onClick={() =>
                            act(
                              () => inventoryApi.restoreCategory(category.id),
                              `“${category.name}” restored.`,
                            )
                          }
                        >
                          Restore
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
