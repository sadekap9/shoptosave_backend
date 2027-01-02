import express from 'express';
import * as authController from '../controller/auth/auth.controller.js';
import * as otpController from '../controller/auth/otp.controller.js';
import { validate } from '../middlewares/validate.middleware.js';
import { requestOTPSchema, verifyOTPSchema, resendOTPSchema, startAuthSchema, createPinSchema, loginPinSchema, adminRegisterSchema, adminLoginSchema, adminVerifyOtpSchema, adminResendOtpSchema, forgotPinSchema, forgotPinVerifyOTPSchema, forgotPinResetSchema } from '../validations/auth.validation.js';
import { otpLimiter, otpBlocker, verifyOtpLimiter, verifyOtpBlocker, loginBlocker, loginLimiter } from '../config/rateLimiter.js';
import authMiddleware, { authorizeRole } from '../middlewares/verifyMiddleware.js';

const router = express.Router();

// Request OTP (Send OTP to user)
router.post('/request-otp', otpBlocker, otpLimiter, validate(requestOTPSchema), otpController.requestOTP);

// Resend OTP
router.post('/resend-otp', otpBlocker, otpLimiter, validate(resendOTPSchema), otpController.resendOTP);

// Start Auth (checks phone, sends OTP if new user)
router.post('/start', otpBlocker, otpLimiter, validate(startAuthSchema), otpController.startAuth);

// Verify OTP (Users)
router.post('/verify-otp', verifyOtpBlocker, verifyOtpLimiter, validate(verifyOTPSchema), otpController.verifyOTP);

// Create PIN
router.post('/create-pin', loginBlocker, loginLimiter, validate(createPinSchema), authController.createPin);

// Login PIN
router.post('/login-pin', loginBlocker, loginLimiter, validate(loginPinSchema), authController.loginPin);

// Admin / Sub-Admin Register
router.post('/admin/register', validate(adminRegisterSchema), authController.adminRegister);

// Admin / Sub-Admin Login (no rate limiting on admin routes)
router.post('/admin/login', validate(adminLoginSchema), authController.adminLogin);
router.post('/admin/verify-otp', validate(adminVerifyOtpSchema), authController.adminVerifyOtp);
router.post('/admin/resend-otp', validate(adminResendOtpSchema), authController.adminResendOtp);

// Logout (Authenticated)
router.post('/logout', authMiddleware, authController.logOut);

// Refresh Token
router.post('/refresh-token', authController.refreshToken);

// Forgot PIN (Request OTP)
router.post('/forgot-pin', otpBlocker, otpLimiter, validate(forgotPinSchema), authController.forgotPin);

// Verify Forgot PIN OTP
router.post('/forgot-pin/verify-otp', verifyOtpBlocker, verifyOtpLimiter, validate(forgotPinVerifyOTPSchema), authController.verifyForgotPinOTP);

// Reset PIN
router.post('/forgot-pin/reset', loginBlocker, loginLimiter, validate(forgotPinResetSchema), authController.resetPin);

export default router;
