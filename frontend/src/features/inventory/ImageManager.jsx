import { useRef, useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { assetUrl } from '../../lib/config.js';
import { inventoryApi } from './inventory.api.js';
import {
  ACCEPTED_IMAGE_TYPES as ACCEPTED_TYPES,
  checkImageFile,
  MAX_IMAGES,
} from './validation.js';

/** Upload, reorder (primary) and remove product images. */
export default function ImageManager({ equipment, onChange }) {
  const inputRef = useRef(null);
  const [problems, setProblems] = useState([]);
  const [uploading, setUploading] = useState(null); // "2 of 3" progress label
  const { images } = equipment;
  const remaining = MAX_IMAGES - images.length;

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
        <p className="text-sm text-muted">
          No photos yet. The first photo becomes the primary image.
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {images.map((image, index) => (
            <li key={image.id} className="space-y-2">
              <div className="relative aspect-[4/3] overflow-hidden rounded border border-line bg-canvas">
                <img
                  src={assetUrl(image.url)}
                  alt={`${equipment.name} photo ${index + 1}`}
                  className="size-full object-cover"
                />
                {image.isPrimary && (
                  <span className="absolute top-2 left-2 rounded bg-ink px-1.5 py-0.5 text-xs text-canvas">
                    Primary
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {!image.isPrimary && (
                  <button
                    type="button"
                    className={buttonClass('secondary', 'sm')}
                    onClick={() => run(() => inventoryApi.makePrimaryImage(equipment.id, image.id))}
                  >
                    Make primary
                  </button>
                )}
                <ConfirmButton
                  variant="small"
                  confirmLabel="Remove"
                  onConfirm={() => run(() => inventoryApi.removeImage(equipment.id, image.id))}
                >
                  Remove
                </ConfirmButton>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <label
          className={`${buttonClass('secondary')} cursor-pointer ${remaining <= 0 || uploading ? 'pointer-events-none opacity-60' : ''}`}
        >
          {uploading ? `Uploading ${uploading}…` : 'Upload photos'}
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPTED_TYPES.join(',')}
            multiple
            className="sr-only"
            disabled={remaining <= 0 || Boolean(uploading)}
            onChange={(event) => handleFiles(event.target.files)}
          />
        </label>
        <p className="text-xs text-muted">
          JPEG, PNG or WebP, up to 5 MB each. {images.length} of {MAX_IMAGES} used.
        </p>
      </div>
    </div>
  );
}
