# Inventory and catalogue (Phase 3)

How RentFlow models rentable equipment, how vendors manage it and what customers can see.

## Domain model

```
Category 1 ──── * Equipment 1 ──── * EquipmentUnit
(Cameras)        (Sony A7 IV)        (CAM-A7IV-001, CAM-A7IV-002 …)
```

### Category (`categories`)

| Field         | Notes                                                        |
| ------------- | ------------------------------------------------------------ |
| `name`        | 2–60 characters                                              |
| `slug`        | Unique, lowercase kebab-case; generated from name if omitted |
| `description` | Optional, ≤ 500 characters                                   |
| `status`      | `active` \| `archived` (+ `archivedAt`)                      |
| timestamps    | `createdAt`, `updatedAt`                                     |

Indexes: `slug` (unique), `{ status, name }`.

### Equipment (`equipment`)

A rentable product or model, not a physical item.

| Field                     | Notes                                                                   |
| ------------------------- | ----------------------------------------------------------------------- |
| `name`                    | 2–120 characters                                                        |
| `slug`                    | Unique; set at creation and **never changed**, so renames keep links    |
| `category`                | Reference to an existing, active category                               |
| `brand`, `model`          | Optional                                                                |
| `description`             | Optional, ≤ 5000 characters                                             |
| `specifications`          | `[{ key, value }]`, ≤ 40 rows, keys unique (case-insensitive)           |
| `includedAccessories`     | `[string]`, ≤ 30, unique                                                |
| `pricing.dailyRate`       | Required, whole PKR, 1 – 10,000,000                                     |
| `pricing.hourlyRate`      | Optional (`null`), whole PKR, 0 – 10,000,000                            |
| `pricing.securityDeposit` | Required, whole PKR, 0 – 10,000,000                                     |
| `images`                  | `[{ key, contentType, size }]`, ≤ 8; the first image is the primary one |
| `unitCounts`              | `{ available, maintenance, retired }`, derived from units (see below)   |
| `status`                  | `active` \| `archived` (+ `archivedAt`)                                 |
| timestamps                | `createdAt`, `updatedAt`                                                |

Indexes: `slug` (unique), `{ status, category, name }`, `{ status, updatedAt }`, `category`.

Specifications are validated key/value pairs, so any equipment type (cameras, lights,
speakers, tents…) can describe itself without a schema per category.

**Money** is stored as integers in whole Pakistani rupees: no floating-point amounts. The
API rejects decimals, negative values, strings and amounts above 10 million.

### EquipmentUnit (`equipmentunits`)

One physical, rentable asset.

| Field                          | Notes                                                           |
| ------------------------------ | --------------------------------------------------------------- |
| `equipment`                    | Reference to its equipment                                      |
| `assetCode`                    | **Unique** across all units; uppercase letters, digits, hyphens |
| `serialNumber`                 | Optional                                                        |
| `status`                       | `available` \| `maintenance` \| `retired`                       |
| `conditionGrade`               | `new` \| `excellent` \| `good` \| `fair` \| `poor`              |
| `conditionNotes`               | Optional                                                        |
| `acquiredOn`                   | Optional date, not in the future                                |
| `internalNotes`                | Optional; staff only                                            |
| `statusChangedAt`, `retiredAt` | Set by status changes                                           |
| timestamps                     | `createdAt`, `updatedAt`                                        |

Indexes: `assetCode` (unique), `{ equipment, status }`.

Units are never deleted (there is no delete endpoint). Future reservations, inspections and
maintenance records can therefore always refer to a unit by its `_id`.

## Rules

### Operational status (units)

```
available ⇄ maintenance
    ↘          ↙
       retired   (final)
```

- Status changes go through `POST /vendor/units/:id/status` only. The unit edit endpoint
  rejects a `status` field, so an unrelated edit can never reactivate a retired unit.
- A retired unit cannot return to service, and only its notes can still be edited.
- Changing to the same status is rejected (409).
- The change is a conditional update (`{ _id, status: <current> }`), so two simultaneous
  changes cannot both apply.
- Operational status is **not** booking availability. There is no "reserved" flag. Phase 4
  reservations will decide whether an `available` unit is free on given dates.

### Stock counts

After every unit create or status change, `recountUnits()` recomputes
`equipment.unitCounts` from the unit documents. It is idempotent (it never increments), so
the counts can be rebuilt at any time. The counts let the catalogue filter and sort by
stock on the server.

Customers see `availability: { inStock, availableUnits }`. Equipment with no units, or only
units in maintenance or retired, is shown as **currently unavailable** and never as
rentable.

### Archiving

> **Since Phase 4:** archiving equipment or a category, and moving a unit to maintenance or
> retired, are refused (409) while active reservations depend on them. See
> [RESERVATIONS.md](RESERVATIONS.md#inventory-integrity).

- **Category archived:** the category and all of its equipment disappear from the public
  catalogue. Equipment, units and images are untouched and remain fully manageable by
  vendors, who see an "archived category" warning. Restoring the category makes everything
  public again.
- Equipment can only be **created in or moved to** an existing, active category (422
  otherwise). Equipment already in a category that is later archived can still be edited.
- **Equipment archived:** hidden from the catalogue; units and images are kept.
  **Restoring** equipment whose category is archived is refused (409 `CATEGORY_ARCHIVED`):
  restore the category first or move the item.
- Nothing is permanently deleted through the inventory API.

### Concurrency and safe updates

- Request bodies are strict Zod schemas. Unknown fields such as `status`, `unitCounts`,
  `images` or `slug` (on equipment edits) are rejected.
- Categories, equipment and units use Mongoose optimistic concurrency. A save based on
  stale data returns 409 `CONFLICT` instead of silently overwriting.
- Mongoose `sanitizeFilter` stays on. The few server-built query operators are wrapped with
  `mongoose.trusted()` (`backend/src/utils/query.js`), so operators can never come from user
  input.
- Search escapes regex metacharacters. Every list is paginated or capped (categories 500,
  units per equipment 500).

## Product images

- `POST /vendor/equipment/:id/images` takes one multipart file in the field `image`.
- Accepted: JPEG, PNG and WebP, up to **5 MB**, at most **8 images** per equipment. The type
  is decided from the file's magic bytes, not the filename or declared type. SVG, GIF and
  anything else return 415.
- The stored filename is generated by the server (`<uuid>.<ext>`); nothing from the client
  filename is used. The storage adapter refuses any key that is not in that format, so path
  traversal is impossible.
- MongoDB stores only `{ key, contentType, size }`, never the image bytes.
- The image limit is enforced atomically, and a file whose database update fails is deleted
  again.
- Delete and "make primary" look the image up by **both** the equipment id and the image
  id, so an image can't be changed through another equipment item.

### Storage boundary

`backend/src/storage/localImageStorage.js` defines the interface:

```
save(buffer, extension) → key
remove(key)
urlFor(key) → public URL/path
```

The local adapter writes to `UPLOAD_DIR/equipment` (default `backend/uploads/equipment`,
git-ignored). Express serves it read-only at `/uploads/equipment` with
`X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-site`, long-lived
caching, no directory index and no dotfiles.

**For production**, implement the same three functions for object storage (S3, R2, GCS,
or a CDN) and pass the adapter to `createApp(env, { imageStorage })`. Nothing else
changes. Local disk is not suitable for multiple servers or ephemeral hosting.

## API

All routes are under `/api/v1`. Vendor routes require a signed-in **vendor** (401/403
otherwise) and a CSRF token for changes.

### Vendor

| Method | Path                                                             | Purpose                                    |
| ------ | ---------------------------------------------------------------- | ------------------------------------------ |
| GET    | `/vendor/inventory/summary`                                      | Counts for the overview                    |
| GET    | `/vendor/categories?status=all\|active\|archived`                | List with active-equipment counts          |
| POST   | `/vendor/categories`                                             | Create → 201                               |
| GET    | `/vendor/categories/:id`                                         | View                                       |
| PATCH  | `/vendor/categories/:id`                                         | Edit name, slug, description               |
| POST   | `/vendor/categories/:id/archive` · `/restore`                    | Archive / restore                          |
| GET    | `/vendor/equipment?search&category&status&stock&sort&page&limit` | Paginated list                             |
| POST   | `/vendor/equipment`                                              | Create → 201                               |
| GET    | `/vendor/equipment/:id`                                          | View                                       |
| PATCH  | `/vendor/equipment/:id`                                          | Partial edit (slug is immutable)           |
| POST   | `/vendor/equipment/:id/archive` · `/restore`                     | Archive / restore                          |
| POST   | `/vendor/equipment/:id/images`                                   | Upload one image (multipart `image`) → 201 |
| DELETE | `/vendor/equipment/:id/images/:imageId`                          | Remove image and file                      |
| POST   | `/vendor/equipment/:id/images/:imageId/primary`                  | Make primary                               |
| GET    | `/vendor/equipment/:id/units?status`                             | Units of an equipment item                 |
| POST   | `/vendor/equipment/:id/units`                                    | Add unit → 201                             |
| GET    | `/vendor/units/:id`                                              | View unit                                  |
| PATCH  | `/vendor/units/:id`                                              | Edit details (not status)                  |
| POST   | `/vendor/units/:id/status`                                       | Change operational status                  |

`sort` for equipment: `name`, `newest`, `updated`, `price-asc`, `price-desc`. `limit` is
at most 100 (default 20).

### Public catalogue (no sign-in)

| Method | Path                                                              | Purpose                    |
| ------ | ----------------------------------------------------------------- | -------------------------- |
| GET    | `/catalog/categories`                                             | Active categories + counts |
| GET    | `/catalog/equipment?search&category=<slug>&stock&sort&page&limit` | Paginated list (≤ 48)      |
| GET    | `/catalog/equipment/:slug`                                        | Detail                     |

Only active equipment in active categories is returned. Responses are built by allowlist
serializers (`serializers.js`), so no internal ids, unit data, serial numbers, notes,
acquisition dates, maintenance/retired counts or storage keys can reach customers. A test
scans every public response for those fields.

### Error codes

`VALIDATION_ERROR` 422 (with `details[].path`, e.g. `pricing.dailyRate`,
`specifications.2.value`), `NOT_FOUND` 404, `SLUG_IN_USE` 409, `ASSET_CODE_IN_USE` 409,
`INVALID_STATE` 409, `CATEGORY_ARCHIVED` 409, `INVALID_STATUS_TRANSITION` 409,
`UNIT_RETIRED` 409, `TOO_MANY_IMAGES` 409, `CONFLICT` 409, `FILE_TOO_LARGE` 413,
`UNSUPPORTED_MEDIA_TYPE` 415.

## Known limitations

- Search uses an escaped, case-insensitive "contains" match on name, brand, model and slug.
  That is fine for a single business's inventory (hundreds to a few thousand items), but it
  cannot use an index; a text or Atlas Search index would be the next step at larger scale.
- Pagination uses skip/limit, which is fine at this size; cursor pagination would scale
  further.
- `unitCounts` is derived data. If a unit is ever changed outside the API, run
  `recountUnits(equipmentId)` to rebuild it.
- No image resizing or thumbnail generation; browsers scale the original (≤ 5 MB).
- Local image storage is single-server only (see the storage boundary above).
- The stock indicator shows operational stock only. Date-based availability and conflicts
  arrive with reservations in Phase 4.
