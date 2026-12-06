import 'dotenv/config';

const jwtRefreshExpires = process.env.JWT_REFRESH_EXPIRES || '7d';
const adminInviteCode = process.env.ADMIN_INVITE_CODE || '';

export const env = {
  mongoUri: process.env.MONGODB_URI || '',
  port: Number.parseInt(process.env.BACKEND_PORT || '5000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  jwtRefreshExpires,
  adminInviteCode,
  jwtSecret: process.env.JWT_SECRET || '',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || '',
  jwtAccessExpires: process.env.JWT_ACCESS_EXPIRES || '15m',
  cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
  cloudinaryApiKey: process.env.CLOUDINARY_API_KEY || '',
  cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET || '',
};
