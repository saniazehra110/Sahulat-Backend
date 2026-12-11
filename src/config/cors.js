import { env } from './env.js';

const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://sahulat-lovat.vercel.app',
  env.frontendUrl,
];

export const corsOptions = {
  origin: allowedOrigins,
  credentials: true,
};
