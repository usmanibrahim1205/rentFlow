import {
  Aperture,
  ArchiveRestore,
  ArrowUpDown,
  BatteryFull,
  Box,
  Cable,
  Camera,
  Clapperboard,
  Drone,
  HardDrive,
  Headphones,
  Lightbulb,
  Mic,
  Monitor,
  Pencil,
  Plus,
  Projector,
  SearchX,
  Shapes,
  Video,
} from 'lucide-react';
import { useState } from 'react';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import Card from '../../components/ui/Card.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import FilterTabs from '../../components/ui/FilterTabs.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { RECORD_STATUS_LABELS } from '../../lib/format.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { useResource } from '../../lib/useResource.js';
import { inventoryApi } from './inventory.api.js';
import { WorkspaceHeader } from './ui.jsx';

// Decorative icons for common category names (matched on name + identifier).
// Not category data: custom categories fall back to a generic mark.
const CATEGORY_ICONS = [
  [/drone|aerial|uav/, <Drone key="Drone" strokeWidth={1.5} />],
  [/lens|optic/, <Aperture key="Aperture" strokeWidth={1.5} />],
  [/light|led|strobe|flash/, <Lightbulb key="Lightbulb" strokeWidth={1.5} />],
  [/audio|sound|mic|wireless/, <Mic key="Mic" strokeWidth={1.5} />],
  [/headphone|monitoring/, <Headphones key="Headphones" strokeWidth={1.5} />],
  [/cinema|video|camcorder/, <Video key="Video" strokeWidth={1.5} />],
  [/camera|photo/, <Camera key="Camera" strokeWidth={1.5} />],
  [/monitor|display|screen/, <Monitor key="Monitor" strokeWidth={1.5} />],
  [/projector/, <Projector key="Projector" strokeWidth={1.5} />],
  [/power|batter/, <BatteryFull key="BatteryFull" strokeWidth={1.5} />],
  [/cable|accessor/, <Cable key="Cable" strokeWidth={1.5} />],
  [/storage|card|drive/, <HardDrive key="HardDrive" strokeWidth={1.5} />],
  [/grip|rig|support|stabil|gimbal|tripod/, <Clapperboard key="Clapperboard" strokeWidth={1.5} />],
];
const FALLBACK_ICON = <Shapes strokeWidth={1.5} />;
function categoryIcon(category) {
  const text = `${category.name} ${category.slug}`.toLowerCase();
  return CATEGORY_ICONS.find(([pattern]) => pattern.test(text))?.[1] ?? FALLBACK_ICON;
}

const SORT_OPTIONS = [
  { value: 'name', label: 'Name A–Z' },
  { value: 'equipment', label: 'Most equipment' },
];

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
      <div className="flex flex-wrap gap-3 border-t border-line pt-4">
        <button type="submit" className={buttonClass('primary')} disabled={pending}>
          {pending ? 'Saving…' : category ? 'Save category' : 'Create category'}
        </button>
        {onCancel && (
          <button type="button" className={buttonClass('secondary')} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function CategoryCard({ category, onEdit, act }) {
  const archived = category.status === 'archived';
  const count = category.equipmentCount;
  return (
    <article
      aria-labelledby={`category-${category.id}`}
      className={`flex h-full min-w-0 flex-col rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5 ${
        archived ? 'bg-sunken/30' : ''
      }`}
    >
      <div className="flex items-start gap-4">
        <span
          aria-hidden="true"
          className="inline-flex size-14 shrink-0 items-center justify-center rounded-lg bg-sunken text-ink [&_svg]:size-7"
        >
          {categoryIcon(category)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h3
              id={`category-${category.id}`}
              className="text-base leading-6 font-semibold tracking-[-0.01em] break-words text-ink"
            >
              {category.name}
            </h3>
            <StatusBadge status={category.status}>
              {RECORD_STATUS_LABELS[category.status]}
            </StatusBadge>
          </div>
          <p
            className="mt-1 line-clamp-2 text-[0.8125rem] leading-5 break-words text-ink-soft"
            title={category.description || undefined}
          >
            {category.description || <span className="text-muted">No description.</span>}
          </p>
        </div>
      </div>

      <dl className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line pt-3 text-[0.8125rem]">
        <div className="flex items-center gap-2">
          <Box aria-hidden="true" strokeWidth={1.75} className="size-4 text-slate" />
          <dt className="sr-only">Active equipment</dt>
          <dd className="text-ink-soft">
            <span className="font-semibold text-ink tabular-nums">{count}</span> active equipment{' '}
            {count === 1 ? 'model' : 'models'}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="sr-only">Identifier</dt>
          <dd className="font-mono text-xs break-all text-muted">{category.slug}</dd>
        </div>
      </dl>

      <div className="mt-auto flex flex-wrap gap-2 pt-3">
        <button
          type="button"
          className={`${buttonClass('secondary', 'sm')} min-h-9 flex-1`}
          aria-label={`Edit ${category.name}`}
          onClick={onEdit}
        >
          <Pencil aria-hidden="true" />
          Edit
        </button>
        {archived ? (
          <button
            type="button"
            className={`${buttonClass('secondary', 'sm')} min-h-9 flex-1`}
            onClick={() =>
              act(() => inventoryApi.restoreCategory(category.id), `“${category.name}” restored.`)
            }
          >
            <ArchiveRestore aria-hidden="true" />
            Restore
          </button>
        ) : (
          <ConfirmButton
            variant="small"
            prompt={count ? `Hides ${count} item(s) from customers.` : undefined}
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
        )}
      </div>
    </article>
  );
}

/**
 * `/vendor/categories` (Phase R4): category cards with All / Active / Archived
 * quick filters, search and sort. The whole list is loaded once (the API
 * returns every category, unpaginated), so counts, search and sort are exact.
 */
export default function CategoriesPage() {
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('name');
  const [editing, setEditing] = useState(null); // 'new' | category id | null
  const [notice, setNotice] = useState({ tone: 'success', text: '' });
  const list = useResource(
    (signal) => inventoryApi.categories('all', { signal }).then((r) => r.items),
    'categories',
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

  const all = list.data ?? [];
  const counts = {
    all: all.length,
    active: all.filter((c) => c.status === 'active').length,
    archived: all.filter((c) => c.status === 'archived').length,
  };
  const needle = search.trim().toLowerCase();
  const shown = all
    .filter((c) => filter === 'all' || c.status === filter)
    .filter(
      (c) => !needle || `${c.name} ${c.slug} ${c.description ?? ''}`.toLowerCase().includes(needle),
    )
    .sort((a, b) =>
      sort === 'equipment'
        ? b.equipmentCount - a.equipmentCount || a.name.localeCompare(b.name)
        : a.name.localeCompare(b.name),
    );
  const editingCategory = all.find((c) => c.id === editing);
  const tabs = ['all', 'active', 'archived'].map((value) => ({
    value,
    label: `${value === 'all' ? 'All' : RECORD_STATUS_LABELS[value]}${list.data ? ` (${counts[value]})` : ''}`,
  }));

  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Categories"
        description="Group equipment for browsing in the catalogue. Archived categories are hidden from customers."
        actions={
          <button
            type="button"
            className={`${buttonClass('accent')} flex-1 sm:flex-none`}
            aria-haspopup="dialog"
            onClick={() => setEditing('new')}
          >
            <Plus aria-hidden="true" />
            New category
          </button>
        }
      />

      <div className="space-y-2 empty:hidden">
        <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
        <ActionError error={notice.error} />
      </div>

      <Card className="overflow-hidden">
        <FilterTabs
          label="Show"
          items={tabs}
          value={filter}
          onChange={setFilter}
          className="border-b border-line px-4"
        />
        <div className="flex flex-wrap items-center gap-2 p-3 sm:px-4">
          <SearchField
            label="Search categories"
            placeholder="Search by name, identifier or description"
            className="min-w-0 flex-[1_1_18rem] sm:max-w-md"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch('')}
          />
          <InlineSelect
            label="Sort categories"
            prefix="Sort by"
            icon={ArrowUpDown}
            value={sort}
            onChange={setSort}
            options={SORT_OPTIONS}
            className="w-full sm:ml-auto sm:w-60"
          />
        </div>
      </Card>

      {list.status === 'error' && !list.data ? (
        <LoadError error={list.error} onRetry={list.reload} what="categories" />
      ) : !list.data ? (
        <div aria-busy="true" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <p role="status" className="sr-only">
            Loading categories…
          </p>
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-48 w-full rounded-xl" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <EmptyState
          icon={SearchX}
          title={all.length === 0 ? 'No categories yet' : 'No categories here'}
        >
          {all.length === 0
            ? 'Create a category such as “Cameras” or “Lighting”.'
            : 'Nothing matches this filter or search.'}
        </EmptyState>
      ) : (
        <ul aria-label="Categories" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((category) => (
            <li key={category.id} className="min-w-0">
              <CategoryCard category={category} act={act} onEdit={() => setEditing(category.id)} />
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'New category' : `Edit ${editingCategory?.name ?? 'category'}`}
        description={
          editing === 'new' ? 'Categories group equipment in the customer catalogue.' : undefined
        }
      >
        {editing === 'new' && (
          <CategoryForm
            onCancel={() => setEditing(null)}
            onSubmit={async (data) => {
              const { category } = await inventoryApi.createCategory(data);
              setNotice({ tone: 'success', text: `Category “${category.name}” created.` });
              setEditing(null);
              list.reload();
            }}
          />
        )}
        {editingCategory && (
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
        )}
      </Dialog>
    </div>
  );
}
