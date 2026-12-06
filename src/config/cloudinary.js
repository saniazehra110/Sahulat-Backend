import { v2 as cloudinary } from 'cloudinary';
import { env } from './env.js';
import { AppError } from '../utils/errors.js';

let cloudinaryConfigured = false;

export function configureCloudinary() {
  if (cloudinaryConfigured) {
    return true;
  }

  const credentials = [
    ['CLOUDINARY_CLOUD_NAME', env.cloudinaryCloudName],
    ['CLOUDINARY_API_KEY', env.cloudinaryApiKey],
    ['CLOUDINARY_API_SECRET', env.cloudinaryApiSecret],
  ];
  const missing = credentials.filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) {
    throw new AppError(
      `Missing env: ${missing.join(', ')}`,
      503,
      'CLOUDINARY_CONFIGURATION_ERROR'
    );
  }

  cloudinary.config({
    cloud_name: env.cloudinaryCloudName,
    api_key: env.cloudinaryApiKey,
    api_secret: env.cloudinaryApiSecret,
    secure: true,
  });

  cloudinaryConfigured = true;
  return true;
}
