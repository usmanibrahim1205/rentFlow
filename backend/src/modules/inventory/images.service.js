import { sanitizePublicImage } from '../../storage/publicImage.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { Equipment, MAX_IMAGES } from './equipment.model.js';
import { equipmentService } from './equipment.service.js';

const imageNotFound = () => ApiError.notFound('Image not found');

/**
 * Product image operations. Every lookup is scoped by BOTH the equipment id
 * and the image id, so an image can only be changed through the equipment it
 * belongs to. Files live in the storage adapter; MongoDB keeps metadata.
 */
export function createImagesService(storage, logger = console) {
  async function removeFileQuietly(key) {
    try {
      await storage.remove(key);
    } catch (error) {
      // The database is already consistent; an orphaned file is harmless.
      logger.error(`Could not delete image file ${key}: ${error.message}`);
    }
  }

  return {
    async add(equipmentId, upload) {
      if (!(await Equipment.exists({ _id: equipmentId }))) {
        throw ApiError.notFound('Equipment not found');
      }

      // Public catalogue photo: re-encoded without metadata before it is stored.
      const { buffer, size, extension, contentType } = await sanitizePublicImage(upload);
      const key = await storage.save(buffer, extension);
      try {
        // Atomic: only pushes while fewer than MAX_IMAGES images exist.
        const updated = await Equipment.findOneAndUpdate(
          { _id: equipmentId, [`images.${MAX_IMAGES - 1}`]: op({ $exists: false }) },
          { $push: { images: { key, contentType, size } }, $inc: { __v: 1 } },
          { returnDocument: 'after' },
        );
        if (!updated) {
          throw new ApiError(
            409,
            'TOO_MANY_IMAGES',
            `Equipment can have at most ${MAX_IMAGES} images`,
          );
        }
      } catch (error) {
        await removeFileQuietly(key);
        throw error;
      }
      return equipmentService.findOrThrow(equipmentId);
    },

    async remove(equipmentId, imageId) {
      const owner = await Equipment.findOne(
        { _id: equipmentId, 'images._id': imageId },
        { 'images.$': 1 },
      ).lean();
      if (!owner) throw imageNotFound();

      const result = await Equipment.updateOne(
        { _id: equipmentId, 'images._id': imageId },
        { $pull: { images: { _id: imageId } }, $inc: { __v: 1 } },
      );
      if (result.modifiedCount === 1) await removeFileQuietly(owner.images[0].key);
      return equipmentService.findOrThrow(equipmentId);
    },

    /** The first image is the primary one; this moves the chosen image to the front. */
    async makePrimary(equipmentId, imageId) {
      const equipment = await equipmentService.findOrThrow(equipmentId);
      const image = equipment.images.id(imageId);
      if (!image) throw imageNotFound();

      const others = equipment.images.filter((img) => !img._id.equals(image._id));
      equipment.images = [image.toObject(), ...others.map((img) => img.toObject())];
      await equipment.save();
      return equipment;
    },
  };
}
