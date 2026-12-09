import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';

const ADMIN_PATH_PREFIXES = [
  '/admin',
  '/auth/admin',
  '/stores',
  '/sub-admin',
  '/store-categories/admin',
  '/store-categories/add',
  '/store-categories/update',
  '/store-categories/delete',
  '/banners/add',
  '/banners/update',
  '/banners/delete',
  '/banners/status',
  '/gift-cards/admin',
  '/gift-cards/list',
  '/gift-cards/store',
  '/gift-cards/add',
  '/gift-cards/update',
  '/gift-cards/delete',
  '/disputes/admin',
  '/offers/add',
  '/offers/update',
  '/offers/update-status',
  '/offers/delete',
  '/offers/history',
  '/user/get-all',
  '/user/status',
  '/user/delete',
  '/products/sync-sku',
  '/categories/sync',
  '/categories/products/sync',
  '/catalog/categories/sync',
  '/catalog/categories/products/sync',
  '/woohoo/products',
  '/woohoo2/products',
  '/woohoo/catalog',
  '/woohoo2/catalog',
  '/woohoo/auth',
  '/woohoo2/auth',
];

const isAdminPath = (req) => {
  const rawPath = (req.path || req.originalUrl || '').split('?')[0];
  const path = rawPath.replace(/^\/api\/v1/, '');

  if (ADMIN_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return true;
  }
  if (path === '/banners/list') {
    return true;
  }
  if (req.method === 'POST' && path === '/products') {
    return true;
  }
  if (req.method === 'PATCH' && /^\/disputes\/[^/]+\/status$/.test(path)) {
    return true;
  }
  return false;
};

const hasAdminJwt = (req) => {
  const authHeader = req.headers?.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const token = authHeader.split(' ')[1];
  if (!token || token.split('.').length !== 3 || !process.env.JWT_SECRET) {
    return false;
  }
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    return decoded?.role === 1 || decoded?.role === 2;
  } catch {
    return false;
  }
};

const isOrderPlacementRoute = (req) => {
  if (req.method !== 'POST') return false;
  const rawPath = (req.path || req.originalUrl || '').split('?')[0];
  const path = rawPath.replace(/^\/api\/v1/, '').replace(/\/+$/, '');
  return (
    path === '/orders' ||
    path === '/orders/gift-card' ||
    path === '/woohoo/orders' ||
    path === '/woohoo2/orders'
  );
};

const shouldSkipRateLimit = (req) => isAdminPath(req) || isOrderPlacementRoute(req) || hasAdminJwt(req);

const getClientIp = (req) => {
  let ip = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
  if (ip.includes(',')) {
    ip = ip.split(',')[0].trim();
  }
  if (ip.includes(':')) {
    const parts = ip.split(':');
    if (parts.length > 2) {
      if (ip.startsWith('[') && ip.includes(']:')) {
        ip = ip.substring(1, ip.indexOf(']:'));
      }
    } else {
      ip = parts[0];
    }
  }
  return ip || '127.0.0.1';
};

// 1. General API limiter for non-admin routes (Admin Panel & order placement routes bypass rate limiting)
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 requests per window
  standardHeaders: true,
  legacyHeaders: false,
  skip: shouldSkipRateLimit,
  message: { success: false, error: 'Too many requests, please try again later.' }
});

// 2. Specific limiters mapping (replacing DB limiters, keeping exports for backward compatibility)
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many login attempts. Please try again later.' }
});

export const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many register attempts. Please try again later.' }
});

export const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many OTP request attempts. Please try again later.' }
});

export const verifyOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many OTP verification attempts. Please try again later.' }
});

// Block checkers are now dummy middlewares because express-rate-limit handles blocking natively
export const loginBlocker = (req, res, next) => next();
export const registerBlocker = (req, res, next) => next();
export const otpBlocker = (req, res, next) => next();
export const verifyOtpBlocker = (req, res, next) => next();

// Keep reset helper as a dummy function for backward compatibility
export const resetRateLimiter = async () => {};
