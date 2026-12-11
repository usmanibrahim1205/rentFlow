import { ImagePlus, Star, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { assetUrl } from '../../lib/config.js';
import { inventoryApi } from './inventory.api.js';
import {
  ACCEPTED_IMAGE_TYPES as ACCEPTED_TYPES,
  checkImageFile,
  MAX_IMAGES,
} from './validation.js';

/**
 * Upload, choose the primary, and remove product images. Every change is sent
 * to the server immediately (there is no separate save). File type, size and
 * count are checked before upload; the server re-checks them.
 */
export default function ImageManager({ equipment, onChange }) {
  const inputRef = useRef(null);
  const [problems, setProblems] = useState([]);
  const [uploading, setUploading] = useState(null); // "2 of 3" progress label
  const { images } = equipment;
  const remaining = MAX_IMAGES - images.length;
  const full = remaining <= 0;

  async function handleFiles(fileList) {
    const files = [...fileList];
    const issues = [];
    if (files.length > remaining) {
      issues.push(`Only ${remaining} more image${remaining === 1 ? '' : 's'} can be added.`);
    }
    const accepted = files.slice(0, Math.max(remaining, 0)).filter((file) => {
      const problem = checkImageFile(file);
      if (problem) issues.push(problem);
      return !problem;
    });

    for (const [index, file] of accepted.entries()) {
      setUploading(`${index + 1} of ${accepted.length}`);
      try {
        const { equipment: updated } = await inventoryApi.uploadImage(equipment.id, file);
        onChange(updated);
      } catch (error) {
        issues.push(`${file.name}: ${error.message}`);
      }
    }
    setUploading(null);
    setProblems(issues);
    if (inputRef.current) inputRef.current.value = '';
  }

  async function run(action) {
    setProblems([]);
    try {
      const { equipment: updated } = await action();
      onChange(updated);
    } catch (error) {
      setProblems([error.message]);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-sunken/60 px-3 py-2.5">
        <p className="text-xs text-ink-soft">
          JPEG, PNG or WebP, up to 5 MB each.{' '}
          <span className="font-medium text-ink tabular-nums">
            {images.length} of {MAX_IMAGES} used.
          </span>
        </p>
        <label
          className={`${buttonClass('secondary', 'sm')} min-h-9 cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus ${
            full || uploading ? 'pointer-events-none opacity-60' : ''
          }`}
        >
          <ImagePlus aria-hidden="true" />
          {uploading ? `Uploading ${uploading}…` : 'Upload photos'}
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPTED_TYPES.join(',')}
            multiple
            className="sr-only"
            disabled={full || Boolean(uploading)}
            onChange={(event) => handleFiles(event.target.files)}
          />
        </label>
      </div>

      {problems.length > 0 && (
        <FormMessage>
          {problems.map((problem) => (
            <span key={problem} className="block">
              {problem}
            </span>
          ))}
        </FormMessage>
      )}

      {images.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong/60 px-4 py-8 text-center text-sm text-muted">
          No photos yet. The first photo becomes the primary image; customers see a neutral
          placeholder until then.
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {images.map((image, index) => (
            <li
              key={image.id}
              className={`flex flex-col overflow-hidden rounded-lg border bg-surface ${
                image.isPrimary ? 'border-primary' : 'border-line'
              }`}
            >
              <div className="relative aspect-[4/3] bg-sunken">
                <img
                  src={assetUrl(image.url)}
                  alt={`${equipment.name} photo ${index + 1}`}
                  loading="lazy"
                  className="size-full object-cover"
                />
                {image.isPrimary && (
                  <span className="absolute top-2 left-2">
                    <StatusBadge tone="accent">Primary</StatusBadge>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5 border-t border-line p-2">
                {!image.isPrimary && (
                  <button
                    type="button"
                    className={buttonClass('ghost', 'sm')}
                    aria-label={`Make photo ${index + 1} primary`}
                    onClick={() => run(() => inventoryApi.makePrimaryImage(equipment.id, image.id))}
                  >
                    <Star aria-hidden="true" />
                    Make primary
                  </button>
                )}
                <ConfirmButton
                  variant="small"
                  confirmLabel="Remove"
                  onConfirm={() => run(() => inventoryApi.removeImage(equipment.id, image.id))}
                >
                  <Trash2 aria-hidden="true" />
                  Remove
                </ConfirmButton>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
