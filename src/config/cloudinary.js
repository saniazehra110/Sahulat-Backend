import { v2 as cloudinary } from 'cloudinary';
import { env } from './env.js';
import { AppError } from '../utils/errors.js';

export function configureCloudinary() {
  const credentials = [
    env.cloudinaryCloudName,
    env.cloudinaryApiKey,
    env.cloudinaryApiSecret,
  ];
  const configuredCount = credentials.filter(Boolean).length;

  if (configuredCount === 0) {
    console.warn('[Sahulat Cloudinary] Credentials are not configured; uploads are unavailable.');
    return false;
  }
  if (configuredCount !== credentials.length) {
    throw new AppError(
      'Cloudinary configuration is incomplete',
      500,
      'CLOUDINARY_CONFIGURATION_ERROR'
    );
  }

  cloudinary.config({
    cloud_name: env.cloudinaryCloudName,
    api_key: env.cloudinaryApiKey,
    api_secret: env.cloudinaryApiSecret,
    secure: true,
  });

  return true;
}
